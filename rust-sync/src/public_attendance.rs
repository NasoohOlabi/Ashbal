use std::time::{Duration, Instant};

use ashbal_common::ids::IsoDate;
use axum::{
    Json,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use deadpool_postgres::Pool;
use serde::Serialize;
use serde_json::{Value, json};
use tokio::sync::Mutex;
use tokio_postgres::{Row, types::ToSql};

const ACTIVE_ROSTER: &str = "ce.active AND s.active";
const JOURNEY_DAYS: i64 = 5;

pub(crate) enum AdminJourney {
    Snapshot,
    Student(String),
    Missed(String),
    Export(i64),
    Milestones,
}

// Reversals have no enrollment ID, so match them to candidate marks by target ID.
pub(crate) fn effective_attendance_ctes(course: &str, scope: &str) -> String {
    format!(
        r#"
WITH course AS MATERIALIZED (
    {course}
), marks AS MATERIALIZED (
    SELECT e.id, e.sequence, e.student_id, e.enrollment_id, e.received_at, e.payload->>'date' AS day,
           e.payload->>'status' AS status
    FROM course c
    JOIN course_enrollments ce ON ce.course_id = c.id
    JOIN students s ON s.id = ce.student_id
    JOIN events e ON e.enrollment_id = ce.id AND e.student_id = s.id
    WHERE {scope} AND e.payload->>'kind' = 'attendance'
), surviving AS (
    SELECT m.* FROM marks m WHERE NOT EXISTS (
        SELECT 1 FROM events r
        WHERE r.student_id = m.student_id
          AND r.payload->>'kind' = 'reversal'
          AND r.payload->>'targetId' = m.id::text AND r.sequence > m.sequence
    )
), latest AS (
    SELECT DISTINCT ON (enrollment_id, day) enrollment_id, day, status
    FROM surviving ORDER BY enrollment_id, day, sequence DESC
)"#
    )
}

const DAWN_COURSE: &str = "SELECT id FROM courses WHERE name = 'رجال الفجر'
    AND (SELECT count(*) FROM courses WHERE name = 'رجال الفجر') = 1";

// Window over every surviving mark before DISTINCT ON chooses the status by sequence.
// Trend and journey need only the status and can skip the time zone conversions.
const ARRIVAL: &str = r#",
           (min(received_at) FILTER (
               WHERE status IN ('present', 'early', 'late')
                 AND (received_at AT TIME ZONE 'Asia/Damascus')::date::text = day
           ) OVER (PARTITION BY day, enrollment_id) AT TIME ZONE 'Asia/Damascus')::time AS arrival_time"#;

fn dawn_attendance_ctes(scope: &str, with_arrival: bool) -> String {
    // Keep reversal checks outside the arrival window. Status-only queries can
    // stream the survivors straight into the day-ordered DISTINCT ON.
    let (arrival, materialized) = if with_arrival {
        (ARRIVAL, "MATERIALIZED")
    } else {
        ("", "")
    };
    // Key both kinds by the student's Dawn enrollment. Reversals can lack an
    // enrollment of their own, so only the mark must match it directly.
    format!(
        r#"WITH course AS MATERIALIZED (
    {DAWN_COURSE}
), scoped AS MATERIALIZED (
    SELECT e.id, e.sequence, ce.id AS enrollment_id, e.received_at,
           (e.payload->>'date') COLLATE "C" AS day, e.payload->>'status' AS status,
           e.payload->>'kind' = 'reversal' AS reversal, e.payload->>'targetId' AS target
    FROM course c
    JOIN course_enrollments ce ON ce.course_id = c.id
    JOIN students s ON s.id = ce.student_id
    JOIN events e ON e.student_id = s.id
    WHERE {scope} AND ((e.enrollment_id = ce.id AND e.payload->>'kind' = 'attendance')
                       OR e.payload->>'kind' = 'reversal')
), surviving AS {materialized} (
    SELECT m.enrollment_id, m.sequence, m.day, m.status, m.received_at
    FROM scoped m WHERE NOT m.reversal AND NOT EXISTS (
        SELECT 1 FROM scoped r WHERE r.reversal AND r.enrollment_id = m.enrollment_id
          AND r.target = m.id::text AND r.sequence > m.sequence
    )
), latest AS (
    SELECT DISTINCT ON (day, enrollment_id) enrollment_id, day, status{arrival}
    FROM surviving ORDER BY day, enrollment_id, sequence DESC
)"#
    )
}

fn ranking_query(scope: &str, order_by: &str, selection: &str) -> String {
    let ctes = dawn_attendance_ctes(scope, true);
    format!(
        r#"{ctes}, days AS (
    SELECT enrollment_id, status, arrival_time, status IN ('present', 'early', 'late') AS present
    FROM latest
), totals AS (
    SELECT enrollment_id, count(*) FILTER (WHERE present) AS present_days,
           count(*) FILTER (WHERE status = 'excused') AS excused_days,
           avg(extract(epoch FROM arrival_time)) FILTER (WHERE present) AS average_arrival
    FROM days GROUP BY enrollment_id
), ranked AS (
    SELECT rank() OVER (ORDER BY {order_by}) AS rank,
           t.present_days, ce.student_id
    FROM totals t JOIN course_enrollments ce ON ce.id = t.enrollment_id
    WHERE t.present_days > 0
)
{selection}"#
    )
}

fn public_query() -> String {
    ranking_query(
        ACTIVE_ROSTER,
        "t.present_days DESC, t.average_arrival ASC NULLS LAST",
        "SELECT rank, present_days, student_id::text FROM ranked ORDER BY rank, student_id LIMIT 10",
    )
}

fn trend_query() -> String {
    let ctes = dawn_attendance_ctes(ACTIVE_ROSTER, false);
    format!(
        "{ctes} SELECT day, count(*) FROM latest WHERE status IN ('present', 'early', 'late')
         GROUP BY day ORDER BY day"
    )
}

