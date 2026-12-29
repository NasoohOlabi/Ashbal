use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Write;
use tokio_postgres::{Row, Transaction};

type Error = Box<dyn std::error::Error + Send + Sync>;
pub(crate) const VISIBLE_LEDGER_EVENT: &str = "(e.payload->>'kind' = 'contact_receipt' AND e.payload = jsonb_build_object('kind', 'contact_receipt', 'fingerprint', e.payload->>'fingerprint') AND e.payload->>'fingerprint' ~ '^[a-f0-9]{64}$') IS NOT TRUE AND (e.payload->>'kind' IS NULL OR e.payload->>'kind' NOT IN ('memorization', 'memorization_correction', 'memorization_receipt', 'manual_points', 'cst'))";
pub(crate) const PACKED_LEDGER_PAYLOAD: &str = "e.payload, e.payload_packed,
    CASE WHEN e.payload_packed THEN e.student_id::text END AS packed_student_id,
    CASE WHEN e.payload_packed THEN e.enrollment_id::text END AS packed_enrollment_id";

#[derive(Debug)]
pub(crate) struct InvalidData;

impl std::fmt::Display for InvalidData {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("invalid notebook data")
    }
}

impl std::error::Error for InvalidData {}

pub(crate) fn js_trim(value: &str) -> &str {
    value.trim_matches(|character: char| {
        (character.is_whitespace() && character != '\u{0085}') || character == '\u{feff}'
    })
}

pub(crate) fn valid_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    (s == "00000000-0000-0000-0000-000000000000" || s == "ffffffff-ffff-ffff-ffff-ffffffffffff")
        || b.len() == 36
            && b.iter().enumerate().all(|(i, c)| {
                if [8, 13, 18, 23].contains(&i) {
                    *c == b'-'
                } else {
                    c.is_ascii_hexdigit()
                }
            })
            && matches!(b[14], b'1'..=b'8')
            && matches!(b[19], b'8' | b'9' | b'a' | b'b' | b'A' | b'B')
}
pub(crate) fn date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10
        || b[4] != b'-'
        || b[7] != b'-'
        || !b
            .iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
    {
        return false;
    }
    let year: u32 = s[0..4].parse().unwrap_or(0);
    let month: usize = s[5..7].parse().unwrap_or(0);
    let day: u32 = s[8..10].parse().unwrap_or(0);
    let days = [
        0,
        31,
        if year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400)) {
            29
        } else {
            28
        },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    month > 0 && month <= 12 && day > 0 && day <= days[month]
}
pub(crate) fn iso_datetime(value: &str) -> bool {
    let Some((day, time)) = value.strip_suffix('Z').and_then(|v| v.split_once('T')) else {
        return false;
    };
    let (clock, fraction) = time.split_once('.').unwrap_or((time, "0"));
    if !date(day) || fraction.is_empty() || !fraction.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let mut sections = clock.split(':');
    [23, 59, 59].into_iter().all(|max| {
        sections.next().is_some_and(|section| {
            section.len() == 2
                && section.bytes().all(|b| b.is_ascii_digit())
                && section.parse::<u8>().is_ok_and(|n| n <= max)
        })
    }) && sections.next().is_none()
}

fn str_field<'a>(v: &'a Value, key: &str) -> Result<&'a str, InvalidData> {
    v.get(key).and_then(Value::as_str).ok_or(InvalidData)
}
fn bounded(s: &str, min: usize, max: usize) -> bool {
    let n = s.encode_utf16().count();
    n >= min && n <= max
}
fn clean<'a>(v: &'a Value, key: &str, min: usize, max: usize) -> Result<&'a str, InvalidData> {
    let s = js_trim(str_field(v, key)?);
    if bounded(s, min, max) {
        Ok(s)
    } else {
        Err(InvalidData)
    }
}
fn id(s: &str) -> Result<&str, InvalidData> {
    if valid_uuid(s) {
        Ok(s)
    } else {
        Err(InvalidData)
    }
}
#[derive(Clone, Copy)]
struct PackedIds<'a> {
    student_id: &'a str,
    enrollment_id: Option<&'a str>,
}

