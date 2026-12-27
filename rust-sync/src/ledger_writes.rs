use std::collections::{HashMap, HashSet};

use crate::{access::Grant, writes::Error};
use serde_json::{Value, json};
use tokio_postgres::Transaction;

#[cfg(test)]
mod lock_tests;

// Request IDs are global, including desktop no-op receipts. Acquire their locks before
// student locks, and acquire both before roster row locks. The sign bit separates the
// two key ranges, and the two-argument lock space is separate from catalog advisory locks.
async fn lock_ids(tx: &Transaction<'_>, ids: &[&str], namespace: i64) -> Result<(), Error> {
    if !ids.is_empty() {
        // Older instances still take this key exclusively during Railway overlap.
        // Shared holders never serialize each other. Guard target lookups too.
        tx.execute(
            "SELECT pg_advisory_xact_lock_shared(hashtextextended('attendance-ledger', 0))",
            &[],
        )
        .await?;
        tx.execute(
            "SELECT pg_advisory_xact_lock((key >> 32)::int, ((key << 32) >> 32)::int)
             FROM (SELECT DISTINCT (hashtextextended(id::uuid::text, 0) & 9223372036854775807) | $2 AS key
                   FROM unnest($1::text[]) AS ids(id) ORDER BY key) locks",
            &[&ids, &namespace],
        )
        .await?;
    }
    Ok(())
}

pub(crate) async fn lock_event_ids(tx: &Transaction<'_>, ids: &[&str]) -> Result<(), Error> {
    lock_ids(tx, ids, i64::MIN).await
}

pub(crate) async fn lock_students(tx: &Transaction<'_>, students: &[&str]) -> Result<(), Error> {
    lock_ids(tx, students, 0).await
}

async fn lock_batch(tx: &Transaction<'_>, events: &[Value]) -> Result<(), Error> {
    let targets: Vec<_> = events
        .iter()
        .filter_map(|event| event["payload"]["targetId"].as_str())
        .collect();
    let ids: Vec<_> = events
        .iter()
        .map(|event| event["id"].as_str().unwrap())
        .chain(targets.iter().copied())
        .collect();
    lock_event_ids(tx, &ids).await?;

    // Targets are immutable. Resolve their students after waiting for any pending write
    // to the target, then recheck roster eligibility after acquiring the student locks.
    let target_students = if targets.is_empty() {
        Vec::new()
    } else {
        tx.query(
            "SELECT student_id::text, wartaq_event_payload(payload,payload_packed,student_id,enrollment_id)->>'studentId'
             FROM events WHERE id = ANY(SELECT unnest($1::text[])::uuid)",
            &[&targets],
        )
        .await?
    };
    let students: Vec<_> = events
        .iter()
        .filter_map(|event| event["payload"]["studentId"].as_str())
        .chain(
            target_students
                .iter()
                .flat_map(|row| [row.get::<_, Option<&str>>(0), row.get(1)])
                .flatten()
                .filter(|id| crate::ledger::valid_uuid(id)),
        )
        .collect();
    lock_students(tx, &students).await
}

