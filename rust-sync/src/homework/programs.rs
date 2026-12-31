use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_postgres::Transaction;

use super::{
    date,
    model::{Label, Rubric},
    presets, stored, uuid,
};
use crate::writes::Error;

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Audience {
    Course,
    Group { id: String },
    Selected { ids: Vec<String> },
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Cadence {
    Daily,
    Weekdays { days: Vec<i16> },
    Once,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Schedule {
    course: String,
    audience: Audience,
    cadence: Cadence,
    starts_on: String,
    ends_on: Option<String>,
    replaces: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Candidate {
    Create {
        rubric: Rubric,
        template: Option<String>,
    },
    Fork {
        program: String,
        expected_revision: i32,
        rubric: Rubric,
    },
    Update {
        program: String,
        expected_revision: i32,
        rubric: Rubric,
    },
    UpdateGuidance {
        program: String,
        expected_revision: i32,
        changes: BTreeMap<String, Option<Label>>,
    },
    Publish {
        program: Option<String>,
        expected_revision: Option<i32>,
        template: Option<String>,
        rubric: Rubric,
        schedule: Schedule,
    },
    Schedule {
        assignment: String,
        expected_revision: i32,
        rubric: Rubric,
        effective_on: String,
    },
    MoveOnce {
        assignment: String,
        expected_revision: i32,
        starts_on: String,
    },
    Pause {
        assignment: String,
        expected_revision: i32,
    },
    Resume {
        assignment: String,
        expected_revision: i32,
    },
    Retire {
        program: String,
        expected_revision: i32,
    },
}

impl Candidate {
    fn available_in_workspace(&self) -> bool {
        matches!(
            self,
            Self::Schedule { .. }
                | Self::Pause { .. }
                | Self::UpdateGuidance { .. }
                | Self::Publish {
                    program: Some(_),
                    ..
                }
        )
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Confirmation {
    pub(super) proposal: String,
}

fn shape(candidate: &Candidate) -> Result<Option<&Rubric>, Error> {
    let rubric = match candidate {
        Candidate::Create { rubric, template } => {
            if template
                .as_ref()
                .is_some_and(|id| !presets::catalog().iter().any(|(key, _)| id == key))
            {
                return Err(Error::Invalid);
            }
            Some(rubric)
        }
        Candidate::Fork {
            program, rubric, ..
        }
        | Candidate::Update {
            program, rubric, ..
        } => {
            uuid(program)?;
            Some(rubric)
        }
        Candidate::Publish {
            program,
            expected_revision,
            template,
            rubric,
            schedule,
        } => {
            program.as_deref().map(uuid).transpose()?;
            if program.is_some() != expected_revision.is_some()
                || template
                    .as_ref()
                    .is_some_and(|id| !presets::catalog().iter().any(|(key, _)| id == key))
            {
                return Err(Error::Invalid);
            }
            schedule.validate()?;
            Some(rubric)
        }
        Candidate::Schedule {
            assignment,
            rubric,
            effective_on,
            ..
        } => {
            uuid(assignment)?;
            date(effective_on)?;
            Some(rubric)
        }
        Candidate::Pause { assignment, .. } | Candidate::Resume { assignment, .. } => {
            uuid(assignment)?;
            None
        }
        Candidate::MoveOnce {
            assignment,
            starts_on,
            ..
        } => {
            uuid(assignment)?;
            date(starts_on)?;
            None
        }
        Candidate::Retire { program, .. } => {
            uuid(program)?;
            None
        }
        Candidate::UpdateGuidance {
            program, changes, ..
        } => {
            uuid(program)?;
            if changes.len() > 65 {
                return Err(Error::Invalid);
            }
            None
        }
    };
    Ok(rubric)
}

impl Schedule {
    fn validate(&self) -> Result<(), Error> {
        uuid(&self.course)?;
        date(&self.starts_on)?;
        self.ends_on.as_deref().map(date).transpose()?;
        self.replaces.as_deref().map(uuid).transpose()?;
        if self
            .ends_on
            .as_ref()
            .is_some_and(|end| end < &self.starts_on)
            || (self.replaces.is_some()
                && (self.ends_on.is_none() || matches!(self.cadence, Cadence::Once)))
        {
            return Err(Error::Invalid);
        }
        match &self.audience {
            Audience::Course => (),
            Audience::Group { id } => {
                uuid(id)?;
            }
            Audience::Selected { ids } => {
                if !(1..=200).contains(&ids.len())
                    || ids.iter().collect::<BTreeSet<_>>().len() != ids.len()
                {
                    return Err(Error::Invalid);
                }
                for id in ids {
                    uuid(id)?;
                }
            }
        }
        if let Cadence::Weekdays { days } = &self.cadence
            && (days.is_empty()
                || days.iter().any(|day| !(1..=7).contains(day))
                || days.iter().collect::<BTreeSet<_>>().len() != days.len())
        {
            return Err(Error::Invalid);
        }
        Ok(())
    }

    fn audience_fields(&self) -> (&str, Option<&str>, &[String]) {
        match &self.audience {
            Audience::Course => ("course", None, &[]),
            Audience::Group { id } => ("group", Some(id), &[]),
            Audience::Selected { ids } => ("selected", None, ids),
        }
    }

    fn cadence_fields(&self) -> (&str, &[i16]) {
        match &self.cadence {
            Cadence::Daily => ("daily", &[]),
            Cadence::Weekdays { days } => ("weekdays", days),
            Cadence::Once => ("once", &[]),
        }
    }
}

pub(super) async fn list(tx: &Transaction<'_>) -> Result<Value, Error> {
    let row = tx.query_one("
      SELECT homework_today()::text,
      (SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY created_at DESC),'[]') FROM
        (SELECT id, copied_from AS \"copiedFrom\", source_template AS \"sourceTemplate\",
           draft, draft_revision AS revision, retired, created_at FROM homework_programs ORDER BY created_at DESC LIMIT 200) p),
      (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id',a.id,'course',a.course_id,'program',a.program_id,'audience',a.audience,'group',a.group_id,
        'cadence',a.cadence,'weekdays',a.weekdays,'startsOn',a.starts_on,'endsOn',a.ends_on,
        'paused',a.paused,'retired',a.retired,'replaces',a.replaces,'revision',a.revision,
        'versions',(SELECT jsonb_agg(jsonb_build_object('date',av.effective_on,'version',av.version,'rubric',v.rubric)
                    ORDER BY av.effective_on,av.version) FROM homework_assignment_versions av
                    JOIN homework_versions v USING(program_id,version) WHERE av.assignment_id=a.id)
       ) ORDER BY a.starts_on DESC),'[]') FROM (SELECT h.* FROM homework_assignments h
         JOIN courses c ON c.id=h.course_id AND c.points_enabled ORDER BY h.starts_on DESC LIMIT 200) a),
      (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY name,id),'[]') FROM courses WHERE open AND points_enabled),
      (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',g.id,'course',g.course_id,'name',g.name) ORDER BY g.name,g.id),'[]')
        FROM groups g JOIN courses c ON c.id=g.course_id AND c.open AND c.points_enabled)", &[]).await?;
    let templates: Vec<_> = presets::catalog()
        .into_iter()
        .map(|(id, rubric)| json!({"id":id,"rubric":rubric}))
        .collect();
    Ok(
        json!({"today":row.get::<_,String>(0),"templates":templates,"programs":row.get::<_,Value>(1),
      "assignments":row.get::<_,Value>(2),"courses":row.get::<_,Value>(3),"groups":row.get::<_,Value>(4)}),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct CatalogFilter {
    view: Option<String>,
    id: Option<String>,
    course: Option<String>,
}

pub(super) async fn assistant_catalog(
    tx: &Transaction<'_>,
    actor: &str,
    filter: CatalogFilter,
) -> Result<Value, Error> {
    let mut catalog = list(tx).await?;
    let course = filter.course.as_deref().map(uuid).transpose()?;
    let view = filter.view.as_deref().unwrap_or("overview");
    match view {
        "overview" if filter.id.is_none() => {
            for entry in catalog["templates"].as_array_mut().expect("templates") {
                let label = entry["rubric"]["label"].clone();
                entry.as_object_mut().expect("template").remove("rubric");
                entry["label"] = label;
            }
            for entry in catalog["programs"].as_array_mut().expect("programs") {
                let label = entry["draft"]["label"].clone();
                entry.as_object_mut().expect("program").remove("draft");
                entry["label"] = label;
            }
            for key in ["assignments", "courses", "groups", "programs"] {
                let entries = catalog[key].as_array_mut().expect("catalog list");
                if key == "assignments" {
                    if let Some(course) = course {
                        entries.retain(|entry| entry["course"] == course);
                    }
                    for entry in entries.iter_mut() {
                        entry
                            .as_object_mut()
                            .expect("assignment")
                            .remove("versions");
                    }
                } else if key == "groups"
                    && let Some(course) = course
                {
                    entries.retain(|entry| entry["course"] == course);
                }
                let truncated = entries.len() > 25;
                entries.truncate(25);
                if truncated {
                    catalog["truncated"] = json!(true);
                }
            }
            let latest: Option<Value> = tx.query_opt(
                "SELECT jsonb_build_object('proposal',id,'operation',candidate #> '{candidate,operation}')
                 FROM homework_program_proposals WHERE actor=$1 AND candidate->>'assistant'='true'
                   AND expires_at>now() AND result IS NULL ORDER BY expires_at DESC LIMIT 1",
                &[&actor],
            ).await?.map(|row|row.get(0));
            catalog["latestPreview"] = json!(latest);
            Ok(catalog)
        }
        "template" | "program" | "assignment" => {
            let id = filter.id.as_deref().ok_or(Error::Invalid)?;
            let list = match view {
                "template" => "templates",
                "program" => "programs",
                _ => "assignments",
            };
            let item = catalog[list]
                .as_array()
                .expect("catalog entries")
                .iter()
                .find(|entry| entry["id"] == id)
                .ok_or(Error::NotFound)?;
            Ok(item.clone())
        }
        _ => Err(Error::Invalid),
    }
}

// Compare validated, typed rubrics. Unknown fields are rejected by serde and
// every new scoring field is protected unless explicitly listed here.
fn grading_shape(rubric: &Rubric) -> Value {
    fn strip(value: &mut Value) {
        match value {
            Value::Object(fields) => {
                for key in [
                    "label",
                    "lowLabel",
                    "highLabel",
                    "unit",
                    "guidance",
                    "noteGuidance",
                ] {
                    fields.remove(key);
                }
                fields.values_mut().for_each(strip);
            }
            Value::Array(items) => items.iter_mut().for_each(strip),
            _ => {}
        }
    }
    let mut value = json!(rubric);
    strip(&mut value);
    value
}

pub(super) async fn propose(
    tx: &Transaction<'_>,
    actor: &str,
    candidate: Candidate,
    assistant: bool,
) -> Result<Value, Error> {
    if !assistant && !candidate.available_in_workspace() {
        return Err(Error::Forbidden);
    }
    let rubric = shape(&candidate)?;
    if let Some(rubric) = rubric {
        let issues = rubric.issues();
        if !issues.is_empty() {
            return Ok(json!({"issues":issues}));
        }
    }
    let fingerprint = context(tx, &candidate, false).await?;
    if !assistant && let Candidate::Schedule { rubric, .. } = &candidate {
        let previous: Rubric = stored(fingerprint["previous"].clone())?;
        if grading_shape(&previous) != grading_shape(rubric) {
            return Err(Error::Forbidden);
        }
        if previous == *rubric {
            return Err(Error::Invalid);
        }
    }
    if !assistant && let Candidate::Publish { rubric, .. } = &candidate {
        let saved: Rubric = stored(fingerprint["previous"].clone())?;
        if *rubric != saved {
            return Err(Error::Conflict);
        }
    }
    let preview = preview(&candidate, &fingerprint);
    let stored = json!({"candidate":candidate,"context":fingerprint,"assistant":assistant,"preview":preview});
    let row = tx.query_one("INSERT INTO homework_program_proposals(actor,candidate) VALUES ($1,$2) RETURNING id::text",
        &[&actor,&stored]).await?;
    let mut preview = preview;
    preview["proposal"] = json!(row.get::<_, String>(0));
    Ok(preview)
}

fn preview(candidate: &Candidate, fingerprint: &Value) -> Value {
    let updated = fingerprint
        .get("next")
        .cloned()
        .and_then(|value| serde_json::from_value::<Rubric>(value).ok());
    let rubric = shape(candidate)
        .expect("validated candidate")
        .or(updated.as_ref());
    let mut preview_context = fingerprint.clone();
    if let Some(fields) = preview_context.as_object_mut() {
        fields.remove("audienceSnapshot");
    }
    json!({"candidate":candidate,"context":preview_context,
        "complete":rubric.map(|rubric|rubric.example(true)),"mixed":rubric.map(|rubric|rubric.example(false)),
        "maximumSevenDayPoints":rubric.map(|rubric| maximum_week(candidate)*rubric.cap),"form":rubric.map(Rubric::form)})
}

pub(super) async fn preview_for(
    tx: &Transaction<'_>,
    actor: &str,
    proposal: &str,
) -> Result<Value, Error> {
    uuid(proposal)?;
    let value: Value = tx.query_opt("SELECT candidate->'preview' FROM homework_program_proposals
      WHERE id=$1::text::uuid AND actor=$2 AND candidate->>'assistant'='true' AND expires_at>now() AND result IS NULL",
      &[&proposal,&actor]).await?.ok_or(Error::NotFound)?.get(0);
    Ok(value)
}

fn maximum_week(candidate: &Candidate) -> u32 {
    match candidate {
        Candidate::Publish {
            schedule:
                Schedule {
                    cadence: Cadence::Once,
                    ..
                },
            ..
        } => 1,
        Candidate::Publish {
            schedule:
                Schedule {
                    cadence: Cadence::Weekdays { days },
                    ..
                },
            ..
        } => days.len() as u32,
        _ => 7,
    }
}

pub(super) async fn confirm(
    tx: &Transaction<'_>,
    actor: &str,
    input: Confirmation,
    assistant: bool,
) -> Result<Value, Error> {
    uuid(&input.proposal)?;
    let row = tx
        .query_opt(
            "SELECT candidate,result,expires_at>now() FROM homework_program_proposals
        WHERE id=$1::text::uuid AND actor=$2 FOR UPDATE",
            &[&input.proposal, &actor],
        )
        .await?
        .ok_or(Error::Forbidden)?;
    let bound: Value = row.get(0);
    if bound["assistant"] != assistant {
        return Err(Error::Forbidden);
    }
    let candidate: Candidate = stored(bound["candidate"].clone())?;
    if !assistant && !candidate.available_in_workspace() {
        return Err(Error::Forbidden);
    }
    if let Some(result) = row.get::<_, Option<Value>>(1) {
        return Ok(result);
    }
    if !row.get::<_, bool>(2) || context(tx, &candidate, true).await? != bound["context"] {
        return Err(Error::Conflict);
    }
    if shape(&candidate)?.is_some_and(|rubric| !rubric.issues().is_empty()) {
        return Err(Error::Invalid);
    }
    let result = apply(tx, actor, candidate).await?;
    tx.execute(
        "UPDATE homework_program_proposals SET result=$2 WHERE id=$1::text::uuid",
        &[&input.proposal, &result],
    )
    .await?;
    Ok(result)
}

async fn program_context(
    tx: &Transaction<'_>,
    id: &str,
    expected: i32,
    lock: bool,
) -> Result<Value, Error> {
    let lock = if lock { " FOR UPDATE" } else { "" };
    let row = tx
        .query_opt(
            &format!(
                "SELECT draft, draft_revision FROM homework_programs
      WHERE id=$1::text::uuid AND NOT retired{lock}"
            ),
            &[&id],
        )
        .await?
        .ok_or(Error::NotFound)?;
    if row.get::<_, i32>(1) != expected {
        return Err(Error::Conflict);
    }
    Ok(row.get(0))
}

async fn context(tx: &Transaction<'_>, candidate: &Candidate, lock: bool) -> Result<Value, Error> {
    match candidate {
        Candidate::Create { .. } => Ok(json!({})),
        Candidate::UpdateGuidance {
            program,
            expected_revision,
            changes,
        } => {
            let previous = program_context(tx, program, *expected_revision, lock).await?;
            let mut draft: Rubric = stored(previous.clone())?;
            if !draft.set_guidance(changes) {
                return Err(Error::Invalid);
            }
            Ok(json!({"previous":previous,"next":draft}))
        }
        Candidate::Fork {
            program,
            expected_revision,
            ..
        }
        | Candidate::Update {
            program,
            expected_revision,
            ..
        } => Ok(json!({"previous":program_context(tx,program,*expected_revision,lock).await?})),
        Candidate::Retire {
            program,
            expected_revision,
        } => {
            let previous = program_context(tx, program, *expected_revision, lock).await?;
            let lock = if lock {
                " FOR SHARE OF c FOR UPDATE OF a"
            } else {
                ""
            };
            let courses: Vec<String> = tx
                .query(
                    &format!(
                        "SELECT c.name FROM homework_assignments a
                         JOIN courses c ON c.id=a.course_id
                         WHERE a.program_id=$1::text::uuid AND NOT a.retired
                         ORDER BY c.name, a.id{lock}"
                    ),
                    &[&program],
                )
                .await?
                .into_iter()
                .map(|row| row.get(0))
                .collect();
            Ok(json!({"previous": previous, "courses": courses}))
        }
        Candidate::Publish {
            program,
            expected_revision,
            schedule,
            ..
        } => {
            let previous = match (program, expected_revision) {
                (Some(program), Some(expected)) => {
                    program_context(tx, program, *expected, lock).await?
                }
                (None, None) => Value::Null,
                _ => return Err(Error::Invalid),
            };
            let (audience, group, ids) = schedule.audience_fields();
            let course_lock = if lock { " FOR UPDATE" } else { "" };
            let course = tx
                .query_opt(
                    &format!(
                        "SELECT name, homework_today()::text FROM courses
              WHERE id=$1::text::uuid AND open AND points_enabled{course_lock}"
                    ),
                    &[&schedule.course],
                )
                .await?
                .ok_or(Error::Conflict)?;
            if schedule.starts_on < course.get::<_, String>(1) {
                return Err(Error::Conflict);
            }
            if lock {
                tx.query("SELECT id FROM course_enrollments WHERE course_id=$1::text::uuid ORDER BY id FOR SHARE",
                    &[&schedule.course]).await?;
            }
            if let Some(group) = group {
                tx.query_opt(
                    "SELECT 1 FROM groups WHERE id=$1::text::uuid AND course_id=$2::text::uuid",
                    &[&group, &schedule.course],
                )
                .await?
                .ok_or(Error::Invalid)?;
            }
            let population: Vec<String> = tx.query_one("SELECT COALESCE(array_agg(id::text ORDER BY id),'{}')
               FROM course_enrollments WHERE course_id=$1::text::uuid AND active
               AND ($2='course' OR $2='group' AND group_id=$3::text::uuid OR $2='selected' AND id::text=ANY($4))",
                &[&schedule.course,&audience,&group,&ids]).await?.get(0);
            if audience == "selected" && population.len() != ids.len() {
                return Err(Error::Conflict);
            }
            if !matches!(schedule.cadence, Cadence::Once) {
                validate_overlap(tx, schedule).await?;
            }
            // Membership IDs bind confirmation; they are removed from the model-facing preview.
            Ok(
                json!({"courseName":course.get::<_,String>(0),"count":population.len(),
                "audienceSnapshot":population,"previous":previous,"effectiveOn":schedule.starts_on}),
            )
        }
        Candidate::Schedule {
            assignment,
            expected_revision,
            effective_on,
            ..
        } => {
            let result = assignment_context(tx, assignment, *expected_revision, lock).await?;
            let row = tx.query_one("SELECT (SELECT v.rubric FROM homework_assignment_versions av
                JOIN homework_versions v USING(program_id,version) WHERE av.assignment_id=a.id
                AND av.effective_on<=$2::text::date ORDER BY av.effective_on DESC,av.version DESC LIMIT 1),
                $2::text::date>=greatest(homework_today(),a.starts_on) AND (a.ends_on IS NULL OR a.ends_on >= $2::text::date)
                  AND (a.cadence<>'once' OR a.starts_on=$2::text::date),
                (SELECT count(*) FROM course_enrollments e WHERE e.course_id=a.course_id AND e.active
                   AND homework_scheduled(a,e.id,$2::text::date)
                   AND NOT EXISTS (SELECT FROM homework_occurrences o WHERE o.assignment_id=a.id
                     AND o.enrollment_id=e.id AND o.report_on=$2::text::date))
                FROM homework_assignments a WHERE a.id=$1::text::uuid", &[&assignment,&effective_on]).await?;
            if !row.get::<_, bool>(1) {
                return Err(Error::Conflict);
            }
            Ok(
                json!({"assignment":result,"previous":row.get::<_,Option<Value>>(0),
                "count":row.get::<_,i64>(2),"effectiveOn":effective_on}),
            )
        }
        Candidate::Pause {
            assignment,
            expected_revision,
        }
        | Candidate::Resume {
            assignment,
            expected_revision,
        } => {
            let state = assignment_context(tx, assignment, *expected_revision, lock).await?;
            if state["paused"] == matches!(candidate, Candidate::Pause { .. }) {
                return Err(Error::Conflict);
            }
            Ok(state)
        }
        Candidate::MoveOnce {
            assignment,
            expected_revision,
            starts_on,
        } => {
            let mut state = assignment_context(tx, assignment, *expected_revision, lock).await?;
            let row = tx.query_opt("SELECT a.starts_on::text AS previous,
                 (SELECT count(*) FROM homework_occurrences o WHERE o.assignment_id=a.id) AS existing
               FROM homework_assignments a JOIN courses c ON c.id=a.course_id
               WHERE a.id=$1::text::uuid AND a.cadence='once' AND c.open
                 AND $2::text::date>=homework_today() AND a.starts_on<>$2::text::date",
                &[&assignment,&starts_on]).await?.ok_or(Error::Conflict)?;
            state["previousDate"] = json!(row.get::<_, String>("previous"));
            state["effectiveOn"] = json!(starts_on);
            state["existingReports"] = json!(row.get::<_, i64>("existing"));
            Ok(state)
        }
    }
}

async fn validate_overlap(tx: &Transaction<'_>, schedule: &Schedule) -> Result<(), Error> {
    let (audience, group, _) = schedule.audience_fields();
    if let Some(replaces) = &schedule.replaces {
        tx.query_opt("SELECT 1 FROM homework_assignments WHERE id=$1::text::uuid AND course_id=$2::text::uuid
           AND cadence<>'once' AND replaces IS NULL AND NOT retired AND starts_on<=$3::text::date
           AND (ends_on IS NULL OR ends_on>=$4::text::date)",
           &[&replaces,&schedule.course,&schedule.starts_on,&schedule.ends_on]).await?.ok_or(Error::Invalid)?;
    }
    let overlap = tx
        .query_one(
            "SELECT EXISTS (SELECT FROM homework_assignments
       WHERE course_id=$1::text::uuid AND cadence<>'once' AND NOT retired
         AND ($2::text IS NULL OR id<>$2::text::uuid)
         AND daterange(starts_on,ends_on,'[]') && daterange($3::text::date,$4::text::date,'[]')
         AND (audience<>'group' OR $5<>'group' OR group_id=$6::text::uuid))",
            &[
                &schedule.course,
                &schedule.replaces,
                &schedule.starts_on,
                &schedule.ends_on,
                &audience,
                &group,
            ],
        )
        .await?
        .get(0);
    if overlap {
        Err(Error::Conflict)
    } else {
        Ok(())
    }
}

