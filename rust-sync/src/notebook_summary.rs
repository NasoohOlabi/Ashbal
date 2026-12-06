use crate::access::Grant;
use crate::ledger::{InvalidData, PACKED_LEDGER_PAYLOAD, Payload, packed_row_event, valid_uuid};
use futures_util::TryStreamExt;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use tokio_postgres::Transaction;

type Error = Box<dyn std::error::Error + Send + Sync>;

/// Exact surviving marks and note counts, without event identities or note contents.
/// Each marks row is [student index, enrollment index or null, marks].
/// Each mark is date index * 3 + status (present=0, absent=1, excused=2).
/// For summaries, receivedMinutes follows the same row and mark order.
/// Notes rows are [student index, count]. Dictionaries and rows are sorted.
pub(crate) async fn summary(
    tx: &Transaction<'_>,
    grant: &Grant,
    course_id: Option<&str>,
    all_courses: bool,
) -> Result<Value, Error> {
    if grant.is_student() || !grant.can_read() || course_id.is_some_and(|id| !valid_uuid(id)) {
        return Err(InvalidData.into());
    }
    let scope = if grant.all_students() {
        "true"
    } else {
        "s.active AND s.teacher_id = $1::text::uuid"
    };
    let sql = format!(
        r#"SELECT e.id::text AS id, e.actor::text AS actor,
        to_char(e.client_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS client_time,
        to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS received_at,
        CASE WHEN NOT $3 THEN floor(extract(epoch FROM e.received_at) / 60)::bigint END AS received_minute,
        {PACKED_LEDGER_PAYLOAD}
        FROM events e JOIN students s ON s.id=e.student_id
        LEFT JOIN course_enrollments ce ON ce.id=e.enrollment_id
        WHERE $1::text IS NOT NULL AND {scope} AND
          (e.payload->>'kind' IN ('reversal', 'note') OR
           (e.payload->>'kind' = 'attendance' AND
            ($3 OR ($2::text IS NULL AND e.enrollment_id IS NULL) OR ce.course_id=$2::text::uuid)))
        ORDER BY e.sequence DESC"#
    );
    let teacher_id = grant.id();
    let rows = tx
        .query_raw(
            &sql,
            [
                &teacher_id as &(dyn tokio_postgres::types::ToSql + Sync),
                &course_id,
                &all_courses,
            ],
        )
        .await?;
    futures_util::pin_mut!(rows);
    let mut fold = Fold::default();
    while let Some(row) = rows.try_next().await? {
        let raw = row.try_get("payload")?;
        let event = packed_row_event(&row, &raw)?;
        let received_minute = row
            .try_get::<_, Option<i64>>("received_minute")?
            .unwrap_or_default();
        fold.push(event.id, event.payload, received_minute);
    }
    Ok(fold.finish(!all_courses))
}

struct Mark {
    status: u8,
    received_minute: i64,
}

#[derive(Default)]
struct Fold {
    reversed: HashSet<String>,
    seen: HashSet<(String, Option<String>, String)>,
    marks: BTreeMap<(String, Option<String>), BTreeMap<String, Mark>>,
    notes: BTreeMap<String, u64>,
}

impl Fold {
    // Reverse database sequence: only a later reversal can cancel a target.
    fn push(&mut self, id: &str, payload: Payload<'_>, received_minute: i64) {
        if let Payload::Reversal { target_id, .. } = payload {
            self.reversed.insert(target_id.to_owned());
            return;
        }
        if self.reversed.contains(id) {
            return;
        }
        match payload {
            Payload::Note { student_id, .. } => {
                if !student_id.is_empty() {
                    *self.notes.entry(student_id.to_owned()).or_default() += 1;
                }
            }
            Payload::Attendance {
                student_id,
                enrollment_id,
                date,
                status,
                ..
            } => {
                let student = student_id.to_owned();
                let enrollment = enrollment_id.map(str::to_owned);
                let date = date.to_owned();
                if !self
                    .seen
                    .insert((student.clone(), enrollment.clone(), date.clone()))
                {
                    return;
                }
                let status = match status {
                    Some("present" | "early" | "late") => 0,
                    Some("absent") => 1,
                    Some("excused") => 2,
                    _ => return,
                };
                self.marks.entry((student, enrollment)).or_default().insert(
                    date,
                    Mark {
                        status,
                        received_minute,
                    },
                );
            }
            _ => {}
        }
    }

    fn finish(self, include_received_minutes: bool) -> Value {
        let dates: Vec<_> = self
            .marks
            .values()
            .flat_map(|marks| marks.keys().cloned())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let students: Vec<_> = self
            .marks
            .keys()
            .map(|(student, _)| student.clone())
            .chain(self.notes.keys().cloned())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let enrollments: Vec<_> = self
            .marks
            .keys()
            .filter_map(|(_, enrollment)| enrollment.clone())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let date_indices: HashMap<_, _> = dates
            .iter()
            .enumerate()
            .map(|(i, value)| (value, i))
            .collect();
        let student_indices: HashMap<_, _> = students
            .iter()
            .enumerate()
            .map(|(i, value)| (value, i))
            .collect();
        let enrollment_indices: HashMap<_, _> = enrollments
            .iter()
            .enumerate()
            .map(|(i, value)| (value, i))
            .collect();
        let received_minutes: Option<Vec<Vec<_>>> = include_received_minutes.then(|| {
            self.marks
                .values()
                .map(|days| days.values().map(|mark| mark.received_minute).collect())
                .collect()
        });
        let marks: Vec<_> = self
            .marks
            .into_iter()
            .map(|((student, enrollment), days)| {
                let marks: Vec<_> = days
                    .into_iter()
                    .map(|(date, mark)| date_indices[&date] * 3 + usize::from(mark.status))
                    .collect();
                json!([
                    student_indices[&student],
                    enrollment.as_ref().map(|id| enrollment_indices[id]),
                    marks
                ])
            })
            .collect();
        let notes: Vec<_> = self
            .notes
            .into_iter()
            .map(|(student, count)| json!([student_indices[&student], count]))
            .collect();
        let mut summary = json!({"dates": dates, "students": students, "enrollments": enrollments, "marks": marks, "notes": notes});
        if let Some(received_minutes) = received_minutes {
            summary["receivedMinutes"] = json!(received_minutes);
        }
        summary
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn folds_reversals_clears_notes_and_legacy_statuses() {
        let reversal = |target_id| Payload::Reversal {
            kind: "reversal",
            reason: "Fixture reversal",
            target_id,
        };
        let mark = |student_id, enrollment_id, date, status| Payload::Attendance {
            kind: "attendance",
            student_id,
            enrollment_id,
            date,
            status,
        };
        let note = || Payload::Note {
            kind: "note",
            student_id: "s",
            date: "2026-01-01",
            tags: vec!["follow-up"],
            text: "Fixture note",
        };
        let mut expected = json!({
            "dates": ["2026-01-01", "2026-01-02"],
            "students": ["s", "t"],
            "enrollments": ["e", "f"],
            "marks": [[0, 0, [0, 5]], [1, 1, [1]]],
            "notes": [[0, 1]]
        });
        for include_received_minutes in [false, true] {
            let mut fold = Fold::default();
            for (minute, id, payload) in [
                (60, "r1", reversal("clear")),
                (59, "r2", reversal("note2")),
                (58, "clear", mark("s", Some("e"), "2026-01-01", None)),
                (
                    57,
                    "other",
                    mark("t", Some("f"), "2026-01-01", Some("absent")),
                ),
                (
                    55,
                    "excused",
                    mark("s", Some("e"), "2026-01-02", Some("excused")),
                ),
                (54, "late", mark("s", Some("e"), "2026-01-01", Some("late"))),
                (
                    56,
                    "superseded",
                    mark("s", Some("e"), "2026-01-01", Some("absent")),
                ),
                (53, "clear2", mark("s", None, "2026-01-02", None)),
                (52, "old", mark("s", None, "2026-01-02", Some("absent"))),
                (51, "note2", note()),
                (50, "note1", note()),
            ] {
                fold.push(id, payload, minute);
            }
            if include_received_minutes {
                expected["receivedMinutes"] = json!([[54, 55], [57]]);
            }
            assert_eq!(fold.finish(include_received_minutes), expected);
        }
    }
}