// Only look up IDs referenced by this batch. The response may still require a
// full legacy notebook, but authorization must not materialize the ledger.
async fn legacy_targets(
    tx: &Transaction<'_>,
    grant: &Grant,
    events: &[Value],
) -> Result<HashMap<String, Value>, Error> {
    let ids: Vec<_> = events
        .iter()
        .flat_map(|e| [e["id"].as_str(), e["payload"]["targetId"].as_str()])
        .flatten()
        .collect();
    let rows = tx.query(
        "SELECT e.id::text, wartaq_event_payload(e.payload,e.payload_packed,e.student_id,e.enrollment_id)
         FROM events e JOIN students s ON s.id=e.student_id
         WHERE e.id IN (SELECT unnest($1::text[])::uuid) AND s.active AND ($2 OR s.teacher_id=$3::text::uuid)
           AND e.payload->>'kind' IN ('attendance','note','reversal')",
        &[&ids, &grant.all_students(), &grant.id()],
    ).await?;
    let targets: HashMap<String, Value> = rows.iter().map(|row| (row.get(0), row.get(1))).collect();
    let students: Vec<_> = events
        .iter()
        .map(|e| &e["payload"])
        .chain(targets.values())
        .filter_map(|p| p["studentId"].as_str())
        .collect();
    let rows = tx
        .query(
            "SELECT id::text, teacher_id=$3::text::uuid FROM students
         WHERE id::text=ANY($1) AND active AND ($2 OR teacher_id=$3::text::uuid)
         ORDER BY name,id FOR SHARE",
            &[&students, &grant.all_students(), &grant.id()],
        )
        .await?;
    let assigned: HashMap<String, Option<bool>> =
        rows.iter().map(|r| (r.get(0), r.get(1))).collect();
    let mut marks = Vec::new();
    for event in events {
        if targets.contains_key(event["id"].as_str().unwrap()) {
            continue;
        }
        let p = &event["payload"];
        match p["kind"].as_str() {
            Some("note") if assigned.contains_key(p["studentId"].as_str().unwrap()) => (),
            Some("attendance") if p["enrollmentId"].is_string() => marks.push(event.clone()),
            Some("reversal") => {
                let target = targets
                    .get(p["targetId"].as_str().unwrap())
                    .ok_or(Error::Forbidden)?;
                let student = target["studentId"].as_str().ok_or(Error::Forbidden)?;
                if !matches!(target["kind"].as_str(), Some("attendance" | "note"))
                    || !assigned
                        .get(student)
                        .is_some_and(|own| grant.is_admin() || *own == Some(true))
                {
                    return Err(Error::Forbidden);
                }
            }
            _ => return Err(Error::Forbidden),
        }
    }
    if !marks.is_empty() {
        let scope = sync_scope(tx, grant, &marks).await?;
        for event in marks {
            let p = &event["payload"];
            if !scope.contains(&(
                p["studentId"].as_str().unwrap().into(),
                p["enrollmentId"].as_str().unwrap().into(),
            )) {
                return Err(Error::Forbidden);
            }
        }
    }
    Ok(targets)
}

fn version(events: &[Value], p: &Value) -> Value {
    let mut seen = HashSet::new();
    let mut reversed = HashSet::new();
    for event in events {
        let payload = &event["payload"];
        if payload["kind"] == "reversal" {
            if seen.contains(&payload["targetId"]) {
                reversed.insert(&payload["targetId"]);
            }
        } else {
            seen.insert(&event["id"]);
        }
    }
    let latest = events.iter().rev().find(|event| {
        let payload = &event["payload"];
        payload["kind"] == "attendance"
            && payload["studentId"] == p["studentId"]
            && payload.get("enrollmentId") == p.get("enrollmentId")
            && payload["date"] == p["date"]
            && !reversed.contains(&event["id"])
    });
    latest.map_or(Value::Null, |event| {
        let status = &event["payload"]["status"];
        let status = if status == "early" || status == "late" {
            json!("present")
        } else {
            status.clone()
        };
        json!({"eventId": event["id"], "status": status})
    })
}
async fn sync_scope(
    tx: &Transaction<'_>,
    grant: &Grant,
    parsed: &[Value],
) -> Result<HashSet<(String, String)>, Error> {
    let students: Vec<&str> = parsed
        .iter()
        .map(|e| e["payload"]["studentId"].as_str().unwrap())
        .collect();
    let enrollments: Vec<&str> = parsed
        .iter()
        .map(|e| e["payload"]["enrollmentId"].as_str().unwrap())
        .collect();
    let teacher = grant.id();
    let all_students = grant.all_students();
    // Match the snapshot lock order: students, enrollments, then courses.
    tx.query("SELECT id FROM students WHERE id::text = ANY($1) AND active AND ($2 OR teacher_id=$3::text::uuid) ORDER BY name,id FOR SHARE", &[&students, &all_students, &teacher]).await?;
    let rows = tx.query("SELECT ce.id::text, ce.student_id::text, ce.course_id::text, ce.active FROM course_enrollments ce JOIN students s ON s.id=ce.student_id WHERE ce.id::text = ANY($1) AND s.id::text = ANY($2) AND s.active AND ($3 OR s.teacher_id=$4::text::uuid) ORDER BY ce.id FOR SHARE OF ce", &[&enrollments, &students, &all_students, &teacher]).await?;
    let courses: Vec<String> = rows.iter().map(|r| r.get(2)).collect();
    let open: HashSet<String> = tx.query("SELECT id::text, open FROM courses WHERE id::text = ANY($1) ORDER BY btrim(name) COLLATE \"en-US-x-icu\", id FOR SHARE", &[&courses]).await?.iter().filter(|r| r.get::<_, bool>(1)).map(|r| r.get(0)).collect();
    let provisional = tx.query("SELECT s.id::text, ashbal_provisional_enrollment(c.id,s.id)::text FROM students s CROSS JOIN courses c WHERE s.id::text=ANY($1) AND s.active AND ($2 OR s.teacher_id=$3::text::uuid) AND c.open AND NOT c.requires_enrollment AND ashbal_provisional_enrollment(c.id,s.id)::text=ANY($4) AND NOT EXISTS (SELECT 1 FROM course_enrollments e WHERE e.student_id=s.id AND e.course_id=c.id)", &[&students,&all_students,&teacher,&enrollments]).await?;
    Ok(rows
        .iter()
        .filter(|r| r.get::<_, bool>(3) && open.contains(&r.get::<_, String>(2)))
        .map(|r| (r.get(1), r.get(0)))
        .chain(provisional.iter().map(|r| (r.get(0), r.get(1))))
        .collect())
}