async fn assignment_context(
    tx: &Transaction<'_>,
    id: &str,
    expected: i32,
    lock: bool,
) -> Result<Value, Error> {
    let lock = if lock {
        " FOR SHARE OF c FOR UPDATE OF a"
    } else {
        ""
    };
    let row = tx
        .query_opt(
            &format!(
                "SELECT a.revision,a.paused,a.course_id::text,c.name,
                   COALESCE(
                     (SELECT v.rubric->'label' FROM homework_assignment_versions av
                      JOIN homework_versions v USING(program_id,version)
                      WHERE av.assignment_id=a.id
                      ORDER BY av.effective_on DESC, av.version DESC LIMIT 1),
                     (SELECT p.draft->'label' FROM homework_programs p WHERE p.id=a.program_id)
                   ) AS program_label
       FROM homework_assignments a JOIN courses c ON c.id=a.course_id
       WHERE a.id=$1::text::uuid AND c.points_enabled AND NOT a.retired{lock}"
            ),
            &[&id],
        )
        .await?
        .ok_or(Error::NotFound)?;
    if row.get::<_, i32>(0) != expected {
        return Err(Error::Conflict);
    }
    Ok(
        json!({"paused":row.get::<_,bool>(1),"course":row.get::<_,String>(2),"courseName":row.get::<_,String>(3),"programLabel":row.get::<_,Option<Value>>(4)}),
    )
}

