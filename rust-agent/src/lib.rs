use std::{collections::HashSet, future::Future, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::time::Instant;
use unicode_normalization::UnicodeNormalization;

mod attendance;
mod contact_refs;
mod copy;
mod html;
mod intent;
mod model;
mod observation;
mod openai;
mod schema;
mod tools;

#[cfg(test)]
mod tests;

pub use attendance::Status as AttendanceStatus;
pub use observation::Observation;
pub use openai::{OpenAiSelection, openai_options};

use observation::{Recorder, Signal};
use tools::{Allowed, Labels, Name};

const TURN_LIMIT: Duration = Duration::from_secs(45);
const MAX_TURNS: usize = 6;
const MAX_HISTORY: usize = 12;
const MAX_HISTORY_TEXT: usize = 1200;
const MAX_LABELS: usize = 100;
const MAX_QUESTION: usize = 1000;
const WRITE_INTENT: &str = r"(?i)\b(merge|clear|reset|flag|mark|record|add|create|save|change|edit|update|remove|delete|enroll|correct|set|undo|revert|retire|archive|pause|resume|rename)\b|ادمج|دمج|سجّل|سجل|حط|أضف|اضف|أنشئ|انشئ|عدل|عدّل|صحح|غيّر|غير|تصفير|صفّر|\b(?:[اإأ]?حذف(?:ه|ها|هم)?|أزل(?:ه|ها|هم)?|ازل(?:ه|ها|هم)?|إزالة|ازالة|ا?مسح(?:ه|ها|هم)?|إلغاء|الغاء|تراجع|أرشف(?:ة|ه|ها)?|ارشف(?:ة|ه|ها)?)\b";

fn requests_write(question: &str) -> bool {
    // “Record” and “سجل” also occur as nouns in attendance lookups.
    let Some(nouns) = schema::regex(
        r"(?i)\battendance\s+(?:records?|marks?)\b|\b(?:create|prepare|build) (?:a |an |the )?(?:(?:small|short|html|attendance|session) )*report\b|(?:أرني|ارني|اعرض|عرض|شوف)\s+سجل\b|غير\s+(?:ال)?مسجّ?ل|لم\s+يُ?سجّ?ل",
    ) else {
        return false;
    };
    matches(WRITE_INTENT, &nouns.replace_all(question, " "))
}

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_input_schema")]
    pub input_schema: Value,
}

fn default_input_schema() -> Value {
    serde_json::json!({"type":"object"})
}

/// A fixed Ashbal tool dispatcher scoped to the current signed-in identity.
pub trait Backend: Sync {
    fn current(&self) -> Result<()>;
    fn catalog(&self) -> impl Future<Output = Result<Vec<Tool>>> + Send;
    /// Return the unwrapped successful tool result. Recheck server-side access on dispatch.
    fn call(&self, name: &str, args: Value) -> impl Future<Output = Result<Value>> + Send;
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    En,
    Ar,
}

impl Language {
    pub fn text<'a>(self, en: &'a str, ar: &'a str) -> &'a str {
        match self {
            Self::En => en,
            Self::Ar => ar,
        }
    }

    pub fn for_question(self, question: &str) -> Self {
        detect_language(question, self)
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum ChatRole {
    User,
    Assistant,
}

#[derive(Clone, PartialEq, Eq, Deserialize, Serialize)]
struct ChatMessage {
    role: ChatRole,
    content: String,
}

#[derive(Default, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct Context {
    #[serde(deserialize_with = "deserialize_turns")]
    turns: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    history: Vec<ChatMessage>,
    labels: Labels,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    attendance: Option<intent::Attendance>,
    #[serde(default, skip_serializing_if = "observation::false_value")]
    clarifying: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model_question: Option<String>,
    #[serde(default, skip_serializing_if = "SelectedModelOptions::is_empty")]
    model_selection: SelectedModelOptions,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    choices: Vec<AttendanceChoice>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    choice_language: Option<Language>,
}

#[derive(Default, Clone, PartialEq, Eq, Deserialize, Serialize)]
struct SelectedModelOptions {
    course_id: Option<String>,
    student_id: Option<String>,
    date: Option<String>,
}

impl SelectedModelOptions {
    fn is_empty(&self) -> bool {
        self.course_id.is_none() && self.student_id.is_none() && self.date.is_none()
    }

    fn apply(&mut self, choice: ModelSelection) -> Result<()> {
        match choice {
            ModelSelection::Course(id) if schema::uuid(&id) => self.course_id = Some(id),
            ModelSelection::Student(id) if schema::uuid(&id) => self.student_id = Some(id),
            ModelSelection::Date(date) if schema::date(&date) => self.date = Some(date),
            _ => return Err("invalid assistant selection".into()),
        }
        Ok(())
    }
}

fn deserialize_turns<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> std::result::Result<Vec<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum SavedTurn {
        Question(String),
        Legacy { question: String },
    }
    Ok(Vec::<SavedTurn>::deserialize(input)?
        .into_iter()
        .map(|turn| match turn {
            SavedTurn::Question(question) | SavedTurn::Legacy { question } => question,
        })
        .collect())
}

