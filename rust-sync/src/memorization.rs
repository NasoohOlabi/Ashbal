use crate::{
    access::Grant,
    ledger::{date, valid_uuid},
    writes::Error,
};
use serde_json::{Value, json};
use tokio_postgres::Transaction;

pub(crate) const RECORD: &str = "/api/memorization/record";
pub(crate) const TELEGRAM_STATUS: &str = "/mcp/teacher-memorization";
pub(crate) const AWQAF: &str = "/mcp/awqaf-assessments";

// Course Points starts at 10 per page. Its editable factors apply only to that view and export.
const DEFAULT_POINTS_PER_PAGE: u32 = 10;

mod coverage;
pub(crate) mod plan;

#[cfg(test)]
mod coverage_tests;
#[cfg(test)]
mod groups_tests;

fn uuid<'a>(v: &'a Value, key: &str) -> Result<&'a str, Error> {
    v.get(key)
        .and_then(Value::as_str)
        .filter(|s| valid_uuid(s))
        .ok_or(Error::Invalid)
}
fn optional_uuid<'a>(v: &'a Value, key: &str) -> Result<Option<&'a str>, Error> {
    match v.get(key) {
        Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if valid_uuid(s) => Ok(Some(s)),
        _ => Err(Error::Invalid),
    }
}
fn strict(v: &Value, keys: &[&str]) -> Result<(), Error> {
    let o = v.as_object().ok_or(Error::Invalid)?;
    if o.len() != keys.len() || o.keys().any(|k| !keys.contains(&k.as_str())) {
        return Err(Error::Invalid);
    }
    Ok(())
}
async fn scope(
    tx: &Transaction<'_>,
    grant: &Grant,
    student: &str,
    writing: bool,
) -> Result<(), Error> {
    let row = tx
        .query_opt(
            "SELECT teacher_id::text, active FROM students WHERE id=$1::text::uuid FOR UPDATE",
            &[&student],
        )
        .await?
        .ok_or(Error::NotFound)?;
    let active = row.get::<_, bool>(1);
    if (!active && (writing || !grant.all_students()))
        || (!grant.all_students() && row.get::<_, Option<String>>(0).as_deref() != Some(grant.id()))
    {
        return Err(Error::Forbidden);
    }
    Ok(())
}
async fn enrollment(tx: &Transaction<'_>, student: &str, id: Option<&str>) -> Result<(), Error> {
    if let Some(id) = id {
        match crate::automatic_enrollment::materialize(tx, student, id).await {
            Err(Error::Forbidden | Error::Conflict) => return Err(Error::Invalid),
            result => result?,
        }
    }
    Ok(())
}
const EFFECTIVE: &str = r#"
    SELECT DISTINCT ON ((payload->>'page')::int)
        id::text, (payload->>'page')::int AS page, payload->>'memorizedOn' AS day,
        enrollment_id::text AS enrollment, COALESCE((payload->>'removed')::boolean,false) AS removed,
        NULLIF(payload->'parts','null'::jsonb), COALESCE((payload->>'partial')::boolean,false), payload->>'operationId'
    FROM events
    WHERE student_id=$1::text::uuid AND payload->>'kind' IN ('memorization','memorization_correction')
    ORDER BY (payload->>'page')::int, sequence DESC"#;

// Select the latest correction before checking visibility. Moving a page to an
// internal course must not resurrect its earlier credit in another course.
pub(crate) async fn student_completed_pages(
    tx: &Transaction<'_>,
    student: &str,
) -> Result<Vec<i32>, Error> {
    Ok(tx
        .query(
            "WITH effective AS (
                SELECT DISTINCT ON ((payload->>'page')::int)
                  (payload->>'page')::int AS page, payload, sequence, enrollment_id
                FROM events WHERE student_id=$1::text::uuid
                  AND payload->>'kind' IN ('memorization','memorization_correction')
                ORDER BY (payload->>'page')::int, sequence DESC
              )
              SELECT page FROM effective
              WHERE page BETWEEN 1 AND 604
                AND payload->>'removed' IS DISTINCT FROM 'true'
                AND payload->>'partial' IS DISTINCT FROM 'true'
                AND (enrollment_id IS NULL OR EXISTS (
                  SELECT FROM course_enrollments e JOIN courses c ON c.id=e.course_id
                  WHERE e.id=effective.enrollment_id AND c.visible_to_parents))
              ORDER BY payload->>'memorizedOn' DESC NULLS LAST, sequence DESC",
            &[&student],
        )
        .await?
        .iter()
        .map(|row| row.get(0))
        .collect())
}