pub(crate) async fn sync_version(tx: &Transaction<'_>, p: &Value) -> Result<Value, Error> {
    let student = p["studentId"].as_str().unwrap();
    let enrollment = p["enrollmentId"].as_str().unwrap();
    let date = p["date"].as_str().unwrap();
    let rows = tx.query("WITH candidates AS (SELECT id FROM events WHERE student_id=$1::text::uuid AND enrollment_id=$2::text::uuid AND payload->>'kind'='attendance' AND payload->>'date'=$3) SELECT e.id::text AS id, e.actor::text AS actor, to_char(e.client_time AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS client_time, to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS received_at, wartaq_event_payload(e.payload,e.payload_packed,e.student_id,e.enrollment_id) AS payload FROM events e WHERE e.student_id=$1::text::uuid AND (e.id IN (SELECT id FROM candidates) OR (e.payload->>'kind'='reversal' AND e.payload->>'targetId' IN (SELECT id::text FROM candidates))) ORDER BY e.sequence", &[&student, &enrollment, &date]).await?;
    let events = rows
        .iter()
        .map(crate::ledger::decode_event)
        .collect::<Result<Vec<_>, _>>()
        .map_err(Error::Other)?;
    Ok(version(&events, p))
}
pub(crate) async fn insert(
    tx: &Transaction<'_>,
    grant: &Grant,
    event: &Value,
    student: &Value,
    batch: bool,
    edit_time: Option<&str>,
) -> Result<u64, Error> {
    let id = event["id"].as_str().unwrap();
    let teacher = grant.id();
    let student_id = student["studentId"].as_str().ok_or(Error::Forbidden)?;
    let time = event["clientTime"].as_str().unwrap();
    let payload = &event["payload"];
    let name = grant.name();
    let enrollment = if student["kind"] == "attendance" {
        student.get("enrollmentId").and_then(Value::as_str)
    } else {
        None
    };
    let conflict = if batch {
        " ON CONFLICT (id) DO NOTHING"
    } else {
        ""
    };
    let sql = format!(
        "INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload, enrollment_id, edit_time) VALUES ($1::text::uuid,$2::text::uuid,$3::text::uuid,$4,$5::text::timestamptz,$6,$7::text::uuid,$8::text::timestamptz){conflict}"
    );
    Ok(tx
        .execute(
            &sql,
            &[
                &id,
                &teacher,
                &student_id,
                &name,
                &time,
                &payload,
                &enrollment,
                &edit_time,
            ],
        )
        .await?)
}