// Keep the field order of serde_json::Value's maps for the existing response encoding.
#[derive(Serialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub(crate) enum Payload<'a> {
    Student {
        active: bool,
        group: &'a str,
        kind: &'a str,
        name: &'a str,
        student_id: &'a str,
    },
    Attendance {
        date: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        enrollment_id: Option<&'a str>,
        kind: &'a str,
        status: Option<&'a str>,
        student_id: &'a str,
    },
    Note {
        date: &'a str,
        kind: &'a str,
        student_id: &'a str,
        tags: Vec<&'a str>,
        text: &'a str,
    },
    Reversal {
        kind: &'a str,
        reason: &'a str,
        target_id: &'a str,
    },
}

fn payload<'a>(v: &'a Value, packed: Option<PackedIds<'a>>) -> Result<Payload<'a>, InvalidData> {
    let kind = str_field(v, "kind")?;
    let student = || match packed {
        Some(ids) => Ok(ids.student_id),
        None => str_field(v, "studentId"),
    };
    match kind {
        "student" => Ok(Payload::Student {
            active: v
                .get("active")
                .and_then(Value::as_bool)
                .ok_or(InvalidData)?,
            group: clean(v, "group", 0, 100)?,
            kind,
            name: clean(v, "name", 1, 200)?,
            student_id: id(student()?)?,
        }),
        "attendance" => {
            let day = str_field(v, "date")?;
            if !date(day) {
                return Err(InvalidData);
            }
            let status = match v.get("status").ok_or(InvalidData)? {
                Value::Null => None,
                Value::String(status)
                    if matches!(
                        status.as_str(),
                        "present" | "absent" | "excused" | "early" | "late"
                    ) =>
                {
                    Some(status.as_str())
                }
                _ => return Err(InvalidData),
            };
            let enrollment_id = match packed {
                Some(ids) => Some(id(ids.enrollment_id.ok_or(InvalidData)?)?),
                None => v
                    .get("enrollmentId")
                    .map(|value| id(value.as_str().ok_or(InvalidData)?))
                    .transpose()?,
            };
            Ok(Payload::Attendance {
                date: day,
                enrollment_id,
                kind,
                status,
                student_id: id(student()?)?,
            })
        }
        "note" => {
            let student = student()?;
            let day = str_field(v, "date")?;
            let tags = v.get("tags").and_then(Value::as_array).ok_or(InvalidData)?;
            if !(student.is_empty() || valid_uuid(student))
                || !date(day)
                || !(1..=20).contains(&tags.len())
            {
                return Err(InvalidData);
            }
            let mut cleaned = Vec::with_capacity(tags.len());
            for tag in tags {
                let s = js_trim(tag.as_str().ok_or(InvalidData)?);
                if !bounded(s, 1, 60) {
                    return Err(InvalidData);
                }
                cleaned.push(s);
            }
            Ok(Payload::Note {
                date: day,
                kind,
                student_id: student,
                tags: cleaned,
                text: clean(v, "text", 1, 10000)?,
            })
        }
        "reversal" => Ok(Payload::Reversal {
            kind,
            reason: clean(v, "reason", 1, 1000)?,
            target_id: id(str_field(v, "targetId")?)?,
        }),
        _ => Err(InvalidData),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Event<'a> {
    actor: &'a str,
    client_time: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    edit_time: Option<&'a str>,
    pub(crate) id: &'a str,
    pub(crate) payload: Payload<'a>,
    received_at: &'a str,
}

#[cfg(test)]
impl<'a> Event<'a> {
    pub(crate) fn fixture(id: &'a str, payload: Payload<'a>) -> Self {
        Self {
            actor: "Fixture teacher",
            client_time: "2026-01-01T14:00:00.000Z",
            edit_time: None,
            id,
            payload,
            received_at: "2026-01-01T14:00:00.000Z",
        }
    }
}

fn event<'a>(
    event_id: &'a str,
    actor: &'a str,
    client_time: &'a str,
    received_at: &'a str,
    edit_time: Option<&'a str>,
    raw: &'a Value,
    packed: Option<PackedIds<'a>>,
) -> Result<Event<'a>, InvalidData> {
    let actor = js_trim(actor);
    if !bounded(actor, 1, 100)
        || !iso_datetime(client_time)
        || edit_time.is_some_and(|time| !iso_datetime(time))
    {
        return Err(InvalidData);
    }
    Ok(Event {
        actor,
        client_time,
        edit_time,
        id: id(event_id)?,
        payload: payload(raw, packed)?,
        received_at,
    })
}