pub(crate) async fn achievements(tx: &Transaction<'_>, student: &str) -> Result<Value, Error> {
    let mut pages = student_completed_pages(tx, student).await?;
    pages.sort_unstable();
    let assessments: Vec<Value> = tx
        .query(
            "SELECT jsonb_build_object('date', payload->>'date', 'sabr', payload->>'sabr',
                                   'mark', COALESCE(payload->>'mark', ''))
         FROM events WHERE student_id=$1::text::uuid AND payload->>'kind'='cst'
           AND (enrollment_id IS NULL OR EXISTS (
             SELECT FROM course_enrollments e JOIN courses c ON c.id=e.course_id
             WHERE e.id=events.enrollment_id AND c.visible_to_parents))
         ORDER BY payload->>'date' DESC, sequence DESC",
            &[&student],
        )
        .await?
        .iter()
        .map(|row| row.get(0))
        .collect();
    Ok(json!({"pages": pages, "assessments": assessments}))
}

pub(crate) async fn telegram_status(
    tx: &Transaction<'_>,
    grant: &Grant,
    v: &Value,
) -> Result<Value, Error> {
    strict(v, &["courseId", "date"])?;
    let course = uuid(v, "courseId")?;
    let day = v["date"]
        .as_str()
        .filter(|day| date(day))
        .ok_or(Error::Invalid)?;
    let rows = tx
        .query(
            "WITH members AS (
            SELECT s.id AS student_id, e.id AS enrollment_id
            FROM students s
            JOIN course_enrollments e ON e.student_id=s.id AND e.active
            JOIN courses c ON c.id=e.course_id AND c.open
            WHERE c.id=$1::text::uuid AND s.teacher_id=$2::text::uuid
              AND s.active AND s.deleted_at IS NULL
         ), effective AS (
            SELECT DISTINCT ON (e.student_id, (e.payload->>'page')::int)
                e.enrollment_id, m.enrollment_id AS member_enrollment, e.payload
            FROM events e JOIN members m ON m.student_id=e.student_id
            WHERE e.payload->>'kind' IN ('memorization','memorization_correction')
            ORDER BY e.student_id, (e.payload->>'page')::int, e.sequence DESC
         )
         SELECT DISTINCT enrollment_id::text FROM effective
         WHERE enrollment_id=member_enrollment AND payload->>'memorizedOn'=$3
           AND payload->>'removed' IS DISTINCT FROM 'true' AND payload->>'partial' IS DISTINCT FROM 'true'",
            &[&course, &grant.id(), &day],
        )
        .await?;
    let recorded: Vec<String> = rows.iter().map(|row| row.get(0)).collect();
    Ok(json!({
        "recordedEnrollmentIds": recorded,
        "pointsPerPage": DEFAULT_POINTS_PER_PAGE,
    }))
}

pub(crate) async fn record_telegram(
    tx: &Transaction<'_>,
    actor: &str,
    grant: &Grant,
    v: &Value,
) -> Result<(), Error> {
    strict(
        v,
        &[
            "id",
            "studentId",
            "fromPage",
            "toPage",
            "memorizedOn",
            "enrollmentId",
        ],
    )?;
    uuid(v, "enrollmentId")?;
    write(tx, RECORD, actor, grant, v).await?;
    Ok(())
}

