use crate::{
    access::Grant,
    ledger::{js_trim, valid_uuid},
    ledger_writes::{lock_event_ids, lock_students},
    roster_admin::{StudentName, allow_duplicate, check_student_name},
    writes::{Error, with_duplicate_candidates},
};
use serde_json::{Value, json};
use tokio_postgres::{Row, Transaction};

const FIELDS: [&str; 6] = [
    "firstName",
    "lastName",
    "group",
    "whatsapp",
    "location",
    "birthYear",
];

const CONTACT_FIELDS: [(&str, &str, usize); 6] = [
    ("personalPhone", "personal_phone", 40),
    ("fatherPhone", "father_phone", 40),
    ("motherPhone", "mother_phone", 40),
    ("otherPhone", "other_phone", 40),
    ("otherPhoneLabel", "other_phone_label", 60),
    ("unspecifiedPhone", "unspecified_phone", 40),
];

pub(crate) fn contact_keys() -> impl Iterator<Item = &'static str> {
    CONTACT_FIELDS.into_iter().map(|(key, _, _)| key)
}

pub(crate) fn contact_patch(profile: &Value) -> Result<Value, Error> {
    let mut patch = serde_json::Map::new();
    for (key, _, limit) in CONTACT_FIELDS {
        if let Some(value) = profile.get(key) {
            patch.insert(key.into(), json!(optional_contact_text(value, limit)?));
        }
    }
    Ok(Value::Object(patch))
}

fn include_contact_fields(profile: &mut Value, row: &Row, grant: &Grant) {
    if grant.has_browser_scope() {
        for (key, column, _) in CONTACT_FIELDS {
            profile[key] = json!(row.get::<_, Option<String>>(column));
        }
    }
}

// Sign-in checks lock the account before the student. Follow the same order
// because changing WhatsApp can now update both rows.
pub(crate) async fn lock_student_account(tx: &Transaction<'_>, id: &str) -> Result<(), Error> {
    tx.query_opt(
        "SELECT 1 FROM app_accounts WHERE student_id = $1::text::uuid AND role = 'student' FOR UPDATE",
        &[&id],
    ).await?;
    Ok(())
}

async fn active_profile_row(
    tx: &Transaction<'_>,
    grant: &Grant,
    id: &str,
) -> Result<Option<Row>, Error> {
    lock_student_account(tx, id).await?;
    Ok(tx
        .query_opt(
            "SELECT COALESCE(first_name, name) AS first_name, COALESCE(last_name, '') AS last_name,
                group_name, whatsapp, location, birth_year,
                personal_phone, father_phone, mother_phone, other_phone, other_phone_label, unspecified_phone, father_name
         FROM students WHERE id = $1::text::uuid AND active
           AND ($2::boolean OR teacher_id = $3::text::uuid) FOR UPDATE",
            &[&id, &grant.all_students(), &grant.id()],
        )
        .await?)
}

const CONTACT_UPDATES: &str = "
    personal_phone = CASE WHEN patch.contacts ? 'personalPhone' THEN patch.contacts ->> 'personalPhone' ELSE students.personal_phone END,
    father_phone = CASE WHEN patch.contacts ? 'fatherPhone' THEN patch.contacts ->> 'fatherPhone' ELSE students.father_phone END,
    mother_phone = CASE WHEN patch.contacts ? 'motherPhone' THEN patch.contacts ->> 'motherPhone' ELSE students.mother_phone END,
    other_phone = CASE WHEN patch.contacts ? 'otherPhone' THEN patch.contacts ->> 'otherPhone' ELSE students.other_phone END,
    other_phone_label = CASE WHEN patch.contacts ? 'otherPhoneLabel' THEN patch.contacts ->> 'otherPhoneLabel' ELSE students.other_phone_label END,
    unspecified_phone = CASE WHEN patch.contacts ? 'unspecifiedPhone' THEN patch.contacts ->> 'unspecifiedPhone' ELSE students.unspecified_phone END";