pub(crate) fn decode_input(input: &Value) -> Result<Value, InvalidData> {
    let edit_time = input
        .get("editTime")
        .map(|value| value.as_str().ok_or(InvalidData))
        .transpose()?;
    serde_json::to_value(event(
        str_field(input, "id")?,
        str_field(input, "actor")?,
        str_field(input, "clientTime")?,
        str_field(input, "receivedAt")?,
        edit_time,
        input.get("payload").ok_or(InvalidData)?,
        None,
    )?)
    .map_err(|_| InvalidData)
}

fn row_event<'a>(
    row: &'a Row,
    raw: &'a Value,
    packed: Option<PackedIds<'a>>,
) -> Result<Event<'a>, Error> {
    Ok(event(
        row.try_get("id")?,
        row.try_get("actor")?,
        row.try_get("client_time")?,
        row.try_get("received_at")?,
        None,
        raw,
        packed,
    )?)
}

pub(crate) fn decode_event(row: &Row) -> Result<Value, Error> {
    let raw: Value = row.try_get("payload")?;
    Ok(serde_json::to_value(row_event(row, &raw, None)?)?)
}

pub(crate) fn packed_row_event<'a>(row: &'a Row, raw: &'a Value) -> Result<Event<'a>, Error> {
    let packed = if row.try_get("payload_packed")? {
        Some(PackedIds {
            student_id: row.try_get("packed_student_id")?,
            enrollment_id: row.try_get("packed_enrollment_id")?,
        })
    } else {
        None
    };
    row_event(row, raw, packed)
}

pub(crate) fn write_notebook_event(out: &mut impl Write, row: &Row) -> Result<(), Error> {
    let raw: Value = row.try_get("payload")?;
    serde_json::to_writer(out, &packed_row_event(row, &raw)?)?;
    Ok(())
}