fn journey_window_ctes() -> String {
    let ctes = dawn_attendance_ctes(ACTIVE_ROSTER, false);
    // Validate ISO dates before applying the limit. The ledger accepts
    // year 0000, which has the same leap cycle as 0400.
    format!(
        r#"{ctes}, present AS MATERIALIZED (
    SELECT enrollment_id, day FROM latest WHERE status IN ('present', 'early', 'late')
), recorded AS MATERIALIZED (
    SELECT DISTINCT day FROM present
), days AS (
    SELECT day FROM recorded
    WHERE day ~ '^[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}$'
      AND pg_input_is_valid(
          CASE WHEN left(day, 4) = '0000' THEN '0400' || substring(day from 5) ELSE day END,
          'date'
      )
    ORDER BY day DESC LIMIT $1
), selected_marks AS (
    SELECT enrollment_id, day FROM present WHERE day = ANY(ARRAY(SELECT day FROM days))
)"#
    )
}

fn journey_patterns_ctes() -> String {
    let ctes = journey_window_ctes();
    // Each student needs only the requested window (at most 30 dates).
    format!(
        r#"{ctes}, student_patterns AS (
    SELECT e.enrollment_id,
           string_agg(CASE WHEN d.day = ANY(e.attended) THEN '1' ELSE '0' END, ''
                      ORDER BY d.day) AS pattern
    FROM (SELECT enrollment_id, array_agg(day) AS attended FROM selected_marks GROUP BY enrollment_id) e
    CROSS JOIN days d
    GROUP BY e.enrollment_id
)"#
    )
}

fn journey_query() -> String {
    let ctes = journey_patterns_ctes();
    format!(
        r#"{ctes}, patterns AS (
    SELECT pattern, count(*) AS students FROM student_patterns GROUP BY pattern
)
SELECT jsonb_build_object(
    'dates', COALESCE((SELECT jsonb_agg(day ORDER BY day) FROM days), '[]'::jsonb),
    'patterns', COALESCE((SELECT jsonb_object_agg(pattern, students) FROM patterns), '{{}}'::jsonb)
)"#
    )
}

// Number only valid dates with surviving presence, including withdrawn students.
fn milestone_ctes() -> String {
    let ctes = dawn_attendance_ctes("TRUE", true);
    format!(
        r#"{ctes}, present_days AS MATERIALIZED (
    SELECT enrollment_id, day, arrival_time,
           ((dense_rank() OVER (ORDER BY day) - 1) / 10) + 1 AS period
    FROM latest
    WHERE status IN ('present', 'early', 'late')
      AND day ~ '^[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}$'
      AND pg_input_is_valid(CASE WHEN left(day, 4) = '0000' THEN '0400' || substring(day from 5) ELSE day END, 'date')
)"#
    )
}

fn milestones_query() -> String {
    let ctes = milestone_ctes();
    format!(
        r#"{ctes}, days AS (
    SELECT DISTINCT day FROM present_days WHERE period = 1
), totals AS (
    SELECT enrollment_id, count(*) AS days,
           avg(extract(epoch FROM arrival_time)) AS average_arrival
    FROM present_days WHERE period = 1 GROUP BY enrollment_id HAVING count(*) BETWEEN 8 AND 10
)
SELECT jsonb_build_object(
  'dates', COALESCE((SELECT jsonb_agg(day ORDER BY day) FROM days), '[]'::jsonb),
  'students', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', s.name, 'days', t.days)
                               ORDER BY t.days DESC, t.average_arrival ASC NULLS LAST, s.id)
    FROM totals t JOIN course_enrollments ce ON ce.id = t.enrollment_id
    JOIN students s ON s.id = ce.student_id WHERE s.deleted_at IS NULL), '[]'::jsonb)
)"#
    )
}

fn milestone_periods_query() -> String {
    let ctes = milestone_ctes();
    // Period zero aggregates the same course dates and marks across the entire history.
    format!(
        r#"{ctes}, period_days AS (
    SELECT DISTINCT day, period FROM present_days
), period_dates AS (
    SELECT coalesce(period, 0) AS period, count(*) AS days, jsonb_agg(day ORDER BY day) AS dates
    FROM period_days GROUP BY GROUPING SETS ((period), ())
), totals AS (
    SELECT coalesce(m.period, 0) AS period, s.id, s.name, count(*) AS days,
           avg(extract(epoch FROM m.arrival_time)) AS average_arrival
    FROM present_days m
    JOIN course_enrollments ce ON ce.id = m.enrollment_id
    JOIN students s ON s.id = ce.student_id AND s.deleted_at IS NULL
    GROUP BY GROUPING SETS ((m.period, s.id, s.name), (s.id, s.name))
), names AS (
    SELECT period, jsonb_agg(jsonb_build_object('name', t.name, 'days', t.days)
                             ORDER BY t.days DESC, t.average_arrival ASC NULLS LAST, t.id) AS students
    FROM totals t JOIN period_dates d USING (period)
    WHERE t.days >= d.days - 2 GROUP BY period
), projections AS (
    SELECT d.period, jsonb_build_object(
        'dates', coalesce(d.dates, '[]'::jsonb),
        'students', coalesce(n.students, '[]'::jsonb)
    ) AS body
    FROM period_dates d LEFT JOIN names n USING (period)
)
SELECT jsonb_build_object(
    'all', (SELECT body FROM projections WHERE period = 0),
    'periods', coalesce((SELECT jsonb_agg(body ORDER BY period) FROM projections WHERE period > 0), '[]'::jsonb)
)"#
    )
}

