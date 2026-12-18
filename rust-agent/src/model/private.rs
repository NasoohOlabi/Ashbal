use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{Datelike, Days, NaiveDate};
use ring::rand::{SecureRandom, SystemRandom};
use serde_json::{Value, json};

use super::{
    Allowed, AttendanceChoice, AttendanceSelection, Clarification, Context, Language,
    ModelSelection, Name, Read, Recorder, Reply, Result, Signal, attendance, intent, matches,
    private_prompt, private_schema, schema, tools,
};
use crate::{date_spans, normalize_digits, requests_write};

const MAX_REFERENCES: usize = 48;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Phrase,
    Number,
    Date,
    Course,
    Student,
    Enrollment,
    Event,
    Teacher,
}

impl Kind {
    fn label(self) -> &'static str {
        match self {
            Self::Phrase => "phrase",
            Self::Number => "number",
            Self::Date => "date",
            Self::Course => "course",
            Self::Student => "student",
            Self::Enrollment => "enrollment",
            Self::Event => "event",
            Self::Teacher => "teacher",
        }
    }
}

struct Reference {
    handle: String,
    kind: Kind,
    value: Value,
}

pub(super) struct Plan {
    nonce: String,
    refs: Vec<Reference>,
    messages: Vec<Value>,
    subject: String,
    prior: Option<String>,
    date: Option<String>,
    course: Option<String>,
    student: Option<String>,
    courses: Vec<(String, String)>,
    students: Vec<(String, String)>,
    course_checked: Option<bool>,
    student_checked: bool,
    course_name: Option<String>,
    goal: &'static str,
    write: bool,
    create: bool,
}

impl Plan {
    pub(super) fn new(
        question: &str,
        today: NaiveDate,
        lang: Language,
        context: &Context,
        observation: &Recorder,
    ) -> Option<Self> {
        let mut nonce = [0; 9];
        SystemRandom::new().fill(&mut nonce).ok()?;
        let followup = observation.is_followup();
        let prior_question = followup.then(|| context.turns.last()).flatten();
        let subject = intent::words(question);
        let range = intent::range(&subject);
        let normalized = normalize_digits(question);
        let explicit_dates = date_spans(&normalized);
        let date = context
            .model_selection
            .date
            .clone()
            .filter(|date| schema::date(date))
            .or_else(|| intent::exact_day(question, today))
            .or_else(|| {
                if explicit_dates.is_empty() && !intent::date_followup(question, today) {
                    prior_question.and_then(|prior| intent::exact_day(prior, today))
                } else {
                    None
                }
            });
        let create = matches(
            r"\b(?:new|create|add|enroll)\b|(?:جديد|انشئ|اضف|ضم)",
            &subject,
        );
        let goal = if observation.intent() == "unknown"
            && let Some(previous) = prior_question
        {
            let mut recorder = Recorder::new();
            recorder.request(previous, today, &Context::default());
            recorder.intent()
        } else {
            observation.intent()
        };
        let mut result = Self {
            nonce: URL_SAFE_NO_PAD.encode(nonce),
            refs: Vec::new(),
            messages: Vec::new(),
            subject,
            prior: prior_question.map(|text| intent::words(text)),
            date,
            course: context.model_selection.course_id.clone(),
            student: context.model_selection.student_id.clone(),
            courses: Vec::new(),
            students: Vec::new(),
            course_checked: None,
            student_checked: false,
            course_name: None,
            goal,
            write: requests_write(question),
            create,
        };
        let (cues, mut phrases) = private_prompt::facts(question);
        let query_dates: Vec<_> = explicit_dates
            .into_iter()
            .filter_map(|(start, end)| normalized.get(start..end))
            .collect();
        let mut references = Vec::new();
        for (purpose, date) in [
            ("current_day", Some(today.to_string())),
            ("requested_day", result.date.clone()),
        ] {
            if let Some(date) = date {
                result.reference(&mut references, Kind::Date, json!(date), purpose);
            }
        }
        if range {
            for (index, date) in query_dates.iter().take(2).enumerate() {
                result.reference(
                    &mut references,
                    Kind::Date,
                    json!(date),
                    if index == 0 {
                        "range_start"
                    } else {
                        "range_end"
                    },
                );
            }
            if let Some((start, end)) = range_dates(&result.subject, today) {
                result.reference(
                    &mut references,
                    Kind::Date,
                    json!(start.to_string()),
                    "range_start",
                );
                result.reference(
                    &mut references,
                    Kind::Date,
                    json!(end.to_string()),
                    "range_end",
                );
            }
        }
        if let Some(pattern) = schema::regex(r"(?:^|\s)[+-]?\p{Nd}+(?:\.\p{Nd}+)?(?:\s|$)") {
            phrases.extend(
                pattern
                    .find_iter(question)
                    .map(|item| item.as_str().trim().to_owned()),
            );
        }
        for phrase in phrases.into_iter().take(24) {
            if !tools::safe_label(&phrase) {
                continue;
            }
            if let Ok(value) = serde_json::from_str::<Value>(&normalize_digits(&phrase))
                && value.is_number()
            {
                result.reference(&mut references, Kind::Number, value, "request_value");
            } else if !schema::date(&normalize_digits(&phrase)) {
                result.reference(
                    &mut references,
                    Kind::Phrase,
                    json!(phrase),
                    "request_phrase",
                );
            }
        }
        result.messages = private_prompt::message(
            &cues,
            lang,
            goal,
            followup,
            if range {
                "range"
            } else if result.date.is_some() {
                "exact"
            } else {
                "unspecified"
            },
            json!(references),
        );
        Some(result)
    }

