use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_postgres::Transaction;

use crate::{access::Grant, ledger::valid_uuid, writes::Error};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    votes: Vec<Vote>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Vote {
    query_hash: String,
    student_id: String,
    observed_at: i64,
}

pub(crate) async fn installed(tx: &Transaction<'_>) -> Result<bool, Error> {
    Ok(tx
        .query_one(
            "SELECT to_regclass('public.student_search_votes') IS NOT NULL",
            &[],
        )
        .await?
        .get(0))
}

pub(crate) async fn read(tx: &Transaction<'_>, grant: &Grant) -> Result<Value, Error> {
    let rows = tx
        .query(
            r#"WITH recent AS (
                SELECT v.query_hash, v.student_id, count(*) AS votes, max(v.observed_at) AS recent_at
                FROM student_search_votes v
                JOIN app_accounts a ON a.auth_user_id = v.auth_user_id
                JOIN teachers t ON t.id = a.teacher_id
                JOIN students s ON s.id = v.student_id
                WHERE v.observed_at >= (extract(epoch FROM now() - interval '90 days') * 1000)::bigint
                  AND a.active AND t.active AND a.role IN ('teacher', 'administrator')
                  AND (a.expires_at IS NULL OR a.expires_at > now())
                  AND (t.expires_at IS NULL OR t.expires_at > now())
                  AND (a.role = 'teacher' OR t.access_mode <> 'write_only')
                  AND NOT a.invitation_requires_setup
                  AND ($1 OR (s.active AND s.teacher_id = $2::text::uuid))
                GROUP BY v.query_hash, v.student_id
            ), ranked AS (
                SELECT *, row_number() OVER (
                    PARTITION BY query_hash ORDER BY votes DESC, recent_at DESC, student_id
                ) AS rank
                FROM recent
            )
            SELECT query_hash, student_id::text, votes::float8 / (votes::float8 + 1.0) AS weight
            FROM ranked WHERE rank <= 3
            ORDER BY recent_at DESC, votes DESC, query_hash, student_id LIMIT 512"#,
            &[&grant.all_students(), &grant.id()],
        )
        .await?;
    let hints: Vec<_> = rows
        .into_iter()
        .map(|row| {
            json!({
                "queryHash": row.get::<_, String>(0),
                "studentId": row.get::<_, String>(1),
                "weight": row.get::<_, f64>(2),
            })
        })
        .collect();
    Ok(json!({"hints": hints}))
}

pub(crate) async fn write(
    tx: &Transaction<'_>,
    grant: &Grant,
    subject: &str,
    body: &[u8],
) -> Result<Value, Error> {
    let batch: Batch = serde_json::from_slice(body).map_err(|_| Error::Invalid)?;
    if batch.votes.len() > 50
        || batch.votes.iter().any(|vote| {
            vote.query_hash.len() != 64
                || !vote
                    .query_hash
                    .bytes()
                    .all(|digit| digit.is_ascii_digit() || (b'a'..=b'f').contains(&digit))
                || !valid_uuid(&vote.student_id)
                || vote.observed_at <= 0
        })
    {
        return Err(Error::Invalid);
    }
    let votes = json!(batch.votes);
    tx.execute(
        r#"INSERT INTO student_search_votes (auth_user_id, query_hash, student_id, observed_at)
        SELECT DISTINCT ON (v."queryHash") $1, v."queryHash", s.id, v."observedAt"
        FROM jsonb_to_recordset($2::jsonb) AS v("queryHash" text,"studentId" uuid,"observedAt" bigint)
        JOIN students s ON s.id = v."studentId"
        WHERE ($3 OR (s.active AND s.teacher_id = $4::text::uuid))
          AND v."observedAt" BETWEEN (extract(epoch FROM now() - interval '90 days') * 1000)::bigint
                                AND (extract(epoch FROM now() + interval '5 minutes') * 1000)::bigint
        ORDER BY v."queryHash", v."observedAt" DESC, s.id DESC
        ON CONFLICT (auth_user_id, query_hash) DO UPDATE
        SET student_id = excluded.student_id, observed_at = excluded.observed_at
        WHERE (excluded.observed_at, excluded.student_id) > (student_search_votes.observed_at, student_search_votes.student_id)"#,
        &[&subject, &votes, &grant.all_students(), &grant.id()],
    )
    .await?;
    tx.execute(
        "DELETE FROM student_search_votes WHERE auth_user_id = $1 AND query_hash IN (
            SELECT query_hash FROM student_search_votes WHERE auth_user_id = $1
            ORDER BY observed_at DESC, query_hash OFFSET 512
        )",
        &[&subject],
    )
    .await?;
    tx.execute(
        "DELETE FROM student_search_votes WHERE (auth_user_id, query_hash) IN (
            SELECT auth_user_id, query_hash FROM student_search_votes
            WHERE observed_at < (extract(epoch FROM now() - interval '90 days') * 1000)::bigint
            ORDER BY observed_at, auth_user_id, query_hash LIMIT 256 FOR UPDATE SKIP LOCKED
        )",
        &[],
    )
    .await?;
    Ok(json!({"accepted": true}))
}