impl Context {
    /// Telegram contact grants can outlive a change in course access. Keep the
    /// student's questions and date follow-ups, but require fresh attendance data.
    pub fn forget_student_results(&mut self) {
        self.history.retain(|entry| entry.role == ChatRole::User);
        self.labels.clear();
    }

    fn typed_choice(&self, question: &str) -> Option<AttendanceSelection> {
        if !self.clarifying
            || self.choices.is_empty()
            || requests_write(question)
            || has_private_input(question)
        {
            return None;
        }
        let query = intent::words(question);
        if query.is_empty() {
            return None;
        }
        if let Some(number) = query
            .strip_prefix("option ")
            .or_else(|| query.strip_prefix("خيار "))
            .or_else(|| query.strip_prefix("الخيار "))
            && let Some(index) = number.parse::<usize>().ok().and_then(|n| n.checked_sub(1))
        {
            return self
                .choices
                .get(index)
                .filter(|choice| choice.valid())
                .map(|choice| choice.selection.clone());
        }
        let today = intent::damascus_date(chrono::Utc::now());
        let matching = |exact: bool| {
            let mut candidates = self.choices.iter().filter(|choice| {
                if !choice.valid() {
                    return false;
                }
                match &choice.selection {
                    AttendanceSelection::Course(_)
                    | AttendanceSelection::Model(ModelSelection::Course(_)) => {
                        let base = choice
                            .label
                            .strip_suffix(" (Open)")
                            .or_else(|| choice.label.strip_suffix(" (Closed)"))
                            .or_else(|| choice.label.strip_suffix(" (مفتوحة)"))
                            .or_else(|| choice.label.strip_suffix(" (مغلقة)"))
                            .unwrap_or(&choice.label);
                        if exact {
                            intent::words(&choice.label) == query || intent::words(base) == query
                        } else {
                            let name = query
                                .strip_prefix("in ")
                                .or_else(|| query.strip_prefix("في "))
                                .unwrap_or(&query);
                            attendance::name_matches(base, name)
                        }
                    }
                    AttendanceSelection::Date(date)
                    | AttendanceSelection::Model(ModelSelection::Date(date)) => {
                        if exact {
                            (intent::words(&choice.label) == query
                                && intent::exact_day(&choice.label, today)
                                    .is_none_or(|day| &day == date))
                                || choice.label.split_once(" · ").is_some_and(|(label, _)| {
                                    intent::words(label) == query
                                        && intent::exact_day(question, today).is_none()
                                })
                        } else {
                            intent::date_followup(question, today)
                                && intent::exact_day(question, today).as_ref() == Some(date)
                        }
                    }
                    AttendanceSelection::Model(ModelSelection::Student(_)) => {
                        exact && intent::words(&choice.label) == query
                    }
                    AttendanceSelection::Status(_) => false,
                }
            });
            let first = candidates.next()?;
            candidates.next().is_none().then(|| first.selection.clone())
        };
        matching(true).or_else(|| matching(false))
    }

    /// Keep short date and course-number replies in the discussion's language.
    pub fn response_language(&self, question: &str, fallback: Language) -> Language {
        let today = intent::damascus_date(chrono::Utc::now());
        let neutral_followup = |text: &str| {
            matches(r"^\p{Nd}+$", text.trim())
                || !matches(r"[\p{Arabic}&&\p{L}]", text) && intent::date_followup(text, today)
        };
        if neutral_followup(question)
            && let Some(previous) = self.turns.iter().rev().find(|text| {
                !neutral_followup(text) && matches(r"(?i)[a-z]{3}|[\p{Arabic}&&\p{L}]{3}", text)
            })
        {
            return fallback.for_question(previous);
        }
        fallback.for_question(question)
    }

    fn sanitize(&mut self) {
        self.turns.retain(|question| {
            question.encode_utf16().count() <= MAX_QUESTION && !has_private_input(question)
        });
        self.turns
            .drain(..self.turns.len().saturating_sub(MAX_TURNS));
        self.history.retain(|entry| {
            !entry.content.trim().is_empty()
                && entry.content.encode_utf16().count() <= MAX_HISTORY_TEXT
                && !has_private_input(&entry.content)
        });
        self.history
            .drain(..self.history.len().saturating_sub(MAX_HISTORY));
        let mut count = 0;
        self.labels.retain(|id, label| {
            let valid = count < MAX_LABELS && schema::uuid(id) && tools::safe_label(label);
            count += usize::from(valid);
            valid
        });
        if let Some(attendance) = &mut self.attendance {
            attendance.sanitize();
        }
        self.choices.retain(AttendanceChoice::valid);
        self.choices.truncate(MAX_CHOICES);
    }
}

/// An immutable proposal for the caller to store and bind to a single-use approval.
#[derive(Clone, Deserialize, Serialize)]
pub struct Draft {
    #[serde(alias = "tool")]
    name: Name,
    args: Value,
}

pub enum Reply {
    Answer(String),
    Approval { text: String, draft: Draft },
    Report(Vec<u8>),
}

/// A read-only answer to a structured attendance question.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub enum AttendanceSelection {
    Course(String),
    Date(String),
    Status(Option<AttendanceStatus>),
    Model(ModelSelection),
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub enum ModelSelection {
    Course(String),
    Student(String),
    Date(String),
}

#[derive(Clone, Deserialize, PartialEq, Eq, Serialize)]
pub struct AttendanceChoice {
    pub label: String,
    pub selection: AttendanceSelection,
}

