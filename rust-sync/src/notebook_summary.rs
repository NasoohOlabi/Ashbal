use crate::access::Grant;
use crate::ledger::{InvalidData, PACKED_LEDGER_PAYLOAD, Payload, packed_row_event, valid_uuid};
use futures_util::TryStreamExt;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use tokio_postgres::Transaction;

type Error = Box<dyn std::error::Error + Send + Sync>;

/// Serialize straight to the response encoder, preserving the original field order.
/// Rows contain student index, optional enrollment index and date index * 3 + status.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Summary {
    dates: Vec<String>,
    enrollments: Vec<String>,
    marks: Vec<(usize, Option<usize>, Vec<usize>)>,
    notes: Vec<(usize, u64)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    received_minutes: Option<Vec<Vec<i64>>>,
    students: Vec<String>,
}

pub(crate) async fn summary(
    tx: &Transaction<'_>,
    grant: &Grant,
    course_id: Option<&str>,
    all_courses: bool,
) -> Result<Summary, Error> {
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

#[derive(Default)]
struct Mark {
    status: Option<u8>,
    received_minute: i64,
}

/// A sparse attendance table for reverse-sequence reads. Keep one copy of each
/// student/enrollment pair and each date, even across years of attendance.
#[derive(Default)]
pub(crate) struct AttendanceByDate<T> {
    rows: BTreeMap<(String, Option<String>), usize>,
    days: BTreeMap<String, HashMap<usize, T>>,
}

impl<T> AttendanceByDate<T> {
    /// The first unreversed entry wins, including a clear.
    pub(crate) fn record_first(
        &mut self,
        student: &str,
        enrollment: Option<&str>,
        date: &str,
        value: T,
    ) -> bool {
        let key = (student.to_owned(), enrollment.map(str::to_owned));
        let next_row = self.rows.len();
        let row = *self.rows.entry(key).or_insert(next_row);
        let day = self.days.entry(date.to_owned()).or_default();
        if let std::collections::hash_map::Entry::Vacant(slot) = day.entry(row) {
            slot.insert(value);
            true
        } else {
            false
        }
    }
}

#[derive(Default)]
struct Fold {
    reversed: HashSet<String>,
    attendance: AttendanceByDate<Mark>,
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
                let status = match status {
                    Some("present" | "early" | "late") => Some(0),
                    Some("absent") => Some(1),
                    Some("excused") => Some(2),
                    _ => None,
                };
                self.attendance.record_first(
                    student_id,
                    enrollment_id,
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

    fn finish(self, include_received_minutes: bool) -> Summary {
        let AttendanceByDate { mut rows, days } = self.attendance;
        let mut dates = Vec::new();
        let mut codes = vec![Vec::new(); rows.len()];
        let mut minutes = include_received_minutes.then(|| vec![Vec::new(); rows.len()]);
        // Visiting days in order also orders each row, independently of the
        // scan order. A day or row containing only clears has no output index.
        for (date, cells) in days {
            let mut used = false;
            for (row, mark) in cells {
                if let Some(status) = mark.status {
                    used = true;
                    codes[row].push(dates.len() * 3 + usize::from(status));
                    if let Some(minutes) = &mut minutes {
                        minutes[row].push(mark.received_minute);
                    }
                }
            }
            if used {
                dates.push(date);
            }
        }
        rows.retain(|_, index| !codes[*index].is_empty());
        let students: Vec<_> = rows
            .keys()
            .map(|(student, _)| student.clone())
            .chain(self.notes.keys().cloned())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let enrollments: Vec<_> = rows
            .keys()
            .filter_map(|(_, enrollment)| enrollment.clone())
            .collect::<BTreeSet<_>>()
            .into_iter()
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
        let received_minutes = minutes.map(|mut minutes| {
            rows.values()
                .map(|&row| std::mem::take(&mut minutes[row]))
                .collect()
        });
        let marks: Vec<_> = rows
            .into_iter()
            .map(|((student, enrollment), row)| {
                (
                    student_indices[&student],
                    enrollment.as_ref().map(|id| enrollment_indices[id]),
                    std::mem::take(&mut codes[row]),
                )
            })
            .collect();
        let notes: Vec<_> = self
            .notes
            .into_iter()
            .map(|(student, count)| (student_indices[&student], count))
            .collect();
        Summary {
            dates,
            students,
            enrollments,
            marks,
            notes,
            received_minutes,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sparse_rows_sort_by_identity_and_skip_cleared_dates_and_enrollments() {
        let mut fold = Fold::default();
        // Reverse sequence differs from both day and row order.
        for (minute, student_id, enrollment_id, date, status) in [
            (9, "z", Some("a"), "2026-03-01", Some("excused")),
            (8, "a", Some("b"), "2026-03-03", Some("present")),
            (7, "x", Some("only-clear"), "2026-03-02", None),
            (6, "x", Some("only-clear"), "2026-03-02", Some("present")),
            (5, "a", None, "2026-03-01", Some("absent")),
            (4, "a", Some("b"), "2026-03-01", Some("late")),
            (3, "a", Some("b"), "2026-03-03", Some("absent")),
        ] {
            fold.push(
                "mark",
                Payload::Attendance {
                    kind: "attendance",
                    student_id,
                    enrollment_id,
                    date,
                    status,
                },
                minute,
            );
        }
        fold.push(
            "note",
            Payload::Note {
                kind: "note",
                student_id: "only-note",
                date: "2026-03-02",
                tags: vec!["practice"],
                text: "Fixture",
            },
            2,
        );
        assert_eq!(fold.attendance.rows.len(), 4);
        assert_eq!(fold.attendance.days.len(), 3);
        assert_eq!(
            serde_json::to_value(fold.finish(true)).unwrap(),
            json!({
                "dates": ["2026-03-01", "2026-03-03"],
                "enrollments": ["a", "b"],
                "students": ["a", "only-note", "z"],
                "marks": [[0, null, [1]], [0, 1, [0, 3]], [2, 0, [2]]],
                "receivedMinutes": [[5], [4, 8], [9]],
                "notes": [[1, 1]],
            })
        );
    }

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
            assert_eq!(
                serde_json::to_value(fold.finish(include_received_minutes)).unwrap(),
                expected
            );
        }
    }
}
