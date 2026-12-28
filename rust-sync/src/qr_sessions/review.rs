use axum::{
    extract::{Path, Query, Request, State},
    http::StatusCode,
    response::Response,
};
use serde::Deserialize;
use serde_json::json;
use tokio_postgres::Transaction;

use super::{
    Access, ActivityPage, Credential, QrState, authorize_staff, error, json_body, qr_scan, respond,
    unavailable, validate_post,
};

const PAGE_SIZE: usize = 50;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Decision {
    Approve,
    Reject,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Target {
    Record { id: String },
    All { through: String },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Review {
    decision: Decision,
    target: Target,
}

fn sequence(input: &str) -> Result<i64, StatusCode> {
    input
        .parse::<i64>()
        .ok()
        .filter(|value| *value > 0)
        .ok_or(StatusCode::BAD_REQUEST)
}

pub(super) async fn submit(
    tx: &Transaction<'_>,
    station: &str,
    date: &str,
    student: &str,
    scanned_by: &str,
) -> Result<(), StatusCode> {
    // The scan holds the station row lock, which also serializes decisions.
    tx.execute(
        "INSERT INTO qr_station_activity(station_id,session_date,kind,student_id,scanned_by)
         SELECT $1::text::uuid,$2::text::date,'pending',$3::text::uuid,$4
         WHERE NOT EXISTS (
           SELECT 1 FROM qr_station_activity p
           WHERE p.station_id=$1::text::uuid AND p.session_date=$2::text::date
             AND p.student_id=$3::text::uuid AND p.kind='pending'
             AND NOT EXISTS (SELECT 1 FROM qr_station_activity r WHERE r.review_of=p.sequence)
         )",
        &[&station, &date, &student, &scanned_by],
    )
    .await
    .map_err(unavailable)?;
    Ok(())
}

pub(super) async fn list(
    State(state): State<QrState>,
    Path(id): Path<String>,
    Query(page): Query<ActivityPage>,
    req: Request,
) -> Response {
    respond(
        async move {
            let key = Credential::staff(&state, id.clone(), &req)?;
            drop(req);
            if page.before.is_some_and(|before| before <= 0) {
                return Err(StatusCode::BAD_REQUEST);
            }
            let mut db = state.pool.get().await.map_err(unavailable)?;
            let tx = db.transaction().await.map_err(unavailable)?;
            let (station, _, _) = authorize_staff(&tx, &key, Access::Activity).await?;
            if station.get::<_, String>("mode") != "mounted" {
                return Err(StatusCode::FORBIDDEN);
            }
            let rows = tx
                .query(
                    r#"WITH pending AS MATERIALIZED (
                         SELECT p.sequence,p.session_date,p.recorded_at,p.student_id
                         FROM qr_station_activity p WHERE p.station_id=$1::text::uuid AND p.kind='pending'
                           AND NOT EXISTS (SELECT 1 FROM qr_station_activity r WHERE r.review_of=p.sequence)
                       ), summary AS (
                         SELECT count(*) AS count,max(sequence)::text AS through FROM pending
                       ), page AS (
                         SELECT * FROM pending WHERE ($2::bigint IS NULL OR sequence<$2)
                         ORDER BY sequence DESC LIMIT $3
                       )
                       SELECT summary.count,summary.through,p.sequence::text AS id,p.session_date::text AS date,
                         to_char(p.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
                         s.name,s.first_name,s.last_name,public.ashbal_student_name_qualifier(
                           s.id,s.name,s.first_name,s.last_name,s.father_name,s.birth_year
                         ) AS qualifier
                       FROM summary LEFT JOIN page p ON true LEFT JOIN students s ON s.id=p.student_id
                       ORDER BY p.sequence DESC"#,
                    &[&id, &page.before, &((PAGE_SIZE + 1) as i64)],
                )
                .await
                .map_err(unavailable)?;
            let summary = rows.first().ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
            let pending_count: i64 = summary.get("count");
            let through: Option<String> = summary.get("through");
            let entries: Vec<_> = rows
                .iter()
                .take(PAGE_SIZE)
                .filter_map(|row| {
                    let id = row.get::<_, Option<String>>("id")?;
                    let student_name = row.get::<_, Option<String>>("name").map(|name| {
                        crate::student_names::qualified_student_name(row, name)
                    });
                    Some(json!({
                        "id": id,
                        "date": row.get::<_, String>("date"),
                        "at": row.get::<_, String>("at"),
                        "studentName": student_name,
                    }))
                })
                .collect();
            let next_before =
                (rows.len() > PAGE_SIZE).then(|| rows[PAGE_SIZE - 1].get::<_, String>("id"));
            tx.commit().await.map_err(unavailable)?;
            Ok((json!({"entries": entries, "nextBefore": next_before, "through": through, "pendingCount": pending_count}), None))
        }
        .await,
    )
}

pub(super) async fn decide(
    State(state): State<QrState>,
    Path(id): Path<String>,
    req: Request,
) -> Response {
    respond(
        async move {
            validate_post(&state, &req)?;
            let key = Credential::staff(&state, id.clone(), &req)?;
            let review: Review = json_body(req).await?;
            let (upper, record) = match review.target {
                Target::Record { id } => (sequence(&id)?, true),
                Target::All { through } => (sequence(&through)?, false),
            };
            let mut db = state.pool.get().await.map_err(unavailable)?;
            let tx = db.transaction().await.map_err(unavailable)?;
            let (station, grant, _) = authorize_staff(&tx, &key, Access::Review).await?;
            if station.get::<_, String>("mode") != "mounted" {
                return Err(StatusCode::FORBIDDEN);
            }
            let course: String = station.get("course");
            let rows = tx
                .query(
                    "SELECT p.sequence,p.session_date::text AS date,p.student_id::text AS student
                     FROM qr_station_activity p WHERE p.station_id=$1::text::uuid AND p.kind='pending'
                       AND p.sequence<=$2 AND (NOT $3 OR p.sequence=$2)
                       AND NOT EXISTS (SELECT 1 FROM qr_station_activity r WHERE r.review_of=p.sequence)
                     ORDER BY p.sequence",
                    &[&id, &upper, &record],
                )
                .await
                .map_err(unavailable)?;
            if matches!(review.decision, Decision::Approve) {
                let students = rows.iter().map(|row| row.get::<_, &str>("student")).collect::<Vec<_>>();
                crate::ledger_writes::lock_students(&tx, &students).await.map_err(error)?;
            }
            let (mut approved, mut rejected, mut skipped) = (0, 0, 0);
            for entry in rows {
                let pending_id: i64 = entry.get("sequence");
                let date: String = entry.get("date");
                let student: String = entry.get("student");
                let kind = match review.decision {
                    Decision::Reject => {
                        rejected += 1;
                        "rejected"
                    }
                    Decision::Approve => {
                        if qr_scan::approve(&tx, &grant, &course, &date, &student)
                            .await
                            .map_err(error)?
                        {
                            approved += 1;
                            "approved"
                        } else {
                            skipped += 1;
                            "review_skipped"
                        }
                    }
                };
                tx.execute(
                    "INSERT INTO qr_station_activity(station_id,session_date,kind,student_id,review_of)
                     VALUES ($1::text::uuid,$2::text::date,$3,$4::text::uuid,$5)",
                    &[&id, &date, &kind, &student, &pending_id],
                )
                .await
                .map_err(unavailable)?;
            }
            tx.commit().await.map_err(unavailable)?;
            Ok((json!({"approved": approved, "rejected": rejected, "skipped": skipped}), None))
        }
        .await,
    )
}
