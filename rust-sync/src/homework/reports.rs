use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_postgres::{Row, Transaction};

use super::{
    date,
    model::{ResponseItem, Rubric, Totals},
    query,
    report::{Operation, Report},
    stored, uuid,
};
use crate::{access::Grant, writes::Error};

const STUDENT_SCOPE: &str = "
  FROM homework_assignments a JOIN courses c ON c.id=a.course_id AND c.points_enabled AND c.visible_to_parents
  JOIN course_enrollments e ON e.course_id=c.id AND e.student_id=$1::text::uuid";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Mine {
    course: Option<String>,
    assignment: Option<String>,
    through: Option<String>,
    from: Option<String>,
}

pub(super) async fn mine(
    tx: &Transaction<'_>,
    grant: &Grant,
    params: &str,
) -> Result<Value, Error> {
    let input: Mine = query(params)?;
    let course = input.course.as_deref().map(uuid).transpose()?;
    let assignment = input.assignment.as_deref().map(uuid).transpose()?;
    let through = input.through.as_deref().map(date).transpose()?;
    let from = input.from.as_deref().map(date).transpose()?;
    let bounds = tx.query_one(
        "SELECT homework_today()::text, COALESCE($1::text::date,homework_today())::text,
           COALESCE($2::text::date,COALESCE($1::text::date,homework_today())-6)::text,
           COALESCE($1::text::date,homework_today()) - COALESCE($2::text::date,COALESCE($1::text::date,homework_today())-6)",
        &[&through, &from],
    ).await?;
    let today: String = bounds.get(0);
    let through: String = bounds.get(1);
    let from: String = bounds.get(2);
    if !(0..=365).contains(&bounds.get::<_, i32>(3)) {
        return Err(Error::Invalid);
    }
    let rows = tx.query(&format!("
      SELECT a.id::text, c.id::text, c.name, c.points_enabled, v.rubric->'label',
        (e.active AND c.open AND NOT a.paused AND NOT a.retired AND homework_scheduled(a,e.id,homework_today())) AS due
      {STUDENT_SCOPE}
      JOIN LATERAL (
        SELECT v.rubric FROM homework_assignment_versions av JOIN homework_versions v USING(program_id,version)
        WHERE av.assignment_id=a.id
        ORDER BY CASE WHEN effective_on<=homework_today() THEN 0 ELSE 1 END,
          CASE WHEN effective_on<=homework_today() THEN effective_on END DESC,effective_on,version DESC LIMIT 1
      ) v ON true
      WHERE ($2::text IS NULL OR c.id=$2::text::uuid)
        AND (NOT a.retired AND e.active AND (a.audience='course'
          OR a.audience='group' AND a.group_id=e.group_id OR a.audience='selected' AND e.id=ANY(a.enrollment_ids))
          OR EXISTS (SELECT FROM homework_occurrences o WHERE o.assignment_id=a.id AND o.enrollment_id=e.id AND o.answers<>'{{}}'::jsonb)
          OR (NOT a.retired AND e.active AND a.audience='group' AND EXISTS (
            SELECT FROM homework_membership m WHERE m.enrollment_id=e.id AND m.group_id=a.group_id
              AND (m.left_at IS NULL OR (m.left_at AT TIME ZONE 'Asia/Damascus')::date>a.starts_on)
              AND (a.ends_on IS NULL OR (m.joined_at AT TIME ZONE 'Asia/Damascus')::date<=a.ends_on)
          )))
      ORDER BY a.starts_on, a.id"),
      &[&grant.id(),&course],
    ).await?;
    let mut assignments = Vec::new();
    for row in rows {
        let id: String = row.get(0);
        let points: bool = row.get(3);
        let mut entry = json!({"id":id,"courseId":row.get::<_,String>(1),"courseName":row.get::<_,String>(2),
            "pointsEnabled":points,"label":row.get::<_,Value>(4),"due":row.get::<_,bool>(5)});
        if input.through.is_some() && assignment.is_none_or(|selected| selected == id) {
            entry["calendar"] =
                calendar(tx, grant.id(), &id, &from, &through, &today, points).await?;
        }
        assignments.push(entry);
    }
    Ok(
        json!({"today":today,"from":from,"through":through,"student":grant.name(),"assignments":assignments}),
    )
}

async fn calendar(
    tx: &Transaction<'_>,
    student: &str,
    assignment: &str,
    from: &str,
    through: &str,
    today: &str,
    points: bool,
) -> Result<Value, Error> {
    let rows = tx.query(&format!("
      SELECT days.day::date::text, homework_scheduled(a,e.id,days.day::date),
        o.answers,o.personal_points,v.rubric
      {STUDENT_SCOPE}
      CROSS JOIN generate_series($3::text::date::timestamp,$4::text::date::timestamp,'1 day') days(day)
      LEFT JOIN homework_occurrences o ON o.enrollment_id=e.id AND o.assignment_id=a.id AND o.report_on=days.day::date
      LEFT JOIN homework_versions v ON v.program_id=o.program_id AND v.version=o.version
      WHERE a.id=$2::text::uuid ORDER BY days.day"), &[&student,&assignment,&from,&through]).await?;
    let mut result = Vec::new();
    let (mut saved, mut scheduled) = (0, 0);
    let mut total = Totals::default();
    for row in rows {
        let day: String = row.get(0);
        let planned: bool = row.get(1);
        let answers: Option<Value> = row.get(2);
        let answers =
            answers.filter(|answers| answers.as_object().is_some_and(|object| !object.is_empty()));
        scheduled += u32::from((planned || answers.is_some()) && day.as_str() <= today);
        let mut entry =
            json!({"date":day,"scheduled":planned || answers.is_some(),"saved":answers.is_some()});
        if let Some(answers) = answers {
            let rubric: Rubric = stored(row.get(4))?;
            let score = rubric.score(&stored(answers)?);
            saved += 1;
            entry["grade"] = json!(score.grade);
            entry["points"] = json!(points.then_some(score.points));
            total.include(score);
        }
        result.push(entry);
    }
    Ok(json!({"days":result,"reported":saved,"scheduled":scheduled,
        "grade":total.grade(), "points":points.then_some(total.points)}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Day {
    assignment: String,
    date: String,
}

struct Context {
    enrollment: String,
    key: String,
    version: i32,
    program: String,
    rubric: Rubric,
    occurrence: Option<String>,
    revision: Option<String>,
    answers: Value,
    draft: Option<Value>,
    family_note: String,
    editable: bool,
    points: bool,
    activity_date: String,
}

async fn context(
    tx: &Transaction<'_>,
    student: &str,
    request: &Day,
    lock: bool,
) -> Result<Context, Error> {
    uuid(&request.assignment)?;
    date(&request.date)?;
    if lock {
        tx.query_opt(
            &format!("SELECT e.id {STUDENT_SCOPE} WHERE a.id=$2::text::uuid FOR SHARE OF c,a FOR NO KEY UPDATE OF e"),
            &[&student, &request.assignment],
        )
        .await?
        .ok_or(Error::NotFound)?;
    }
    let row = tx.query_opt(&format!("
      SELECT e.id::text,k.opportunity,COALESCE(o.version,v.version),a.program_id::text,r.rubric,
        o.id::text,o.latest_revision::text,COALESCE(o.answers,'{{}}'),c.points_enabled,
        e.active AND c.open AND NOT a.paused AND NOT a.retired AND k.day <= homework_today()
          AND ((o.id IS NOT NULL AND o.answers<>'{{}}'::jsonb) OR homework_scheduled(a,e.id,k.day) AND EXISTS (
             SELECT FROM homework_membership m WHERE m.enrollment_id=e.id AND m.left_at IS NULL
               AND (m.enrolled_at AT TIME ZONE 'Asia/Damascus')::date <= k.day
          )),
        COALESCE(o.report_on,k.day)::text,COALESCE(o.family_note,''),d.revision::text,d.answers,d.family_note,d.version,prior.rubric
      {STUDENT_SCOPE}
      CROSS JOIN LATERAL (SELECT CASE WHEN a.cadence='once' THEN 'once' ELSE $3 END AS opportunity,
        CASE WHEN a.cadence='once' THEN a.starts_on ELSE $3::text::date END AS day) k
      LEFT JOIN homework_occurrences o ON o.enrollment_id=e.id AND o.assignment_id=a.id AND o.opportunity=k.opportunity
      LEFT JOIN LATERAL (
        SELECT version FROM homework_assignment_versions
        WHERE assignment_id=a.id AND effective_on <= k.day ORDER BY effective_on DESC,version DESC LIMIT 1
      ) v ON true
      JOIN homework_versions r ON r.program_id=a.program_id AND r.version=COALESCE(o.version,v.version)
      LEFT JOIN homework_day_drafts d ON d.enrollment_id=e.id AND d.assignment_id=a.id AND d.report_on=k.day AND (o.id IS NULL OR o.answers='{{}}'::jsonb)
      LEFT JOIN homework_versions prior ON prior.program_id=a.program_id AND prior.version=d.version AND d.version<>v.version
      WHERE a.id=$2::text::uuid
        AND (a.cadence<>'once' OR $3::text::date=COALESCE(o.report_on,k.day))
        AND ((o.id IS NOT NULL AND o.answers<>'{{}}'::jsonb) OR homework_scheduled(a,e.id,k.day))"),
        &[&student,&request.assignment,&request.date],
    ).await?.ok_or(Error::NotFound)?;
    Ok(Context {
        enrollment: row.get(0),
        key: row.get(1),
        version: row.get(2),
        program: row.get(3),
        rubric: stored(row.get(4))?,
        occurrence: row.get(5),
        revision: row.get(6),
        answers: row.get(7),
        points: row.get(8),
        editable: row.get(9),
        activity_date: row.get(10),
        family_note: row.get(11),
        draft: if let Some(revision) = row.get::<_, Option<String>>(12) {
            let prior: Option<Rubric> = row.get::<_, Option<Value>>(16).map(stored).transpose()?;
            Some(json!({"revision":revision,"answers":row.get::<_,Value>(13),
            "familyNote":row.get::<_,String>(14),"version":row.get::<_,i32>(15),"form":prior.map(|r| r.form())}))
        } else {
            None
        },
    })
}

fn student_day(context: &Context) -> Result<Value, Error> {
    let score = context.rubric.score(&stored(context.answers.clone())?);
    Ok(
        json!({"date":context.activity_date,"version":context.version,"revision":context.revision,
        "draft":context.draft,"form":context.rubric.form(),"answers":context.answers,"familyNote":context.family_note,"editable":context.editable,
        "grade":score.grade,"earned":score.earned,"available":score.available,"points":context.points.then_some(score.points)}),
    )
}

pub(super) async fn day(tx: &Transaction<'_>, grant: &Grant, params: &str) -> Result<Value, Error> {
    student_day(&context(tx, grant.id(), &query(params)?, false).await?)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Submit {
    assignment: String,
    date: String,
    version: i32,
    expected_revision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    draft_revision: Option<String>,
    answers: Vec<ResponseItem>,
    family_note: Option<String>,
    request_id: String,
}

fn draft_revision(context: &Context) -> Option<&str> {
    context.draft.as_ref()?.get("revision")?.as_str()
}

pub(super) async fn save_draft(
    tx: &Transaction<'_>,
    grant: &Grant,
    input: Submit,
) -> Result<Value, Error> {
    uuid(&input.request_id)?;
    let request = Day {
        assignment: input.assignment,
        date: input.date,
    };
    let current = context(tx, grant.id(), &request, true).await?;
    if !current.editable {
        return Err(Error::Forbidden);
    }
    if current
        .answers
        .as_object()
        .is_some_and(|answers| !answers.is_empty())
        || current.version != input.version
        || current.revision != input.expected_revision
    {
        return Err(Error::Conflict);
    }
    let answers = current
        .rubric
        .changes(input.answers)
        .ok_or(Error::Invalid)?;
    let mut report = Report::default();
    report.note(input.family_note)?;
    if answers.is_empty() && report.family_note.is_empty() {
        return Err(Error::Invalid);
    }
    if draft_revision(&current) == Some(&input.request_id) {
        let prior = current.draft.as_ref().ok_or(Error::Conflict)?;
        if prior["answers"] != json!(answers)
            || prior["familyNote"] != report.family_note
            || prior["version"] != input.version
        {
            return Err(Error::Conflict);
        }
        return student_day(&current);
    }
    if draft_revision(&current) != input.draft_revision.as_deref() {
        return Err(Error::Conflict);
    }
    tx.execute("INSERT INTO homework_day_drafts(enrollment_id,assignment_id,report_on,version,revision,answers,family_note)
        VALUES($1::text::uuid,$2::text::uuid,$3::text::date,$4,$5::text::uuid,$6,$7)
        ON CONFLICT(enrollment_id,assignment_id,report_on) DO UPDATE SET version=excluded.version,
        revision=excluded.revision,answers=excluded.answers,family_note=excluded.family_note",
        &[&current.enrollment,&request.assignment,&current.activity_date,&current.version,&input.request_id,&json!(answers),&report.family_note]).await?;
    student_day(&context(tx, grant.id(), &request, false).await?)
}

pub(super) async fn submit(
    tx: &Transaction<'_>,
    grant: &Grant,
    actor: &str,
    input: Submit,
) -> Result<Value, Error> {
    uuid(&input.request_id)?;
    input.expected_revision.as_deref().map(uuid).transpose()?;
    let request = Day {
        assignment: input.assignment.clone(),
        date: input.date.clone(),
    };
    let mut context = context(tx, grant.id(), &request, true).await?;
    let payload = json!(&input);
    if replay(
        tx,
        actor,
        &input.request_id,
        &payload,
        context.occurrence.as_deref(),
    )
    .await?
    {
        return student_day(&context);
    }
    if !context.editable {
        return Err(Error::Forbidden);
    }
    if draft_revision(&context) != input.draft_revision.as_deref()
        || context.version != input.version
        || context.revision != input.expected_revision
    {
        return Err(Error::Conflict);
    }
    let changes = context
        .rubric
        .changes(input.answers)
        .ok_or(Error::Invalid)?;
    let occurrence = if let Some(occurrence) = context.occurrence.clone() {
        occurrence
    } else {
        tx.query_one(
            "INSERT INTO homework_occurrences(assignment_id,enrollment_id,opportunity,report_on,program_id,version)
             VALUES ($1::text::uuid,$2::text::uuid,$3,$4::text::date,$5::text::uuid,$6) RETURNING id::text",
            &[&request.assignment,&context.enrollment,&context.key,&context.activity_date,&context.program,&context.version],
        ).await?.get(0)
    };
    let row = lock_report(tx, &occurrence).await?;
    if row.get::<_, Option<String>>("latest_revision") != input.expected_revision {
        return Err(Error::Conflict);
    }
    let prior = report(&row)?;
    let mut next = prior.clone();
    let responses_changed = next.submit(&context.rubric, changes)?;
    let note_changed = next.note(input.family_note)?;
    let changed = responses_changed || note_changed;
    let action = if changed { "report" } else { "unchanged" };
    let event = append(tx, actor, &input.request_id, &row, action, &payload, &prior).await?;
    if changed {
        project(tx, &occurrence, &event, action, &context.rubric, &next).await?;
        context.revision = Some(event.id);
        context.answers = json!(next.answers);
        context.family_note = next.family_note;
    }
    if context.draft.take().is_some() {
        tx.execute("DELETE FROM homework_day_drafts WHERE enrollment_id=$1::text::uuid AND assignment_id=$2::text::uuid AND report_on=$3::text::date",
            &[&context.enrollment,&request.assignment,&context.activity_date]).await?;
    }
    student_day(&context)
}

async fn replay(
    tx: &Transaction<'_>,
    actor: &str,
    request: &str,
    payload: &Value,
    occurrence: Option<&str>,
) -> Result<bool, Error> {
    let row = tx.query_opt("SELECT occurrence_id::text,payload FROM homework_report_events WHERE actor=$1 AND request_id=$2::text::uuid",
        &[&actor,&request]).await?;
    match row {
        None => Ok(false),
        Some(row)
            if row.get::<_, Value>(1) == *payload
                && Some(row.get::<_, String>(0).as_str()) == occurrence =>
        {
            Ok(true)
        }
        Some(_) => Err(Error::Conflict),
    }
}

async fn lock_report(tx: &Transaction<'_>, id: &str) -> Result<Row, Error> {
    tx.query_opt("SELECT o.id::text AS occurrence, o.latest_revision::text, o.report_revision::text, o.answers,o.family_note,
        o.official_answers,o.pending,v.rubric FROM homework_occurrences o
        JOIN homework_versions v USING (program_id,version) WHERE o.id=$1::text::uuid FOR UPDATE OF o",
        &[&id]).await?.ok_or(Error::NotFound)
}

fn report(row: &Row) -> Result<Report, Error> {
    Ok(Report {
        answers: stored(row.get("answers"))?,
        official: stored(row.get("official_answers"))?,
        pending: row.get::<_, Vec<String>>("pending").into_iter().collect(),
        family_note: row.get("family_note"),
    })
}

struct Event {
    id: String,
    sequence: i64,
}

async fn append(
    tx: &Transaction<'_>,
    actor: &str,
    request_id: &str,
    row: &Row,
    kind: &str,
    payload: &Value,
    prior: &Report,
) -> Result<Event, Error> {
    let inserted = tx.query_one(
        "INSERT INTO homework_report_events (occurrence_id,actor,request_id,previous_id,report_revision,kind,payload,previous_state)
         VALUES ($1::text::uuid,$2,$3::text::uuid,$4::text::uuid,$5::text::uuid,$6,$7,$8) RETURNING id::text,sequence",
        &[&row.get::<_,String>("occurrence"), &actor, &request_id, &row.get::<_,Option<String>>("latest_revision"),
        &row.get::<_,Option<String>>("report_revision"), &kind, &payload, &json!(prior)],
    ).await?;
    Ok(Event {
        id: inserted.get(0),
        sequence: inserted.get(1),
    })
}

async fn project(
    tx: &Transaction<'_>,
    id: &str,
    event: &Event,
    kind: &str,
    rubric: &Rubric,
    report: &Report,
) -> Result<(), Error> {
    let personal = rubric.score(&report.answers);
    let official = rubric.score(&report.official);
    let pending: Vec<_> = report.pending.iter().collect();
    tx.execute("UPDATE homework_occurrences SET latest_revision=$2::text::uuid, receipt_sequence=$3,
      report_revision=CASE WHEN $4='report' THEN $2::text::uuid ELSE report_revision END,
      report_sequence=CASE WHEN $4='report' THEN $3 ELSE report_sequence END,
      reported_at=CASE WHEN $4='report' THEN clock_timestamp() ELSE reported_at END,
      corrected=CASE WHEN $4='report' THEN report_revision IS NOT NULL ELSE corrected END,
      answers=$5,official_answers=$6,pending=$7,personal_points=$8,official_points=$9,personal_grade=$10,official_grade=$11,family_note=$12
      WHERE id=$1::text::uuid",
      &[&id,&event.id,&event.sequence,&kind,&json!(report.answers),&json!(report.official),&pending,
        &(personal.points as i32),&(official.points as i32),&personal.grade,&official.grade,&report.family_note]).await?;
    Ok(())
}

const REVIEW_SCOPE: &str = "
  FROM homework_occurrences o JOIN course_enrollments e ON e.id=o.enrollment_id
  JOIN students s ON s.id=e.student_id JOIN homework_assignments a ON a.id=o.assignment_id
  JOIN courses c ON c.id=a.course_id AND c.points_enabled JOIN homework_versions v ON v.program_id=o.program_id AND v.version=o.version
  LEFT JOIN homework_read_receipts r ON r.occurrence_id=o.id AND r.reader=$3
  WHERE o.report_sequence IS NOT NULL AND s.deleted_at IS NULL
  AND ($1 OR homework_reviewer(e)=$2::text::uuid)";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewFilters {
    course: Option<String>,
    group: Option<String>,
    student: Option<String>,
    assignment: Option<String>,
    occurrence: Option<String>,
    filter: Option<String>,
    changed: Option<String>,
    before: Option<String>,
    from: Option<String>,
    through: Option<String>,
}

pub(super) async fn reviews(
    tx: &Transaction<'_>,
    grant: &Grant,
    actor: &str,
    surface: &str,
    params: &str,
) -> Result<Value, Error> {
    let f: ReviewFilters = query(params)?;
    let id = |value: &Option<String>| {
        value
            .as_ref()
            .map(|value| uuid(value).map(str::to_owned))
            .transpose()
    };
    let course = id(&f.course)?;
    let group = id(&f.group)?;
    let student = id(&f.student)?;
    let assignment = id(&f.assignment)?;
    let occurrence = id(&f.occurrence)?;
    let from = f.from.as_deref().map(date).transpose()?;
    let through = f.through.as_deref().map(date).transpose()?;
    if matches!((from, through), (Some(a), Some(b)) if a > b) {
        return Err(Error::Invalid);
    }
    let filter = f.filter.as_deref().unwrap_or(if surface == "reviews" {
        "outstanding"
    } else {
        "all"
    });
    if !matches!(filter, "all" | "unread" | "outstanding" | "reviewed") {
        return Err(Error::Invalid);
    }
    let changed = match f.changed.as_deref() {
        Some("new") => Some(false),
        Some("changed") => Some(true),
        None => None,
        _ => return Err(Error::Invalid),
    };
    let before = f
        .before
        .map(|value| {
            value
                .parse::<i64>()
                .ok()
                .filter(|sequence| *sequence > 0)
                .ok_or(Error::Invalid)
        })
        .transpose()?;
    let admin = grant.is_admin();
    let counts = tx
        .query_one(
            &format!(
                "SELECT count(*) FILTER (WHERE o.report_sequence>COALESCE(r.seen_sequence,0)
                 AND o.answers <> '{{}}'), count(*) FILTER (WHERE cardinality(o.pending)>0)
          {REVIEW_SCOPE} AND ($4::text IS NULL OR c.id=$4::text::uuid)"
            ),
            &[&admin, &grant.id(), &actor, &course],
        )
        .await?;
    let rows = tx.query(&format!("
      SELECT o.id::text, o.report_on::text, o.report_revision::text, o.latest_revision::text,
        o.report_sequence, o.report_sequence > COALESCE(r.seen_sequence,0) AND o.answers <> '{{}}' AS unread,
        to_char(o.reported_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
        o.corrected, o.personal_grade, o.personal_points, o.official_grade, o.official_points,
        o.pending, o.answers, o.official_answers, v.rubric, c.id::text, c.name, c.points_enabled, a.id::text,
        s.id::text, COALESCE(s.first_name,s.name), s.last_name, s.name,o.family_note
      {REVIEW_SCOPE}
      AND ($4::text IS NULL OR c.id=$4::text::uuid)
      AND ($5::text IS NULL OR e.group_id=$5::text::uuid)
      AND ($6::text IS NULL OR s.id=$6::text::uuid)
      AND ($7::text IS NULL OR a.id=$7::text::uuid)
      AND ($8::text IS NULL OR o.id=$8::text::uuid)
      AND ($9::text IS NULL OR o.report_on >= $9::text::date)
      AND ($10::text IS NULL OR o.report_on <= $10::text::date)
      AND ($11::bigint IS NULL OR o.report_sequence<$11)
      AND ($12='all' OR $12='unread' AND o.report_sequence>COALESCE(r.seen_sequence,0) AND o.answers<>'{{}}'
         OR $12='outstanding' AND cardinality(o.pending)>0
         OR $12='reviewed' AND cardinality(o.pending)=0)
      AND ($13::boolean IS NULL OR o.corrected=$13)
      ORDER BY o.report_sequence DESC LIMIT 51"), &[&admin,&grant.id(),&actor,&course,&group,&student,
      &assignment,&occurrence,&from,&through,&before,&filter,&changed]).await?;
    let mut results = Vec::new();
    for row in rows.iter().take(50) {
        let points: bool = row.get(18);
        let pending: Vec<String> = row.get(12);
        let rubric: Value = row.get(15);
        let mut result = json!({
            "id":row.get::<_,String>(0),"date":row.get::<_,String>(1),"reportRevision":row.get::<_,String>(2),
            "revision":row.get::<_,String>(3),"sequence":row.get::<_,i64>(4).to_string(),"unread":row.get::<_,bool>(5),
            "reportedAt":row.get::<_,String>(6),"corrected":row.get::<_,bool>(7),"grade":row.get::<_,Option<f64>>(8),
            "points":points.then(||row.get::<_,i32>(9)),"officialGrade":row.get::<_,Option<f64>>(10),
            "officialPoints":points.then(||row.get::<_,i32>(11)),"outstanding":!pending.is_empty(),
            "courseId":row.get::<_,String>(16),"courseName":row.get::<_,String>(17),"assignment":row.get::<_,String>(19),
            "student":row.get::<_,String>(23),"label":rubric["label"],
        });
        if surface != "notifications" {
            result["studentId"] = json!(row.get::<_, String>(20));
            result["pending"] = json!(pending);
            result["answers"] = row.get(13);
            result["officialAnswers"] = row.get(14);
            result["rubric"] = rubric;
            if occurrence.is_some() {
                result["familyNote"] = json!(row.get::<_, String>(24));
            }
        }
        results.push(result);
    }
    let next = (rows.len() > 50).then(|| rows[49].get::<_, i64>(4).to_string());
    Ok(
        json!({"rows":results,"next":next,"unread":counts.get::<_,i64>(0),"outstanding":counts.get::<_,i64>(1)}),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Summary {
    course: String,
    group: Option<String>,
    student: Option<String>,
    assignment: Option<String>,
    from: String,
    through: String,
}

pub(super) async fn summary(
    tx: &Transaction<'_>,
    grant: &Grant,
    params: &str,
) -> Result<Value, Error> {
    let f: Summary = query(params)?;
    let course = uuid(&f.course)?;
    let group = f.group.as_deref().map(uuid).transpose()?;
    let student = f.student.as_deref().map(uuid).transpose()?;
    let assignment = f.assignment.as_deref().map(uuid).transpose()?;
    date(&f.from)?;
    date(&f.through)?;
    let length: i32 = tx
        .query_one(
            "SELECT $2::text::date-$1::text::date+1",
            &[&f.from, &f.through],
        )
        .await?
        .get(0);
    if !(1..=90).contains(&length) {
        return Err(Error::Invalid);
    }
    let programs = tx.query("
      SELECT a.id::text, v.rubric->'label' AS label
      FROM homework_assignments a JOIN courses c ON c.id=a.course_id AND c.points_enabled JOIN LATERAL (
        SELECT v.rubric FROM homework_assignment_versions av JOIN homework_versions v USING(program_id,version)
        WHERE av.assignment_id=a.id ORDER BY effective_on DESC,version DESC LIMIT 1
      ) v ON true
      WHERE a.course_id=$1::text::uuid AND ($2 OR EXISTS (
        SELECT FROM course_enrollments e WHERE e.course_id=a.course_id AND homework_reviewer(e)=$3::text::uuid
        AND (a.audience='course' OR a.group_id=e.group_id OR e.id=ANY(a.enrollment_ids)
          OR EXISTS(SELECT FROM homework_occurrences o WHERE o.enrollment_id=e.id AND o.assignment_id=a.id))
      )) ORDER BY a.starts_on DESC,a.id LIMIT 100",
      &[&course,&grant.is_admin(),&grant.id()]).await?;
    let assignments: Vec<_> = programs
        .iter()
        .map(|row| json!({"id":row.get::<_,String>(0),"label":row.get::<_,Value>(1)}))
        .collect();
    let Some(assignment) = assignment
        .map(str::to_owned)
        .or_else(|| programs.first().map(|row| row.get(0)))
    else {
        return Ok(
            json!({"assignments":assignments,"rows":[],"assignment":null,"truncated":false}),
        );
    };
    if !programs
        .iter()
        .any(|row| row.get::<_, &str>(0) == assignment)
    {
        return Err(Error::Forbidden);
    }
    let rows = tx.query("
      WITH members AS (
        SELECT e.id, s.id AS student_id, s.name
        FROM course_enrollments e JOIN students s ON s.id=e.student_id
        WHERE e.course_id=$1::text::uuid AND s.deleted_at IS NULL
          AND ($2::text IS NULL OR e.group_id=$2::text::uuid)
          AND ($3::text IS NULL OR s.id=$3::text::uuid)
          AND ($5 OR homework_reviewer(e)=$6::text::uuid)
        ORDER BY s.name,s.id LIMIT 101
      )
      SELECT m.student_id::text,m.name,c.points_enabled,
        jsonb_agg(jsonb_build_object('date',calendar.day::date,'scheduled',homework_scheduled(a,m.id,calendar.day::date),
          'future',calendar.day::date>homework_today(),'occurrence',o.id,'answers',o.answers,'official',o.official_answers,
          'pending',cardinality(o.pending),'rubric',v.rubric,'corrected',o.corrected) ORDER BY calendar.day)
      FROM members m JOIN homework_assignments a ON a.id=$4::text::uuid AND a.course_id=$1::text::uuid
      JOIN courses c ON c.id=a.course_id AND c.points_enabled
      CROSS JOIN generate_series($7::text::date::timestamp,$8::text::date::timestamp,'1 day') calendar(day)
      LEFT JOIN homework_occurrences o ON o.enrollment_id=m.id AND o.assignment_id=a.id AND o.report_on=calendar.day::date
      LEFT JOIN homework_versions v ON v.program_id=o.program_id AND v.version=o.version
      GROUP BY m.student_id,m.name,c.points_enabled
      ORDER BY m.name,m.student_id",
      &[&course,&group,&student,&assignment,&grant.is_admin(),&grant.id(),&f.from,&f.through]).await?;
    let mut summaries = Vec::new();
    for row in rows.iter().take(100) {
        let data: Value = row.get(3);
        let points: bool = row.get(2);
        let mut days = Vec::new();
        let (mut reported, mut scheduled, mut review) = (0, 0, 0);
        let (mut personal_total, mut official_total) = (Totals::default(), Totals::default());
        for day in data.as_array().expect("SQL calendar aggregate") {
            let scheduled_day = day["scheduled"] == true;
            let saved = day["answers"]
                .as_object()
                .is_some_and(|answers| !answers.is_empty());
            let future = day["future"] == true;
            if !future && (scheduled_day || saved) {
                scheduled += 1;
            }
            let state = if saved {
                let rubric: Rubric = stored(day["rubric"].clone())?;
                let personal = rubric.score(&stored(day["answers"].clone())?);
                let official = rubric.score(&stored(day["official"].clone())?);
                reported += 1;
                let excused = personal.grade.is_none();
                personal_total.include(personal);
                official_total.include(official);
                if day["pending"].as_u64().unwrap_or(0) > 0 {
                    review += 1;
                    if day["corrected"] == true {
                        "revised"
                    } else {
                        "outstanding"
                    }
                } else if excused {
                    "excused"
                } else {
                    "approved"
                }
            } else if future && scheduled_day {
                "future"
            } else if scheduled_day {
                "missing"
            } else {
                "unscheduled"
            };
            days.push(json!({"date":day["date"],"state":state,"occurrence":saved.then_some(&day["occurrence"])}));
        }
        if scheduled > 0 || reported > 0 || student.is_some() {
            summaries.push(json!({"name":row.get::<_,String>(1),"studentId":row.get::<_,String>(0),
                "reported":reported,"scheduled":scheduled,"review":review,"days":days,
                "grade":personal_total.grade(), "officialGrade":official_total.grade(),
                "points":points.then_some(personal_total.points),"officialPoints":points.then_some(official_total.points)}));
        }
    }
    Ok(
        json!({"assignments":assignments,"assignment":assignment,"rows":summaries,"truncated":rows.len()>100}),
    )
}

async fn review_access(tx: &Transaction<'_>, grant: &Grant, occurrence: &str) -> Result<(), Error> {
    uuid(occurrence)?;
    let subject = tx
        .query_opt(
            "SELECT e.id::text,e.group_id::text FROM homework_occurrences o
        JOIN course_enrollments e ON e.id=o.enrollment_id JOIN students s ON s.id=e.student_id
        JOIN courses c ON c.id=e.course_id AND c.points_enabled
        WHERE o.id=$1::text::uuid AND s.deleted_at IS NULL FOR SHARE OF c,e,s",
            &[&occurrence],
        )
        .await?
        .ok_or(Error::Forbidden)?;
    if let Some(group) = subject.get::<_, Option<String>>(1) {
        tx.query_opt(
            "SELECT id FROM groups WHERE id=$1::text::uuid FOR SHARE",
            &[&group],
        )
        .await?;
    }
    let can_review = grant.is_admin() || tx.query_one(
        "SELECT (homework_reviewer(e)=$2::text::uuid) IS TRUE FROM course_enrollments e WHERE e.id=$1::text::uuid",
        &[&subject.get::<_,String>(0),&grant.id()]).await?.get::<_,bool>(0);
    if can_review {
        Ok(())
    } else {
        Err(Error::Forbidden)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Acknowledge {
    occurrence: String,
    report_revision: String,
}

pub(super) async fn acknowledge(
    tx: &Transaction<'_>,
    grant: &Grant,
    actor: &str,
    seen: Acknowledge,
) -> Result<Value, Error> {
    review_access(tx, grant, &seen.occurrence).await?;
    uuid(&seen.report_revision)?;
    let updated = tx.execute("INSERT INTO homework_read_receipts(reader,occurrence_id,seen_sequence)
        SELECT $1,occurrence_id,sequence FROM homework_report_events
        WHERE occurrence_id=$2::text::uuid AND id=$3::text::uuid AND kind='report'
        ON CONFLICT (reader,occurrence_id) DO UPDATE SET seen_sequence=greatest(homework_read_receipts.seen_sequence,excluded.seen_sequence)",
        &[&actor,&seen.occurrence,&seen.report_revision]).await?;
    if updated == 0 {
        return Err(Error::Conflict);
    }
    Ok(json!({"ok":true}))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Decision {
    occurrence: String,
    request_id: String,
    report_revision: String,
    revision: String,
    operation: Operation,
    #[serde(default)]
    items: Vec<String>,
}

pub(super) async fn decisions(
    tx: &mut Transaction<'_>,
    grant: &Grant,
    actor: &str,
    mut inputs: Vec<Decision>,
) -> Result<Value, Error> {
    if !(1..=50).contains(&inputs.len()) {
        return Err(Error::Invalid);
    }
    inputs.sort_by(|a, b| a.occurrence.cmp(&b.occurrence));
    let mut results = Vec::new();
    for input in inputs {
        let row_tx = tx.transaction().await?;
        let result = decide(&row_tx, grant, actor, &input).await;
        let outcome = match result {
            Ok(revision) => {
                row_tx.commit().await?;
                json!({"status":"ok","revision":revision})
            }
            Err(error) => {
                row_tx.rollback().await?;
                json!({"status":match error {
                    Error::Forbidden | Error::NotFound => "unavailable",
                    Error::Conflict => "conflict",
                    Error::Invalid => "invalid",
                    _ => "retry",
                }})
            }
        };
        results.push(
            json!({"requestId":input.request_id,"occurrence":input.occurrence,"outcome":outcome}),
        );
    }
    Ok(json!({"results":results}))
}

async fn decide(
    tx: &Transaction<'_>,
    grant: &Grant,
    actor: &str,
    input: &Decision,
) -> Result<String, Error> {
    uuid(&input.request_id)?;
    uuid(&input.report_revision)?;
    uuid(&input.revision)?;
    if input.items.len() > 64 {
        return Err(Error::Invalid);
    }
    review_access(tx, grant, &input.occurrence).await?;
    let row = lock_report(tx, &input.occurrence).await?;
    let payload = json!(input);
    if replay(
        tx,
        actor,
        &input.request_id,
        &payload,
        Some(&input.occurrence),
    )
    .await?
    {
        return Ok(tx.query_one("SELECT id::text FROM homework_report_events WHERE actor=$1 AND request_id=$2::text::uuid",
            &[&actor,&input.request_id]).await?.get(0));
    }
    if row.get::<_, Option<&str>>("latest_revision") != Some(&input.revision)
        || row.get::<_, Option<&str>>("report_revision") != Some(&input.report_revision)
    {
        return Err(Error::Conflict);
    }
    let prior = report(&row)?;
    let rubric = stored(row.get("rubric"))?;
    let (kind, next) = if matches!(input.operation, Operation::Undo) {
        if !input.items.is_empty() {
            return Err(Error::Invalid);
        }
        let event = tx
            .query_opt(
                "SELECT previous_state FROM homework_report_events WHERE id=$1::text::uuid
            AND actor=$2 AND kind='decision'",
                &[&input.revision, &actor],
            )
            .await?
            .ok_or(Error::Conflict)?;
        ("undo", stored(event.get(0))?)
    } else {
        let mut next = prior.clone();
        next.decide(input.operation, &input.items)?;
        ("decision", next)
    };
    let event = append(tx, actor, &input.request_id, &row, kind, &payload, &prior).await?;
    project(tx, &input.occurrence, &event, kind, &rubric, &next).await?;
    tx.execute("INSERT INTO homework_read_receipts(reader,occurrence_id,seen_sequence)
        SELECT $1,id,report_sequence FROM homework_occurrences WHERE id=$2::text::uuid
        ON CONFLICT (reader,occurrence_id) DO UPDATE SET seen_sequence=greatest(homework_read_receipts.seen_sequence,excluded.seen_sequence)",
        &[&actor,&input.occurrence]).await?;
    Ok(event.id)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AssistantList {
    student_id: String,
    course_id: Option<String>,
    from: Option<String>,
    through: Option<String>,
}

pub(super) async fn assistant_list(tx: &Transaction<'_>, args: Value) -> Result<Value, Error> {
    if !super::installed(tx).await? {
        return Err(Error::NotFound);
    }
    let input: AssistantList = serde_json::from_value(args).map_err(|_| Error::Invalid)?;
    uuid(&input.student_id)?;
    if let Some(course_id) = input.course_id.as_deref() {
        uuid(course_id)?;
    }
    if let Some(from) = input.from.as_deref() {
        date(from)?;
    }
    if let Some(through) = input.through.as_deref() {
        date(through)?;
    }
    if matches!((input.from.as_deref(), input.through.as_deref()), (Some(a), Some(b)) if a > b) {
        return Err(Error::Invalid);
    }
    let student_name: String = tx
        .query_opt(
            "SELECT name FROM students WHERE id=$1::text::uuid AND deleted_at IS NULL",
            &[&input.student_id],
        )
        .await?
        .ok_or(Error::NotFound)?
        .get(0);
    let report_rows = tx
        .query(
            "SELECT o.id::text, o.assignment_id::text, o.enrollment_id::text, c.id::text, c.name,
               o.report_on::text, o.latest_revision::text, v.rubric->'label',
               o.personal_points, o.official_points, cardinality(o.pending),
               o.official_answers <> '{}'::jsonb, o.corrected
             FROM homework_occurrences o
             JOIN course_enrollments e ON e.id=o.enrollment_id
             JOIN courses c ON c.id=e.course_id
             JOIN homework_versions v ON v.program_id=o.program_id AND v.version=o.version
             WHERE e.student_id=$1::text::uuid
               AND ($2::text IS NULL OR e.course_id=$2::text::uuid)
               AND ($3::text IS NULL OR o.report_on>=$3::text::date)
               AND ($4::text IS NULL OR o.report_on<=$4::text::date)
               AND (o.answers<>'{}'::jsonb OR o.report_sequence IS NOT NULL)
             ORDER BY o.report_on DESC, o.id
             LIMIT 51",
            &[
                &input.student_id,
                &input.course_id,
                &input.from,
                &input.through,
            ],
        )
        .await?;
    let draft_rows = tx
        .query(
            "SELECT d.enrollment_id::text, d.assignment_id::text, c.id::text, c.name,
               d.report_on::text, d.revision::text, v.rubric->'label'
             FROM homework_day_drafts d
             JOIN course_enrollments e ON e.id=d.enrollment_id
             JOIN courses c ON c.id=e.course_id
             JOIN homework_assignments a ON a.id=d.assignment_id
             JOIN homework_versions v ON v.program_id=a.program_id AND v.version=d.version
             WHERE e.student_id=$1::text::uuid
               AND ($2::text IS NULL OR e.course_id=$2::text::uuid)
               AND ($3::text IS NULL OR d.report_on>=$3::text::date)
               AND ($4::text IS NULL OR d.report_on<=$4::text::date)
             ORDER BY d.report_on DESC, d.assignment_id, d.enrollment_id
             LIMIT 51",
            &[
                &input.student_id,
                &input.course_id,
                &input.from,
                &input.through,
            ],
        )
        .await?;
    let mut reports = Vec::new();
    let mut personal_points = 0i64;
    let mut official_points = 0i64;
    for row in report_rows.iter().take(50) {
        let personal = row.get::<_, i32>(8);
        let official = row.get::<_, i32>(9);
        let pending = row.get::<_, i32>(10);
        let has_official = row.get::<_, bool>(11);
        personal_points += i64::from(personal);
        official_points += i64::from(official);
        reports.push(json!({
            "occurrenceId": row.get::<_, String>(0),
            "assignmentId": row.get::<_, String>(1),
            "enrollmentId": row.get::<_, String>(2),
            "courseId": row.get::<_, String>(3),
            "courseName": row.get::<_, String>(4),
            "date": row.get::<_, String>(5),
            "revision": row.get::<_, Option<String>>(6),
            "programLabel": row.get::<_, Value>(7),
            "personalPoints": personal,
            "officialPoints": official,
            "pendingCount": pending,
            "approved": pending == 0 && has_official,
            "corrected": row.get::<_, bool>(12),
        }));
    }
    let drafts: Vec<_> = draft_rows
        .iter()
        .take(50)
        .map(|row| {
            json!({
                "enrollmentId": row.get::<_, String>(0),
                "assignmentId": row.get::<_, String>(1),
                "courseId": row.get::<_, String>(2),
                "courseName": row.get::<_, String>(3),
                "date": row.get::<_, String>(4),
                "draftRevision": row.get::<_, String>(5),
                "programLabel": row.get::<_, Value>(6),
            })
        })
        .collect();
    Ok(json!({
        "studentId": input.student_id,
        "studentName": student_name,
        "reports": reports,
        "drafts": drafts,
        "totals": {
            "reports": reports.len(),
            "drafts": drafts.len(),
            "personalPoints": personal_points,
            "officialPoints": official_points,
        },
        "hasMore": report_rows.len() > 50 || draft_rows.len() > 50,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ClearReportTarget {
    occurrence_id: String,
    expected_revision: String,
    request_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ClearDraftTarget {
    enrollment_id: String,
    assignment_id: String,
    date: String,
    expected_revision: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AssistantClear {
    student_id: String,
    course_id: String,
    #[serde(default)]
    reports: Vec<ClearReportTarget>,
    #[serde(default)]
    drafts: Vec<ClearDraftTarget>,
    reason: Option<String>,
}

pub(super) async fn assistant_clear(
    tx: &Transaction<'_>,
    actor: &str,
    args: Value,
) -> Result<Value, Error> {
    if !super::installed(tx).await? {
        return Err(Error::NotFound);
    }
    let mut input: AssistantClear = serde_json::from_value(args).map_err(|_| Error::Invalid)?;
    uuid(&input.student_id)?;
    uuid(&input.course_id)?;
    if (input.reports.is_empty() && input.drafts.is_empty())
        || input.reports.len() > 20
        || input.drafts.len() > 20
    {
        return Err(Error::Invalid);
    }
    let reason = match input.reason.as_deref().map(str::trim) {
        None | Some("") => "Admin homework cleanup",
        Some(text) if text.chars().count() <= 200 && !text.chars().any(char::is_control) => text,
        _ => return Err(Error::Invalid),
    };
    let mut seen_reports = BTreeSet::new();
    let mut seen_requests = BTreeSet::new();
    for item in &input.reports {
        uuid(&item.occurrence_id)?;
        uuid(&item.expected_revision)?;
        uuid(&item.request_id)?;
        if !seen_reports.insert(item.occurrence_id.to_ascii_lowercase())
            || !seen_requests.insert(item.request_id.to_ascii_lowercase())
        {
            return Err(Error::Invalid);
        }
    }
    let mut seen_drafts = BTreeSet::new();
    for item in &input.drafts {
        uuid(&item.enrollment_id)?;
        uuid(&item.assignment_id)?;
        date(&item.date)?;
        uuid(&item.expected_revision)?;
        if !seen_drafts.insert((
            item.enrollment_id.to_ascii_lowercase(),
            item.assignment_id.to_ascii_lowercase(),
            item.date.clone(),
        )) {
            return Err(Error::Invalid);
        }
    }
    let enrollments = tx
        .query(
            "SELECT e.id FROM course_enrollments e
             JOIN students s ON s.id=e.student_id
             WHERE e.student_id=$1::text::uuid AND e.course_id=$2::text::uuid AND s.deleted_at IS NULL
             ORDER BY e.id FOR UPDATE OF e",
            &[&input.student_id, &input.course_id],
        )
        .await?;
    if enrollments.is_empty() {
        return Err(Error::NotFound);
    }
    input
        .reports
        .sort_by(|a, b| a.occurrence_id.cmp(&b.occurrence_id));
    input.drafts.sort_by(|a, b| {
        (&a.enrollment_id, &a.assignment_id, &a.date).cmp(&(
            &b.enrollment_id,
            &b.assignment_id,
            &b.date,
        ))
    });
    let payload = json!({"operation":"adminClearReport","reason":reason});
    let mut personal_points_reset = 0i64;
    let mut official_points_reset = 0i64;
    for target in &input.reports {
        let row = tx
            .query_opt(
                "SELECT o.id::text AS occurrence, o.latest_revision::text, o.report_revision::text,
                   o.report_sequence, o.answers, o.family_note, o.official_answers, o.pending,
                   o.personal_points, o.official_points
                 FROM homework_occurrences o
                 JOIN course_enrollments e ON e.id=o.enrollment_id
                 WHERE o.id=$1::text::uuid
                   AND e.student_id=$2::text::uuid
                   AND e.course_id=$3::text::uuid
                 FOR UPDATE OF o",
                &[&target.occurrence_id, &input.student_id, &input.course_id],
            )
            .await?
            .ok_or(Error::Conflict)?;
        if replay(
            tx,
            actor,
            &target.request_id,
            &payload,
            Some(&target.occurrence_id),
        )
        .await?
        {
            continue;
        }
        let prior = report(&row)?;
        let report_seq: Option<i64> = row.get("report_sequence");
        if row.get::<_, Option<&str>>("latest_revision") != Some(target.expected_revision.as_str())
            || (prior.answers.is_empty() && report_seq.is_none())
        {
            return Err(Error::Conflict);
        }
        personal_points_reset += i64::from(row.get::<_, i32>("personal_points"));
        official_points_reset += i64::from(row.get::<_, i32>("official_points"));
        let event = append(
            tx,
            actor,
            &target.request_id,
            &row,
            "undo",
            &payload,
            &prior,
        )
        .await?;
        tx.execute(
            "UPDATE homework_occurrences
             SET latest_revision=$2::text::uuid,
                 report_revision=NULL,
                 report_sequence=NULL,
                 receipt_sequence=$3,
                 reported_at=NULL,
                 corrected=false,
                 answers='{}'::jsonb,
                 family_note='',
                 official_answers='{}'::jsonb,
                 pending='{}'::text[],
                 personal_points=0,
                 official_points=0,
                 personal_grade=NULL,
                 official_grade=NULL
             WHERE id=$1::text::uuid",
            &[&target.occurrence_id, &event.id, &event.sequence],
        )
        .await?;
    }
    for target in &input.drafts {
        let deleted = tx
            .execute(
                "DELETE FROM homework_day_drafts d
                 USING course_enrollments e
                 WHERE d.enrollment_id=e.id
                   AND e.student_id=$1::text::uuid
                   AND e.course_id=$2::text::uuid
                   AND d.enrollment_id=$3::text::uuid
                   AND d.assignment_id=$4::text::uuid
                   AND d.report_on=$5::text::date
                   AND d.revision=$6::text::uuid",
                &[
                    &input.student_id,
                    &input.course_id,
                    &target.enrollment_id,
                    &target.assignment_id,
                    &target.date,
                    &target.expected_revision,
                ],
            )
            .await?;
        if deleted != 1 {
            return Err(Error::Conflict);
        }
    }
    Ok(json!({
        "cleared": true,
        "reports": input.reports.len(),
        "drafts": input.drafts.len(),
        "personalPointsReset": personal_points_reset,
        "officialPointsReset": official_points_reset,
    }))
}