pub(crate) async fn admin_journey(
    tx: &tokio_postgres::Transaction<'_>,
    query: AdminJourney,
) -> Result<Value, tokio_postgres::Error> {
    tx.batch_execute("SET LOCAL statement_timeout = '4s'")
        .await?;
    let student_id = match query {
        AdminJourney::Milestones => {
            return Ok(tx.query_one(&milestones_query(), &[]).await?.get(0));
        }
        AdminJourney::Export(days) => {
            return Ok(tx.query_one(&journey_query(), &[&days]).await?.get(0));
        }
        AdminJourney::Missed(date) => {
            let ctes = journey_window_ctes();
            let row = tx
                .query_one(
                    &format!(
                        r#"{ctes}, missed AS (
    SELECT enrollment_id FROM selected_marks
    GROUP BY enrollment_id
    HAVING min(day) < $2 AND NOT bool_or(day = $2)
)
SELECT jsonb_build_object('students', CASE WHEN EXISTS (SELECT 1 FROM days WHERE day = $2)
    THEN COALESCE(jsonb_agg(jsonb_build_object('name', s.name, 'group', g.name)
                          ORDER BY s.name COLLATE "C", s.id), '[]'::jsonb) END)
FROM missed m
JOIN course_enrollments ce ON ce.id = m.enrollment_id
JOIN students s ON s.id = ce.student_id
LEFT JOIN groups g ON g.id = s.group_id"#
                    ),
                    &[&JOURNEY_DAYS, &date],
                )
                .await?;
            return Ok(row.get(0));
        }
        AdminJourney::Student(student_id) => Some(student_id),
        AdminJourney::Snapshot => None,
    };
    if let Some(student_id) = student_id {
        let ctes = journey_window_ctes();
        let row = tx
            .query_opt(
                &format!(
                    "{ctes} SELECT s.name, g.name FROM students s
                     LEFT JOIN groups g ON g.id = s.group_id
                     WHERE s.id = $2::text::uuid AND EXISTS (
                         SELECT 1 FROM selected_marks m
                         JOIN course_enrollments ce ON ce.id = m.enrollment_id
                         WHERE ce.student_id = s.id
                     )"
                ),
                &[&JOURNEY_DAYS, &student_id],
            )
            .await?;
        return Ok(json!({
            "student": row.map(|row| json!({
                "name": row.get::<_, String>(0),
                "group": row.get::<_, Option<String>>(1)
            }))
        }));
    }

    let ctes = journey_patterns_ctes();
    let row = tx
        .query_one(
            &format!(
                r#"{ctes} SELECT jsonb_build_object(
                    'dates', COALESCE((SELECT jsonb_agg(day ORDER BY day) FROM days), '[]'::jsonb),
                    'students', COALESCE((
                        SELECT jsonb_agg(jsonb_build_object('id', ce.student_id, 'pattern', p.pattern)
                                         ORDER BY p.pattern COLLATE "C", ce.student_id)
                        FROM student_patterns p JOIN course_enrollments ce ON ce.id = p.enrollment_id
                    ), '[]'::jsonb)
                )"#
            ),
            &[&JOURNEY_DAYS],
        )
        .await?;
    Ok(row.get(0))
}

// Only the Course summary PDF uses excused days to break attendance ties.
pub(crate) async fn report(
    tx: &tokio_postgres::Transaction<'_>,
    grant: &crate::access::Grant,
) -> Result<serde_json::Value, tokio_postgres::Error> {
    tx.batch_execute("SET LOCAL statement_timeout = '10s'")
        .await?;
    let rows = tx
        .query(&report_query(), &[&grant.is_admin(), &grant.id()])
        .await?;
    let attendance: Vec<_> = rows
        .iter()
        .map(|row| {
            json!({
                "rank": row.get::<_, i64>(0),
                "presentDays": row.get::<_, i64>(1),
                "name": crate::student_names::qualified_student_name(row, row.get("name"))
            })
        })
        .collect();
    Ok(json!({"attendance": attendance}))
}

fn report_query() -> String {
    ranking_query(
        "($1::boolean OR (s.active AND s.teacher_id::text = $2::text))",
        "t.present_days DESC, t.excused_days DESC, t.average_arrival ASC NULLS LAST",
        "SELECT r.rank, r.present_days, s.name,
                public.ashbal_student_name_qualifier(s.id, s.name, s.first_name, s.last_name, s.father_name, s.birth_year) AS qualifier, s.first_name, s.last_name
         FROM ranked r JOIN students s ON s.id = r.student_id ORDER BY r.rank, s.name, s.id",
    )
}

const NAMES_QUERY: &str = "SELECT id::text, name,
    public.ashbal_student_name_qualifier(id, name, first_name, last_name, father_name, birth_year) AS qualifier, first_name, last_name
    FROM students WHERE id::text = ANY($1) AND active AND ($2 OR teacher_id::text = $3)";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Score {
    rank: i64,
    present_days: i64,
}

#[derive(Serialize)]
struct DayAttendance {
    #[serde(with = "crate::domain_string")]
    date: IsoDate,
    present: i64,
}

impl DayAttendance {
    fn from_row(row: &Row) -> Option<Self> {
        let date = row.get::<_, Option<String>>(0)?;
        Some(Self {
            date: IsoDate::parse(date).ok()?,
            present: row.get(1),
        })
    }
}

pub(crate) async fn private(
    tx: &tokio_postgres::Transaction<'_>,
    grant: &crate::access::Grant,
) -> Result<serde_json::Value, tokio_postgres::Error> {
    let rows = tx.query(&public_query(), &[]).await?;
    let ids: Vec<String> = rows.iter().map(|row| row.get(2)).collect();
    let names = tx
        .query(NAMES_QUERY, &[&ids, &grant.is_admin(), &grant.id()])
        .await?;
    let names: std::collections::HashMap<String, String> = names
        .iter()
        .map(|row| {
            (
                row.get(0),
                crate::student_names::qualified_student_name(row, row.get("name")),
            )
        })
        .collect();
    let attendance: Vec<_> = rows
        .iter()
        .map(|row| {
            let id: String = row.get(2);
            let mut score =
                json!({"rank": row.get::<_, i64>(0), "presentDays": row.get::<_, i64>(1)});
            if let Some(name) = names.get(&id) {
                score["displayName"] = json!(name);
            }
            score
        })
        .collect();
    Ok(json!({"attendance": attendance}))
}

