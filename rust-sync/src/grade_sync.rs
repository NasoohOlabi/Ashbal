use crate::{access::Grant, writes::Error};
use sanad_core::{
    sync::{self, FieldDecision, ReceiptDecision},
    wire,
};
use serde_json::{Value, json};

const GRADE_FIELDS: [&str; 3] = ["practical", "theory", "notes"];

fn keys(v: &Value, names: &[&str]) -> bool {
    v.as_object()
        .is_some_and(|o| o.keys().all(|k| names.contains(&k.as_str())))
}
fn grant(v: &Value) -> bool {
    keys(v, &["id", "expiresAt"])
        && v["id"].as_str().is_some_and(crate::ledger::valid_uuid)
        && (v.get("expiresAt").is_some_and(Value::is_null)
            || v["expiresAt"]
                .as_str()
                .is_some_and(wire::iso_datetime_allow_year_zero))
}
fn operation(v: &Value) -> bool {
    if !keys(
        v,
        &["kind", "requestId", "editTime", "id", "grant", "fields"],
    ) || v["kind"] != "grade-edit"
        || !v["requestId"]
            .as_str()
            .is_some_and(crate::ledger::valid_uuid)
        || !v["id"].as_str().is_some_and(crate::ledger::valid_uuid)
        || v.get("editTime")
            .is_some_and(|t| !t.as_str().is_some_and(wire::iso_datetime_allow_year_zero))
        || !grant(&v["grant"])
    {
        return false;
    }
    let f = &v["fields"];
    if !keys(f, &GRADE_FIELDS) || f.as_object().is_none_or(|o| o.is_empty()) {
        return false;
    }
    GRADE_FIELDS.iter().all(|name| {
        f.get(name).is_none_or(|c| {
            keys(c, &["previous", "next"])
                && ["previous", "next"].iter().all(|k| {
                    c.get(k).is_some_and(|x| {
                        if *name == "notes" {
                            x.is_string()
                        } else {
                            x.is_null() || x.as_f64().is_some_and(|n| (0.0..=100.0).contains(&n))
                        }
                    })
                })
        })
    })
}
fn fingerprint_input(subject: &str, op: &Value) -> String {
    if let Some(input) = wire::edit_fingerprint_input(subject, op, &GRADE_FIELDS) {
        return input;
    }

    // Existing Ashbal receipts also accept year-zero edit times and grant
    // expiries. Keep their original wire text when Sanad rejects those dates.
    let encoded = |value: &Value| wire::encoded_scalar(value).expect("validated grade scalar");
    let g = &op["grant"];
    let mut fields = Vec::new();
    for name in GRADE_FIELDS {
        if let Some(c) = op["fields"].get(name) {
            fields.push(format!(
                "\"{}\":{{\"previous\":{},\"next\":{}}}",
                name,
                encoded(&c["previous"]),
                encoded(&c["next"])
            ));
        }
    }
    format!(
        "[{},{{\"kind\":\"grade-edit\",\"requestId\":{},{}\"id\":{},\"grant\":{{\"id\":{},\"expiresAt\":{}}},\"fields\":{{{}}}}}]",
        encoded(&json!(subject)),
        encoded(&op["requestId"]),
        op.get("editTime").map_or_else(String::new, |time| format!(
            "\"editTime\":{},",
            encoded(time)
        )),
        encoded(&op["id"]),
        encoded(&g["id"]),
        encoded(&g["expiresAt"]),
        fields.join(",")
    )
}

fn grade_field_decision(name: &str, current: &Value, change: &Value) -> FieldDecision {
    let previous = &change["previous"];
    let next = &change["next"];
    if name == "notes" {
        sync::field_decision(current, previous, next)
    } else {
        sync::field_decision(&current.as_f64(), &previous.as_f64(), &next.as_f64())
    }
}