pub(crate) async fn groups(
    tx: &Transaction<'_>,
    grant: &Grant,
    course: Option<&str>,
) -> Result<Value, Error> {
    let teacher = (!grant.all_students()).then_some(grant.id());
    let members = if course.is_some() {
        "LEFT JOIN course_enrollments e ON e.course_id = g.course_id AND e.group_id = g.id AND e.active
         LEFT JOIN students s ON s.id = e.student_id AND s.deleted_at IS NULL"
    } else {
        "LEFT JOIN students s ON s.group_id = g.id"
    };
    let rows = tx
        .query(
            &format!("SELECT g.id::text, g.name, g.teacher_id::text, t.name,
                COALESCE(array_agg(s.id::text ORDER BY s.name, s.id)
                    FILTER (WHERE s.id IS NOT NULL), ARRAY[]::text[]), g.course_id::text, c.name, g.xmin::text
         FROM groups g JOIN courses c ON c.id=g.course_id LEFT JOIN teachers t ON t.id = g.teacher_id
         {members}
           AND ($2::text IS NULL OR (s.active AND s.teacher_id = $2::text::uuid))
         WHERE ($1::text IS NULL OR g.course_id = $1::text::uuid)
         GROUP BY g.id, t.name, c.name, g.xmin::text
         HAVING $2::text IS NULL OR count(s.id) > 0
         ORDER BY c.name, g.name, g.id"),
            &[&course, &teacher],
        )
        .await?;
    let groups: Vec<_> = rows
        .iter()
        .map(|row| {
            json!({
                "id": row.get::<_, String>(0),
                "name": row.get::<_, String>(1),
                "teacherId": row.get::<_, Option<String>>(2),
                "teacherName": row.get::<_, Option<String>>(3),
                "studentIds": row.get::<_, Vec<String>>(4),
                "courseId": row.get::<_, String>(5),
                "courseName": row.get::<_, String>(6),
                "revision": row.get::<_,String>(7),
            })
        })
        .collect();
    let courses: Vec<_> = if grant.all_students() {
        tx.query(
            "SELECT id::text,name FROM courses WHERE ($1::text IS NULL OR id = $1::text::uuid) ORDER BY name,id",
            &[&course],
        )
        .await?
        .iter()
        .map(|row| json!({"id":row.get::<_,String>(0),"name":row.get::<_,String>(1)}))
        .collect()
    } else {
        groups
            .first()
            .map(|group| json!({"id":group["courseId"],"name":group["courseName"]}))
            .into_iter()
            .collect()
    };
    Ok(json!({ "groups": groups, "courses": courses }))
}
pub(crate) async fn group_write(
    tx: &Transaction<'_>,
    path: &str,
    v: &Value,
) -> Result<Value, Error> {
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended('ashbal:teacher-group',0))",
        &[],
    )
    .await?;
    if path == "/api/groups/enrollments" {
        strict(v, &["courseId", "studentIds", "groupId"])?;
        let course = uuid(v, "courseId")?;
        let group = optional_uuid(v, "groupId")?;
        let mut students = v["studentIds"]
            .as_array()
            .filter(|ids| !ids.is_empty())
            .ok_or(Error::Invalid)?
            .iter()
            .map(|id| {
                id.as_str()
                    .filter(|id| valid_uuid(id))
                    .map(str::to_ascii_lowercase)
                    .ok_or(Error::Invalid)
            })
            .collect::<Result<Vec<_>, _>>()?;
        students.sort_unstable();
        students.dedup();
        assign_enrollment_group(tx, course, &students, group).await?;
    } else if path.ends_with("/save") {
        strict(v, &["id", "name", "teacherId", "courseId"])?;
        let id = uuid(v, "id")?;
        let teacher = optional_uuid(v, "teacherId")?;
        let course = uuid(v, "courseId")?;
        let name = v["name"]
            .as_str()
            .map(str::trim)
            .filter(|n| !n.is_empty() && n.chars().count() <= 100)
            .ok_or(Error::Invalid)?;
        if let Some(teacher) = teacher {
            let eligible = tx.query_opt(
                "SELECT t.id FROM teachers t
                 WHERE t.id=$1::text::uuid AND t.archived_at IS NULL
                   AND t.id <> 'f496b5a5-6fd8-4c21-8c1b-7301e27b6f79'::uuid
                   AND NOT EXISTS (SELECT 1 FROM app_accounts a WHERE a.teacher_id=t.id AND a.role='administrator')
                   AND (((t.auth_user_id LIKE 'ashbal:workbook-seed:%' OR t.auth_user_id LIKE 'ashbal:roster-teacher:%')
                     AND NOT EXISTS (SELECT 1 FROM app_accounts a WHERE a.teacher_id=t.id))
                     OR EXISTS (SELECT 1 FROM groups g WHERE g.id=$2::text::uuid AND g.teacher_id=t.id)
                     OR (t.active AND (t.expires_at IS NULL OR t.expires_at>now())
                         AND EXISTS (SELECT 1 FROM app_accounts a WHERE a.teacher_id=t.id AND a.role='teacher'
                           AND a.active AND (a.expires_at IS NULL OR a.expires_at>now()))))
                 FOR UPDATE OF t",
                &[&teacher, &id],
            ).await?;
            if eligible.is_none() {
                return Err(Error::Invalid);
            }
        }
        if tx
            .query_opt(
                "SELECT id FROM courses WHERE id=$1::text::uuid FOR KEY SHARE",
                &[&course],
            )
            .await?
            .is_none()
        {
            return Err(Error::Invalid);
        }
        if tx.execute(
            "INSERT INTO groups(id,name,teacher_id,course_id) VALUES($1::text::uuid,$2,$3::text::uuid,$4::text::uuid)
             ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,teacher_id=EXCLUDED.teacher_id
             WHERE groups.course_id=EXCLUDED.course_id",
            &[&id,&name,&teacher,&course],
        ).await? == 0 {
            return Err(Error::Conflict);
        }
        tx.query_one("SELECT pg_notify('wartaq_workspace_changed', '')", &[])
            .await?;
    } else if path.ends_with("/remove") {
        strict(v, &["id"])?;
        let id = uuid(v, "id")?;
        tx.execute(
            "UPDATE students SET group_id=NULL WHERE group_id=$1::text::uuid",
            &[&id],
        )
        .await?;
        tx.execute("DELETE FROM groups WHERE id=$1::text::uuid", &[&id])
            .await?;
    } else if v.get("courseId").is_some() {
        strict(v, &["studentId", "groupId", "courseId"])?;
        let course = uuid(v, "courseId")?;
        let student = uuid(v, "studentId")?.to_ascii_lowercase();
        let group = optional_uuid(v, "groupId")?;
        assign_enrollment_group(tx, course, &[student], group).await?;
    } else {
        strict(v, &["studentId", "groupId"])?;
        let student = uuid(v, "studentId")?;
        let group = optional_uuid(v, "groupId")?;
        if let Some(g) = group
            && tx
                .query_opt(
                    "SELECT id FROM groups WHERE id=$1::text::uuid FOR SHARE",
                    &[&g],
                )
                .await?
                .is_none()
        {
            return Err(Error::Invalid);
        }
        if tx
            .execute(
                "UPDATE students SET group_id=$2::text::uuid WHERE id=$1::text::uuid",
                &[&student, &group],
            )
            .await?
            == 0
        {
            return Err(Error::NotFound);
        }
    }
    Ok(json!({"ok":true}))
}

