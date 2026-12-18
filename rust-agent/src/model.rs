use std::collections::HashSet;

use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::NaiveDate;
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    Allowed, AttendanceChoice, AttendanceSelection, Context, Draft, Labels, Language,
    ModelSelection, Name, Reply, Turn, attendance, diagnostic, intent, matches, requests_write,
    schema, tools,
};
use crate::observation::{Recorder, Signal, model_label};
use crate::{Backend, Result, openai::OpenAi};

mod private;
mod private_prompt;
mod private_schema;
#[cfg(test)]
mod private_tests;

const MAX_REPORT: usize = 8 * 1024 * 1024;
const MAX_READS: usize = 5;
const MAX_STEPS: usize = 6;
pub(super) enum Model {
    OpenAi(OpenAi),
}

#[derive(Deserialize)]
struct ModelMessage {
    role: String,
    content: Option<String>,
    #[serde(default)]
    tool_calls: Vec<Call>,
}

#[derive(Deserialize)]
struct Call {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    function: Function,
}

#[derive(Deserialize)]
struct Function {
    name: Name,
    arguments: String,
}

enum Proposal {
    Call(Call),
    Clarify(Option<Clarification>),
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Clarification {
    Date,
    Course,
    Student,
    Detail,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ClarificationArguments {
    kind: Clarification,
}

pub(super) const ASK_QUESTION: &str = "ask_question";

impl Clarification {
    fn parse(text: &str) -> Option<Self> {
        Some(match text.trim() {
            "ASK_DATE" => Self::Date,
            "ASK_COURSE" => Self::Course,
            "ASK_STUDENT" => Self::Student,
            "ASK_DETAIL" => Self::Detail,
            _ => return None,
        })
    }

    fn question(
        &self,
        lang: Language,
        subject: &str,
        date_known: bool,
        context: &Context,
        available: &[&Allowed],
        observation: &Recorder,
    ) -> Option<(&'static str, Name)> {
        use Name::*;
        let allows = |names: &[Name]| {
            names
                .iter()
                .copied()
                .find(|name| available.iter().any(|tool| tool.name == *name))
        };
        let focus = context
            .attendance
            .as_ref()
            .filter(|_| observation.is_followup());
        let own = intent::own(subject) || focus.is_some_and(|focus| focus.own);
        let required = match observation.intent() {
            "attendance_read" | "attendance_report" if own => allows(&[GetMyAttendance]),
            "attendance_read" | "attendance_report" => allows(&[GetCourseAttendanceView]),
            "grades" | "enrollment" => allows(&[GetCourseWorkflow]),
            "courses"
                if matches(
                    r"\b(?:details?|progress|results?|reports?)\b|تفاصيل|تقدم|نتائج|تقرير",
                    subject,
                ) =>
            {
                allows(&[GetCourseWorkflow, ExportCourseReport, ListCourses])
            }
            "courses" => allows(&[ListCourses]),
            "students" => allows(&[FindStudents, GetStudentDetails]),
            "notes" => allows(&[GetNotebookHistory]),
            "account" => allows(&[GetAccount, GetProfile]),
            _ => None,
        }?;
        let text = match self {
            Self::Date
                if matches!(required, GetMyAttendance | GetCourseAttendanceView)
                    && !date_known
                    && !intent::range(subject)
                    && !focus.is_some_and(|focus| focus.date.is_some()) =>
            {
                lang.text("Which date should I check?", "أي تاريخ بدك شيّك عليه؟")
            }
            Self::Course
                if matches!(
                    required,
                    GetCourseAttendanceView | GetCourseWorkflow | ExportCourseReport
                ) && !focus.is_some_and(|focus| {
                    matches!(focus.course, Some(intent::CourseRef::Selected(_)))
                }) =>
            {
                lang.text("Which course should I check?", "أي دورة بدك شيّك عليها؟")
            }
            Self::Student
                if matches!(
                    required,
                    FindStudents | GetStudentDetails | GetNotebookHistory
                ) || required == GetCourseAttendanceView
                    && intent::about_individual(subject) =>
            {
                lang.text("Which student should I check?", "عن أي طالب عم تسأل؟")
            }
            Self::Detail => lang.text("What would you like me to check?", "شو بدك شيّك عليه؟"),
            _ => return None,
        };
        Some((text, required))
    }
}

#[derive(Debug)]
pub(super) struct WrongTool;

impl std::fmt::Display for WrongTool {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("provider requested an unavailable function")
    }
}

impl std::error::Error for WrongTool {}

#[derive(Debug)]
pub(super) struct RateLimited;

impl std::fmt::Display for RateLimited {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("provider rate limited the request")
    }
}