fn profile(value: &Value, update: bool, year: i32) -> Result<Value, Error> {
    let object = value.as_object().ok_or(Error::Invalid)?;
    if FIELDS.iter().any(|key| !object.contains_key(*key)) {
        return Err(Error::Invalid);
    }
    let mut result = serde_json::Map::new();
    for field in FIELDS {
        let v = &value[field];
        if field == "birthYear" {
            if !v.is_null()
                && !v
                    .as_i64()
                    .is_some_and(|n| !update || (1900..=year as i64).contains(&n))
            {
                return Err(Error::Invalid);
            }
            result.insert(field.into(), v.clone());
            continue;
        }
        if v.is_null() && matches!(field, "whatsapp" | "location") {
            result.insert(field.into(), Value::Null);
            continue;
        }
        let s = v.as_str().ok_or(Error::Invalid)?;
        let s = if field == "location" && !update {
            s
        } else {
            js_trim(s)
        };
        let length = s.encode_utf16().count();
        if update
            && (length
                > match field {
                    "group" => 100,
                    "whatsapp" => 40,
                    _ => 200,
                }
                || (field == "firstName" && length == 0))
        {
            return Err(Error::Invalid);
        }
        result.insert(field.into(), json!(s));
    }
    Ok(Value::Object(result))
}

pub(crate) async fn apply(
    tx: &Transaction<'_>,
    path: &str,
    grant: &Grant,
    reveal: bool,
    input: Value,
) -> Result<Value, Error> {
    if path != "/api/student/update" {
        return Err(Error::NotFound);
    }
    let obj = input.as_object().ok_or(Error::Invalid)?;
    let is_profile_key = |key: &str| {
        FIELDS.contains(&key)
            || (grant.has_browser_scope() && contact_keys().any(|field| field == key))
    };
    if obj
        .keys()
        .any(|k| !is_profile_key(k) && k != "studentId" && k != "expected" && k != "allowDuplicate")
    {
        return Err(Error::Invalid);
    }
    let override_duplicate = allow_duplicate(&input)?;
    let id = input["studentId"]
        .as_str()
        .filter(|s| valid_uuid(s))
        .ok_or(Error::Invalid)?;
    let expected_obj = input["expected"].as_object().ok_or(Error::Invalid)?;
    if expected_obj.keys().any(|key| !is_profile_key(key))
        || contact_keys().any(|key| obj.contains_key(key) != expected_obj.contains_key(key))
    {
        return Err(Error::Invalid);
    }
    let year: i32 = tx
        .query_one("SELECT extract(year from now())::int", &[])
        .await?
        .get(0);
    let next = profile(&input, true, year)?;
    let expected = profile(&input["expected"], false, year)?;
    let next_contacts = contact_patch(&input)?;
    let expected_contacts = contact_patch(&input["expected"])?;
    let first = next["firstName"].as_str().unwrap();
    let last = next["lastName"].as_str().unwrap();
    let name = if last.is_empty() {
        first.to_owned()
    } else {
        format!("{first} {last}")
    };
    if name.encode_utf16().count() > 200 {
        return Err(Error::Invalid);
    }
    let row = active_profile_row(tx, grant, id)
        .await?
        .ok_or(Error::Forbidden)?;
    let mut current = json!({
        "firstName": row.get::<_, String>("first_name"),
        "lastName": row.get::<_, String>("last_name"),
        "group": row.get::<_, String>("group_name"),
        "whatsapp": row.get::<_, Option<String>>("whatsapp"),
        "location": row.get::<_, Option<String>>("location"),
        "birthYear": row.get::<_, Option<i32>>("birth_year"),
    });
    include_contact_fields(&mut current, &row, grant);
    let current_contacts = contact_patch(&current)?;
    if profile(&current, false, year)? != expected
        || expected_contacts
            .as_object()
            .unwrap()
            .iter()
            .any(|(key, value)| current_contacts[key] != *value)
    {
        return Err(Error::Conflict);
    }
    let whatsapp = next["whatsapp"].as_str();
    let location = next["location"].as_str();
    let birth_year = next["birthYear"].as_i64().map(|n| n as i32);
    let name_changed =
        next["firstName"] != current["firstName"] || next["lastName"] != current["lastName"];
    let candidates = if name_changed {
        check_student_name(
            tx,
            StudentName {
                id: Some(id),
                name: &name,
                first: Some(first),
                last: Some(last),
                father: row.get("father_name"),
                year: birth_year,
                allow_duplicate: override_duplicate,
            },
            Some(grant),
            reveal,
        )
        .await?
    } else {
        Vec::new()
    };
    tx.execute(
        &format!(
            "WITH patch AS (SELECT $2::jsonb AS contacts)
                  UPDATE students SET first_name = CASE WHEN $9 THEN $3 ELSE first_name END, last_name = CASE WHEN $9 THEN $4 ELSE last_name END, name = CASE WHEN $9 THEN $5 ELSE name END,
                    whatsapp = $6, location = $7, birth_year = $8, {CONTACT_UPDATES}
                  FROM patch WHERE id = $1::text::uuid"
        ),
        &[
            &id,
            &next_contacts,
            &first,
            &last,
            &name,
            &whatsapp,
            &location,
            &birth_year, &name_changed,
        ],
    )
    .await?;
    Ok(with_duplicate_candidates(json!({"saved":true}), candidates))
}

