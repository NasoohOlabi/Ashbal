use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::Transaction;

use super::{date, query, uuid};
use crate::{access::Grant, writes::Error};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filters {
    course: String,
    group: Option<String>,
    range: Option<String>,
    from: Option<String>,
    through: Option<String>,
    metric: Option<Metric>,
    assignment: Option<String>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Metric {
    All,
    Pages,
    Assessments,
    Manual,
    Homework,
}

impl Metric {
    fn value(self, pages: i64, assessments: i64, manual: i64, homework: i64) -> i64 {
        match self {
            Self::All => pages * 10 + assessments * 300 + manual + homework,
            Self::Pages => pages,
            Self::Assessments => assessments,
            Self::Manual => manual,
            Self::Homework => homework,
        }
    }
}

pub(super) async fn read(
    tx: &Transaction<'_>,
    grant: &Grant,
    params: &str,
) -> Result<Value, Error> {
    let filters: Filters = query(params)?;
    let course = uuid(&filters.course)?;
    let from = filters.from.as_deref().map(date).transpose()?;
    let through = filters.through.as_deref().map(date).transpose()?;
    let metric = filters.metric.unwrap_or(Metric::All);
    let assignment = filters.assignment.as_deref().map(uuid).transpose()?;
    if assignment.is_some() && !matches!(metric, Metric::Homework) {
        return Err(Error::Invalid);
    }
    let range = match (filters.range.as_deref(), from, through) {
        (None | Some("all"), None, None) => 0i32,
        (Some("week"), None, None) => 7,
        (Some("month"), None, None) => 30,
        (Some("custom"), Some(from), Some(through)) if from <= through => 0,
        _ => return Err(Error::Invalid),
    };
    let student = grant.is_student();
    let group: String = if student {
        if filters.group.is_some() {
            return Err(Error::Forbidden);
        }
        tx.query_opt(
            "SELECT e.group_id::text FROM course_enrollments e JOIN courses c ON c.id=e.course_id
            WHERE e.course_id=$1::text::uuid AND e.student_id=$2::text::uuid AND e.active
              AND e.group_id IS NOT NULL AND c.points_enabled",
            &[&course, &grant.id()],
        )
        .await?
        .ok_or(Error::Forbidden)?
        .get(0)
    } else {
        let group = uuid(filters.group.as_deref().ok_or(Error::Invalid)?)?;
        tx.query_opt("SELECT g.id::text FROM groups g JOIN courses c ON c.id=g.course_id
             WHERE c.id=$1::text::uuid AND g.id=$2::text::uuid AND c.points_enabled AND
               ($3 OR g.teacher_id=$4::text::uuid OR EXISTS (SELECT FROM course_enrollments e
                 WHERE e.course_id=c.id AND e.group_id=g.id AND e.active AND homework_reviewer(e)=$4::text::uuid))",
             &[&course,&group,&grant.is_admin(),&grant.id()]).await?.ok_or(Error::Forbidden)?.get(0)
    };
    if let Some(assignment) = assignment {
        tx.query_opt("SELECT 1 FROM homework_assignments a WHERE a.id=$1::text::uuid AND a.course_id=$2::text::uuid
            AND ($3 OR a.audience='course' OR a.group_id=$4::text::uuid OR EXISTS
                 (SELECT FROM course_enrollments e WHERE e.student_id=$5::text::uuid AND e.course_id=a.course_id
                   AND e.active AND e.id=ANY(a.enrollment_ids)))",
            &[&assignment,&course,&(!student),&group,&grant.id()]).await?.ok_or(Error::Forbidden)?;
    }
    let rows = tx.query("
      WITH members AS (
        SELECT e.id, e.student_id, s.name,s.first_name,s.last_name
        FROM course_enrollments e JOIN students s ON s.id=e.student_id
        WHERE e.course_id=$1::text::uuid AND e.group_id=$2::text::uuid AND e.active AND s.active AND s.deleted_at IS NULL
      ), bounds AS (
        SELECT CASE WHEN $3>0 THEN homework_today()-($3-1) ELSE COALESCE($4::text::date,'-infinity') END AS first,
               COALESCE($5::text::date,homework_today()) AS last
      ), entries AS (
        SELECT e.student_id,e.enrollment_id,e.payload,e.sequence FROM events e JOIN members m ON m.student_id=e.student_id
        WHERE e.payload->>'kind' IN ('memorization','memorization_correction','manual_points','cst')
      ), pages AS (
        SELECT DISTINCT ON (student_id,payload->>'page') enrollment_id,payload FROM entries
        WHERE payload->>'kind' IN ('memorization','memorization_correction') AND payload ? 'page'
        ORDER BY student_id,payload->>'page',sequence DESC
      ), counts AS (
        SELECT enrollment_id,count(*) AS pages FROM pages CROSS JOIN bounds
        WHERE payload->>'removed' IS DISTINCT FROM 'true' AND payload->>'partial' IS DISTINCT FROM 'true'
        AND payload->>'memorizedOn' BETWEEN first::text AND last::text GROUP BY enrollment_id
      ), other AS (
        SELECT enrollment_id,count(*) FILTER (WHERE payload->>'kind'='cst') AS assessments,
          sum(CASE WHEN payload->>'kind'='manual_points' AND payload->>'points' ~ '^[0-9]{1,10}$'
              THEN (payload->>'points')::bigint ELSE 0 END)::bigint AS manual
        FROM entries CROSS JOIN bounds WHERE payload->>'kind' IN ('manual_points','cst')
        AND payload->>'date' BETWEEN first::text AND last::text GROUP BY enrollment_id
      ), homework AS (
        SELECT o.enrollment_id,sum(official_points) AS points FROM homework_occurrences o JOIN members m ON m.id=o.enrollment_id
        CROSS JOIN bounds WHERE o.report_on BETWEEN first AND last
          AND ($6::text IS NULL OR o.assignment_id=$6::text::uuid) GROUP BY o.enrollment_id
      )
      SELECT m.name,m.student_id=$7::text::uuid AND $8,coalesce(c.pages,0),coalesce(t.assessments,0),
        coalesce(t.manual,0),coalesce(h.points,0),
        m.first_name,m.last_name,NULL::text AS qualifier
      FROM members m LEFT JOIN counts c ON c.enrollment_id=m.id LEFT JOIN other t ON t.enrollment_id=m.id
      LEFT JOIN homework h ON h.enrollment_id=m.id ORDER BY m.name,m.student_id",
      &[&course,&group,&range,&from,&through,&assignment,&grant.id(),&student]).await?;
    let mut items: Vec<_> = rows
        .into_iter()
        .map(|row| {
            let name = crate::student_names::qualified_student_name(&row, row.get(0));
            (
                name,
                row.get::<_, bool>(1),
                metric.value(row.get(2), row.get(3), row.get(4), row.get(5)),
            )
        })
        .collect();
    let mut duplicates = BTreeMap::new();
    for (name, _, _) in &items {
        *duplicates.entry(name.clone()).or_insert(0usize) += 1;
    }
    let mut labels = BTreeMap::new();
    for (name, _, _) in &mut items {
        if duplicates[name] > 1 {
            let index = labels.entry(name.clone()).or_insert(0usize);
            *index += 1;
            *name = format!("{name} · {index}");
        }
    }
    items.sort_by_key(|item| std::cmp::Reverse(item.2));
    let mut last_score = None;
    let mut rank = 0;
    let rows: Vec<_> = items
        .into_iter()
        .enumerate()
        .map(|(index, (name, is_self, score))| {
            if last_score != Some(score) {
                rank = index + 1;
                last_score = Some(score);
            }
            json!({"name":name,"isSelf":is_self,"score":score,"rank":(score>0).then_some(rank)})
        })
        .collect();
    Ok(json!({"rows":rows}))
}