const MAX_CHOICES: usize = 6;

impl AttendanceChoice {
    fn valid(&self) -> bool {
        tools::safe_label(&self.label)
            && match &self.selection {
                AttendanceSelection::Course(id)
                | AttendanceSelection::Model(
                    ModelSelection::Course(id) | ModelSelection::Student(id),
                ) => schema::uuid(id),
                AttendanceSelection::Date(date)
                | AttendanceSelection::Model(ModelSelection::Date(date)) => schema::date(date),
                AttendanceSelection::Status(_) => true,
            }
    }
}

/// An incoming question or a local choice authenticated by the adapter.
pub enum TurnInput<'a> {
    Question(&'a str),
    Choice(AttendanceSelection),
}

pub struct TurnOutcome {
    pub reply: Reply,
    pub html: Option<String>,
    pub observation: Observation,
    pub choices: Vec<AttendanceChoice>,
    pub language: Language,
    help: Option<copy::Help>,
    clarifying: bool,
}

pub struct Agent {
    model: Option<model::Model>,
}

struct Turn<'a, B> {
    backend: &'a B,
    required_tools: HashSet<Name>,
    deadline: Instant,
    observation: Recorder,
    choices: Vec<AttendanceChoice>,
    html: Option<String>,
    help: Option<copy::Help>,
    remember_choices: bool,
}

impl<'a, B: Backend> Turn<'a, B> {
    fn new(backend: &'a B) -> Self {
        Self {
            backend,
            required_tools: HashSet::new(),
            deadline: Instant::now() + TURN_LIMIT,
            observation: Recorder::new(),
            choices: Vec::new(),
            html: None,
            help: None,
            remember_choices: false,
        }
    }

    fn current(&self) -> Result<()> {
        self.backend.current()
    }

    fn help(&mut self, help: copy::Help) -> Reply {
        self.observation.help();
        self.help = Some(help);
        self.remember_choices = true;
        Reply::Answer(help.website.into())
    }

    async fn catalog(&self) -> Result<Vec<Allowed>> {
        self.current()?;
        let catalog = tokio::time::timeout_at(self.deadline, self.backend.catalog()).await??;
        self.current()?;
        if catalog.len() > 500 {
            return Err("agent tool catalog too large".into());
        }
        let mut names = HashSet::new();
        let mut allowed = Vec::new();
        for tool in catalog.into_iter().filter_map(Allowed::from_tool) {
            if !names.insert(tool.name) {
                return Err("duplicate agent tool definition".into());
            }
            allowed.push(tool);
        }
        Ok(allowed)
    }

    async fn read(&mut self, tool: &Allowed, args: Value) -> Result<Value> {
        if tool.name.write() {
            return Err("agent read required".into());
        }
        self.current()?;
        tool.validate(&args)?;
        self.observation.record_tool(tool.name);
        let call = self.backend.call(tool.name.wire(), args);
        let result = match tokio::time::timeout_at(self.deadline, call).await {
            Ok(Ok(result)) => result,
            Ok(Err(error)) => {
                self.observation.mark(Signal::Unavailable);
                return Err(error);
            }
            Err(error) => {
                self.observation.mark(Signal::Unavailable);
                return Err(error.into());
            }
        };
        self.current()?;
        self.required_tools.insert(tool.name);
        Ok(result)
    }

    async fn recheck(&self, draft: Option<&Draft>) -> Result<()> {
        // A grant can expire while the provider is thinking, even if it never
        // requests a tool. Recheck before returning an answer or retaining context.
        let fresh = self.catalog().await?;
        if fresh.is_empty()
            || !self
                .required_tools
                .iter()
                .all(|name| fresh.iter().any(|tool| tool.name == *name))
        {
            return Err("agent role changed".into());
        }
        if let Some(draft) = draft {
            draft.validate(&fresh)?;
        }
        self.current()
    }
}

impl Draft {
    pub fn is_homework_proposal(&self) -> bool {
        self.name == Name::ConfirmHomeworkProgram
    }

    fn validate(&self, catalog: &[Allowed]) -> Result<()> {
        catalog
            .iter()
            .find(|tool| tool.name == self.name && tool.name.write())
            .ok_or("agent tool unavailable")?
            .validate(&self.args)
    }
}

/// Delivery state used by callers with durable dispatch receipts.
pub enum Confirmation {
    Unavailable,
    AccessChanged,
    Uncertain,
    Conflict { attendance: bool },
    Saved,
}

impl Confirmation {
    pub fn text(&self, lang: Language) -> &'static str {
        match self {
            Self::Unavailable => lang.text(
                "This request is no longer available.",
                "لم يعد الطلب متاحاً.",
            ),
            Self::AccessChanged => denied(lang),
            Self::Uncertain => lang.text(
                "The outcome is unknown. Check the result before trying again.",
                "النتيجة غير مؤكدة. تحقق منها قبل المحاولة مجدداً.",
            ),
            Self::Conflict { attendance: true } => lang.text(
                "Attendance changed or could not be saved. Review before trying again.",
                "تغير الحضور أو تعذر حفظه. راجع النتيجة قبل المحاولة.",
            ),
            Self::Conflict { attendance: false } => lang.text(
                "The record changed or could not be saved. Review before trying again.",
                "تغير السجل أو تعذر حفظه. راجع النتيجة.",
            ),
            Self::Saved => lang.text(
                "Request submitted. Check the updated record in Ashbal.",
                "تم إرسال الطلب. تحقق من السجل المحدّث في أشبال.",
            ),
        }
    }
}