pub(crate) fn project(events: &[Value], courses: &HashMap<String, String>) -> Vec<Value> {
    let mut unique: HashMap<&str, &Value> = HashMap::new();
    let mut ordered = Vec::new();
    let mut reversed = HashSet::new();
    for event in events {
        let event_id = event["id"].as_str().unwrap();
        if unique.contains_key(event_id) {
            continue;
        }
        let p = &event["payload"];
        if p["kind"] == "reversal"
            && let Some(target_id) = p["targetId"].as_str()
            && unique
                .get(target_id)
                .is_some_and(|target| target["payload"]["kind"] != "reversal")
        {
            reversed.insert(target_id);
        }
        unique.insert(event_id, event);
        ordered.push(event);
    }
    let mut versions: Vec<Value> = Vec::new();
    let mut indices = HashMap::new();
    for event in ordered {
        let p = &event["payload"];
        if p["kind"] != "attendance" || reversed.contains(event["id"].as_str().unwrap()) {
            continue;
        }
        let key = (
            p["studentId"].as_str().unwrap(),
            p.get("enrollmentId").and_then(Value::as_str).unwrap_or(""),
            p["date"].as_str().unwrap(),
        );
        let status = p["status"].as_str();
        let mut entry = if let Some(status) = status {
            json!({"date":key.2,"status":if status == "early" || status == "late" {"present"} else {status}})
        } else {
            Value::Null
        };
        if !entry.is_null() && !key.1.is_empty() {
            entry["enrollmentId"] = key.1.into();
            entry["course"] = courses.get(key.1).map_or(Value::Null, |name| json!(name));
        }
        if let Some(&index) = indices.get(&key) {
            versions[index] = entry
        } else {
            indices.insert(key, versions.len());
            versions.push(entry)
        }
    }
    versions.into_iter().filter(|v| !v.is_null()).collect()
}
pub(crate) async fn student_attendance(
    tx: &Transaction<'_>,
    student_id: &str,
    name: &str,
    group: &str,
) -> Result<Value, Error> {
    let sql = format!(
        "SELECT e.id::text AS id, e.actor::text AS actor, to_char(e.client_time AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS client_time, to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS received_at, wartaq_event_payload(e.payload, e.payload_packed, e.student_id, e.enrollment_id) AS payload FROM events e WHERE e.student_id = $1::text::uuid AND {VISIBLE_LEDGER_EVENT} ORDER BY e.sequence"
    );
    let rows = tx.query(&sql, &[&student_id]).await?;
    let events = rows
        .iter()
        .map(decode_event)
        .collect::<Result<Vec<_>, _>>()?;
    let rows = tx.query("SELECT ce.id::text AS id, c.name FROM course_enrollments ce JOIN courses c ON c.id = ce.course_id WHERE ce.student_id = $1::text::uuid", &[&student_id]).await?;
    let mut courses = HashMap::new();
    for row in rows {
        courses.insert(row.try_get("id")?, row.try_get("name")?);
    }
    Ok(
        json!({"student":{"studentId":student_id,"name":name,"group":group},"attendance":project(&events,&courses)}),
    )
}