async fn version(
    tx: &Transaction<'_>,
    actor: &str,
    program: &str,
    rubric: &Rubric,
) -> Result<i32, Error> {
    tx.query_one(
        "SELECT id FROM homework_programs WHERE id=$1::text::uuid FOR UPDATE",
        &[&program],
    )
    .await?;
    let row = tx.query_one("INSERT INTO homework_versions(program_id,version,rubric,author)
       SELECT $1::text::uuid,coalesce(max(version),0)+1,$2,$3 FROM homework_versions WHERE program_id=$1::text::uuid
       RETURNING version", &[&program,&json!(rubric),&actor]).await?;
    Ok(row.get(0))
}

async fn apply(tx: &Transaction<'_>, actor: &str, candidate: Candidate) -> Result<Value, Error> {
    match candidate {
        Candidate::Create { rubric, template } => {
            create(tx, actor, &rubric, None, template.as_deref()).await
        }
        Candidate::Fork {
            program, rubric, ..
        } => create(tx, actor, &rubric, Some(&program), None).await,
        Candidate::Update {
            program, rubric, ..
        } => {
            update_draft(tx, &program, &rubric).await?;
            Ok(json!({"program":program,"saved":true}))
        }
        Candidate::Publish {
            program,
            template,
            rubric,
            schedule,
            ..
        } => {
            let program = match program {
                Some(program) => program,
                None => create(tx, actor, &rubric, None, template.as_deref()).await?["program"]
                    .as_str()
                    .expect("program id")
                    .to_owned(),
            };
            let (audience, group, ids) = schedule.audience_fields();
            let (cadence, days) = schedule.cadence_fields();
            let row = tx.query_one("INSERT INTO homework_assignments(course_id,program_id,audience,group_id,enrollment_ids,
                cadence,weekdays,starts_on,ends_on,replaces)
                VALUES ($1::text::uuid,$2::text::uuid,$3,$4::text::uuid,
                  ARRAY(SELECT unnest($5::text[])::uuid),$6,$7,$8::text::date,$9::text::date,$10::text::uuid)
                RETURNING id::text", &[&schedule.course,&program,&audience,&group,&ids,&cadence,&days,
                &schedule.starts_on,&schedule.ends_on,&schedule.replaces]).await?;
            let assignment: String = row.get(0);
            tx.execute(
                "INSERT INTO homework_membership(enrollment_id,group_id)
              SELECT id,group_id FROM course_enrollments WHERE course_id=$1::text::uuid AND active
              ON CONFLICT (enrollment_id) WHERE left_at IS NULL DO NOTHING",
                &[&schedule.course],
            )
            .await?;
            let version = version(tx, actor, &program, &rubric).await?;
            schedule_version(tx, &assignment, &program, version, &schedule.starts_on).await?;
            update_draft(tx, &program, &rubric).await?;
            Ok(json!({"assignment":assignment,"version":version,"effectiveOn":schedule.starts_on}))
        }
        Candidate::Schedule {
            assignment,
            rubric,
            effective_on,
            ..
        } => {
            let program: String = tx
                .query_one(
                    "UPDATE homework_assignments SET revision=revision+1
                WHERE id=$1::text::uuid RETURNING program_id::text",
                    &[&assignment],
                )
                .await?
                .get(0);
            let version = version(tx, actor, &program, &rubric).await?;
            // Follow the latest publication only if the saved form still matches
            // it. Never overwrite independent draft edits or a later schedule.
            tx.execute("UPDATE homework_programs p SET draft=$3,draft_revision=draft_revision+1
                FROM (SELECT av.effective_on,v.rubric FROM homework_assignment_versions av
                    JOIN homework_versions v USING(program_id,version)
                    WHERE av.assignment_id=$1::text::uuid ORDER BY av.effective_on DESC,av.version DESC LIMIT 1) prior
                WHERE p.id=$2::text::uuid AND p.draft=prior.rubric AND prior.effective_on<=$4::text::date",
                &[&assignment,&program,&json!(rubric),&effective_on]).await?;
            schedule_version(tx, &assignment, &program, version, &effective_on).await?;
            Ok(json!({"assignment":assignment,"version":version,"effectiveOn":effective_on}))
        }
        Candidate::UpdateGuidance {
            program,
            expected_revision,
            changes,
        } => {
            let mut draft: Rubric =
                stored(program_context(tx, &program, expected_revision, false).await?)?;
            if !draft.set_guidance(&changes) {
                return Err(Error::Invalid);
            }
            update_draft(tx, &program, &draft).await?;
            Ok(json!({"program":program,"saved":true}))
        }
        Candidate::MoveOnce {
            assignment,
            starts_on,
            ..
        } => {
            let initial = tx
                .query_one(
                    "SELECT program_id::text,version FROM homework_assignment_versions
               WHERE assignment_id=$1::text::uuid ORDER BY effective_on DESC,version DESC LIMIT 1",
                    &[&assignment],
                )
                .await?;
            tx.execute("UPDATE homework_assignments
              SET starts_on=$2::text::date,ends_on=CASE WHEN ends_on IS NULL THEN NULL ELSE $2::text::date END,
                  revision=revision+1 WHERE id=$1::text::uuid", &[&assignment,&starts_on]).await?;
            tx.execute("INSERT INTO homework_assignment_versions(assignment_id,program_id,version,effective_on)
               VALUES($1::text::uuid,$2::text::uuid,$3,$4::text::date) ON CONFLICT DO NOTHING",
               &[&assignment,&initial.get::<_,String>(0),&initial.get::<_,i32>(1),&starts_on]).await?;
            Ok(json!({"assignment":assignment,"effectiveOn":starts_on}))
        }
        Candidate::Pause { assignment, .. } => pause(tx, &assignment, true).await,
        Candidate::Resume { assignment, .. } => pause(tx, &assignment, false).await,
        Candidate::Retire { program, .. } => {
            tx.execute("UPDATE homework_programs SET retired=true,draft_revision=draft_revision+1 WHERE id=$1::text::uuid",&[&program]).await?;
            tx.execute("WITH retired AS (
              UPDATE homework_assignments SET retired=true,revision=revision+1
              WHERE program_id=$1::text::uuid AND NOT retired RETURNING id,course_id
            ) INSERT INTO homework_schedule_breaks(assignment_id,course_id) SELECT id,course_id FROM retired",
              &[&program]).await?;
            Ok(json!({"program":program,"retired":true}))
        }
    }
}