impl Agent {
    /// Word a fixed, data-free reply template. This path has no backend,
    /// conversation history, tool definitions or confirmation handles.
    pub async fn family_reply_template(&self, template: &'static str) -> Option<String> {
        let model::Model::OpenAi(model) = self.model.as_ref()?;
        let response = model.propose(&[
            serde_json::json!({"role":"system","content":"Write a short, warm reply from a Quran course team to a family, in the same language as the provided template. Return only plain text. Preserve every {placeholder} exactly once and keep all facts unchanged. Do not invent names, dates, numbers, actions, or commitments."}),
            serde_json::json!({"role":"user","content":template}),
        ], &[], &mut openai::Replay::new(), &mut Recorder::new()).await.ok()?;
        Some(response["content"].as_str()?.trim().to_owned())
    }

    pub fn from_env() -> Result<Self> {
        Ok(Self {
            model: model::Model::from_env()?,
        })
    }

    pub fn without_model() -> Self {
        Self { model: None }
    }

    #[cfg(any(test, feature = "test-fixtures"))]
    pub fn with_openai_fixture(endpoint: &str) -> Result<Self> {
        Ok(Self {
            model: Some(model::Model::OpenAi(openai::OpenAi::fixture(endpoint)?)),
        })
    }

    /// Return the effective selection if the configured OpenAI model is selectable.
    pub fn openai_selection(&self) -> Option<OpenAiSelection> {
        match self.model.as_ref()? {
            model::Model::OpenAi(model) => model.selection(),
        }
    }

    /// Use a validated OpenAI selection for a turn, sharing the configured client.
    pub fn with_openai_selection(&self, selection: &OpenAiSelection) -> Result<Self> {
        let Some(model::Model::OpenAi(model)) = &self.model else {
            return Err("OpenAI provider unavailable".into());
        };
        Ok(Self {
            model: Some(model::Model::OpenAi(model.with_selection(selection)?)),
        })
    }

    /// One conversation path for every host. The backend supplies current grants
    /// and data. A proposal still requires a separately bound confirmation.
    pub async fn turn(
        &self,
        backend: &impl Backend,
        input: TurnInput<'_>,
        fallback: Language,
        context: &mut Context,
    ) -> Result<TurnOutcome> {
        let mut turn = Turn::new(backend);
        let (lang, reply) = match input {
            TurnInput::Question(question) => {
                let question = question.trim();
                let lang = context.response_language(question, fallback);
                let choice = (self.model.is_none()
                    && question.encode_utf16().count() <= MAX_QUESTION)
                    .then(|| context.typed_choice(question))
                    .flatten();
                let lang = choice.as_ref().and(context.choice_language).unwrap_or(lang);
                turn.observation.language(lang);
                let reply = if let Some(choice) = choice {
                    self.choose(choice, lang, context, &mut turn).await
                } else {
                    self.respond_turn(question, lang, context, &mut turn).await
                };
                (lang, reply)
            }
            TurnInput::Choice(choice) => {
                let lang = context.choice_language.unwrap_or(fallback);
                turn.observation.language(lang);
                (lang, self.choose(choice, lang, context, &mut turn).await)
            }
        };
        let reply = reply?;
        turn.choices.retain(AttendanceChoice::valid);
        turn.choices.truncate(MAX_CHOICES);
        let clarifying = turn.observation.clarifying();
        if turn.remember_choices {
            if clarifying {
                context.choices.clone_from(&turn.choices);
            } else {
                context.choices.clear();
            }
            context.choice_language = (!turn.choices.is_empty()).then_some(lang);
        }
        let reply = match reply {
            Reply::Answer(text) => Reply::Answer(bounded(&text, 3500)),
            reply => reply,
        };
        Ok(TurnOutcome {
            observation: turn.observation.finish(&reply),
            reply,
            html: turn.html,
            choices: turn.choices,
            language: lang,
            help: turn.help,
            clarifying,
        })
    }

    async fn choose(
        &self,
        selection: AttendanceSelection,
        lang: Language,
        context: &mut Context,
        turn: &mut Turn<'_, impl Backend>,
    ) -> Result<Reply> {
        if let AttendanceSelection::Model(selection) = selection {
            return self
                .resume_model(Some(selection), None, lang, context, turn)
                .await;
        }
        let catalog = turn.catalog().await?;
        let mut focus = context
            .attendance
            .clone()
            .ok_or("attendance question expired")?;
        focus.sanitize();
        turn.observation.attendance_choice(&selection);
        let reply = attendance::select(selection, lang, &catalog, turn, &mut focus).await?;
        turn.recheck(None).await?;
        context.attendance = Some(focus);
        context.clarifying = turn.observation.clarifying();
        turn.remember_choices = true;
        Ok(reply)
    }