impl std::error::Error for RateLimited {}

pub(super) fn check_provider_status(status: StatusCode) -> Result<()> {
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Err(RateLimited.into());
    }
    if !status.is_success() {
        return Err("provider returned an unsuccessful status".into());
    }
    Ok(())
}

pub(super) fn usage_tokens(usage: &Value) -> Option<u32> {
    let tokens = usage["total_tokens"].as_u64()?;
    u32::try_from(tokens).ok()
}

impl Model {
    pub(super) fn from_env() -> Result<Option<Self>> {
        let provider = std::env::var("ASHBAL_AGENT_PROVIDER");
        if provider.as_deref() != Ok("openai") {
            return Ok(None);
        }
        if [
            "LANGCHAIN_TRACING",
            "LANGCHAIN_TRACING_V2",
            "LANGSMITH_TRACING",
        ]
        .iter()
        .any(|name| std::env::var_os(name).is_some_and(|value| !value.is_empty()))
        {
            return Ok(None);
        }
        Ok(Some(Self::OpenAi(OpenAi::from_env()?)))
    }

    async fn propose(
        &self,
        messages: &[Value],
        definitions: &[Value],
        observation: &mut Recorder,
    ) -> Result<Proposal> {
        let Self::OpenAi(model) = self;
        observation.inference("openai", model_label(model.name()));
        // Reconstruct each request from checked handles. Provider commentary,
        // item IDs and encrypted output are never added to application replay.
        let raw = model.propose(messages, definitions, observation).await?;
        if let Some([call]) = raw["tool_calls"].as_array().map(Vec::as_slice)
            && call["function"]["name"] == ASK_QUESTION
        {
            let arguments = call["function"]["arguments"].as_str().ok_or(WrongTool)?;
            let question =
                serde_json::from_str::<ClarificationArguments>(arguments).map_err(|_| WrongTool)?;
            return Ok(Proposal::Clarify(Some(question.kind)));
        }
        if raw["tool_calls"].as_array().is_some_and(|calls| {
            calls
                .iter()
                .any(|call| Name::deserialize(&call["function"]["name"]).is_err())
        }) {
            return Err(WrongTool.into());
        }
        let message: ModelMessage = serde_json::from_value(raw)?;
        if message.role != "assistant"
            || message.tool_calls.len() > 1
            || message
                .content
                .as_ref()
                .is_some_and(|text| text.encode_utf16().count() > 4000)
        {
            return Err("invalid agent response".into());
        }
        let Some(call) = message.tool_calls.into_iter().next() else {
            return Ok(Proposal::Clarify(
                message.content.as_deref().and_then(Clarification::parse),
            ));
        };
        if call.kind != "function"
            || call.id.is_empty()
            || call.id.len() > 200
            || call.id.contains(char::is_control)
            || call.function.arguments.len() > 16_000
        {
            return Err("invalid agent model call".into());
        }
        Ok(Proposal::Call(call))
    }

