use crate::access::Grant;
use crate::ledger::{
    Event, InvalidData, PACKED_LEDGER_PAYLOAD, Payload, date as valid_date, packed_row_event,
    valid_uuid,
};
use futures_util::TryStreamExt;
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use tokio_postgres::Transaction;

type Error = Box<dyn std::error::Error + Send + Sync>;

/// Recent events and all-date attendance aggregates for the selected course.
/// Never persist the event slice as a complete notebook.
pub(crate) struct FocusEvents {
    pub(crate) events: Vec<Value>,
    /// Enrollment IDs with at least one effective non-null mark, including future dates.
    pub(crate) recorded_enrollment_ids: Vec<String>,
    pub(crate) present_counts_by_student_id: BTreeMap<String, usize>,
}

pub(crate) async fn events(
    tx: &Transaction<'_>,
    grant: &Grant,
    date: &str,
    course_id: Option<&str>,
) -> Result<FocusEvents, Error> {
    if grant.is_student()
        || !grant.can_read()
        || !valid_date(date)
        || course_id.is_some_and(|id| !valid_uuid(id))
    {
        return Err(InvalidData.into());
    }
    let scope = if grant.all_students() {
        "true"
    } else {
        "s.active AND s.teacher_id = $1::text::uuid"
    };
    let sql = format!(
        r#"SELECT e.sequence, e.id::text AS id, e.actor::text AS actor,
        to_char(e.client_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS client_time,
        to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS received_at,
        {PACKED_LEDGER_PAYLOAD}
        FROM events e JOIN students s ON s.id=e.student_id
        LEFT JOIN course_enrollments ce ON ce.id=e.enrollment_id
        WHERE $1::text IS NOT NULL AND {scope} AND (e.payload->>'kind' = 'reversal' OR
          (e.payload->>'kind' = 'attendance' AND
            (($2::text IS NULL AND e.enrollment_id IS NULL) OR ce.course_id=$2::text::uuid)))
        ORDER BY e.sequence DESC"#
    );
    let teacher_id = grant.id();
    let rows = tx
        .query_raw(
            &sql,
            [
                &teacher_id as &(dyn tokio_postgres::types::ToSql + Sync),
                &course_id,
            ],
        )
        .await?;
    futures_util::pin_mut!(rows);
    let mut fold = Fold::new(date);
    while let Some(row) = rows.try_next().await? {
        let raw = row.try_get("payload")?;
        fold.push(row.try_get("sequence")?, packed_row_event(&row, &raw)?)?;
    }
    Ok(fold.finish())
}

struct Fold<'a> {
    date: &'a str,
    reversed: HashSet<String>,
    seen: HashSet<(String, String, String)>,
    recent: BTreeMap<String, Vec<(i64, Value)>>,
    selected_clears: Vec<(i64, Value)>,
    recorded: HashSet<String>,
    present_counts_by_student_id: BTreeMap<String, usize>,
}

impl<'a> Fold<'a> {
    fn new(date: &'a str) -> Self {
        Self {
            date,
            reversed: HashSet::new(),
            seen: HashSet::new(),
            recent: BTreeMap::new(),
            selected_clears: Vec::new(),
            recorded: HashSet::new(),
            present_counts_by_student_id: BTreeMap::new(),
        }
    }

    // Input must be in descending database sequence order. A reversal only affects
    // an earlier event, so it cannot accidentally cancel a forward reference.
    fn push(&mut self, sequence: i64, event: Event<'_>) -> serde_json::Result<()> {
        if let Payload::Reversal { target_id, .. } = event.payload {
            self.reversed.insert(target_id.to_owned());
            return Ok(());
        }
        let Payload::Attendance {
            student_id,
            enrollment_id,
            date,
            status,
            ..
        } = event.payload
        else {
            return Ok(());
        };
        let enrollment = enrollment_id.unwrap_or("");
        if self.reversed.contains(event.id)
            || !self.seen.insert((
                student_id.to_owned(),
                enrollment.to_owned(),
                date.to_owned(),
            ))
        {
            return Ok(());
        }
        if status.is_some() && !enrollment.is_empty() {
            self.recorded.insert(enrollment.to_owned());
        }
        if matches!(status, Some("present" | "early" | "late")) {
            *self
                .present_counts_by_student_id
                .entry(student_id.to_owned())
                .or_default() += 1;
        }
        if date == self.date && status.is_none() {
            self.selected_clears
                .push((sequence, serde_json::to_value(event)?));
        } else if date <= self.date
            && status.is_some()
            && (self.recent.len() < 6
                || self
                    .recent
                    .first_key_value()
                    .is_some_and(|(oldest, _)| date >= oldest.as_str()))
        {
            self.recent
                .entry(date.to_owned())
                .or_default()
                .push((sequence, serde_json::to_value(event)?));
            if self.recent.len() > 6 {
                self.recent.pop_first();
            }
        }
        Ok(())
    }

    fn finish(self) -> FocusEvents {
        let mut events = self.selected_clears;
        events.extend(self.recent.into_values().flatten());
        events.sort_unstable_by_key(|(sequence, _)| *sequence);
        let mut recorded_enrollment_ids: Vec<_> = self.recorded.into_iter().collect();
        recorded_enrollment_ids.sort_unstable();
        FocusEvents {
            events: events.into_iter().map(|(_, event)| event).collect(),
            recorded_enrollment_ids,
            present_counts_by_student_id: self.present_counts_by_student_id,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reverse_scan_keeps_recent_marks_and_all_date_present_counts() {
        let mark = |id, date, status| {
            Event::fixture(
                id,
                Payload::Attendance {
                    kind: "attendance",
                    student_id: "student",
                    enrollment_id: Some("enrollment"),
                    date,
                    status,
                },
            )
        };
        let reversal = |id, target_id| {
            Event::fixture(
                id,
                Payload::Reversal {
                    kind: "reversal",
                    target_id,
                    reason: "Fixture reversal",
                },
            )
        };
        let mut fold = Fold::new("2026-01-08");
        let input = vec![
            mark("future", "2026-02-01", Some("present")),
            reversal("undo", "clear"),
            mark("clear", "2026-01-08", None),
            mark("revealed", "2026-01-08", Some("late")),
            mark("7", "2026-01-07", Some("absent")),
            mark("superseded", "2026-01-07", Some("present")),
            mark("6", "2026-01-06", Some("present")),
            mark("5", "2026-01-05", Some("present")),
            mark("4", "2026-01-04", Some("present")),
            mark("2", "2026-01-02", Some("present")),
            mark("3", "2026-01-03", Some("present")),
            mark("1", "2026-01-01", Some("early")),
            mark("excused", "2025-12-31", Some("excused")),
            mark("kept-clear", "2025-12-30", None),
            mark("cleared", "2025-12-30", Some("present")),
        ];
        for (i, event) in input.into_iter().enumerate() {
            fold.push(100 - i as i64, event).unwrap();
        }
        let result = fold.finish();
        let ids: Vec<_> = result
            .events
            .iter()
            .map(|event| event["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["3", "4", "5", "6", "7", "revealed"]);
        assert_eq!(result.recorded_enrollment_ids, ["enrollment"]);
        assert_eq!(
            result.present_counts_by_student_id,
            BTreeMap::from([(String::from("student"), 8)])
        );
    }
}