    async fn resume_model(
        &self,
        selection: Option<ModelSelection>,
        text_answer: Option<String>,
        lang: Language,
        context: &mut Context,
        turn: &mut Turn<'_, impl Backend>,
    ) -> Result<Reply> {
        let mut next = context.clone();
        next.sanitize();
        let prior = next
            .model_question
            .take()
            .ok_or("assistant question expired")?;
        let question = text_answer.unwrap_or(prior);
        if requests_write(&question)
            || has_private_input(&question)
            || question.encode_utf16().count() > MAX_QUESTION
        {
            return Err("assistant selection requires a read-only question".into());
        }
        if let Some(selection) = selection {
            next.model_selection.apply(selection)?;
        }
        let model = self
            .model
            .as_ref()
            .ok_or("assistant provider unavailable")?;
        let catalog = turn.catalog().await?;
        let tools: Vec<_> = catalog
            .into_iter()
            .filter(|tool| !tool.name.write())
            .collect();
        if tools.is_empty() {
            turn.observation.mark(Signal::Denied);
            return Ok(Reply::Answer(denied(lang).into()));
        }
        let available: Vec<_> = tools.iter().collect();
        let today = intent::damascus_date(chrono::Utc::now());
        let mut observed_context = next.clone();
        observed_context.turns.retain(|turn| turn != &question);
        turn.observation
            .request(&question, today, &observed_context);
        let deadline = turn.deadline;
        turn.deadline = deadline - Duration::from_secs(2);
        let reply = match model
            .answer(&question, today, lang, &mut next, &available, turn)
            .await
        {
            Some(reply) => reply,
            None => attendance::fallback(&question, lang, &tools, turn).await,
        };
        turn.deadline = deadline;
        if matches!(reply, Reply::Approval { .. }) {
            return Err("assistant selection cannot prepare a write".into());
        }
        turn.recheck(None).await?;
        next.clarifying = turn.observation.clarifying();
        if next.model_question.is_none() {
            next.model_selection = SelectedModelOptions::default();
        }
        *context = next;
        turn.remember_choices = true;
        Ok(reply)
    }

    async fn respond_turn(
        &self,
        question: &str,
        lang: Language,
        context: &mut Context,
        turn: &mut Turn<'_, impl Backend>,
    ) -> Result<Reply> {
        // Even a greeting or built-in help must come from a current sign-in.
        // Only the backend can validate a cached grant against Ashbal.
        if turn.current().is_err() {
            turn.observation.mark(Signal::Denied);
            return Ok(Reply::Answer(denied(lang).into()));
        }
        let catalog = match turn.catalog().await {
            Ok(catalog) if catalog.is_empty() => {
                turn.observation.mark(Signal::Denied);
                return Ok(Reply::Answer(denied(lang).into()));
            }
            Ok(catalog) => catalog,
            Err(_) => {
                turn.observation.mark(Signal::Unavailable);
                return Ok(Reply::Answer(unavailable(lang).into()));
            }
        };
        if question.is_empty()
            || question.encode_utf16().count() > MAX_QUESTION
            || has_private_input(question)
        {
            turn.observation.mark(Signal::Invalid);
            return Ok(Reply::Answer(invalid(lang).into()));
        }
        let today = intent::damascus_date(chrono::Utc::now());
        let mut next = context.clone();
        next.sanitize();
        next.model_question = None;
        next.model_selection = SelectedModelOptions::default();
        turn.observation.request(question, today, &next);

        // When an AI model is configured, let the agent handle every question directly
        // without deterministic regex hijacking or canned-question restrictions.
        if let Some(model) = &self.model {
            let deadline = turn.deadline;
            turn.deadline = deadline - Duration::from_secs(2);
            let available: Vec<_> = catalog.iter().collect();
            let reply = match model
                .answer(question, today, lang, &mut next, &available, turn)
                .await
            {
                Some(reply) => reply,
                None => attendance::fallback(question, lang, &catalog, turn).await,
            };
            turn.deadline = deadline;
            let draft = match &reply {
                Reply::Approval { draft, .. } => Some(draft),
                _ => None,
            };
            if turn.recheck(draft).await.is_err() {
                turn.choices.clear();
                turn.html = None;
                turn.observation.mark(Signal::Denied);
                return Ok(Reply::Answer(denied(lang).into()));
            }
            next.attendance = None;
            next.clarifying = turn.observation.clarifying();
            next.turns.push(question.into());
            if let Reply::Answer(answer) = &reply
                && turn.observation.provider_issue().is_none()
            {
                next.history.push(ChatMessage {
                    role: ChatRole::User,
                    content: question.into(),
                });
                next.history.push(ChatMessage {
                    role: ChatRole::Assistant,
                    content: bounded(answer, MAX_HISTORY_TEXT),
                });
            }
            next.sanitize();
            *context = next;
            turn.remember_choices = true;
            return Ok(reply);
        }

        // Offline / no-inference mode (`ASHBAL_AGENT_PROVIDER=none`): serve built-in
        // help and direct lookups without an external model.
        let subject = intent::words(question);
        if intent::asks_about_html(&subject) && !requests_write(question) {
            let Ok(catalog) = turn.catalog().await else {
                turn.observation.mark(Signal::Denied);
                return Ok(Reply::Answer(denied(lang).into()));
            };
            if catalog.is_empty() {
                turn.observation.mark(Signal::Denied);
                return Ok(Reply::Answer(denied(lang).into()));
            }
            let text = if [Name::GetCourseAttendanceView, Name::ListCourses]
                .iter()
                .all(|name| catalog.iter().any(|tool| tool.name == *name))
            {
                copy::inline_report(lang)
            } else {
                turn.observation.mark(Signal::Unsupported);
                copy::Help::shared(copy::no_html(lang))
            };
            context.model_question = None;
            context.model_selection = SelectedModelOptions::default();
            context.clarifying = false;
            return Ok(turn.help(text));
        }
        if (!intent::is_attendance(&subject) || intent::guidance(&subject))
            && !matches(
                r"(?i)\bhow (?:many|much|often)\b|\bcan (?:i|you) see\b|قديش|كم (?:مرة|عدد)",
                question,
            )
            && (!requests_write(question)
                || matches(r"(?i)\b(how|steps|guide)\b|كيف|شلون", question))
            && let Some(text) = copy::canned(question, lang)
        {
            context.attendance = None;
            context.model_question = None;
            context.model_selection = SelectedModelOptions::default();
            context.clarifying = false;
            return Ok(turn.help(text));
        }
        if matches(
            r"(?i)\b(password|passcode|sign.in phone|verification code)\b|كلمة (?:السر|المرور)|رقم الدخول|رمز التحقق",
            question,
        ) {
            context.attendance = None;
            context.model_question = None;
            context.model_selection = SelectedModelOptions::default();
            context.clarifying = false;
            return Ok(turn.help(copy::account(lang)));
        }
        let deadline = turn.deadline;
        turn.deadline = deadline - Duration::from_secs(2);
        let reply = if let Some(reply) = attendance::plan(question, lang, &catalog, turn).await {
            next.attendance = None;
            reply
        } else if attendance::course_listing(&subject)
            && catalog.iter().any(|tool| tool.name == Name::ListCourses)
        {
            next.attendance = None;
            attendance::list_courses(lang, &catalog, turn).await
        } else if let Some(reply) =
            attendance::lookup(question, today, lang, &catalog, turn, &mut next.attendance).await
        {
            reply
        } else {
            next.attendance = None;
            attendance::fallback(question, lang, &catalog, turn).await
        };
        turn.deadline = deadline;
        let draft = match &reply {
            Reply::Approval { draft, .. } => Some(draft),
            _ => None,
        };
        if turn.recheck(draft).await.is_err() {
            turn.choices.clear();
            turn.observation.mark(Signal::Denied);
            return Ok(Reply::Answer(denied(lang).into()));
        }
        next.clarifying = turn.observation.clarifying();
        next.turns.push(question.into());
        next.sanitize();
        *context = next;
        turn.remember_choices = true;
        Ok(reply)
    }