    pub(super) async fn answer(
        &self,
        question: &str,
        today: NaiveDate,
        lang: Language,
        context: &mut Context,
        available: &[&Allowed],
        turn: &mut Turn<'_, impl Backend>,
    ) -> Option<Reply> {
        let mut plan = private::Plan::new(question, today, lang, context, &turn.observation)?;
        // The OpenAI client only sees the plan's fixed facts and handles.
        let mut messages = plan.messages();
        let mut current_labels = Labels::new();
        let mut current_courses = HashSet::new();
        let mut last = None;
        let subject = intent::words(question);
        let requested_date = plan.requested_date().map(str::to_owned);
        // A follow-up may refer to a target, but it never inherits an earlier write request.
        let write = requests_write(question);
        let mut definitions: Vec<_> = available
            .iter()
            .filter(|tool| write || !tool.name.write())
            .map(|tool| private_schema::definition(tool))
            .collect();
        if !write {
            definitions.push(json!({"type":"function","function":{
                "name":ASK_QUESTION,
                "description":"Ask one localized follow-up question using a fixed question type.",
                "parameters":{"type":"object","properties":{
                    "kind":{"type":"string","enum":["date","course","student","detail"]}
                },"required":["kind"],"additionalProperties":false}
            }}));
        }
        let file = matches(
            r"(?i)\b(xlsx|excel|download|attachment|spreadsheet)\b|اكسل|إكسل|تحميل|ملف",
            &subject,
        ) && !matches(r"\b(?:pdf|csv|html)\b", &subject);
        let mut repaired = false;
        let mut reads = 0;
        let mut read_requests = HashSet::new();
        for step in 0..MAX_STEPS {
            // The first step follows live discovery. Check the grant again before
            // sending any follow-up, including a retry without a tool result.
            if turn.current().is_err() || (step > 0 && turn.recheck(None).await.is_err()) {
                turn.observation.mark(Signal::Denied);
                return Some(Reply::Answer(super::denied(lang).into()));
            }
            let proposal = match tokio::time::timeout_at(
                turn.deadline,
                self.propose(&messages, &definitions, &mut turn.observation),
            )
            .await
            {
                Ok(Ok(proposal)) => proposal,
                Ok(Err(error)) if error.is::<WrongTool>() => {
                    turn.observation.mark(Signal::WrongTool);
                    diagnostic("proposal_denied");
                    break;
                }
                Ok(Err(error)) if error.is::<RateLimited>() => {
                    turn.observation.mark(Signal::RateLimited);
                    break;
                }
                _ => {
                    turn.observation.mark(Signal::ProviderFailure);
                    diagnostic("model_unavailable");
                    break;
                }
            };
            match proposal {
                Proposal::Clarify(clarification) => {
                    if write {
                        turn.observation.mark(Signal::Clarification);
                        return Some(not_saved(lang));
                    }
                    if let Some((text, required)) = clarification.and_then(|marker| {
                        marker.question(
                            lang,
                            &subject,
                            requested_date.is_some(),
                            context,
                            available,
                            &turn.observation,
                        )
                    }) {
                        turn.required_tools.insert(required);
                        turn.observation.mark(Signal::Clarification);
                        if let Some(marker) = clarification
                            && turn.interactive
                        {
                            let mut choices = plan.choices(marker, today, lang);
                            if matches!(marker, Clarification::Course)
                                && choices.is_empty()
                                && let Some(tool) =
                                    available.iter().find(|tool| tool.name == Name::ListCourses)
                            {
                                let args = if let Some(date) = &requested_date
                                    && tool.schema["properties"].get("attendanceDate").is_some()
                                {
                                    json!({"attendanceDate":date})
                                } else {
                                    json!({})
                                };
                                if let Ok(raw) = turn.read(tool, args.clone()).await
                                    && verify_read(tool.name, &args, &raw).is_ok()
                                {
                                    plan.seed_course_choices(&raw);
                                    choices = plan.choices(marker, today, lang);
                                }
                            }
                            if !choices.is_empty() {
                                turn.choices.extend(choices);
                                context.model_question = Some(question.to_owned());
                            }
                        }
                        return Some(Reply::Answer(text.into()));
                    }
                    if repaired || reads > 0 {
                        break;
                    }
                    repaired = true;
                    messages.push(json!({"role":"user", "content":"Use the current authorized lookup for this question. If a necessary detail cannot be determined, use the matching clarification marker without guessing. Discovery alone does not answer a record question."}));
                }
                Proposal::Call(call) => {
                    let Some(tool) = available
                        .iter()
                        .find(|tool| tool.name == call.function.name)
                    else {
                        turn.observation.mark(Signal::WrongTool);
                        diagnostic("proposal_denied");
                        break;
                    };
                    let Ok((arguments, masked)) = plan.arguments(tool, &call.function.arguments)
                    else {
                        turn.observation.mark(Signal::WrongTool);
                        diagnostic("proposal_invalid");
                        break;
                    };
                    if !tool.name.write() && !read_requests.insert((tool.name, arguments.clone())) {
                        turn.observation.mark(Signal::WrongTool);
                        break;
                    }
                    let proposal = process_call(
                        question,
                        lang,
                        tool,
                        &arguments,
                        &mut current_labels,
                        &current_courses,
                        requested_date.as_deref(),
                        last.as_ref(),
                        turn,
                        write,
                        file,
                    )
                    .await;
                    match proposal {
                        Ok(CallResult::Read(read)) => {
                            if read.name == Name::ListCourses {
                                current_courses = read
                                    .raw
                                    .as_array()
                                    .into_iter()
                                    .flatten()
                                    .filter_map(|course| course["id"].as_str().map(str::to_owned))
                                    .collect();
                            }
                            tools::collect_labels(&read.safe, &mut current_labels, 0, "");
                            tools::collect_labels(&read.safe, &mut context.labels, 0, "");
                            let evidence = plan.evidence(&read, &arguments);
                            if !write && plan.grounds(read.name, &subject) {
                                return plan.reply(&read, lang, &subject, &mut turn.observation);
                            }
                            if write {
                                last = Some(read);
                            }
                            reads += 1;
                            if reads >= MAX_READS {
                                break;
                            }
                            messages.extend(plan.replay(tool.name, &masked, evidence, step));
                        }
                        Ok(CallResult::Reply(reply)) => return Some(reply),
                        Err(_) => {
                            turn.observation.mark(Signal::WrongTool);
                            diagnostic("proposal_invalid");
                            break;
                        }
                    }
                }
            }
        }
        let provider_issue = turn.observation.provider_issue().is_some();
        if write {
            if provider_issue {
                return None;
            }
            turn.observation.mark(Signal::Clarification);
            Some(not_saved(lang))
        } else {
            turn.observation.mark(Signal::NoEvidence);
            None
        }
    }
}