pub(crate) async fn same_stored_event(
    tx: &Transaction<'_>,
    grant: &Grant,
    event: &Value,
    payload: &Value,
) -> Result<bool, Error> {
    same_event(tx, grant, event, payload, true, None).await
}

async fn same_event(
    tx: &Transaction<'_>,
    grant: &Grant,
    event: &Value,
    student: &Value,
    actor_check: bool,
    edit_time: Option<&str>,
) -> Result<bool, Error> {
    let id = event["id"].as_str().ok_or(Error::Invalid)?;
    let teacher = grant.id();
    let student_id = student["studentId"].as_str().ok_or(Error::Forbidden)?;
    let time = event["clientTime"].as_str().ok_or(Error::Invalid)?;
    let payload = &event["payload"];
    let name = grant.name();
    let same = tx.query_opt("SELECT 1 FROM events WHERE id=$1::text::uuid AND teacher_id=$2::text::uuid AND student_id=$3::text::uuid AND client_time=$4::text::timestamptz AND wartaq_event_payload(payload, payload_packed, student_id, enrollment_id)=$5 AND (NOT $6::boolean OR actor=$7) AND (($6::boolean AND edit_time IS NULL) OR edit_time IS NOT DISTINCT FROM $8::text::timestamptz)", &[&id,&teacher,&student_id,&time,&payload,&actor_check,&name,&edit_time]).await?;
    Ok(same.is_some())
}
// Timed raw appends have no expected revision. Replacements use attendance/sync.
// Check all history so a delayed raw mark cannot resurrect a corrected record.
async fn has_other_mark(tx: &Transaction<'_>, event: &Value) -> Result<bool, Error> {
    let p = &event["payload"];
    let student = p["studentId"].as_str().ok_or(Error::Forbidden)?;
    let enrollment = p["enrollmentId"].as_str().ok_or(Error::Forbidden)?;
    let date = p["date"].as_str().ok_or(Error::Forbidden)?;
    let id = event["id"].as_str().ok_or(Error::Invalid)?;
    Ok(tx.query_one(
        "SELECT EXISTS(SELECT 1 FROM events WHERE student_id=$1::text::uuid AND enrollment_id=$2::text::uuid
         AND payload->>'kind'='attendance' AND payload->>'date'=$3 AND id<>$4::text::uuid)",
        &[&student,&enrollment,&date,&id]).await?.get(0))
}

// Probe the UUID primary key, then require the original spelling. PostgreSQL accepts
// alternate UUID spellings that do not identify a correction target in the ledger.
// Lock both student references (even inactive ones) in legacy snapshot order.
const CORRECTION_LOCK_SQL: &str = "
    WITH targets AS MATERIALIZED (
        SELECT e.student_id,
               wartaq_event_payload(e.payload,e.payload_packed,e.student_id,e.enrollment_id)->>'studentId' AS payload_id
        FROM events e
        WHERE e.id = ANY(ARRAY(SELECT id::uuid FROM unnest($1::text[]) ids(id) WHERE pg_input_is_valid(id,'uuid')))
          AND e.id::text = ANY($1)
    )
    SELECT s.id FROM students s
    WHERE s.id IN (SELECT student_id FROM targets)
       OR s.id::text IN (SELECT payload_id FROM targets)
    ORDER BY s.name,s.id FOR SHARE";