    /// Dispatch an approval that the caller has already bound and consumed.
    pub async fn confirm(
        &self,
        backend: &impl Backend,
        draft: Draft,
        lang: Language,
    ) -> Result<String> {
        let merge = draft.name == Name::MergeStudents;
        let receipt = self.confirm_with_receipt(backend, draft, || Ok(())).await?;
        if merge && matches!(receipt, Confirmation::Conflict { .. }) {
            return Ok(lang.text(
                "Merge blocked. Neither record changed. Check both names, active status and family details. Check for conflicting course details, events, account use or station activity.",
                "تعذّر الدمج ولم يتغيّر أيّ من السجلّين. راجع الاسمين وحالة النشاط والبيانات العائلية. تحقّق من تعارض بيانات الدورات ووجود أحداث أو استخدام للحساب أو نشاط للمحطة.",
            ).into());
        }
        Ok(receipt.text(lang).into())
    }

    /// Revalidate the proposal before the caller atomically consumes it and records dispatch.
    pub async fn confirm_with_receipt(
        &self,
        backend: &impl Backend,
        draft: Draft,
        before_dispatch: impl FnOnce() -> Result<()> + Send,
    ) -> Result<Confirmation> {
        let turn = Turn::new(backend);
        let Ok(catalog) = turn.catalog().await else {
            return Ok(Confirmation::Unavailable);
        };
        if draft.validate(&catalog).is_err() || turn.current().is_err() {
            return Ok(Confirmation::Unavailable);
        }
        before_dispatch()?;
        let send = backend.call(draft.name.wire(), draft.args.clone());
        let result = tokio::time::timeout(TURN_LIMIT, send).await;
        if turn.current().is_err() {
            return Ok(Confirmation::AccessChanged);
        }
        Ok(match result.ok().and_then(std::result::Result::ok) {
            Some(result) => match outcome(draft.name, &draft.args, &result) {
                Some(true) => Confirmation::Saved,
                Some(false) => Confirmation::Conflict {
                    attendance: draft.name == Name::SyncAttendance,
                },
                None => Confirmation::Uncertain,
            },
            None => Confirmation::Uncertain,
        })
    }
}