struct Read {
    name: Name,
    session: bool,
    raw: Value,
    safe: Value,
}

enum CallResult {
    Read(Read),
    Reply(Reply),
}

#[allow(clippy::too_many_arguments)]
async fn process_call(
    question: &str,
    lang: Language,
    tool: &Allowed,
    proposal: &str,
    labels: &mut Labels,
    courses: &HashSet<String>,
    requested_date: Option<&str>,
    last: Option<&Read>,
    turn: &mut Turn<'_, impl Backend>,
    write: bool,
    file: bool,
) -> Result<CallResult> {
    let mut args: Value = serde_json::from_str(proposal)?;
    if !args.is_object() {
        return Err("agent arguments must be an object".into());
    }
    if tool.name.write() {
        if !write {
            return Err("agent write intent required".into());
        }
        let args = tools::prepare_proposal(question, tool.name, args, labels)?;
        tool.validate(&args)?;
        if tool.name == Name::SyncAttendance
            && !last
                .is_some_and(|read| read.session && attendance::matches_source(&args, &read.raw))
        {
            return Err("attendance draft differs from current source".into());
        }
        let text = tools::preview(tool.name, &args, lang, labels)?;
        return Ok(CallResult::Reply(Reply::Approval {
            text,
            draft: Draft {
                name: tool.name,
                args,
            },
        }));
    }
    let session = tool.name == Name::GetCourseAttendanceView
        && args.get("view").is_none_or(|view| view == "session");
    if tool.name == Name::GetCourseAttendanceView {
        if let Some(date) = requested_date {
            args["date"] = json!(date);
        }
        if session && (requested_date.is_none() || intent::range(&intent::words(question))) {
            return Err("a session requires an exact requested date".into());
        }
        if args["courseId"] == "none" && !intent::historical(&intent::words(question))
            || args["courseId"] != "none"
                && !args["courseId"]
                    .as_str()
                    .is_some_and(|id| courses.contains(id))
        {
            return Err("attendance course must be discovered".into());
        }
    }
    let attachment = tool.name == Name::ExportCourseReport && args["format"] == "xlsx";
    if attachment
        && (!file
            || !args["courseId"]
                .as_str()
                .is_some_and(|id| courses.contains(id)))
    {
        return Err("agent spreadsheet requires a requested, discovered course report".into());
    }
    let raw = turn.read(tool, args.clone()).await?;
    if tool.name == Name::GetCourseAttendanceView {
        attendance::verify_read(&args, &raw)?;
    }
    if attachment {
        let blob = raw["blob"].as_str().ok_or("agent report requires a file")?;
        if blob.len() > MAX_REPORT.div_ceil(3) * 4 {
            return Err("agent report is too large".into());
        }
        let bytes = STANDARD.decode(blob)?;
        if bytes.len() > MAX_REPORT || !bytes.starts_with(b"PK\x03\x04") {
            return Err("agent report is not a workbook".into());
        }
        return Ok(CallResult::Reply(Reply::Report(bytes)));
    }
    let safe = verify_read(tool.name, &args, &raw)?;
    Ok(CallResult::Read(Read {
        name: tool.name,
        session,
        raw,
        safe,
    }))
}