const CORRECTION_READ_SQL: &str = r#"
    SELECT e.id::text AS id, e.actor::text AS actor,
           to_char(e.client_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS client_time,
           to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS received_at,
           wartaq_event_payload(e.payload,e.payload_packed,e.student_id,e.enrollment_id) AS payload,
           (s.active AND EXISTS (
               SELECT 1 FROM students assigned
               WHERE assigned.id::text=wartaq_event_payload(e.payload,e.payload_packed,e.student_id,e.enrollment_id)->>'studentId'
                 AND assigned.active
           )) AS student_active
    FROM events e JOIN students s ON s.id=e.student_id
    WHERE e.id = ANY(ARRAY(SELECT id::uuid FROM unnest($1::text[]) ids(id) WHERE pg_input_is_valid(id,'uuid')))
      AND e.id::text = ANY($1)"#;

pub(crate) async fn correct(
    tx: &Transaction<'_>,
    grant: &Grant,
    input: Value,
) -> Result<Value, Error> {
    if !grant.is_admin() || !grant.can_read() || !grant.can_write() {
        return Err(Error::Forbidden);
    }
    let records = input["events"].as_array().ok_or(Error::Invalid)?;
    if !(1..=500).contains(&records.len()) {
        return Err(Error::Invalid);
    }
    let mut parsed = Vec::with_capacity(records.len());
    for record in records {
        let event = crate::ledger::decode_input(record).map_err(|_| Error::Invalid)?;
        if event["payload"]["kind"] != "reversal" {
            return Err(Error::Invalid);
        }
        if event["actor"] != grant.name() {
            return Err(Error::Forbidden);
        }
        parsed.push(event);
    }
    lock_batch(tx, &parsed).await?;
    let targets: Vec<&str> = parsed
        .iter()
        .map(|e| e["payload"]["targetId"].as_str().unwrap())
        .collect();
    tx.query(CORRECTION_LOCK_SQL, &[&targets]).await?;
    let rows = tx.query(CORRECTION_READ_SQL, &[&targets]).await?;
    let mut targets_by_id = std::collections::HashMap::new();
    for row in &rows {
        let payload: Value = row.get("payload");
        if !matches!(payload["kind"].as_str(), Some("attendance" | "note")) {
            continue;
        }
        let event = crate::ledger::decode_event(row).map_err(Error::Other)?;
        targets_by_id.insert(
            event["id"].as_str().unwrap().to_owned(),
            (
                event["payload"].clone(),
                row.get::<_, bool>("student_active"),
            ),
        );
    }
    for event in &parsed {
        let id = event["id"].as_str().unwrap();
        let target_id = event["payload"]["targetId"].as_str().unwrap();
        let (target, active) = targets_by_id.get(target_id).ok_or(Error::Forbidden)?;
        if !matches!(target["kind"].as_str(), Some("attendance" | "note")) {
            return Err(Error::Forbidden);
        }
        let edit_time = event.get("editTime").and_then(Value::as_str);
        if let Some(existing) = tx
            .query_opt("SELECT actor FROM events WHERE id=$1::text::uuid", &[&id])
            .await?
        {
            if existing.get::<_, String>(0) != grant.name()
                || !same_event(tx, grant, event, target, false, edit_time).await?
            {
                return Err(Error::Conflict);
            }
            continue;
        }
        if !active {
            return Err(Error::Forbidden);
        }
        if insert(tx, grant, event, target, true, edit_time).await? == 0
            && !same_event(tx, grant, event, target, false, edit_time).await?
        {
            return Err(Error::Conflict);
        }
    }
    Ok(json!({"saved": parsed.len()}))
}

pub(crate) async fn apply(
    tx: &Transaction<'_>,
    path: &str,
    subject: &str,
    grant: &Grant,
    input: Value,
) -> Result<Value, Error> {
    let sync = path == "/api/attendance/sync";
    let records = input[if sync { "records" } else { "events" }]
        .as_array()
        .ok_or(Error::Invalid)?;
    if !(1..=500).contains(&records.len()) {
        return Err(Error::Invalid);
    }
    let mut parsed = Vec::new();
    for record in records {
        let event = crate::ledger::decode_input(if sync { &record["event"] } else { record })
            .map_err(|_| Error::Invalid)?;
        if sync {
            let p = &event["payload"];
            if record
                .get("editTime")
                .is_some_and(|v| !v.as_str().is_some_and(crate::ledger::iso_datetime))
            {
                return Err(Error::Invalid);
            }
            if p["kind"] != "attendance"
                || p.get("enrollmentId").is_none()
                || matches!(p["status"].as_str(), Some("early" | "late"))
                || !(record.get("expectedEventId").is_some_and(|v| {
                    v.is_null() || v.as_str().is_some_and(crate::ledger::valid_uuid)
                }))
                || record
                    .get("expectedRevision")
                    .is_some_and(|v| v != "unknown")
            {
                return Err(Error::Invalid);
            }
        }
        parsed.push(event);
    }
    if sync
        && input["accountId"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(Error::Invalid)?
            != subject
    {
        return Err(Error::Forbidden);
    }
    lock_batch(tx, &parsed).await?;
    if sync {
        let scope = sync_scope(tx, grant, &parsed).await?;
        let mut outcomes = Vec::new();
        for (event, record) in parsed.iter().zip(records) {
            let p = &event["payload"];
            let current = sync_version(tx, p).await?;
            let edit_time = record.get("editTime").and_then(Value::as_str);
            if !scope.contains(&(
                p["studentId"].as_str().unwrap().to_owned(),
                p["enrollmentId"].as_str().unwrap().to_owned(),
            )) {
                outcomes.push(json!({"id":event["id"],"kind":"forbidden","current":null}));
                continue;
            }
            let id = event["id"].as_str().unwrap();
            let exists = tx
                .query_opt("SELECT 1 FROM events WHERE id=$1::text::uuid", &[&id])
                .await?
                .is_some();
            if exists {
                let same = same_event(tx, grant, event, p, false, edit_time).await?;
                outcomes.push(json!({"id":id,"kind":if same {"saved"} else {"id_conflict"},"current":current}));
                continue;
            }
            let stale = if record["expectedRevision"] == "unknown" {
                !current.is_null()
            } else {
                current.get("eventId").unwrap_or(&Value::Null) != &record["expectedEventId"]
            };
            if stale && current.get("status").unwrap_or(&Value::Null) != &p["status"] {
                outcomes.push(json!({"id":id,"kind":"conflict","current":current}));
                continue;
            }
            match crate::automatic_enrollment::materialize(
                tx,
                p["studentId"].as_str().unwrap(),
                p["enrollmentId"].as_str().unwrap(),
            )
            .await
            {
                Ok(()) => {}
                Err(Error::Forbidden | Error::Conflict) => {
                    outcomes.push(json!({"id":id,"kind":"forbidden","current":null}));
                    continue;
                }
                Err(error) => return Err(error),
            }
            insert(tx, grant, event, p, false, edit_time).await?;
            outcomes.push(
                json!({"id":id,"kind":"saved","current":{"eventId":id,"status":p["status"]}}),
            );
        }
        return Ok(json!({"outcomes":outcomes}));
    }
    if parsed.iter().any(|event| event["actor"] != grant.name()) {
        return Err(Error::Forbidden);
    }
    let targets = legacy_targets(tx, grant, &parsed).await?;
    for event in &parsed {
        let p = &event["payload"];
        let student = if p["kind"] == "reversal" {
            targets
                .get(p["targetId"].as_str().unwrap())
                .ok_or(Error::Forbidden)?
        } else {
            p
        };
        let edit_time = event.get("editTime").and_then(Value::as_str);
        let exists = targets.contains_key(event["id"].as_str().unwrap());
        if !exists && p["kind"] == "attendance" {
            if edit_time.is_some() && has_other_mark(tx, event).await? {
                return Err(Error::Conflict);
            }
            crate::automatic_enrollment::materialize(
                tx,
                student["studentId"].as_str().unwrap(),
                student["enrollmentId"].as_str().unwrap(),
            )
            .await?;
        }
        if insert(tx, grant, event, student, true, edit_time).await? == 0
            && !same_event(tx, grant, event, student, true, edit_time).await?
        {
            return Err(Error::Conflict);
        }
    }
    if grant.can_read() && input["returnMinimal"] != true {
        crate::staff_reads::snapshot(tx, grant, true)
            .await
            .map_err(Error::Other)
    } else {
        Ok(json!({"saved":parsed.len()}))
    }
}