    fn reference(&mut self, list: &mut Vec<Value>, kind: Kind, value: Value, purpose: &str) {
        if let Some(handle) = self.issue(kind, value)
            && !list
                .iter()
                .any(|entry| entry["handle"] == handle && entry["purpose"] == purpose)
        {
            list.push(json!({"handle":handle,"kind":kind.label(),"purpose":purpose}));
        }
    }

    fn issue(&mut self, kind: Kind, value: Value) -> Option<String> {
        if let Some(existing) = self
            .refs
            .iter()
            .find(|entry| entry.kind == kind && entry.value == value)
        {
            return Some(existing.handle.clone());
        }
        if self.refs.len() >= MAX_REFERENCES {
            return None;
        }
        let handle = format!("ref_{}_{}", self.nonce, self.refs.len() + 1);
        self.refs.push(Reference {
            handle: handle.clone(),
            kind,
            value,
        });
        Some(handle)
    }

    pub(super) fn messages(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.messages)
    }

    pub(super) fn requested_date(&self) -> Option<&str> {
        self.date.as_deref()
    }

    fn student_query(&self) -> Option<&Reference> {
        unique(self.refs.iter().filter(|reference| {
            reference.kind == Kind::Phrase
                && reference.value.as_str().is_some_and(|phrase| {
                    self.course_name
                        .as_ref()
                        .is_none_or(|course| intent::words(phrase) != *course)
                })
        }))
    }

    pub(super) fn discovery(
        &self,
        marker: Clarification,
        available: &[&Allowed],
    ) -> Option<(Name, Value)> {
        match marker {
            Clarification::Course => {
                let tool = available
                    .iter()
                    .find(|tool| tool.name == Name::ListCourses)?;
                let date = self.date.as_deref().and_then(|date| {
                    self.refs
                        .iter()
                        .find(|reference| reference.kind == Kind::Date && reference.value == date)
                });
                let args = match date {
                    Some(date) if tool.schema["properties"].get("attendanceDate").is_some() => {
                        json!({"attendanceDate":date.handle})
                    }
                    _ => json!({}),
                };
                let dated = args.get("attendanceDate").is_some();
                (self.course_checked != Some(dated)).then_some((Name::ListCourses, args))
            }
            Clarification::Student if !self.student_checked => {
                available
                    .iter()
                    .find(|tool| tool.name == Name::FindStudents)?;
                Some((
                    Name::FindStudents,
                    json!({"query":self.student_query()?.handle}),
                ))
            }
            _ => None,
        }
    }

    pub(super) fn selection_resolved(&self, marker: Clarification) -> bool {
        let kind = match marker {
            Clarification::Course => Kind::Course,
            Clarification::Student => Kind::Student,
            Clarification::Date => return self.date.is_some(),
            Clarification::Detail => return false,
        };
        self.refs.iter().any(|reference| reference.kind == kind)
    }

    pub(super) fn arguments(&self, tool: &Allowed, text: &str) -> Result<(String, Value)> {
        let masked: Value = serde_json::from_str(text)?;
        let definition = private_schema::definition(tool);
        if !masked.is_object() || !schema::accepts(&definition["function"]["parameters"], &masked) {
            return Err("invalid planning call".into());
        }
        let args = self.resolve(tool.name, "", &masked, 0)?;
        Ok((args.to_string(), masked))
    }

    fn resolve(&self, name: Name, key: &str, value: &Value, depth: usize) -> Result<Value> {
        if depth > 12 {
            return Err("planning arguments too deep".into());
        }
        match value {
            Value::Object(object) => object
                .iter()
                .map(|(key, value)| {
                    if !private_schema::field(key) {
                        return Err("unknown planning field".into());
                    }
                    Ok((key.clone(), self.resolve(name, key, value, depth + 1)?))
                })
                .collect::<Result<serde_json::Map<_, _>>>()
                .map(Value::Object),
            Value::Array(values) if values.len() <= 50 => values
                .iter()
                .map(|value| self.resolve(name, key, value, depth + 1))
                .collect::<Result<Vec<_>>>()
                .map(Value::Array),
            Value::Bool(_) | Value::Null => Ok(value.clone()),
            Value::String(text) if private_schema::public_value(key, text) => Ok(value.clone()),
            Value::String(text)
                if self.create
                    && key == "id"
                    && text == "new_record"
                    && matches!(name, Name::SaveCourse | Name::SaveEnrollment) =>
            {
                Ok(value.clone())
            }
            Value::String(text) => {
                let expected = reference_kind(name, key).ok_or("unsupported planning value")?;
                self.refs
                    .iter()
                    .find(|entry| entry.handle == *text && entry.kind == expected)
                    .map(|entry| entry.value.clone())
                    .ok_or_else(|| "invalid planning handle".into())
            }
            _ => Err("invalid planning literal".into()),
        }
    }

    fn named(&self, value: &Value) -> bool {
        value
            .as_str()
            .is_some_and(|label| contains_label(&self.subject, label))
    }

    fn matched<'a>(&self, rows: &'a [Value]) -> Option<&'a Value> {
        let mut direct = rows.iter().filter(|row| self.named(row_name(row)));
        if let Some(row) = direct.next() {
            return direct.next().is_none().then_some(row);
        }
        self.prior.as_ref().and_then(|prior| {
            unique(rows.iter().filter(|row| {
                row_name(row)
                    .as_str()
                    .is_some_and(|label| contains_label(prior, label))
            }))
        })
    }

    fn course<'a>(&self, rows: &'a [Value]) -> Option<&'a Value> {
        if let Some(course) = &self.course {
            return unique(rows.iter().filter(|row| row["id"] == *course));
        }
        let number =
            schema::regex(r"\b(?:course|class|دورة|حلقة)(?: (?:number|رقم))? ([0-9]{1,4})\b")
                .and_then(|pattern| {
                    pattern
                        .captures(&self.subject)
                        .map(|found| found[1].to_owned())
                });
        if let Some(number) = number {
            return unique(rows.iter().filter(|row| {
                row["name"].as_str().is_some_and(|name| {
                    intent::words(name).split_whitespace().last() == Some(&number)
                })
            }));
        }
        if let Some(row) = self.matched(rows) {
            return Some(row);
        }
        if rows.iter().any(|row| self.named(&row["name"])) {
            return None;
        }
        let named_request = self
            .refs
            .iter()
            .any(|reference| reference.kind == Kind::Phrase);
        if named_request {
            return None;
        }
        unique(rows.iter().filter(|row| row["recordedOnDate"] == true))
            .or_else(|| unique(rows.iter()))
    }

    fn append_id(&mut self, result: &mut Value, key: &str, kind: Kind, value: &Value) {
        if value.as_str().is_some_and(schema::uuid)
            && let Some(alias) = self.issue(kind, value.clone())
        {
            result[key] = json!(alias);
        }
    }

    pub(super) fn evidence(&mut self, read: &Read, arguments: &str) -> Value {
        let raw = &read.raw;
        let args: Value = serde_json::from_str(arguments).unwrap_or(Value::Null);
        let mut result = json!({"status":"checked"});
        match read.name {
            Name::ListCourses => {
                self.course_checked = Some(args.get("attendanceDate").is_some());
                self.courses = choices(raw, "id");
                if let Some(row) = raw.as_array().and_then(|rows| self.course(rows)) {
                    self.course_name = row["name"].as_str().map(intent::words);
                    self.append_id(&mut result, "courseId", Kind::Course, &row["id"]);
                } else if raw.as_array().is_some_and(Vec::is_empty) {
                    result = json!({"status":"no_course_match"});
                } else {
                    result = json!({"status":"choose_course"});
                }
            }
            Name::FindStudents => {
                let queried_name = self
                    .student_query()
                    .is_some_and(|query| query.value == args["query"]);
                self.student_checked |= queried_name;
                self.students = choices(&raw["students"], "studentId");
                let selected = raw["students"].as_array().and_then(|rows| {
                    if let Some(student) = &self.student {
                        return unique(rows.iter().filter(|row| row["studentId"] == *student));
                    }
                    self.matched(rows).or_else(|| {
                        (!self.write && raw["total"] == 1 && queried_name)
                            .then(|| unique(rows.iter()))
                            .flatten()
                    })
                });
                if let Some(row) = selected {
                    self.student = row["studentId"].as_str().map(str::to_owned);
                    self.append_id(&mut result, "studentId", Kind::Student, &row["studentId"]);
                } else if raw["total"] == 0 {
                    result = json!({"status":"no_student_match"});
                } else {
                    result = json!({"status":"choose_student"});
                }
            }
            Name::GetStudentDetails => {
                let value = &raw["student"]["studentId"];
                self.student = value.as_str().map(str::to_owned);
                self.append_id(&mut result, "studentId", Kind::Student, value);
                if let Some(enrollment) = raw["courses"].as_array().and_then(|rows| {
                    unique(rows.iter().filter(|row| {
                        args["courseId"].is_null() || row["courseId"] == args["courseId"]
                    }))
                }) {
                    self.append_id(
                        &mut result,
                        "enrollmentId",
                        Kind::Enrollment,
                        &enrollment["enrollmentId"],
                    );
                }
            }
            Name::GetCourseAttendanceView if read.session => {
                if let Some(row) = self.session_student(raw) {
                    let student = row["studentId"].clone();
                    let enrollment = row["enrollmentId"].clone();
                    let event = row["eventId"].clone();
                    self.student = student.as_str().map(str::to_owned);
                    self.append_id(&mut result, "studentId", Kind::Student, &student);
                    self.append_id(&mut result, "enrollmentId", Kind::Enrollment, &enrollment);
                    if event.is_null() {
                        result["expectedEventId"] = Value::Null;
                    } else {
                        self.append_id(&mut result, "expectedEventId", Kind::Event, &event);
                    }
                } else if self.individual_attendance() {
                    self.students = choices(&raw["session"], "studentId");
                    result = json!({"status":"choose_student"});
                }
            }
            Name::GetCourseWorkflow => {
                if let Some(row) = raw["rows"].as_array().and_then(|rows| {
                    if let Some(student) = &self.student {
                        unique(
                            rows.iter()
                                .filter(|row| row["student"]["studentId"] == *student),
                        )
                    } else {
                        self.matched(rows)
                    }
                }) {
                    let enrollment = row.get("enrollmentId").unwrap_or(&row["enrollment"]["id"]);
                    self.append_id(&mut result, "enrollmentId", Kind::Enrollment, enrollment);
                    self.append_id(
                        &mut result,
                        "studentId",
                        Kind::Student,
                        &row["student"]["studentId"],
                    );
                }
                if let Some(teacher) = raw["teachers"]
                    .as_array()
                    .and_then(|rows| self.matched(rows))
                {
                    self.append_id(&mut result, "teacherId", Kind::Teacher, &teacher["id"]);
                }
            }
            Name::GetNotebookHistory => {
                if let Some(row) = raw["records"]
                    .as_array()
                    .and_then(|rows| unique(rows.iter()))
                    && row["undone"] != true
                {
                    self.append_id(&mut result, "targetId", Kind::Event, &row["event"]["id"]);
                }
            }
            _ => {}
        }
        result
    }

    pub(super) fn choices(
        &self,
        marker: Clarification,
        today: NaiveDate,
        lang: Language,
    ) -> Vec<AttendanceChoice> {
        let choice = |label, selection| AttendanceChoice {
            label,
            selection: AttendanceSelection::Model(selection),
        };
        match marker {
            Clarification::Course => self
                .courses
                .iter()
                .map(|(id, label)| choice(label.clone(), ModelSelection::Course(id.clone())))
                .collect(),
            Clarification::Student => self
                .students
                .iter()
                .map(|(id, label)| choice(label.clone(), ModelSelection::Student(id.clone())))
                .collect(),
            Clarification::Date => [
                (0, lang.text("Today", "اليوم")),
                (1, lang.text("Yesterday", "مبارح")),
                (2, lang.text("Two days ago", "قبل مبارح")),
            ]
            .into_iter()
            .filter_map(|(offset, label)| {
                let day = today.checked_sub_days(Days::new(offset))?;
                Some(choice(
                    label.to_owned(),
                    ModelSelection::Date(day.to_string()),
                ))
            })
            .collect(),
            Clarification::Detail => Vec::new(),
        }
    }

    fn session_student<'a>(&self, raw: &'a Value) -> Option<&'a Value> {
        let rows = raw["session"].as_array()?;
        if let Some(student) = &self.student {
            return unique(rows.iter().filter(|row| row["studentId"] == *student));
        }
        self.matched(rows)
    }

    fn individual_attendance(&self) -> bool {
        intent::about_individual(&self.subject)
            || self.prior.as_deref().is_some_and(intent::about_individual)
    }

    pub(super) fn replay(
        &self,
        name: Name,
        args: &Value,
        evidence: Value,
        step: usize,
    ) -> [Value; 2] {
        let id = format!("call_{}_{}", self.nonce, step + 1);
        [
            json!({"role":"assistant", "content":null, "tool_calls":[
                {"id":id,"type":"function","function":{"name":name.wire(),"arguments":args.to_string()}}
            ]}),
            json!({"role":"tool","tool_call_id":id,"content":evidence.to_string()}),
        ]
    }

    pub(super) fn grounds(&self, read: &Read, arguments: &str) -> bool {
        use Name::*;
        let args: Value = serde_json::from_str(arguments).unwrap_or(Value::Null);
        let view = args["view"].as_str();
        let report = args["report"].as_str();
        let own = intent::own(&self.subject) || self.prior.as_deref().is_some_and(intent::own);
        match (self.goal, read.name) {
            ("attendance_read" | "attendance_report", GetMyAttendance) => own,
            ("attendance_read" | "attendance_report", GetCourseAttendanceView) => {
                !own && (self.date.is_none() || intent::range(&self.subject) || read.session)
                    && (!self.individual_attendance()
                        || read.session
                            && (self.student.is_some()
                                || read.raw["session"].as_array().is_some_and(Vec::is_empty)))
            }
            ("attendance_report", ExportCourseReport) => !own && report == Some("attendance"),
            ("grades", GetCourseWorkflow) => matches!(view, None | Some("grades" | "readiness")),
            ("grades", ExportCourseReport) => report == Some("grades"),
            ("enrollment", GetCourseWorkflow) => view == Some("membership"),
            ("enrollment", ExportCourseReport) => {
                matches!(report, Some("participants" | "students"))
            }
            ("notes", GetNotebookHistory) => true,
            ("students", GetStudentDetails) => true,
            ("students", FindStudents) => {
                matches(
                    r"^(?:please )?(?:find|search|list|show|look up|which students)\b|^(?:ابحث|دور|اعرض|ارني|ورجيني)\b",
                    &self.subject,
                ) && !matches(
                    r"\b(?:details?|profile|information|birth year|location)\b|تفاصيل|معلومات|بيانات|سنة الميلاد|السكن",
                    &self.subject,
                )
            }
            ("students", GetCourseWorkflow) => {
                view == Some("membership")
                    && matches(r"\b(?:courses?|classes?)\b|دور[ةه]|حلق[ةه]", &self.subject)
            }
            ("courses", ListCourses) => {
                attendance::course_listing(&self.subject)
                    || matches(r"\b(?:courses|classes)\b|دورات|حلقات", &self.subject)
                        && !matches(
                            r"\b(?:details?|reports?|progress|results?|schedules?|times?|hours?|starts?|ends?)\b|تفاصيل|تقارير|تقرير|نتائج|تقدم|مواعيد",
                            &self.subject,
                        )
            }
            ("courses", ExportCourseReport) => matches(
                r"\b(?:reports?|exports?)\b|تقارير|تقرير|تصدير",
                &self.subject,
            ),
            ("account", GetAccount | GetProfile) => true,
            _ => false,
        }
    }

    pub(super) fn reply(
        &self,
        read: &Read,
        lang: Language,
        recorder: &mut Recorder,
    ) -> Option<Reply> {
        if read.session {
            let mut raw = read.raw.clone();
            if self.individual_attendance() {
                let Some(row) = self.session_student(&raw).cloned() else {
                    recorder.mark(Signal::NoEvidence);
                    return Some(Reply::Answer(
                        lang.text(
                            "I found no attendance row for that student in this session.",
                            "ما لقيت سجل حضور لهالطالب بهالجلسة.",
                        )
                        .into(),
                    ));
                };
                raw["session"] = json!([row]);
            }
            if raw["session"].as_array().is_some_and(Vec::is_empty) {
                recorder.mark(Signal::NoEvidence);
            }
            return attendance::render(&raw, lang).map(Reply::Answer);
        }
        if read.name == Name::GetCourseAttendanceView {
            return Some(Reply::Answer(tools::render_result(&read.safe, lang)));
        }
        Some(super::observed_reply(read, lang, recorder))
    }
}