fn verify_read(name: Name, args: &Value, raw: &Value) -> Result<Value> {
    let valid = match name {
        Name::GetMyAttendance => return attendance::model_own_result(raw),
        Name::ListCourses => raw.as_array().is_some_and(|courses| {
            courses.len() <= 10_000
                && courses.iter().all(|course| {
                    course["id"].as_str().is_some_and(schema::uuid)
                        && course["name"].as_str().is_some_and(tools::safe_label)
                        && course["open"].is_boolean()
                })
        }),
        Name::FindStudents => raw["students"].is_array() && raw["total"].as_u64().is_some(),
        Name::GetStudentDetails => raw["student"]["studentId"] == args["studentId"],
        Name::GetCourseWorkflow => {
            raw["course"]["id"] == args["courseId"] && raw["rows"].is_array()
        }
        Name::GetNotebookHistory => raw["records"].is_array() && raw["total"].as_u64().is_some(),
        Name::ExportCourseReport => {
            raw["course"]["id"] == args["courseId"]
                && raw["rows"].is_array()
                && raw["columns"].is_array()
        }
        _ => true,
    };
    if !valid {
        return Err("agent result differs from requested source".into());
    }
    tools::safe_result(raw).ok_or_else(|| "invalid agent tool result".into())
}

fn grounding_read(name: Name, question: &str) -> bool {
    if intent::own(question) {
        return name == Name::GetMyAttendance;
    }
    if intent::is_attendance(question) {
        return name == Name::GetCourseAttendanceView;
    }
    if matches(r"\b(?:note|notes|history)\b|ملاحظ[ةات]|السجل", question) {
        return name == Name::GetNotebookHistory;
    }
    if matches(
        r"\b(?:grade|grades|report|members|enrollment|enrollments)\b|علامات|تقرير|انتساب",
        question,
    ) {
        return matches!(name, Name::GetCourseWorkflow | Name::ExportCourseReport);
    }
    if matches(r"\b(?:students?|roster)\b|طالب|طلاب", question) {
        return matches!(
            name,
            Name::FindStudents | Name::GetStudentDetails | Name::GetCourseWorkflow
        );
    }
    true
}

fn observed_reply(read: &Read, lang: Language, observation: &mut Recorder) -> Reply {
    let records = match read.name {
        Name::ListCourses => &read.raw,
        Name::FindStudents => &read.raw["students"],
        Name::GetMyAttendance => &read.raw["attendance"],
        Name::GetNotebookHistory => &read.raw["records"],
        Name::GetCourseWorkflow | Name::ExportCourseReport => &read.raw["rows"],
        Name::GetCourseAttendanceView if read.session => &read.raw["session"],
        _ => &Value::Null,
    };
    if records.as_array().is_some_and(Vec::is_empty) {
        observation.mark(Signal::NoEvidence);
    }
    Reply::Answer(tools::render_result(&read.safe, lang))
}

fn not_saved(lang: Language) -> Reply {
    Reply::Answer(
        lang.text(
            "No change has been saved. Please clarify the record and change.",
            "لم يُحفظ أي تغيير. يرجى توضيح السجل والتغيير المطلوب.",
        )
        .into(),
    )
}