pub(crate) async fn apply(
    tx: &tokio_postgres::Transaction<'_>,
    subject: &str,
    access: &Grant,
    input: &Value,
) -> Result<Option<Value>, Error> {
    let (op, submitted) = if operation(input) {
        (input, &input["grant"])
    } else if keys(input, &["kind", "operation", "grant"])
        && input["kind"] == "recover-grade-edit"
        && operation(&input["operation"])
        && grant(&input["grant"])
    {
        (&input["operation"], &input["grant"])
    } else {
        return Ok(None);
    };
    let request = op["requestId"].as_str().unwrap();
    if !sync::recovered_grant_matches(
        &op["grant"]["id"].as_str(),
        &submitted["id"].as_str(),
        submitted["expiresAt"].as_str().as_ref(),
        &Some(access.id()),
        access.expires_at().as_ref(),
    ) {
        return Ok(Some(json!({"status":"blocked"})));
    }
    let id = op["id"].as_str().unwrap();
    let fingerprint = wire::receipt_fingerprint(&fingerprint_input(subject, op));
    // Older Ashbal writers hash the submitted text, including UUID casing.
    sync::lock_ordered_keys(tx, &[format!("grade-sync:{request}")], 0).await?;
    let existing = sync::find_receipt(
        tx,
        "SELECT fingerprint FROM grade_sync_receipts WHERE request_id = $1::text::uuid",
        request,
    )
    .await?;
    match sync::receipt_decision(existing.as_ref(), &fingerprint) {
        ReceiptDecision::Replay => return Ok(Some(json!({"status":"accepted"}))),
        ReceiptDecision::Conflict => return Ok(Some(json!({"status":"blocked"}))),
        ReceiptDecision::New => {}
    }
    let Some(row) = tx.query_opt("SELECT practical::float8, theory::float8, notes FROM course_enrollments WHERE id = $1::text::uuid FOR UPDATE", &[&id]).await? else { return Ok(Some(json!({"status":"blocked"}))) };
    let practical: Option<f64> = row.get(0);
    let theory: Option<f64> = row.get(1);
    let notes: String = row.get(2);
    let current = json!({"practical": practical, "theory": theory, "notes": notes});
    let mut changes = [None; 3];
    for (name, value) in GRADE_FIELDS.into_iter().zip(&mut changes) {
        if let Some(change) = op["fields"].get(name) {
            match grade_field_decision(name, &current[name], change) {
                FieldDecision::Apply => *value = Some(&change["next"]),
                FieldDecision::AlreadyApplied => {}
                FieldDecision::Conflict => {
                    return Ok(Some(json!({"status":"conflict", "current":current})));
                }
            }
        }
    }
    let [practical, theory, notes] = changes;
    if changes.iter().any(Option::is_some) {
        tx.query_one("SELECT set_config('wartaq.edit_time', '', true), set_config('wartaq.edit_id', $1, true)", &[&request]).await?;
        // Keep untouched numeric values in PostgreSQL at their original precision.
        let score = |value: Option<&Value>| {
            value
                .filter(|v| !v.is_null())
                .and_then(wire::encoded_scalar)
        };
        tx.execute(
            "UPDATE course_enrollments
             SET practical = CASE WHEN $2 THEN $3::text::numeric ELSE practical END,
                 theory = CASE WHEN $4 THEN $5::text::numeric ELSE theory END,
                 notes = COALESCE($6, notes)
             WHERE id = $1::text::uuid",
            &[
                &id,
                &practical.is_some(),
                &score(practical),
                &theory.is_some(),
                &score(theory),
                &notes.and_then(Value::as_str),
            ],
        )
        .await?;
    }
    sync::insert_receipt(
        tx,
        "INSERT INTO grade_sync_receipts (request_id, fingerprint) VALUES ($1::text::uuid, $2)",
        request,
        &fingerprint,
    )
    .await?;
    Ok(Some(json!({"status":"accepted"})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamped_fingerprint_matches_parsed_typescript_operation() {
        let mut op = json!({
            "kind": "grade-edit", "requestId": "00000000-0000-4000-8000-000000000001",
            "editTime": "2026-11-27T12:00:00.000Z", "id": "00000000-0000-4000-8000-000000000002",
            "grant": {"id": "00000000-0000-4000-8000-000000000003", "expiresAt": null},
            "fields": {"notes": {"previous": "old", "next": "new"}, "practical": {"previous": 1, "next": 2}}
        });
        assert!(operation(&op));
        assert_eq!(
            fingerprint_input("subject", &op),
            "[\"subject\",{\"kind\":\"grade-edit\",\"requestId\":\"00000000-0000-4000-8000-000000000001\",\"editTime\":\"2026-11-27T12:00:00.000Z\",\"id\":\"00000000-0000-4000-8000-000000000002\",\"grant\":{\"id\":\"00000000-0000-4000-8000-000000000003\",\"expiresAt\":null},\"fields\":{\"practical\":{\"previous\":1,\"next\":2},\"notes\":{\"previous\":\"old\",\"next\":\"new\"}}}]"
        );
        op["editTime"] = Value::Null;
        assert!(!operation(&op));
    }

    #[test]
    fn legacy_grade_fingerprint_preserves_wire_numbers_strings_and_uuid_spelling() {
        let op = json!({
            "kind": "grade-edit",
            "requestId": "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
            "id": "00000000-0000-4000-8000-000000000002",
            "grant": {
                "id": "00000000-0000-4000-8000-000000000003",
                "expiresAt": "2026-11-27T12:00:00.012300Z"
            },
            "fields": {
                "notes": {"previous": "old\n\u{1f408}", "next": "new"},
                "theory": {"previous": null, "next": 99.75},
                "practical": {"previous": -0.0, "next": 1e-7}
            }
        });
        assert!(operation(&op));
        let input = fingerprint_input("subject", &op);
        assert_eq!(
            wire::receipt_fingerprint(&input),
            "9c400a5791f2e8a1f0a9bb1458165da620744fd80c044c0f93fca64566111213"
        );

        let mut year_zero = op.clone();
        year_zero["editTime"] = json!("0000-02-29T12:25:00.00Z");
        year_zero["grant"]["expiresAt"] = json!("0000-01-01T00:00:00Z");
        assert!(operation(&year_zero));
        assert_eq!(
            wire::receipt_fingerprint(&fingerprint_input("subject", &year_zero)),
            "77de4902fffec32d4326396e241c51fd605ef0af773a983a1da2b55c6a5c578f"
        );

        let change = &op["fields"]["practical"];
        assert_eq!(
            grade_field_decision("practical", &json!(0), change),
            FieldDecision::Apply
        );
        assert_eq!(
            grade_field_decision("practical", &json!(1e-7), change),
            FieldDecision::AlreadyApplied
        );
        assert_eq!(
            grade_field_decision("practical", &Value::Null, change),
            FieldDecision::Conflict
        );
    }
}