#[derive(Default)]
pub(crate) struct Cache {
    ranking: Mutex<Option<CacheEntry>>,
    trend: Mutex<Option<CacheEntry>>,
    journey: Mutex<Option<CacheEntry>>,
    milestones: Mutex<Option<CacheEntry>>,
    milestone_periods: Mutex<Option<CacheEntry>>,
}

struct CacheEntry {
    course: (String, Option<i64>),
    valid_until: Instant,
    body: Option<Value>,
}

pub(crate) async fn response(pool: &Pool, cache: &Cache) -> Response {
    cached_response(pool, &cache.ranking, public_query, &[], |rows| {
        let attendance: Vec<_> = rows
            .iter()
            .map(|row| Score {
                rank: row.get(0),
                present_days: row.get(1),
            })
            .collect();
        json!({"attendance": attendance})
    })
    .await
}

pub(crate) async fn trend(pool: &Pool, cache: &Cache) -> Response {
    cached_response(pool, &cache.trend, trend_query, &[], |rows| {
        let attendance: Vec<_> = rows.iter().filter_map(DayAttendance::from_row).collect();
        json!({"attendance": attendance})
    })
    .await
}

pub(crate) async fn journey(pool: &Pool, cache: &Cache) -> Response {
    cached_response(
        pool,
        &cache.journey,
        journey_query,
        &[&JOURNEY_DAYS],
        |rows| {
            rows.first()
                .map_or_else(|| json!({"dates":[],"patterns":{}}), |row| row.get(0))
        },
    )
    .await
}

pub(crate) async fn milestones(pool: &Pool, cache: &Cache, periods: bool) -> Response {
    let (entry, query): (_, fn() -> String) = if periods {
        (&cache.milestone_periods, milestone_periods_query)
    } else {
        (&cache.milestones, milestones_query)
    };
    cached_response(pool, entry, query, &[], |rows| {
        if let Some(row) = rows.first() {
            return row.get(0);
        }
        let empty = json!({"dates":[],"students":[]});
        if periods {
            json!({"all":empty,"periods":[]})
        } else {
            empty
        }
    })
    .await
}