async fn assign_enrollment_group(
    tx: &Transaction<'_>,
    course: &str,
    students: &[String],
    group: Option<&str>,
) -> Result<(), Error> {
    if let Some(group) = group
        && tx
            .query_opt(
                "SELECT id FROM groups WHERE id=$1::text::uuid AND course_id=$2::text::uuid FOR KEY SHARE",
                &[&group, &course],
            )
            .await?
            .is_none()
    {
        return Err(Error::Invalid);
    }
    let matched: i64 = tx
        .query_one(
            "WITH members AS (
                SELECT e.id FROM course_enrollments e JOIN students s ON s.id=e.student_id
                WHERE e.course_id=$1::text::uuid AND e.student_id=ANY(SELECT unnest($2::text[])::uuid)
                  AND e.active AND s.deleted_at IS NULL
                ORDER BY e.id FOR NO KEY UPDATE OF e
             ), saved AS (
                UPDATE course_enrollments e SET group_id=$3::text::uuid FROM members m
                WHERE e.id=m.id AND e.group_id IS DISTINCT FROM $3::text::uuid
             ) SELECT count(*) FROM members",
            &[&course, &students, &group],
        )
        .await?
        .get(0);
    if matched != students.len() as i64 {
        return Err(Error::Conflict);
    }
    Ok(())
}
pub(crate) async fn read(tx: &Transaction<'_>, grant: &Grant, query: &str) -> Result<Value, Error> {
    let params: Vec<_> = url::form_urlencoded::parse(query.as_bytes()).collect();
    if params.len() != 1 || !valid_uuid(&params[0].1) {
        return Err(Error::Invalid);
    }
    let id = params[0].1.as_ref();
    match params[0].0.as_ref() {
        "studentId" => {
            scope(tx, grant, id, false).await?;
            let suggestion = plan::read(tx, id, grant).await?;
            let rows = tx.query(EFFECTIVE, &[&id]).await?;
            let (partials, pages): (Vec<_>, Vec<_>) = rows
                .iter()
                .filter(|r| !r.get::<_, bool>(4))
                .map(|r| {
                    let mut record = coverage::snapshot(r);
                    record["id"] = json!(r.get::<_, String>(0));
                    record
                })
                .partition(|r| r["partial"] == true);
            let rows=tx.query("SELECT e.id::text,c.id::text,c.name,e.active,c.open FROM course_enrollments e JOIN courses c ON c.id=e.course_id WHERE e.student_id=$1::text::uuid UNION ALL SELECT ashbal_provisional_enrollment(c.id,s.id)::text,c.id::text,c.name,true,c.open FROM courses c JOIN students s ON s.id=$1::text::uuid WHERE s.active AND c.open AND NOT c.requires_enrollment AND NOT EXISTS (SELECT 1 FROM course_enrollments e WHERE e.student_id=s.id AND e.course_id=c.id) ORDER BY 3,2", &[&id]).await?;
            Ok(
                json!({"suggestedPage":suggestion.page,"directionPrompt":suggestion.pending,"pages":pages,"partials":partials,"enrollments":rows.iter().map(|r| json!({"id":r.get::<_,String>(0),"courseId":r.get::<_,String>(1),"name":r.get::<_,String>(2),"active":r.get::<_,bool>(3),"open":r.get::<_,bool>(4)})).collect::<Vec<_>>()}),
            )
        }
        "courseId" if grant.is_admin() => {
            // A later correction can move credit out of this course. Pick the latest
            // event per page across all enrollments before checking its credit.
            let rows=tx.query(
                "WITH members AS (
                    SELECT e.student_id, e.id FROM course_enrollments e WHERE e.course_id=$1::text::uuid
                    UNION ALL
                    SELECT s.id, ashbal_provisional_enrollment(c.id,s.id)
                    FROM students s JOIN courses c ON c.id=$1::text::uuid
                    WHERE s.active AND c.open AND NOT c.requires_enrollment
                      AND NOT EXISTS (SELECT 1 FROM course_enrollments e WHERE e.student_id=s.id AND e.course_id=c.id)
                 )
                 SELECT s.id::text, s.name,
                        ARRAY(
                            SELECT page FROM (
                                SELECT DISTINCT ON ((payload->>'page')::int)
                                       (payload->>'page')::int AS page, enrollment_id, payload
                                FROM events
                                WHERE student_id=m.student_id
                                  AND payload->>'kind' IN ('memorization','memorization_correction')
                                ORDER BY (payload->>'page')::int, sequence DESC
                            ) latest
                            WHERE enrollment_id=m.id
                              AND NOT COALESCE((payload->>'removed')::boolean,false)
                              AND NOT COALESCE((payload->>'partial')::boolean,false)
                            ORDER BY page
                        ),
                        public.ashbal_student_name_qualifier(s.id, s.name, s.first_name, s.last_name, s.father_name, s.birth_year), s.first_name, s.last_name
                 FROM members m JOIN students s ON s.id=m.student_id ORDER BY s.name,s.id",
                &[&id],
            ).await?;
            let mut students = Vec::with_capacity(rows.len());
            for row in rows {
                let mut student = json!({
                    "id":row.get::<_,String>(0),
                    "name":row.get::<_,String>(1),
                    "pages":row.get::<_,Vec<i32>>(2),
                    "firstName":row.get::<_,Option<String>>(4),
                    "lastName":row.get::<_,Option<String>>(5),
                });
                if let Some(qualifier) = row.get::<_, Option<String>>(3) {
                    student["nameQualifier"] = json!(qualifier);
                }
                students.push(student);
            }
            Ok(json!({"students":students}))
        }
        _ => Err(Error::Forbidden),
    }
}
pub(crate) async fn write(
    tx: &Transaction<'_>,
    path: &str,
    actor: &str,
    grant: &Grant,
    v: &Value,
) -> Result<Value, Error> {
    let id = uuid(v, "id")?;
    let student = uuid(v, "studentId")?;
    scope(tx, grant, student, true).await?;
    // A receipt/event ID belongs to exactly one operation, including on retry.
    if let Some(row) = tx
        .query_opt(
            "SELECT actor,student_id::text,payload FROM events WHERE id=$1::text::uuid",
            &[&id],
        )
        .await?
    {
        let payload: Value = row.get(2);
        if row.get::<_, String>(0) == actor
            && row.get::<_, String>(1) == student
            && payload.get("request") == Some(v)
        {
            return Ok(json!({"ok":true}));
        }
        return Err(Error::Conflict);
    }
    if path == "/api/memorization/direction" {
        strict(v, &["id", "studentId", "anchor", "direction"])?;
        let anchor = uuid(v, "anchor")?;
        if !matches!(v["direction"].as_str(), Some("ascending" | "descending")) {
            return Err(Error::Invalid);
        }
        let current = plan::read(tx, student, grant).await?;
        if current.pending.as_ref().and_then(|p| p["anchor"].as_str()) != Some(anchor) {
            return Err(Error::Conflict);
        }
        let payload = json!({"kind":"memorization_direction","anchor":anchor,"direction":v["direction"],"request":v});
        tx.execute("INSERT INTO events(id,teacher_id,student_id,actor,client_time,payload) VALUES($1::text::uuid,$2::text::uuid,$3::text::uuid,$4,now(),$5)", &[&id,&grant.id(),&student,&actor,&payload]).await?;
        return Ok(json!({"ok":true}));
    }
    if path.ends_with("/record") {
        let has_teacher = v.get("teacherId").is_some();
        let mut keys = vec![
            "id",
            "studentId",
            "fromPage",
            "toPage",
            "memorizedOn",
            "enrollmentId",
        ];
        if v.get("surah").is_some() {
            keys.push("surah");
        }
        if has_teacher {
            keys.push("teacherId");
        }
        if v.get("verses").is_some() && v.get("surah").is_none() {
            keys.push("verses");
        }
        strict(v, &keys)?;
        let teacher = if has_teacher {
            let teacher = uuid(v, "teacherId")?;
            approved_teacher(tx, teacher).await?;
            Some(teacher)
        } else {
            None
        };
        let from = v["fromPage"]
            .as_i64()
            .filter(|n| (1..=604).contains(n))
            .ok_or(Error::Invalid)?;
        let to = v["toPage"]
            .as_i64()
            .filter(|n| (*n >= from) && (*n <= 604))
            .ok_or(Error::Invalid)?;
        let day = v["memorizedOn"]
            .as_str()
            .filter(|d| date(d))
            .ok_or(Error::Invalid)?;
        let en = optional_uuid(v, "enrollmentId")?;
        if en.is_none() && !grant.is_admin() {
            return Err(Error::Forbidden);
        }
        enrollment(tx, student, en).await?;
        if let Some(verses) = v.get("verses") {
            strict(verses, &["surah", "from", "to"])?;
            let counts: Vec<u64> =
                serde_json::from_str(include_str!("../../shared/verseCounts.json"))
                    .expect("verse counts");
            let surah = verses["surah"]
                .as_u64()
                .filter(|n| (1..=114).contains(n))
                .ok_or(Error::Invalid)?;
            let start = verses["from"].as_u64().ok_or(Error::Invalid)?;
            let end = verses["to"].as_u64().ok_or(Error::Invalid)?;
            if start == 0 || start > end || end > counts[surah as usize - 1] {
                return Err(Error::Invalid);
            }
            let receipt = json!({"kind":"memorization_receipt","request":v,"verses":verses,"memorizedOn":day});
            let instructor = teacher.unwrap_or(grant.id());
            tx.execute("INSERT INTO events(id,teacher_id,student_id,enrollment_id,actor,client_time,payload) VALUES($1::text::uuid,$2::text::uuid,$3::text::uuid,$4::text::uuid,$5,now(),$6)", &[&id,&instructor,&student,&en,&actor,&receipt]).await?;
            return Ok(json!({"ok":true}));
        }
        let existing = tx.query(EFFECTIVE, &[&student]).await?;
        let surah = coverage::validate(v, from as i32, to as i32)?;
        let mut changes = Vec::new();
        let mut before = Vec::new();
        let mut records = existing
            .iter()
            .filter(|r| !r.get::<_, bool>(4))
            .map(|r| (r.get::<_, i32>(1), coverage::snapshot(r)))
            .collect::<std::collections::HashMap<_, _>>();
        for page in from as i32..=to as i32 {
            let old = records.remove(&page);
            if let Some(mut updated) = coverage::add(page, old.as_ref(), surah, day, en) {
                updated["kind"] = json!("memorization");
                updated["operationId"] = json!(id);
                changes.push(updated);
                before.push(
                    old.unwrap_or_else(|| json!({"page":page,"removed":true,"memorizedOn":day})),
                );
            }
        }
        if changes.is_empty() {
            return Err(Error::Conflict);
        }
        let receipt = json!({"kind":"memorization_receipt","request":v,"before":before});
        tx.execute("INSERT INTO events(id,teacher_id,student_id,actor,client_time,payload) VALUES($1::text::uuid,$2::text::uuid,$3::text::uuid,$4,now(),$5)", &[&id,&grant.id(),&student,&actor,&receipt]).await?;
        coverage::append(tx, teacher.unwrap_or(grant.id()), student, actor, changes).await?;
    } else if v["kind"] == "undo" {
        coverage::undo(tx, grant.id(), student, actor, v).await?;
    } else {
        let kind = v["kind"].as_str().ok_or(Error::Invalid)?;
        let mut keys = vec!["id", "studentId", "eventId", "kind"];
        if kind == "credit" {
            keys.push("enrollmentId")
        } else if kind != "remove" {
            return Err(Error::Invalid);
        }
        let surah = if let Some(value) = v.get("surah") {
            keys.push("surah");
            Some(
                value
                    .as_u64()
                    .filter(|n| (1..=114).contains(n))
                    .ok_or(Error::Invalid)? as usize,
            )
        } else {
            None
        };
        strict(v, &keys)?;
        let target = uuid(v, "eventId")?;
        let rows = tx.query(EFFECTIVE, &[&student]).await?;
        let row = rows
            .iter()
            .find(|r| r.get::<_, String>(0) == target && !r.get::<_, bool>(4))
            .ok_or(Error::Conflict)?;
        let en = if kind == "credit" {
            let credit = optional_uuid(v, "enrollmentId")?;
            if credit.is_none() && !grant.is_admin() {
                return Err(Error::Forbidden);
            }
            credit
        } else {
            None
        };
        enrollment(tx, student, en).await?;
        let mut payload = coverage::correct(row, kind == "remove", en, surah)?;
        payload["kind"] = json!("memorization_correction");
        payload["targetId"] = json!(target);
        payload["request"] = v.clone();
        let en = payload["enrollmentId"].as_str();
        tx.execute("INSERT INTO events(id,teacher_id,student_id,enrollment_id,actor,client_time,payload) VALUES($1::text::uuid,$2::text::uuid,$3::text::uuid,$4::text::uuid,$5,now(),$6)", &[&id,&grant.id(),&student,&en,&actor,&payload]).await?;
    }
    Ok(json!({"ok":true}))
}