pub(crate) async fn sync_note(
    tx: &Transaction<'_>,
    subject: &str,
    grant: &Grant,
    input: &Value,
) -> Result<Option<Value>, Error> {
    let operation = &input["operation"];
    if operation["kind"] != "note" {
        return Ok(None);
    }
    let body = input.as_object().ok_or(Error::Invalid)?;
    let op = operation.as_object().ok_or(Error::Invalid)?;
    if body.len() != 2
        || !body.contains_key("accountId")
        || !body.contains_key("operation")
        || op.len() != 2
        || !op.contains_key("event")
        || !op.contains_key("kind")
    {
        return Err(Error::Invalid);
    }
    let account = input["accountId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or(Error::Invalid)?;
    let event = crate::ledger::decode_input(&operation["event"]).map_err(|_| Error::Invalid)?;
    let payload = &event["payload"];
    if payload["kind"] != "note" || !payload["studentId"].as_str().is_some_and(valid_uuid) {
        return Err(Error::Invalid);
    }
    if account != subject {
        return Err(Error::Forbidden);
    }
    let id = event["id"].as_str().unwrap();
    let student_id = payload["studentId"].as_str().unwrap();
    let client_time = event["clientTime"].as_str().unwrap();
    lock_event_ids(tx, &[id]).await?;
    lock_students(tx, &[student_id]).await?;
    let Some(row) = tx.query_opt("SELECT whatsapp FROM students WHERE id = $1::text::uuid AND active AND ($2::boolean OR teacher_id = $3::text::uuid) FOR UPDATE", &[&student_id, &grant.all_students(), &grant.id()]).await? else {
        return Ok(Some(json!({"id":id,"kind":"forbidden","currentWhatsapp":null})));
    };
    let whatsapp: Option<String> = row.get(0);
    let current_whatsapp = whatsapp.as_deref().map(js_trim).filter(|s| !s.is_empty());
    let existing = tx.query_opt("SELECT teacher_id = $2::text::uuid AND student_id = $3::text::uuid AND client_time = $4::text::timestamptz AND payload = $5::jsonb FROM events WHERE id = $1::text::uuid", &[&id, &grant.id(), &student_id, &client_time, &payload]).await?;
    if let Some(row) = existing {
        let same: Option<bool> = row.get(0);
        return Ok(Some(
            json!({"id":id,"kind":if same == Some(true) {"saved"} else {"id_conflict"},"currentWhatsapp":current_whatsapp}),
        ));
    }
    tx.execute("INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload, enrollment_id) VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4, $5::text::timestamptz, $6::jsonb, NULL)", &[&id, &grant.id(), &student_id, &grant.name(), &client_time, &payload]).await?;
    Ok(Some(
        json!({"id":id,"kind":"saved","currentWhatsapp":current_whatsapp}),
    ))
}

fn contact_string(value: &Value) -> Result<Option<&str>, Error> {
    optional_contact_text(value, 40)
}

fn optional_contact_text(value: &Value, limit: usize) -> Result<Option<&str>, Error> {
    if value.is_null() {
        return Ok(None);
    }
    let value = js_trim(value.as_str().ok_or(Error::Invalid)?);
    if value.encode_utf16().count() > limit {
        return Err(Error::Invalid);
    }
    Ok((!value.is_empty()).then_some(value))
}

fn validate_operation_identity(op: &Value) -> Result<(), Error> {
    for key in ["id", "studentId"] {
        if !op[key].as_str().is_some_and(valid_uuid) {
            return Err(Error::Invalid);
        }
    }
    if !op["clientTime"]
        .as_str()
        .is_some_and(crate::ledger::iso_datetime)
    {
        return Err(Error::Invalid);
    }
    Ok(())
}

fn contact_input(subject: &str, op: &Value) -> Result<String, Error> {
    let o = op.as_object().ok_or(Error::Invalid)?;
    let keys = [
        "kind",
        "id",
        "studentId",
        "clientTime",
        "expectedWhatsapp",
        "whatsapp",
    ];
    if o.len() != keys.len() || keys.iter().any(|k| !o.contains_key(*k)) || op["kind"] != "contact"
    {
        return Err(Error::Invalid);
    }
    validate_operation_identity(op)?;
    let expected = contact_string(&op["expectedWhatsapp"])?;
    let whatsapp = contact_string(&op["whatsapp"])?;
    let encode = |v: &Value| serde_json::to_string(v).unwrap();
    Ok(format!(
        "{{\"subject\":{},\"operation\":{{\"kind\":\"contact\",\"id\":{},\"studentId\":{},\"clientTime\":{},\"expectedWhatsapp\":{},\"whatsapp\":{}}}}}",
        encode(&json!(subject)),
        encode(&op["id"]),
        encode(&op["studentId"]),
        encode(&op["clientTime"]),
        encode(&json!(expected)),
        encode(&json!(whatsapp))
    ))
}

pub(crate) async fn sync_contact(
    tx: &Transaction<'_>,
    subject: &str,
    grant: &Grant,
    input: &Value,
) -> Result<Option<Value>, Error> {
    let op = &input["operation"];
    if op["kind"] != "contact" {
        return Ok(None);
    }
    let body = input.as_object().ok_or(Error::Invalid)?;
    if body.len() != 2 || !body.contains_key("accountId") || !body.contains_key("operation") {
        return Err(Error::Invalid);
    }
    let account = input["accountId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or(Error::Invalid)?;
    let serialized = contact_input(subject, op)?;
    if account != subject {
        return Err(Error::Forbidden);
    }
    let id = op["id"].as_str().unwrap();
    let student_id = op["studentId"].as_str().unwrap();
    let time = op["clientTime"].as_str().unwrap();
    let expected = contact_string(&op["expectedWhatsapp"])?;
    let next = contact_string(&op["whatsapp"])?;
    lock_event_ids(tx, &[id]).await?;
    lock_students(tx, &[student_id]).await?;
    lock_student_account(tx, student_id).await?;
    let Some(row) = tx.query_opt("SELECT whatsapp FROM students WHERE id = $1::text::uuid AND active AND ($2::boolean OR teacher_id = $3::text::uuid) FOR UPDATE", &[&student_id, &grant.all_students(), &grant.id()]).await? else {
        return Ok(Some(json!({"id":id,"kind":"forbidden","currentWhatsapp":null})));
    };
    let current: Option<String> = row.get(0);
    let current = current.as_deref().map(js_trim).filter(|s| !s.is_empty());
    let fingerprint = crate::writes::receipt_fingerprint(&serialized);
    let payload = json!({"kind":"contact_receipt","fingerprint":fingerprint});
    if let Some(row) = tx.query_opt("SELECT teacher_id = $2::text::uuid AND student_id = $3::text::uuid AND client_time = $4::text::timestamptz AND payload = $5::jsonb FROM events WHERE id = $1::text::uuid", &[&id, &grant.id(), &student_id, &time, &payload]).await? {
        let same: Option<bool> = row.get(0);
        return Ok(Some(json!({"id":id,"kind":if same == Some(true) {"saved"} else {"id_conflict"},"currentWhatsapp":current})));
    }
    if current != expected {
        return Ok(Some(
            json!({"id":id,"kind":"conflict","currentWhatsapp":current}),
        ));
    }
    tx.execute(
        "UPDATE students SET whatsapp = $2 WHERE id = $1::text::uuid",
        &[&student_id, &next],
    )
    .await?;
    tx.execute("INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload, enrollment_id) VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4, $5::text::timestamptz, $6::jsonb, NULL)", &[&id, &grant.id(), &student_id, &grant.name(), &time, &payload]).await?;
    let saved: Option<String> = tx
        .query_one(
            "SELECT whatsapp FROM students WHERE id=$1::text::uuid",
            &[&student_id],
        )
        .await?
        .get(0);
    Ok(Some(
        json!({"id":id,"kind":"saved","currentWhatsapp":saved}),
    ))
}

#[cfg(test)]
mod contact_tests {
    use super::*;
    #[test]
    fn bun_receipt_input_matches_normalized_operation() {
        let op = json!({"kind":"contact","id":"123e4567-e89b-42d3-a456-426614174000","studentId":"123e4567-e89b-42d3-a456-426614174001","clientTime":"2026-01-01T00:00:00Z","expectedWhatsapp":"  ","whatsapp":" 123 "});
        assert_eq!(
            contact_input("subject", &op).unwrap(),
            r#"{"subject":"subject","operation":{"kind":"contact","id":"123e4567-e89b-42d3-a456-426614174000","studentId":"123e4567-e89b-42d3-a456-426614174001","clientTime":"2026-01-01T00:00:00Z","expectedWhatsapp":null,"whatsapp":"123"}}"#
        );
    }
}

const EDITABLE: [&str; 5] = ["firstName", "lastName", "whatsapp", "location", "birthYear"];

fn editable_keys() -> impl Iterator<Item = &'static str> {
    EDITABLE.into_iter().chain(contact_keys())
}

fn profile_patch(value: &Value, changes: bool, year: i32) -> Result<Value, Error> {
    let object = value.as_object().ok_or(Error::Invalid)?;
    if object
        .keys()
        .any(|key| !editable_keys().any(|field| field == key))
    {
        return Err(Error::Invalid);
    }
    let mut result = contact_patch(value)?;
    for key in EDITABLE {
        let Some(v) = object.get(key) else { continue };
        let normalized = match key {
            "birthYear" => {
                if !v.is_null()
                    && !v
                        .as_i64()
                        .is_some_and(|n| !changes || (1900..=year as i64).contains(&n))
                {
                    return Err(Error::Invalid);
                }
                v.clone()
            }
            "whatsapp" => json!(contact_string(v)?),
            "location" if v.is_null() => Value::Null,
            "location" => {
                let s = v.as_str().ok_or(Error::Invalid)?;
                if changes {
                    let s = js_trim(s);
                    if s.encode_utf16().count() > 200 {
                        return Err(Error::Invalid);
                    }
                    json!((!s.is_empty()).then_some(s))
                } else {
                    json!(s)
                }
            }
            _ => {
                let s = js_trim(v.as_str().ok_or(Error::Invalid)?);
                let n = s.encode_utf16().count();
                if changes && (n > 200 || (key == "firstName" && n == 0)) {
                    return Err(Error::Invalid);
                }
                json!(s)
            }
        };
        result[key] = normalized;
    }
    Ok(result)
}

fn ordered_patch(value: &Value) -> String {
    editable_keys()
        .filter_map(|key| {
            value.get(key).map(|v| {
                format!(
                    "{}:{}",
                    serde_json::to_string(&key).unwrap(),
                    serde_json::to_string(v).unwrap()
                )
            })
        })
        .collect::<Vec<_>>()
        .join(",")
}

fn profile_input(subject: &str, op: &Value, year: i32) -> Result<(Value, Value, String), Error> {
    let o = op.as_object().ok_or(Error::Invalid)?;
    let keys = [
        "kind",
        "id",
        "studentId",
        "clientTime",
        "expected",
        "changes",
    ];
    if o.keys().any(|key| {
        !keys.contains(&key.as_str()) && !matches!(key.as_str(), "editTime" | "allowDuplicate")
    }) || keys.iter().any(|k| !o.contains_key(*k))
        || op["kind"] != "profile-v1"
    {
        return Err(Error::Invalid);
    }
    allow_duplicate(op)?;
    validate_operation_identity(op)?;
    if let Some(edit_time) = o.get("editTime")
        && !edit_time.as_str().is_some_and(crate::ledger::iso_datetime)
    {
        return Err(Error::Invalid);
    }
    let expected = profile_patch(&op["expected"], false, year)?;
    let changes = profile_patch(&op["changes"], true, year)?;
    if changes.as_object().unwrap().is_empty()
        || editable_keys().any(|key| expected.get(key).is_some() != changes.get(key).is_some())
    {
        return Err(Error::Invalid);
    }
    let encode = |v: &Value| serde_json::to_string(v).unwrap();
    let serialized = format!(
        "{{\"subject\":{},\"operation\":{{\"kind\":\"profile-v1\",{}{}\"id\":{},\"studentId\":{},\"clientTime\":{},\"expected\":{{{}}},\"changes\":{{{}}}}}}}",
        encode(&json!(subject)),
        o.get("editTime")
            .map(|v| format!("\"editTime\":{},", encode(v)))
            .unwrap_or_default(),
        o.get("allowDuplicate")
            .map(|v| format!("\"allowDuplicate\":{},", encode(v)))
            .unwrap_or_default(),
        encode(&op["id"]),
        encode(&op["studentId"]),
        encode(&op["clientTime"]),
        ordered_patch(&expected),
        ordered_patch(&changes)
    );
    Ok((expected, changes, serialized))
}

pub(crate) async fn sync_profile(
    tx: &Transaction<'_>,
    subject: &str,
    grant: &Grant,
    input: &Value,
) -> Result<Option<Value>, Error> {
    let op = &input["operation"];
    if op["kind"] != "profile-v1" {
        return Ok(None);
    }
    let body = input.as_object().ok_or(Error::Invalid)?;
    if body.len() != 2 || !body.contains_key("accountId") || !body.contains_key("operation") {
        return Err(Error::Invalid);
    }
    let account = input["accountId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or(Error::Invalid)?;
    let year: i32 = tx
        .query_one("SELECT extract(year from now())::int", &[])
        .await?
        .get(0);
    let (expected, changes, serialized) = profile_input(subject, op, year)?;
    if !grant.has_browser_scope() && contact_keys().any(|key| changes.get(key).is_some()) {
        return Err(Error::Invalid);
    }
    if account != subject {
        return Err(Error::Forbidden);
    }
    let id = op["id"].as_str().unwrap();
    let student_id = op["studentId"].as_str().unwrap();
    let time = op["clientTime"].as_str().unwrap();
    lock_event_ids(tx, &[id]).await?;
    lock_students(tx, &[student_id]).await?;
    let Some(row) = active_profile_row(tx, grant, student_id).await? else {
        return Ok(Some(
            json!({"id":id,"kind":"forbidden","currentWhatsapp":null}),
        ));
    };
    let mut raw = json!({
        "firstName": row.get::<_, String>("first_name"),
        "lastName": row.get::<_, String>("last_name"),
        "whatsapp": row.get::<_, Option<String>>("whatsapp"),
        "location": row.get::<_, Option<String>>("location"),
        "birthYear": row.get::<_, Option<i32>>("birth_year"),
    });
    include_contact_fields(&mut raw, &row, grant);
    let current = profile_patch(&raw, false, year)?;
    let whatsapp = current["whatsapp"].clone();
    let fingerprint = crate::writes::receipt_fingerprint(&serialized);
    let payload = json!({"kind":"contact_receipt","fingerprint":fingerprint});
    if let Some(row) = tx.query_opt("SELECT teacher_id = $2::text::uuid AND student_id = $3::text::uuid AND client_time = $4::text::timestamptz AND payload = $5::jsonb FROM events WHERE id = $1::text::uuid", &[&id, &grant.id(), &student_id, &time, &payload]).await? {
        let same: Option<bool> = row.get(0);
        return Ok(Some(json!({"id":id,"kind":if same == Some(true) {"saved"} else {"id_conflict"},"currentWhatsapp":whatsapp,"profile":current})));
    }
    let mut next = current.clone();
    let mut conflicts = Vec::new();
    let mut changed_contacts = serde_json::Map::new();
    for key in editable_keys() {
        if let Some(value) = changes.get(key) {
            if current[key] != expected[key] && current[key] != *value {
                conflicts.push(key);
            }
            if contact_keys().any(|field| field == key) && current[key] != *value {
                changed_contacts.insert(key.into(), value.clone());
            }
            next[key] = value.clone();
        }
    }
    let first = next["firstName"].as_str().unwrap();
    let last = next["lastName"].as_str().unwrap();
    let name = if last.is_empty() {
        first.to_owned()
    } else {
        format!("{first} {last}")
    };
    if name.encode_utf16().count() > 200 {
        for key in ["firstName", "lastName"] {
            if changes.get(key).is_some() && !conflicts.contains(&key) {
                conflicts.push(key);
            }
        }
    }
    if !conflicts.is_empty() {
        return Ok(Some(
            json!({"id":id,"kind":"conflict","currentWhatsapp":whatsapp,"profile":current,"profileConflicts":conflicts}),
        ));
    }
    let first_changed = next["firstName"] != current["firstName"];
    let last_changed = next["lastName"] != current["lastName"];
    let phone_changed = next["whatsapp"] != current["whatsapp"];
    let location_changed = next["location"] != current["location"];
    let year_changed = next["birthYear"] != current["birthYear"];
    let phone = next["whatsapp"].as_str();
    let location = next["location"].as_str();
    let birth = next["birthYear"].as_i64().map(|n| n as i32);
    let candidates = if first_changed || last_changed {
        check_student_name(
            tx,
            StudentName {
                id: Some(student_id),
                name: &name,
                first: Some(first),
                last: Some(last),
                father: row.get("father_name"),
                year: birth,
                allow_duplicate: allow_duplicate(op)?,
            },
            Some(grant),
            grant.can_read(),
        )
        .await?
    } else {
        Vec::new()
    };
    if first_changed
        || last_changed
        || phone_changed
        || location_changed
        || year_changed
        || !changed_contacts.is_empty()
    {
        tx.execute(
            &format!(
                "WITH patch AS (SELECT $2::jsonb AS contacts)
                      UPDATE students SET first_name = CASE WHEN $3 THEN $4 ELSE first_name END,
                        last_name = CASE WHEN $5 THEN $6 ELSE last_name END,
                        name = CASE WHEN $3 OR $5 THEN $7 ELSE name END,
                        whatsapp = CASE WHEN $8 THEN $9 ELSE whatsapp END,
                        location = CASE WHEN $10 THEN $11 ELSE location END,
                        birth_year = CASE WHEN $12 THEN $13 ELSE birth_year END, {CONTACT_UPDATES}
                      FROM patch WHERE id = $1::text::uuid"
            ),
            &[
                &student_id,
                &Value::Object(changed_contacts),
                &first_changed,
                &first,
                &last_changed,
                &last,
                &name,
                &phone_changed,
                &phone,
                &location_changed,
                &location,
                &year_changed,
                &birth,
            ],
        )
        .await?;
    }
    let saved_row = active_profile_row(tx, grant, student_id)
        .await?
        .ok_or(Error::Forbidden)?;
    next["whatsapp"] = json!(saved_row.get::<_, Option<String>>("whatsapp"));
    include_contact_fields(&mut next, &saved_row, grant);
    tx.execute("INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload, enrollment_id) VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4, $5::text::timestamptz, $6::jsonb, NULL)", &[&id, &grant.id(), &student_id, &grant.name(), &time, &payload]).await?;
    Ok(Some(with_duplicate_candidates(
        json!({"id":id,"kind":"saved","currentWhatsapp":next["whatsapp"],"profile":next}),
        candidates,
    )))
}

#[cfg(test)]
mod profile_sync_tests {
    use super::*;
    #[test]
    fn timed_receipt_preserves_edit_time() {
        let op = json!({"kind":"profile-v1","editTime":"2026-01-01T00:00:00Z","id":"123e4567-e89b-42d3-a456-426614174000","studentId":"123e4567-e89b-42d3-a456-426614174001","clientTime":"2026-01-01T00:00:00Z","expected":{"firstName":" A "},"changes":{"firstName":" B "}});
        let (_, _, serialized) = profile_input("subject", &op, 2026).unwrap();
        assert_eq!(
            serialized,
            r#"{"subject":"subject","operation":{"kind":"profile-v1","editTime":"2026-01-01T00:00:00Z","id":"123e4567-e89b-42d3-a456-426614174000","studentId":"123e4567-e89b-42d3-a456-426614174001","clientTime":"2026-01-01T00:00:00Z","expected":{"firstName":"A"},"changes":{"firstName":"B"}}}"#
        );
    }
    #[test]
    fn normalized_receipt_matches_bun() {
        let op = json!({"kind":"profile-v1","id":"123e4567-e89b-42d3-a456-426614174000","studentId":"123e4567-e89b-42d3-a456-426614174001","clientTime":"2026-01-01T00:00:00Z","expected":{"location":" old ","firstName":" A ","whatsapp":" "},"changes":{"location":" new ","firstName":" B ","whatsapp":" 123 "}});
        let (_, _, serialized) = profile_input("subject", &op, 2026).unwrap();
        assert_eq!(
            serialized,
            r#"{"subject":"subject","operation":{"kind":"profile-v1","id":"123e4567-e89b-42d3-a456-426614174000","studentId":"123e4567-e89b-42d3-a456-426614174001","clientTime":"2026-01-01T00:00:00Z","expected":{"firstName":"A","whatsapp":null,"location":" old "},"changes":{"firstName":"B","whatsapp":"123","location":"new"}}}"#
        );
    }

    #[test]
    fn receipt_orders_contact_fields_after_existing_fields() {
        let op = json!({
            "kind": "profile-v1",
            "id": "123e4567-e89b-42d3-a456-426614174000",
            "studentId": "123e4567-e89b-42d3-a456-426614174001",
            "clientTime": "2026-01-01T00:00:00Z",
            "expected": {
                "otherPhoneLabel": " Neighbor ", "motherPhone": null, "fatherPhone": " 01001 ",
                "personalPhone": null, "otherPhone": null, "birthYear": null,
            },
            "changes": {
                "otherPhoneLabel": " Aunt ", "fatherPhone": null, "personalPhone": " 01002 ",
                "otherPhone": " 01003 ", "birthYear": 2010, "motherPhone": " 01004 ",
            },
        });
        let (_, _, serialized) = profile_input("subject", &op, 2026).unwrap();
        assert_eq!(
            serialized,
            r#"{"subject":"subject","operation":{"kind":"profile-v1","id":"123e4567-e89b-42d3-a456-426614174000","studentId":"123e4567-e89b-42d3-a456-426614174001","clientTime":"2026-01-01T00:00:00Z","expected":{"birthYear":null,"personalPhone":null,"fatherPhone":"01001","motherPhone":null,"otherPhone":null,"otherPhoneLabel":"Neighbor"},"changes":{"birthYear":2010,"personalPhone":"01002","fatherPhone":null,"motherPhone":"01004","otherPhone":"01003","otherPhoneLabel":"Aunt"}}}"#
        );
        let mut missing_expected = op;
        missing_expected["expected"]
            .as_object_mut()
            .unwrap()
            .remove("fatherPhone");
        assert!(matches!(
            profile_input("subject", &missing_expected, 2026),
            Err(Error::Invalid)
        ));
    }

    #[test]
    fn contact_patch_validates_each_field_and_preserves_omissions() {
        let label = "🌙".repeat(30);
        assert_eq!(
            contact_patch(&json!({
                "whatsapp": " primary ",
                "personalPhone": "   01001   ",
                "fatherPhone": null,
                "otherPhone": " ",
                "otherPhoneLabel": format!(" {label} "),
            }))
            .unwrap(),
            json!({"personalPhone":"01001","fatherPhone":null,"otherPhone":null,"otherPhoneLabel":label}),
        );
        for invalid in [
            json!({"motherPhone": 123}),
            json!({"otherPhone": "1".repeat(41)}),
            json!({"otherPhoneLabel": "🌙".repeat(31)}),
        ] {
            assert!(matches!(contact_patch(&invalid), Err(Error::Invalid)));
        }
    }
}