async fn cached_response(
    pool: &Pool,
    cache: &Mutex<Option<CacheEntry>>,
    query: fn() -> String,
    params: &[&(dyn ToSql + Sync)],
    project: impl Fn(&[Row]) -> Value,
) -> Response {
    // Cache the expensive report only. Check publication on every request, in
    // the same snapshot as the report, including on a warm cache or a rename.
    let result = tokio::time::timeout(Duration::from_secs(5), async {
        let mut client = pool.get().await.ok()?;
        let tx = client.build_transaction()
            .isolation_level(tokio_postgres::IsolationLevel::RepeatableRead)
            .read_only(true).start().await.ok()?;
        tx.batch_execute("SET LOCAL statement_timeout = '4s'").await.ok()?;
        let visible = format!("SELECT id::text, edit_xid FROM courses WHERE id IN ({DAWN_COURSE}) AND visible_to_parents");
        let Some(row) = tx.query_opt(&visible, &[]).await.ok()? else {
            return Some(project(&[]));
        };
        let course = (row.get(0), row.get(1));
        let mut cache = cache.lock().await;
        if let Some(entry) = cache.as_ref()
            && entry.course == course && entry.valid_until > Instant::now()
        {
            return entry.body.clone();
        }
        let result = tx.query(&query(), params).await.ok().map(|rows| project(&rows));
        let ttl = if result.is_some() { 30 } else { 3 };
        *cache = Some(CacheEntry {
            course,
            valid_until: Instant::now() + Duration::from_secs(ttl),
            body: result.clone(),
        });
        result
    }).await;
    match result {
        Ok(Some(body)) => ([(header::CACHE_CONTROL, "no-store")], Json(body)).into_response(),
        _ => (StatusCode::SERVICE_UNAVAILABLE, "Service unavailable").into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn dawn_fixture() -> tokio_postgres::Client {
        let url = std::env::var("TEST_PUBLIC_ATTENDANCE_DATABASE_URL")
            .unwrap_or_else(|_| crate::test_support::database_url());
        let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
            .await
            .unwrap();
        tokio::spawn(connection);
        client.batch_execute(r#"
            CREATE TEMP TABLE courses (id int, name text);
            CREATE TEMP TABLE groups (id int, name text);
            CREATE TEMP TABLE students (id uuid, active boolean, name text, teacher_id int, group_id int,
              first_name text, last_name text, father_name text, birth_year integer, deleted_at timestamptz);
            CREATE TEMP TABLE course_enrollments (id int, course_id int, student_id uuid, active boolean);
            CREATE TEMP TABLE events (id text, sequence bigint GENERATED ALWAYS AS IDENTITY,
              enrollment_id int, student_id uuid, payload jsonb, payload_packed boolean,
              received_at timestamptz DEFAULT '2026-01-05 00:00:00+00');
            CREATE FUNCTION pg_temp.synthetic_student_id(n integer) RETURNS uuid LANGUAGE sql
                AS $$ SELECT lpad(n::text,32,'0')::uuid $$;
            INSERT INTO courses VALUES (1, 'رجال الفجر'), (2, 'other');
            INSERT INTO students (id, active, name, teacher_id)
              SELECT pg_temp.synthetic_student_id(n), n <> 17, 'Student ' || n, CASE WHEN n = 1 THEN 7 WHEN n IN (5,6,18) THEN 10 ELSE 8 END FROM generate_series(1,18) n;
            INSERT INTO course_enrollments SELECT n, 1, pg_temp.synthetic_student_id(n), n <> 18 FROM generate_series(1,18) n;
            INSERT INTO course_enrollments VALUES (100, 2, pg_temp.synthetic_student_id(1), true);
        "#).await.unwrap();
        client
    }

    #[tokio::test]
    #[ignore = "requires TEST_PUBLIC_ATTENDANCE_DATABASE_URL or TEST_RAILWAY_DATABASE_URL"]
    async fn dawn_arrivals_match_surviving_marks_across_midnight_and_corrections() {
        let mut client = dawn_fixture().await;
        client.batch_execute(r#"
            SET TIME ZONE 'America/New_York';
            INSERT INTO events (id, student_id, payload) VALUES
              ('forward', pg_temp.synthetic_student_id(2), '{"kind":"reversal","targetId":"tie"}');
            INSERT INTO events (id, enrollment_id, student_id, payload, received_at)
            SELECT n || '-' || d, n, pg_temp.synthetic_student_id(n),
                   jsonb_build_object('kind','attendance','status','present','date','2026-03-0' || d),
                   '2026-03-01 03:00+00'::timestamptz + (d - 1) * interval '1 day'
            FROM unnest(ARRAY[1,2,3,4,5,6,7,17,18]) n CROSS JOIN generate_series(1,7) d;
            INSERT INTO events (id, enrollment_id, student_id, payload, received_at)
            SELECT id, n, pg_temp.synthetic_student_id(n),
                   jsonb_build_object('kind','attendance','status',status,'date','2026-03-08'),
                   received::timestamptz
            FROM (VALUES
              (1, 'previous-day', 'present', '2026-03-07 20:59:59+00'),
              (1, 'reversed', 'early', '2026-03-07 21:00+00'),
              (1, 'first', 'early', '2026-03-07 21:01+00'),
              (1, 'changed', 'absent', '2026-03-08 10:00+00'),
              (1, 'clear', NULL, '2026-03-08 12:00+00'),
              (1, 'remark', 'late', '2026-03-07 22:00+00'),
              (2, 'tie', 'late', '2026-03-07 21:01+00'),
              (3, 'midnight', 'present', '2026-03-07 21:00+00'),
              (4, 'next-day', 'present', '2026-03-08 21:00+00'),
              (5, 'before-absent', 'early', '2026-03-08 03:00+00'),
              (5, 'absent', 'absent', '2026-03-08 02:00+00'),
              (6, 'excused', 'excused', '2026-03-08 02:00+00'),
              (7, 'cleared', NULL, '2026-03-08 02:00+00'),
              (17, 'inactive', 'present', '2026-03-08 02:00+00'),
              (18, 'withdrawn', 'present', '2026-03-08 02:00+00')
            ) AS marks(n,id,status,received);
            INSERT INTO events (id, student_id, payload) VALUES
              ('undo', pg_temp.synthetic_student_id(1), '{"kind":"reversal","targetId":"reversed"}'),
              ('wrong-student', pg_temp.synthetic_student_id(2), '{"kind":"reversal","targetId":"first"}');
        "#).await.unwrap();

        // Use the original per-day join as an independent oracle on this small ledger.
        let reference = effective_attendance_ctes(DAWN_COURSE, "TRUE");
        let expected = format!(
            r#"{reference}
            SELECT l.enrollment_id, l.day, l.status,
                   (min(s.received_at) AT TIME ZONE 'Asia/Damascus')::time AS arrival_time
            FROM latest l LEFT JOIN surviving s ON s.enrollment_id = l.enrollment_id
              AND s.day = l.day AND s.status IN ('present', 'early', 'late')
              AND (s.received_at AT TIME ZONE 'Asia/Damascus')::date::text = s.day
            GROUP BY l.enrollment_id, l.day, l.status"#
        );
        let actual = dawn_attendance_ctes("TRUE", true);
        let rows = client.query_one(&format!(
            "SELECT (SELECT jsonb_agg(r ORDER BY enrollment_id, day) FROM ({expected}) r),
                    (SELECT jsonb_agg(r ORDER BY enrollment_id, day) FROM ({actual} SELECT * FROM latest) r)"
        ), &[]).await.unwrap();
        assert_eq!(rows.get::<_, Value>(0), rows.get::<_, Value>(1));
        let ranking: Vec<(i64, i64, String)> = client
            .query(&public_query(), &[])
            .await
            .unwrap()
            .iter()
            .map(|r| (r.get(0), r.get(1), r.get(2)))
            .collect();
        let expected: Vec<_> = [
            (1, 8, 3),
            (2, 8, 1),
            (2, 8, 2),
            (4, 8, 4),
            (5, 7, 5),
            (5, 7, 6),
            (5, 7, 7),
        ]
        .map(|(rank, days, id)| (rank, days, format!("00000000-0000-0000-0000-{id:012}")))
        .into();
        assert_eq!(ranking, expected);
        let first: Value = client
            .query_one(&milestones_query(), &[])
            .await
            .unwrap()
            .get(0);
        let periods: Value = client
            .query_one(&milestone_periods_query(), &[])
            .await
            .unwrap()
            .get(0);
        assert_eq!(
            first["students"],
            json!([
                {"name":"Student 3","days":8}, {"name":"Student 1","days":8},
                {"name":"Student 2","days":8}, {"name":"Student 17","days":8},
                {"name":"Student 18","days":8}, {"name":"Student 4","days":8}
            ])
        );
        assert_eq!(
            periods["periods"][0]["students"].as_array().unwrap()[..6],
            first["students"].as_array().unwrap()[..]
        );
        assert_eq!(periods["all"], periods["periods"][0]);

        let tx = client.transaction().await.unwrap();
        let export = admin_journey(&tx, AdminJourney::Export(30)).await.unwrap();
        assert_eq!(export["patterns"], json!({"11111111": 4, "11111110": 3}));
        let missed = admin_journey(&tx, AdminJourney::Missed("2026-03-08".into()))
            .await
            .unwrap();
        assert_eq!(
            missed["students"],
            json!([
                {"name":"Student 5","group":null},
                {"name":"Student 6","group":null},
                {"name":"Student 7","group":null}
            ])
        );
    }

    #[tokio::test]
    #[ignore = "requires TEST_PUBLIC_ATTENDANCE_DATABASE_URL or TEST_RAILWAY_DATABASE_URL"]
    async fn dawn_pdf_breaks_present_ties_by_effective_excuses_before_arrival() {
        let client = dawn_fixture().await;
        client.batch_execute(r#"
            INSERT INTO events (id, enrollment_id, student_id, payload, received_at)
            SELECT id, n, pg_temp.synthetic_student_id(n),
                   jsonb_build_object('kind','attendance','status',status,'date','2026-03-0' || day),
                   received::timestamptz
            FROM (VALUES
              ('one', 1, 1, 'present', '2026-03-01 02:00+00'),
              ('two', 2, 1, 'present', '2026-03-01 03:00+00'),
              ('three', 3, 1, 'late', '2026-03-01 04:00+00'),
              ('four', 4, 1, 'early', '2026-03-01 05:00+00'),
              ('four-again', 4, 2, 'present', '2026-03-02 05:00+00'),
              ('one-excuse', 1, 2, 'excused', NULL),
              ('two-corrected', 2, 2, 'present', '2026-03-02 00:00+00'),
              ('two-excuse', 2, 2, 'excused', NULL),
              ('two-repeat', 2, 2, 'excused', NULL),
              ('three-excuse', 3, 2, 'excused', NULL),
              ('three-another', 3, 3, 'excused', NULL),
              ('excuse-only', 5, 1, 'excused', NULL)
            ) AS marks(id,n,day,status,received);
        "#).await.unwrap();
        let report: Vec<(i64, i64, String)> = client
            .query(&report_query(), &[&true, &"7"])
            .await
            .unwrap()
            .iter()
            .map(|r| (r.get(0), r.get(1), r.get(2)))
            .collect();
        assert_eq!(
            report,
            vec![
                (1, 2, "Student 4".into()),
                (2, 1, "Student 3".into()),
                (3, 1, "Student 1".into()),
                (4, 1, "Student 2".into()),
            ]
        );
        let public = client.query(&public_query(), &[]).await.unwrap();
        assert_eq!(
            public[1].get::<_, String>(2),
            "00000000-0000-0000-0000-000000000001"
        );
    }

    #[tokio::test]
    #[ignore = "requires TEST_PUBLIC_ATTENDANCE_DATABASE_URL or TEST_RAILWAY_DATABASE_URL"]
    async fn projects_only_effective_active_course_counts() {
        let client = dawn_fixture().await;
        client.batch_execute(r#"
            INSERT INTO events (id, enrollment_id, student_id, payload, payload_packed)
              SELECT 'base' || n, n, pg_temp.synthetic_student_id(n), '{"kind":"attendance","date":"2026-01-01","status":"present"}', true
              FROM generate_series(1,18) n;
            INSERT INTO events (id, enrollment_id, student_id, payload, payload_packed)
              SELECT id, enrollment_id, pg_temp.synthetic_student_id(student_id), payload::jsonb, packed FROM (VALUES
              ('other',100,1,'{"kind":"attendance","date":"2026-01-02","status":"present"}',true),
              ('inactive-student',17,17,'{"kind":"attendance","date":"2026-01-02","status":"present"}',true),
              ('inactive-enrollment',18,18,'{"kind":"attendance","date":"2026-01-02","status":"present"}',true),
              ('early',1,1,'{"kind":"attendance","date":"2026-01-02","status":"early"}',true),
              ('late',1,1,'{"kind":"attendance","date":"2026-01-03","status":"late"}',true),
              ('clear',1,1,'{"kind":"attendance","date":"2026-01-03","status":null}',true),
              ('undo',null,1,'{"kind":"reversal","targetId":"clear"}',false),
              ('absent',2,2,'{"kind":"attendance","date":"2026-01-01","status":"absent"}',true),
              ('excused',3,3,'{"kind":"attendance","date":"2026-01-01","status":"excused"}',true),
              ('cleared',4,4,'{"kind":"attendance","date":"2026-01-01","status":null}',true)
              ) AS synthetic(id, enrollment_id, student_id, payload, packed);
            UPDATE events SET payload = jsonb_set(payload, '{date}', '"2026-01-03"')
              WHERE id IN ('base5','base6','base7','base9','base10','base11','base12','base13','base14','base15','base16');
            UPDATE events SET received_at = '2026-01-02 22:30:00+00' WHERE id = 'base5';
            UPDATE events SET received_at = '2026-01-02 23:30:00+00' WHERE id IN ('base6', 'base7');
            UPDATE events SET received_at = '2025-12-31 21:01:00+00' WHERE id = 'base8';
        "#).await.unwrap();
        let scores: Vec<(i64, i64)> = client
            .query(&public_query(), &[])
            .await
            .unwrap()
            .iter()
            .map(|r| (r.get(0), r.get(1)))
            .collect();
        assert_eq!(
            scores,
            vec![
                (1, 3),
                (2, 1),
                (3, 1),
                (4, 1),
                (4, 1),
                (6, 1),
                (6, 1),
                (6, 1),
                (6, 1),
                (6, 1)
            ]
        );
        let ids: Vec<String> = client
            .query(&public_query(), &[])
            .await
            .unwrap()
            .iter()
            .map(|row| row.get(2))
            .collect();
        let admin_names = client
            .query(NAMES_QUERY, &[&ids, &true, &"7"])
            .await
            .unwrap();
        let teacher_names = client
            .query(NAMES_QUERY, &[&ids, &false, &"7"])
            .await
            .unwrap();
        assert_eq!(admin_names.len(), 10);
        assert_eq!(teacher_names.len(), 1);
        assert_eq!(teacher_names[0].get::<_, String>(1), "Student 1");
        assert!(
            client
                .query(NAMES_QUERY, &[&ids, &false, &"9"])
                .await
                .unwrap()
                .is_empty()
        );
        let public = serde_json::to_value(Score {
            rank: 1,
            present_days: 3,
        })
        .unwrap();
        assert_eq!(public, json!({"rank": 1, "presentDays": 3}));
        let private = client
            .query(&report_query(), &[&false, &"10"])
            .await
            .unwrap();
        let private_scores: Vec<(i64, i64, String)> = private
            .iter()
            .map(|r| (r.get(0), r.get(1), r.get(2)))
            .collect();
        assert_eq!(
            private_scores,
            vec![
                (1, 2, "Student 18".into()),
                (2, 1, "Student 5".into()),
                (3, 1, "Student 6".into())
            ]
        );
        let admin = client.query(&report_query(), &[&true, &"7"]).await.unwrap();
        assert!(admin.iter().any(|r| r.get::<_, String>(2) == "Student 17"));
        assert!(admin.iter().any(|r| r.get::<_, String>(2) == "Student 18"));
        assert!(!admin.iter().any(|r| r.get::<_, String>(2) == "Student 4"));
        client.batch_execute(r#"
            INSERT INTO events (id, enrollment_id, student_id, payload, payload_packed, received_at) VALUES
              ('replacement',5,pg_temp.synthetic_student_id(5),'{"kind":"attendance","date":"2026-01-03","status":"late"}',true,'2026-01-02 23:45:00+00'),
              ('reverse-earliest',null,pg_temp.synthetic_student_id(5),'{"kind":"reversal","targetId":"base5"}',false,'2026-01-05 00:00:00+00');
        "#).await.unwrap();
        let scores: Vec<(i64, i64)> = client
            .query(&public_query(), &[])
            .await
            .unwrap()
            .iter()
            .map(|r| (r.get(0), r.get(1)))
            .collect();
        assert_eq!(&scores[..5], &[(1, 3), (2, 1), (3, 1), (3, 1), (5, 1)]);
        client.batch_execute(r#"
            INSERT INTO events (id, enrollment_id, student_id, payload, payload_packed, received_at) VALUES
              ('5-first',5,pg_temp.synthetic_student_id(5),'{"kind":"attendance","date":"2026-01-01","status":"present"}',true,'2025-12-31 21:05:00+00'),
              ('5-repeat',5,pg_temp.synthetic_student_id(5),'{"kind":"attendance","date":"2026-01-01","status":"present"}',true,'2026-01-01 05:00:00+00'),
              ('5-second',5,pg_temp.synthetic_student_id(5),'{"kind":"attendance","date":"2026-01-02","status":"early"}',true,'2026-01-01 21:15:00+00'),
              ('6-first',6,pg_temp.synthetic_student_id(6),'{"kind":"attendance","date":"2026-01-01","status":"present"}',true,'2025-12-31 21:35:00+00'),
              ('6-second',6,pg_temp.synthetic_student_id(6),'{"kind":"attendance","date":"2026-01-02","status":"late"}',true,'2026-01-01 21:50:00+00');
        "#).await.unwrap();
        for (rows, expected) in [
            (
                client.query(&public_query(), &[]).await.unwrap(),
                [
                    "00000000-0000-0000-0000-000000000005",
                    "00000000-0000-0000-0000-000000000006",
                    "00000000-0000-0000-0000-000000000001",
                ],
            ),
            (
                client
                    .query(&report_query(), &[&false, &"10"])
                    .await
                    .unwrap(),
                ["Student 5", "Student 6", "Student 18"],
            ),
        ] {
            let first_three: Vec<String> = rows.iter().take(3).map(|r| r.get(2)).collect();
            assert_eq!(first_three, expected);
        }
        client.batch_execute(r#"
            INSERT INTO events (id, enrollment_id, student_id, payload, payload_packed)
              SELECT id, enrollment_id, pg_temp.synthetic_student_id(student_id), payload::jsonb, packed FROM (VALUES
              ('repeat',1,1,'{"kind":"attendance","date":"2026-01-02","status":"early"}',true),
              ('other-only',100,1,'{"kind":"attendance","date":"2026-01-04","status":"present"}',true),
              ('inactive-student-only',17,17,'{"kind":"attendance","date":"2026-01-05","status":"present"}',true),
              ('inactive-enrollment-only',18,18,'{"kind":"attendance","date":"2026-01-06","status":"present"}',true),
              ('before-clear',1,1,'{"kind":"attendance","date":"2026-01-07","status":"present"}',true),
              ('clear-only',1,1,'{"kind":"attendance","date":"2026-01-07","status":null}',true),
              ('before-reversal',1,1,'{"kind":"attendance","date":"2026-01-08","status":"present"}',true),
              ('reverse-only',null,1,'{"kind":"reversal","targetId":"before-reversal"}',false),
              ('invalid-date',1,1,'{"kind":"attendance","date":"2026-02-30","status":"present"}',false)
              ) AS synthetic(id, enrollment_id, student_id, payload, packed);
        "#).await.unwrap();
        let trend: Vec<_> = client
            .query(&trend_query(), &[])
            .await
            .unwrap()
            .iter()
            .filter_map(DayAttendance::from_row)
            .collect();
        assert_eq!(
            json!(trend),
            json!([
                {"date": "2026-01-01", "present": 4},
                {"date": "2026-01-02", "present": 3},
                {"date": "2026-01-03", "present": 12}
            ])
        );
        client.batch_execute(r#"
            INSERT INTO events (id, enrollment_id, student_id, payload, payload_packed) VALUES
              ('before-window',2,pg_temp.synthetic_student_id(2),'{"kind":"attendance","date":"2025-12-31","status":"present"}',true);
        "#).await.unwrap();
        let journey = async |days: i64| {
            client
                .query_one(&journey_query(), &[&days])
                .await
                .unwrap()
                .get::<_, Value>(0)
        };
        assert_eq!(
            journey(JOURNEY_DAYS).await,
            json!({
                "dates": ["2025-12-31", "2026-01-01", "2026-01-02", "2026-01-03"],
                "patterns": {"0001": 9, "0100": 1, "0111": 3, "1000": 1}
            })
        );
        assert_eq!(
            journey(3).await,
            json!({
                "dates": ["2026-01-01", "2026-01-02", "2026-01-03"],
                "patterns": {"001": 9, "100": 1, "111": 3}
            })
        );
        client.batch_execute(r#"
            TRUNCATE events;
            UPDATE students SET active = false WHERE id = pg_temp.synthetic_student_id(1);
            UPDATE course_enrollments SET active = false WHERE id = 1;
            UPDATE students SET deleted_at = now() WHERE id = pg_temp.synthetic_student_id(4);
            INSERT INTO events (id, enrollment_id, student_id, payload, payload_packed, received_at)
              SELECT 'milestone-' || n || '-' || d, n, pg_temp.synthetic_student_id(n),
                jsonb_build_object('kind', 'attendance', 'date', to_char('2026-03-01'::date + d - 1, 'YYYY-MM-DD'),
                  'status', CASE WHEN d = 2 THEN 'early' WHEN d = 3 THEN 'late' ELSE 'present' END), true,
                ((DATE '2026-03-01' + d - 1 + CASE
                  WHEN n = 5 AND d = 11 THEN TIME '18:00'
                  WHEN n = 5 THEN TIME '05:30'
                  ELSE TIME '06:00' END) AT TIME ZONE 'Asia/Damascus')
                  + CASE WHEN n = 6 THEN INTERVAL '1 day' ELSE INTERVAL '0' END
              FROM generate_series(1,6) n CROSS JOIN generate_series(1,11) d
              WHERE d <= CASE n WHEN 1 THEN 11 WHEN 2 THEN 9 WHEN 3 THEN 8 WHEN 5 THEN 11 ELSE 10 END;
            INSERT INTO events (id, enrollment_id, student_id, payload, payload_packed)
              VALUES ('reversed', 2, pg_temp.synthetic_student_id(2),
                '{"kind":"attendance","date":"2026-03-10","status":"present"}', true),
                ('undo-reversed', null, pg_temp.synthetic_student_id(2),
                '{"kind":"reversal","targetId":"reversed"}', false);
        "#).await.unwrap();
        let milestones: Value = client
            .query_one(&milestones_query(), &[])
            .await
            .unwrap()
            .get(0);
        assert_eq!(milestones["dates"].as_array().unwrap().len(), 10);
        assert_eq!(milestones["dates"][0], "2026-03-01");
        assert_eq!(milestones["dates"][9], "2026-03-10");
        assert_eq!(
            milestones["students"],
            json!([
                {"name": "Student 5", "days": 10},
                {"name": "Student 1", "days": 10},
                {"name": "Student 6", "days": 10},
                {"name": "Student 2", "days": 9},
                {"name": "Student 3", "days": 8}
            ])
        );
        client.batch_execute(r#"
            INSERT INTO events (id, enrollment_id, student_id, payload, payload_packed, received_at)
              SELECT 'later-milestone-' || n || '-' || d, n, pg_temp.synthetic_student_id(n),
                jsonb_build_object('kind', 'attendance', 'date', day::text, 'status', 'present'), true,
                (day + CASE n WHEN 1 THEN TIME '05:20' WHEN 2 THEN TIME '04:30' ELSE TIME '05:30' END)
                  AT TIME ZONE 'Asia/Damascus'
              FROM generate_series(1,6) n CROSS JOIN generate_series(12,22) d
              CROSS JOIN LATERAL (SELECT DATE '2026-03-01' + d AS day) dates
              WHERE d <= CASE n WHEN 1 THEN 20 WHEN 2 THEN 22 WHEN 4 THEN 22 WHEN 5 THEN 21 ELSE 11 END;
            INSERT INTO events (id, enrollment_id, student_id, payload, payload_packed) VALUES
              ('invalid-milestone-date', 1, pg_temp.synthetic_student_id(1),
                '{"kind":"attendance","date":"2026-02-30","status":"present"}', false),
              ('absent-milestone-date', 1, pg_temp.synthetic_student_id(1),
                '{"kind":"attendance","date":"2026-03-12","status":"absent"}', true);
        "#).await.unwrap();
        let periods = async || {
            client
                .query_one(&milestone_periods_query(), &[])
                .await
                .unwrap()
                .get::<_, Value>(0)
        };
        let second_dates = [
            "2026-03-11",
            "2026-03-13",
            "2026-03-14",
            "2026-03-15",
            "2026-03-16",
            "2026-03-17",
            "2026-03-18",
            "2026-03-19",
            "2026-03-20",
            "2026-03-21",
        ];
        let last_dates = ["2026-03-22", "2026-03-23"];
        let mut all_dates = milestones["dates"].as_array().unwrap().clone();
        all_dates.extend(second_dates.into_iter().chain(last_dates).map(Value::from));
        assert_eq!(
            periods().await,
            json!({
                "all": {
                    "dates": all_dates,
                    "students": [
                        {"name": "Student 5", "days": 21},
                        {"name": "Student 2", "days": 20},
                        {"name": "Student 1", "days": 20}
                    ]
                },
                "periods": [
                    milestones,
                    {
                        "dates": second_dates,
                        "students": [
                            {"name": "Student 1", "days": 10},
                            {"name": "Student 5", "days": 10},
                            {"name": "Student 2", "days": 9}
                        ]
                    },
                    {"dates": last_dates, "students": [
                        {"name": "Student 2", "days": 2},
                        {"name": "Student 5", "days": 1}
                    ]}
                ]
            })
        );
        let empty_journey = json!({"dates": [], "patterns": {}});
        let empty_periods = json!({"all": {"dates": [], "students": []}, "periods": []});
        client
            .batch_execute("INSERT INTO courses VALUES (3, 'رجال الفجر')")
            .await
            .unwrap();
        assert!(client.query(&public_query(), &[]).await.unwrap().is_empty());
        assert!(client.query(&trend_query(), &[]).await.unwrap().is_empty());
        assert_eq!(journey(JOURNEY_DAYS).await, empty_journey);
        assert_eq!(periods().await, empty_periods);
        client
            .batch_execute("DELETE FROM courses WHERE name = 'رجال الفجر'")
            .await
            .unwrap();
        assert!(client.query(&public_query(), &[]).await.unwrap().is_empty());
        assert!(client.query(&trend_query(), &[]).await.unwrap().is_empty());
        assert_eq!(journey(JOURNEY_DAYS).await, empty_journey);
        assert_eq!(periods().await, empty_periods);
    }
}