async fn approved_teacher(tx: &Transaction<'_>, teacher: &str) -> Result<(), Error> {
    if tx.query_opt("SELECT t.id FROM teachers t JOIN app_accounts a ON a.teacher_id=t.id WHERE t.id=$1::text::uuid AND t.active AND (t.expires_at IS NULL OR t.expires_at>now()) AND a.role='teacher' AND a.active AND (a.expires_at IS NULL OR a.expires_at>now()) FOR SHARE OF t,a", &[&teacher]).await?.is_none() {
        return Err(Error::Invalid);
    }
    Ok(())
}

pub(crate) async fn points_options(tx: &Transaction<'_>, grant: &Grant) -> Result<Value, Error> {
    let rows = tx.query(
        "SELECT s.id::text, s.name, COALESCE(g.teacher_id,s.teacher_id)::text,
                public.ashbal_student_name_qualifier(s.id, s.name, s.first_name, s.last_name, s.father_name, s.birth_year)
         FROM students s LEFT JOIN groups g ON g.id=s.group_id
         WHERE s.active AND ($1::boolean OR COALESCE(g.teacher_id,s.teacher_id)=$2::text::uuid) ORDER BY s.name,s.id",
        &[&grant.all_students(), &grant.id()],
    ).await?;
    let students: Vec<_> = rows.iter().map(|r| {
        let mut student = json!({"id":r.get::<_,String>(0),"name":r.get::<_,String>(1),"teacherId":r.get::<_,Option<String>>(2)});
        if let Some(qualifier) = r.get::<_, Option<String>>(3) {
            student["nameQualifier"] = json!(qualifier);
        }
        student
    }).collect();
    let rows = tx.query("SELECT DISTINCT t.id::text,t.name FROM teachers t JOIN app_accounts a ON a.teacher_id=t.id WHERE t.active AND (t.expires_at IS NULL OR t.expires_at>now()) AND a.role='teacher' AND a.active AND (a.expires_at IS NULL OR a.expires_at>now()) ORDER BY t.name,t.id::text", &[]).await?;
    let teachers: Vec<_> = rows
        .iter()
        .map(|r| json!({"id":r.get::<_,String>(0),"name":r.get::<_,String>(1)}))
        .collect();
    let enrollments = tx
        .query(
            "SELECT e.id::text,e.student_id::text,c.name,c.id::text
         FROM course_enrollments e JOIN courses c ON c.id=e.course_id
         JOIN students s ON s.id=e.student_id LEFT JOIN groups g ON g.id=s.group_id
         WHERE c.open AND e.active AND s.active
           AND ($1::boolean OR COALESCE(g.teacher_id,s.teacher_id)=$2::text::uuid)
         UNION ALL
         SELECT ashbal_provisional_enrollment(c.id,s.id)::text,s.id::text,c.name,c.id::text
         FROM students s CROSS JOIN courses c LEFT JOIN groups g ON g.id=s.group_id
         WHERE s.active AND c.open AND NOT c.requires_enrollment
           AND ($1::boolean OR COALESCE(g.teacher_id,s.teacher_id)=$2::text::uuid)
           AND NOT EXISTS (SELECT 1 FROM course_enrollments e WHERE e.course_id=c.id AND e.student_id=s.id)
         ORDER BY 3,1",
            &[&grant.all_students(), &grant.id()],
        )
        .await?;
    let enrollments: Vec<_> = enrollments
        .iter()
        .map(|row| {
            json!({
                "id":row.get::<_,String>(0),
                "studentId":row.get::<_,String>(1),
                "courseName":row.get::<_,String>(2),
                "courseId":row.get::<_,String>(3)
            })
        })
        .collect();
    Ok(json!({"students":students,"teachers":teachers,"enrollments":enrollments}))
}