fn outcome(name: Name, args: &Value, result: &Value) -> Option<bool> {
    fn matching_result<'a>(id: &str, result: &'a Value) -> Option<&'a str> {
        (result["id"].as_str()? == id).then_some(result["kind"].as_str()?)
    }
    match name {
        Name::SyncAttendance => {
            let expected = args["records"]
                .as_array()?
                .iter()
                .map(|record| record["event"]["id"].as_str())
                .collect::<Option<HashSet<_>>>()?;
            let outcomes = result["outcomes"].as_array()?;
            if expected.is_empty() || expected.len() != outcomes.len() {
                return None;
            }
            let mut seen = HashSet::new();
            let mut saved = true;
            for outcome in outcomes {
                let id = outcome["id"].as_str()?;
                if !expected.contains(id) || !seen.insert(id) {
                    return None;
                }
                let version = outcome.get("current")?;
                if !version.is_null()
                    && (version["eventId"]
                        .as_str()
                        .is_none_or(|id| !schema::uuid(id))
                        || version.get("status").is_none_or(|status| {
                            !status.is_null()
                                && !matches!(
                                    status.as_str(),
                                    Some("present" | "absent" | "excused")
                                )
                        }))
                {
                    return None;
                }
                match matching_result(id, outcome)? {
                    "saved" | "unchanged" => {}
                    "conflict" | "forbidden" | "id_conflict" => saved = false,
                    _ => return None,
                }
            }
            Some(saved)
        }
        Name::SyncStudent => {
            let operation = &args["operation"];
            let id = if operation["kind"] == "note" {
                &operation["event"]["id"]
            } else {
                &operation["id"]
            };
            // The website strips contact details from assistant receipts.
            if let Some(whatsapp) = result.get("currentWhatsapp")
                && !whatsapp.is_null()
                && whatsapp
                    .as_str()
                    .is_none_or(|phone| phone.encode_utf16().count() > 40)
            {
                return None;
            }
            match matching_result(id.as_str()?, result)? {
                "saved" => Some(true),
                "conflict" | "forbidden" | "id_conflict" => Some(false),
                _ => None,
            }
        }
        Name::AppendEvents => {
            let events = args["events"].as_array()?;
            if let Some(count) = result["saved"].as_u64() {
                return (count == events.len() as u64).then_some(true);
            }
            let mut pending = events
                .iter()
                .map(|event| event["id"].as_str().map(str::to_ascii_lowercase))
                .collect::<Option<HashSet<_>>>()?;
            for event in result["events"].as_array()? {
                if let Some(id) = event["id"].as_str() {
                    pending.remove(id);
                    if pending.is_empty() {
                        return Some(true);
                    }
                }
            }
            None
        }
        Name::SaveStudent | Name::CreateStudentInCourse => {
            let input = &args["input"];
            let id = input.get("student").unwrap_or(input)["studentId"].as_str()?;
            result["students"]
                .as_array()?
                .iter()
                .any(|row| row["id"] == id || row["studentId"] == id)
                .then_some(true)
        }
        Name::MergeStudents => result["merged"].as_bool(),
        Name::UpdateProfile => {
            Some(result["name"].as_str()? == args["input"]["name"].as_str()?.trim())
        }
        Name::RecordTeacherMemorization => (result["kind"] == "saved").then_some(true),
        Name::RecordAwqafAssessments => match result["saved"].as_u64()? {
            0 => Some(false),
            count => (count == args["records"].as_array()?.len() as u64).then_some(true),
        },
        Name::ConfirmHomeworkProgram if result["proposal"] == args["proposal"] => {
            result["saved"].as_bool()
        }
        Name::ClearStudentHomework => match result["cleared"].as_bool()? {
            false => Some(false),
            true => {
                let expected_reports = args["reports"].as_array().map_or(0, Vec::len) as u64;
                let expected_drafts = args["drafts"].as_array().map_or(0, Vec::len) as u64;
                (result["reports"].as_u64()? == expected_reports
                    && result["drafts"].as_u64()? == expected_drafts)
                    .then_some(true)
            }
        },
        Name::SetStudentFlag | Name::ClearStudentFlag => result["changed"].as_u64().map(|_| true),
        Name::SaveCourse
        | Name::SetCourseStatus
        | Name::SetCourseThresholds
        | Name::SaveEnrollment
        | Name::SaveGrades
        | Name::SaveGradeDecision
        | Name::SetHandbookReceived => result["saved"].as_bool(),
        _ => None,
    }
}

/// Accept only the application's own student page. Never fetch the URL or
/// forward unrelated query parameters (including search terms) to inference.
pub fn student_reference(question: &str, origin: &str) -> Option<String> {
    if question.encode_utf16().count() > MAX_QUESTION {
        return None;
    }
    let mut result = Vec::new();
    let mut found = false;
    for word in question.split_whitespace() {
        if word.starts_with("https://") {
            let url = url::Url::parse(word).ok()?;
            if found
                || url.origin().ascii_serialization() != origin
                || url.path() != "/"
                || !url.username().is_empty()
                || url.password().is_some()
                || url.fragment().is_some()
            {
                return None;
            }
            let mut ids = url.query_pairs().filter(|(k, _)| k == "student");
            let id = ids.next()?.1;
            if !schema::uuid(&id) || ids.next().is_some() {
                return None;
            }
            result.push(id.to_string());
            found = true;
        } else {
            result.push(word.to_owned())
        }
    }
    found.then(|| result.join(" "))
}