pub(crate) async fn attach_student_courses(
    tx: &Transaction<'_>,
    student_id: &str,
    body: &mut Value,
    session_dates: BTreeMap<String, Vec<String>>,
) -> Result<(), Error> {
    let rows = tx
        .query(
            "SELECT course_id, name, open, flagged, enrollment_id, points_enabled, enrolled FROM (SELECT c.id::text AS course_id, c.name, c.open, c.points_enabled, (c.global_default AND c.open) AS flagged, ce.id::text AS enrollment_id, ce.active AS enrolled FROM course_enrollments ce JOIN courses c ON c.id = ce.course_id WHERE ce.student_id = $1::text::uuid UNION ALL SELECT c.id::text, c.name, c.open, c.points_enabled, true, NULL::text, false FROM courses c WHERE c.global_default AND c.open AND NOT EXISTS (SELECT 1 FROM course_enrollments ce WHERE ce.course_id = c.id AND ce.student_id = $1::text::uuid)) listed ORDER BY name, course_id",
            &[&student_id],
        )
        .await?;
    let mut enrollment_courses = HashMap::new();
    let mut courses = Vec::with_capacity(rows.len());
    for row in &rows {
        let course_id: String = row.get("course_id");
        let name: String = row.get("name");
        if let Some(enrollment_id) = row.get::<_, Option<String>>("enrollment_id") {
            enrollment_courses.insert(enrollment_id, (course_id.clone(), name.clone()));
        }
        let mut course = json!({
            "id": course_id,
            "name": name,
            "open": row.get::<_, bool>("open"),
            "enrolled": row.get::<_, bool>("enrolled"),
        });
        if !row.get::<_, bool>("points_enabled") {
            course["pointsEnabled"] = json!(false);
        }
        if row.get::<_, bool>("flagged") {
            course["globalDefault"] = json!(true);
        }
        courses.push(course);
    }
    if let Some(entries) = body.get_mut("attendance").and_then(Value::as_array_mut) {
        for entry in entries.iter_mut() {
            if let Some((course_id, _)) = entry
                .get("enrollmentId")
                .and_then(Value::as_str)
                .and_then(|id| enrollment_courses.get(id))
            {
                entry["courseId"] = json!(course_id);
            }
        }
        let recorded: HashSet<_> = entries
            .iter()
            .filter_map(|entry| Some((entry["enrollmentId"].as_str()?, entry["date"].as_str()?)))
            .collect();
        let mut inferred = Vec::new();
        for (enrollment_id, dates) in session_dates {
            let Some((course_id, name)) = enrollment_courses.get(&enrollment_id) else {
                continue;
            };
            for date in dates {
                if !recorded.contains(&(enrollment_id.as_str(), date.as_str())) {
                    inferred.push(json!({
                        "date": date,
                        "status": "absent",
                        "enrollmentId": enrollment_id,
                        "course": name,
                        "courseId": course_id,
                    }));
                }
            }
        }
        entries.extend(inferred);
    }
    body["courses"] = Value::Array(courses);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packed_attendance_stream_matches_canonical_json() {
        let student = "00000000-0000-4000-8000-000000000001";
        let enrollment = "00000000-0000-4000-8000-000000000002";
        let event_id = "00000000-0000-4000-8000-000000000003";
        let time = "2026-01-01T14:00:00.000Z";
        let day = "2026-01-01";
        let packed = PackedIds {
            student_id: student,
            enrollment_id: Some(enrollment),
        };
        for status in [json!("late"), json!("early"), json!("excused"), Value::Null] {
            let raw = json!({"kind":"attendance","date":day,"status":status});
            let expected = json!({
                "actor": "Fixture teacher",
                "clientTime": time,
                "id": event_id,
                "payload": {
                    "date": day,
                    "enrollmentId": enrollment,
                    "kind": "attendance",
                    "status": status,
                    "studentId": student,
                },
                "receivedAt": time,
            });
            let validated = event(
                event_id,
                " Fixture teacher ",
                time,
                time,
                None,
                &raw,
                Some(packed),
            )
            .unwrap();
            assert_eq!(
                serde_json::to_string(&validated).unwrap(),
                expected.to_string()
            );
            let mut legacy = expected;
            legacy["payload"]
                .as_object_mut()
                .unwrap()
                .remove("enrollmentId");
            legacy["editTime"] = json!(time);
            assert_eq!(decode_input(&legacy).unwrap(), legacy);
        }
        assert!(payload(&json!({"kind":"attendance","date":day}), Some(packed)).is_err());
        let raw = json!({"kind":"attendance","date":day,"status":null});
        assert!(
            payload(
                &raw,
                Some(PackedIds {
                    enrollment_id: None,
                    ..packed
                })
            )
            .is_err()
        );
    }

    #[test]
    fn projection_resolves_reversals_clears_and_scopes() {
        let e = |id: &str, payload: Value| json!({"id":id,"payload":payload});
        let mark = |status: Value, enrollment: Option<&str>| {
            let mut p =
                json!({"kind":"attendance","studentId":"s","date":"2026-01-01","status":status});
            if let Some(enrollment) = enrollment {
                p["enrollmentId"] = enrollment.into()
            }
            p
        };
        let events = vec![
            e("1", mark(json!("late"), None)),
            e("2", mark(json!("absent"), None)),
            e("3", json!({"kind":"reversal","targetId":"2"})),
            e("4", mark(json!("excused"), Some("c"))),
            e("5", mark(Value::Null, Some("c"))),
            e("6", json!({"kind":"reversal","targetId":"5"})),
            e("7", json!({"kind":"note","text":"private"})),
        ];
        assert_eq!(
            project(&events, &HashMap::from([("c".into(), "Course".into())])),
            vec![
                json!({"date":"2026-01-01","status":"present"}),
                json!({"date":"2026-01-01","status":"excused","enrollmentId":"c","course":"Course"})
            ]
        );
        assert!(
            payload(
                &json!({"kind":"attendance","studentId":"bad","date":"2026-01-01","status":"present"}),
                None
            )
            .is_err()
        );
    }
}