pub(crate) async fn record_awqaf(
    tx: &Transaction<'_>,
    actor: &str,
    grant: &Grant,
    input: &Value,
) -> Result<Value, Error> {
    strict(input, &["records"])?;
    let records = input["records"]
        .as_array()
        .filter(|rows| (1..=20).contains(&rows.len()))
        .ok_or(Error::Invalid)?;
    // Take student locks in a consistent order across concurrent batches.
    let mut students = std::collections::BTreeMap::new();
    for record in records {
        uuid(record, "enrollmentId")?;
        let student = uuid(record, "studentId")?.to_ascii_lowercase();
        if students.insert(student, record).is_some() {
            return Err(Error::Invalid);
        }
    }
    for record in students.values() {
        points_write(tx, "/api/points/cst", actor, grant, record).await?;
    }
    Ok(json!({"saved":records.len()}))
}

pub(crate) async fn points_write(
    tx: &Transaction<'_>,
    path: &str,
    actor: &str,
    grant: &Grant,
    v: &Value,
) -> Result<Value, Error> {
    let id = uuid(v, "id")?;
    let student = uuid(v, "studentId")?;
    let manual = path.ends_with("/manual");
    let mut keys = if manual {
        vec!["id", "studentId", "teacherId", "points", "reason", "date"]
    } else {
        vec!["id", "studentId", "sabr", "mark", "date"]
    };
    let course_credit = if v.get("enrollmentId").is_some() {
        keys.push("enrollmentId");
        Some(uuid(v, "enrollmentId")?)
    } else {
        None
    };
    strict(v, &keys)?;
    let day = v["date"]
        .as_str()
        .filter(|s| date(s))
        .ok_or(Error::Invalid)?;
    let clean = |key: &str, required: bool| -> Result<&str, Error> {
        let value = v[key]
            .as_str()
            .map(crate::ledger::js_trim)
            .ok_or(Error::Invalid)?;
        if (required && value.is_empty()) || value.encode_utf16().count() > 1000 {
            return Err(Error::Invalid);
        }
        Ok(value)
    };
    let (teacher, payload) = if manual {
        let teacher = uuid(v, "teacherId")?;
        let points = v["points"]
            .as_i64()
            .filter(|n| (1..=i64::from(i32::MAX)).contains(n))
            .ok_or(Error::Invalid)?;
        (
            Some(teacher),
            json!({"kind":"manual_points","teacherId":teacher,"points":points,"reason":clean("reason",true)?,"date":day,"request":v}),
        )
    } else {
        (
            None,
            json!({"kind":"cst","sabr":clean("sabr",true)?,"mark":clean("mark",false)?,"date":day,"request":v}),
        )
    };
    let row = tx.query_opt("SELECT s.active,COALESCE(g.teacher_id,s.teacher_id)::text FROM students s LEFT JOIN groups g ON g.id=s.group_id WHERE s.id=$1::text::uuid FOR UPDATE OF s", &[&student]).await?.ok_or(Error::NotFound)?;
    if !row.get::<_, bool>(0)
        || (!grant.all_students() && row.get::<_, Option<String>>(1).as_deref() != Some(grant.id()))
    {
        return Err(Error::Forbidden);
    }
    if let Some(row) = tx
        .query_opt(
            "SELECT actor,student_id::text,payload FROM events WHERE id=$1::text::uuid",
            &[&id],
        )
        .await?
    {
        let existing: Value = row.get(2);
        if row.get::<_, String>(0) == actor
            && row.get::<_, String>(1) == student
            && existing == payload
        {
            return Ok(json!({"ok":true}));
        }
        return Err(Error::Conflict);
    }
    if let Some(teacher) = teacher {
        approved_teacher(tx, teacher).await?;
    }
    // Honor exact retries of legacy entries above, but require a course for new awards.
    let credit = course_credit.ok_or(Error::Invalid)?;
    enrollment(tx, student, Some(credit)).await?;
    if tx.query_opt("SELECT 1 FROM course_enrollments e JOIN courses c ON c.id=e.course_id WHERE e.id=$1::text::uuid AND c.points_enabled FOR SHARE OF c", &[&credit]).await?.is_none() {
        return Err(Error::Forbidden);
    }
    let instructor = teacher.unwrap_or(grant.id());
    let inserted = tx.execute("INSERT INTO events(id,teacher_id,student_id,actor,client_time,payload,enrollment_id) VALUES($1::text::uuid,$2::text::uuid,$3::text::uuid,$4,now(),$5,$6::text::uuid) ON CONFLICT (id) DO NOTHING", &[&id,&instructor,&student,&actor,&payload,&course_credit]).await?;
    if inserted == 0 {
        let row = tx
            .query_one(
                "SELECT actor,student_id::text,payload FROM events WHERE id=$1::text::uuid",
                &[&id],
            )
            .await?;
        if row.get::<_, String>(0) != actor
            || row.get::<_, String>(1) != student
            || row.get::<_, Value>(2) != payload
        {
            return Err(Error::Conflict);
        }
    }
    Ok(json!({"ok":true}))
}
