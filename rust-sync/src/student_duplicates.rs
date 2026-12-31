use std::collections::{BTreeSet, HashMap};

use ashbal_common::{father_names_compatible, normalize_name_key};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::Transaction;

use crate::{mcp_notebook::Projection, writes::Error};

pub(crate) const PATH: &str = "/mcp/student-duplicates";

#[derive(Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Page {
    offset: usize,
    limit: usize,
}

impl Default for Page {
    fn default() -> Self {
        Self {
            offset: 0,
            limit: 50,
        }
    }
}

impl Page {
    pub(crate) fn parse(value: &Value) -> Result<Self, ()> {
        let page: Self = Self::deserialize(value).map_err(|_| ())?;
        if !(1..=100).contains(&page.limit) || page.offset as u64 > 9_007_199_254_740_991 {
            return Err(());
        }
        Ok(page)
    }
}

pub(crate) async fn find(tx: &Transaction<'_>, page: &Page) -> Result<Value, Error> {
    let rows = tx
        .query(
            "SELECT id::text, name_key, split_name_key, father_name FROM students
             WHERE active AND (name_key IS NOT NULL OR split_name_key IS NOT NULL) ORDER BY id",
            &[],
        )
        .await?;
    let names: Vec<_> = rows
        .iter()
        .map(|row| [row.get::<_, Option<&str>>(1), row.get(2)])
        .collect();
    let fathers: Vec<_> = rows
        .iter()
        .map(|row| normalize_name_key(row.get::<_, Option<&str>>(3).unwrap_or_default()))
        .collect();

    let mut by_name = HashMap::<&str, Vec<usize>>::new();
    for (index, keys) in names.iter().enumerate() {
        for key in keys.iter().flatten() {
            by_name.entry(key).or_default().push(index);
        }
    }
    let rows = &rows;
    let mut pairs: Vec<_> = names
        .iter()
        .enumerate()
        .flat_map(|(left, keys)| {
            // A pair can share both keys. Keep each pair once, in student ID order.
            let peers: BTreeSet<_> = keys
                .iter()
                .flatten()
                .flat_map(|key| {
                    let group = &by_name[*key];
                    group[group.partition_point(|index| *index <= left)..]
                        .iter()
                        .copied()
                })
                .filter(|&right| father_names_compatible(&fathers[left], &fathers[right]))
                .collect();
            peers
                .into_iter()
                .map(move |right| [rows[left].get::<_, &str>(0), rows[right].get::<_, &str>(0)])
        })
        .skip(page.offset)
        .take(page.limit + 1)
        .collect();
    let has_more = pairs.len() > page.limit;
    pairs.truncate(page.limit);
    if pairs.is_empty() {
        return Ok(json!({"pairs": [], "hasMore": false}));
    }
    let ids: Vec<_> = pairs
        .iter()
        .flatten()
        .copied()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let details = details(tx, &ids).await?;
    let pairs: Vec<_> = pairs
        .into_iter()
        .map(|[left, right]| [&details[left], &details[right]])
        .collect();
    Ok(json!({"pairs": pairs, "hasMore": has_more}))
}

async fn details(tx: &Transaction<'_>, ids: &[&str]) -> Result<HashMap<String, Value>, Error> {
    let rows = tx
        .query(
            "SELECT s.id::text, s.name, s.active,
                    COALESCE(NULLIF(g.name, ''), NULLIF(s.group_name, '')),
                    t.name, s.father_name,
                    (SELECT count(*) FROM course_enrollments ce WHERE ce.student_id = s.id)
             FROM students s LEFT JOIN groups g ON g.id = s.group_id
             LEFT JOIN teachers t ON t.id = s.teacher_id
             WHERE s.id = ANY(SELECT unnest($1::text[])::uuid)",
            &[&ids],
        )
        .await?;
    let events: Vec<Value> = tx
        .query(
            "SELECT jsonb_build_object('id', id::text, 'payload',
                        wartaq_event_payload(payload, payload_packed, student_id, enrollment_id))
             FROM events WHERE student_id = ANY(SELECT unnest($1::text[])::uuid)
               AND payload->>'kind' IN ('attendance', 'reversal') ORDER BY sequence",
            &[&ids],
        )
        .await?
        .iter()
        .map(|row| row.get(0))
        .collect();
    let projection = Projection::new(&events);
    let mut counts = HashMap::new();
    for (_, mark) in projection.attendance() {
        if let Some(student_id) = mark["studentId"].as_str() {
            *counts.entry(student_id).or_insert(0) += 1;
        }
    }
    Ok(rows
        .iter()
        .map(|row| {
            let id: String = row.get(0);
            let detail = json!({
                "studentId": id, "name": row.get::<_, &str>(1), "active": row.get::<_, bool>(2),
                "group": row.get::<_, Option<&str>>(3), "teacher": row.get::<_, Option<&str>>(4),
                "fatherName": row.get::<_, Option<&str>>(5), "enrollmentCount": row.get::<_, i64>(6),
                "attendanceCount": counts.get(id.as_str()).copied().unwrap_or_default()
            });
            (id, detail)
        })
        .collect())
}