async fn pause(tx: &Transaction<'_>, assignment: &str, paused: bool) -> Result<Value, Error> {
    let course: String = tx
        .query_one(
            "UPDATE homework_assignments SET paused=$2,revision=revision+1
       WHERE id=$1::text::uuid RETURNING course_id::text",
            &[&assignment, &paused],
        )
        .await?
        .get(0);
    if paused {
        tx.execute("INSERT INTO homework_schedule_breaks(assignment_id,course_id) VALUES ($1::text::uuid,$2::text::uuid)",
            &[&assignment,&course]).await?;
    } else {
        tx.execute(
            "UPDATE homework_schedule_breaks SET ended_at=statement_timestamp()
            WHERE assignment_id=$1::text::uuid AND ended_at IS NULL",
            &[&assignment],
        )
        .await?;
    }
    Ok(json!({"assignment":assignment,"paused":paused}))
}

async fn create(
    tx: &Transaction<'_>,
    actor: &str,
    rubric: &Rubric,
    source: Option<&str>,
    template: Option<&str>,
) -> Result<Value, Error> {
    let id: String = tx
        .query_one(
            "INSERT INTO homework_programs(owner,draft,copied_from,source_template)
        VALUES ($1,$2,$3::text::uuid,$4) RETURNING id::text",
            &[&actor, &json!(rubric), &source, &template],
        )
        .await?
        .get(0);
    Ok(json!({"program":id,"saved":true}))
}

async fn schedule_version(
    tx: &Transaction<'_>,
    assignment: &str,
    program: &str,
    version: i32,
    date: &str,
) -> Result<(), Error> {
    tx.execute(
        "INSERT INTO homework_assignment_versions(assignment_id,program_id,version,effective_on)
        VALUES ($1::text::uuid,$2::text::uuid,$3,$4::text::date)",
        &[&assignment, &program, &version, &date],
    )
    .await?;
    Ok(())
}

async fn update_draft(tx: &Transaction<'_>, program: &str, rubric: &Rubric) -> Result<(), Error> {
    tx.execute("UPDATE homework_programs SET draft=$2,draft_revision=draft_revision+1 WHERE id=$1::text::uuid",
        &[&program,&json!(rubric)]).await?;
    Ok(())
}