fn unique<T>(mut values: impl Iterator<Item = T>) -> Option<T> {
    let first = values.next()?;
    values.next().is_none().then_some(first)
}

fn row_name(row: &Value) -> &Value {
    row.get("name").unwrap_or(&row["student"]["name"])
}

fn choices(value: &Value, id_key: &str) -> Vec<(String, String)> {
    let rows = value.as_array().map(Vec::as_slice).unwrap_or_default();
    rows.iter()
        .filter_map(|row| {
            let id = row[id_key].as_str().filter(|id| schema::uuid(id))?;
            let name = row["name"]
                .as_str()
                .filter(|name| tools::safe_label(name))?;
            Some((id.to_owned(), name.to_owned()))
        })
        .take(crate::MAX_CHOICES)
        .collect()
}

fn contains_label(subject: &str, label: &str) -> bool {
    let label = intent::words(label);
    !label.is_empty() && format!(" {subject} ").contains(&format!(" {label} "))
}

fn reference_kind(name: Name, key: &str) -> Option<Kind> {
    Some(match key {
        "courseId" => Kind::Course,
        "studentId" => Kind::Student,
        "teacherId" => Kind::Teacher,
        "enrollmentId" => Kind::Enrollment,
        "expectedEventId" | "targetId" => Kind::Event,
        "attendanceDate" | "date" | "from" | "to" => Kind::Date,
        "id" => match name {
            Name::SaveCourse | Name::SetCourseStatus | Name::SetCourseThresholds => Kind::Course,
            Name::SaveEnrollment
            | Name::SaveGrades
            | Name::SaveGradeDecision
            | Name::SetHandbookReceived => Kind::Enrollment,
            _ => return None,
        },
        "offset" | "limit" | "attendanceMinimum" | "practicalMinimum" | "theoryMinimum"
        | "practical" | "theory" | "birthYear" => Kind::Number,
        "query" | "search" | "level" | "name" | "firstName" | "lastName" | "location" | "notes"
        | "note" | "reason" | "text" | "tags" => Kind::Phrase,
        _ => return None,
    })
}

fn range_dates(subject: &str, today: NaiveDate) -> Option<(NaiveDate, NaiveDate)> {
    if matches(
        r"\b(?:this week|last week|هالاسبوع|الاسبوع الماضي)\b",
        subject,
    ) {
        let start =
            today.checked_sub_days(Days::new(u64::from(today.weekday().num_days_from_monday())))?;
        if matches(r"\b(?:last week|الاسبوع الماضي)\b", subject) {
            return Some((start.checked_sub_days(Days::new(7))?, start.pred_opt()?));
        }
        return Some((start, today));
    }
    if matches(
        r"\b(?:this month|last month|هالشهر|الشهر الماضي)\b",
        subject,
    ) {
        let start = today.with_day(1)?;
        if matches(r"\b(?:last month|الشهر الماضي)\b", subject) {
            let end = start.pred_opt()?;
            return Some((end.with_day(1)?, end));
        }
        return Some((start, today));
    }
    None
}