/// Keep sign-in credentials out of inference and chat history.
pub fn has_private_input(question: &str) -> bool {
    if matches(
        r"(?i)(password|passcode|token|secret|كلمة (?:السر|المرور)|رمز التحقق)\s*(?:[:=]|\bis\b|ه[وي]\s)\s*\S+",
        question,
    ) || matches(
        r"(?i)https?://\S*(?:/invite|/reset|/auth/|[?&#](?:token|code|secret|key)=)",
        question,
    ) || matches(
        r"(?i)\b(?:sk[-_][a-z0-9_-]{12,}|(?:ghp|gho|ghs|github_pat)_[a-z0-9_]{12,}|AKIA[A-Z0-9]{16}|eyJ[a-z0-9_-]{6,}\.[a-z0-9_-]{6,}\.[a-z0-9_-]{6,})\b|\bbearer\s+\S+|(?:api[ _-]?key|access[ _-]?key)\s*[:=]\s*\S+|-----BEGIN [A-Z ]*PRIVATE KEY-----",
        question,
    ) {
        return true;
    }
    matches(
        r"(?i)^\s*\p{Nd}{8}\s*$|\b(?:code|otp|الرمز|رمز)\s*[:=]?\s*\p{Nd}{4,8}\b",
        question,
    )
}

fn date_spans(text: &str) -> Vec<(usize, usize)> {
    schema::regex(r"\b[0-9]{4}-[0-9]{2}-[0-9]{2}\b")
        .into_iter()
        .flat_map(|regex| {
            regex
                .find_iter(text)
                .filter_map(|found| {
                    let prefix = text[..found.start()].chars().next_back();
                    let suffix = &text[found.end()..];
                    (schema::date(found.as_str())
                        && !prefix.is_some_and(|ch| ch == '+' || ch == '-' || ch.is_numeric())
                        && !matches(r"^-\p{Nd}", suffix))
                    .then_some((found.start(), found.end()))
                })
                .collect::<Vec<_>>()
        })
        .collect()
}

fn explicit_date(question: &str) -> Option<String> {
    let text = normalize_digits(question);
    let found: HashSet<_> = date_spans(&text)
        .iter()
        .map(|&(start, end)| &text[start..end])
        .collect();
    if found.len() != 1 {
        return None;
    }
    found.into_iter().next().map(str::to_owned)
}

fn detect_language(question: &str, lang: Language) -> Language {
    // An Arabic name can appear inside an English question.
    if matches(
        r"(?i)^\s*(?:there (?:are|is)|are there|is there|how many|who|what|can you|please|show me|did i|i did)\b",
        question,
    ) {
        Language::En
    } else if matches(r"[\p{Arabic}&&\p{L}]{3}", question) {
        Language::Ar
    } else if matches(r"(?i)[a-z]{3}", question) {
        Language::En
    } else {
        lang
    }
}

fn clean_words(text: &str) -> String {
    text.nfkc()
        .flat_map(char::to_lowercase)
        .filter_map(|ch| match ch {
            '\u{064b}'..='\u{065f}' | '\u{0670}' | '\u{0640}' => None,
            'إ' | 'أ' | 'آ' => Some('ا'),
            'ى' => Some('ي'),
            ch if ch.is_alphanumeric() || ch.is_whitespace() => Some(ch),
            _ => Some(' '),
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn matches(pattern: &str, text: &str) -> bool {
    schema::regex(pattern).is_some_and(|regex| regex.is_match(text))
}

fn bounded(text: &str, max: usize) -> String {
    let mut size = 0;
    text.chars()
        .filter(|ch| {
            (*ch == '\n' || !ch.is_control())
                && !matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .take_while(|ch| {
            size += ch.len_utf16();
            size <= max
        })
        .collect()
}

fn diagnostic(outcome: &'static str) {
    eprintln!(
        "{}",
        serde_json::json!({"message": "ashbal_agent", "outcome": outcome})
    );
}

fn unavailable(lang: Language) -> &'static str {
    lang.text(
        "I can’t answer right now. Try again or ask your teacher for help.",
        "ما قدرت جاوب هلق. جرّب مرة ثانية أو اطلب المساعدة من معلمك.",
    )
}

fn invalid(lang: Language) -> &'static str {
    lang.text(
        "Please rephrase your question and leave out any private links, contact details, passwords or codes.",
        "جرّب تسأل بطريقة ثانية من دون روابط خاصة أو بيانات اتصال أو كلمات مرور أو رموز.",
    )
}

fn denied(lang: Language) -> &'static str {
    lang.text(
        "Check that you’re signed in to the right account. If the record is still unavailable, ask your teacher or an administrator.",
        "تأكد أنك مسجّل الدخول بالحساب الصحيح. إذا بقي السجل غير متاح، اسأل معلمك أو المسؤول.",
    )
}

fn unsupported(lang: Language) -> &'static str {
    lang.text(
        "What would you like to check in Ashbal? I can help with attendance, courses, and student records.",
        "شو بدك تشوف بأشبال؟ فيني ساعدك بالحضور أو الدورات أو سجلات الطلاب.",
    )
}

fn normalize_digits(text: &str) -> String {
    text.chars()
        .map(|char| match char {
            '\u{660}'..='\u{669}' => char::from(b'0' + (char as u32 - 0x660) as u8),
            '\u{6f0}'..='\u{6f9}' => char::from(b'0' + (char as u32 - 0x6f0) as u8),
            _ => char,
        })
        .collect()
}
