use std::collections::{BTreeMap, BTreeSet};

use chrono::{SecondsFormat, Utc};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{Result, Tool};

use super::{Language, MAX_LABELS, bounded, has_private_input, matches, schema};

pub(super) type Labels = BTreeMap<String, String>;
pub(super) const MAX_TURN_LABELS: usize = 4096;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Name {
    GetNotebook,
    GetAttendanceSummary,
    GetTeacherMemorization,
    GetAdminBoard,
    ListStudentFlags,
    ListQrCardStatus,
    SaveStudent,
    CreateStudentInCourse,
    MergeStudents,
    UpdateProfile,
    RecordTeacherMemorization,
    RecordAwqafAssessments,
    ListHomeworkPrograms,
    PreviewHomeworkProgram,
    GetHomeworkPreview,
    ConfirmHomeworkProgram,
    ListStudentHomework,
    ClearStudentHomework,
    SetStudentFlag,
    ClearStudentFlag,
    GetAccount,
    GetProfile,
    GetMyAttendance,
    ListCourses,
    FindStudents,
    GetStudentDetails,
    GetCourseAttendanceView,
    GetCourseWorkflow,
    GetNotebookHistory,
    ExportCourseReport,
    SyncAttendance,
    SyncStudent,
    AppendEvents,
    SaveCourse,
    SetCourseStatus,
    SetCourseThresholds,
    SaveEnrollment,
    SaveGrades,
    SaveGradeDecision,
    SetHandbookReceived,
}

impl Name {
    pub(super) fn wire(self) -> &'static str {
        match self {
            Self::GetNotebook => "get_notebook",
            Self::GetAttendanceSummary => "get_attendance_summary",
            Self::GetTeacherMemorization => "get_teacher_memorization",
            Self::GetAdminBoard => "get_admin_board",
            Self::ListStudentFlags => "list_student_flags",
            Self::ListQrCardStatus => "list_qr_card_status",
            Self::SaveStudent => "save_student",
            Self::CreateStudentInCourse => "create_student_in_course",
            Self::MergeStudents => "merge_students",
            Self::UpdateProfile => "update_profile",
            Self::RecordTeacherMemorization => "record_teacher_memorization",
            Self::RecordAwqafAssessments => "record_awqaf_assessments",
            Self::ListHomeworkPrograms => "list_homework_programs",
            Self::PreviewHomeworkProgram => "preview_homework_program",
            Self::GetHomeworkPreview => "get_homework_preview",
            Self::ConfirmHomeworkProgram => "confirm_homework_program",
            Self::ListStudentHomework => "list_student_homework",
            Self::ClearStudentHomework => "clear_student_homework",
            Self::SetStudentFlag => "set_student_flag",
            Self::ClearStudentFlag => "clear_student_flag",
            Self::GetAccount => "get_account",
            Self::GetProfile => "get_profile",
            Self::GetMyAttendance => "get_my_attendance",
            Self::ListCourses => "list_courses",
            Self::FindStudents => "find_students",
            Self::GetStudentDetails => "get_student_details",
            Self::GetCourseAttendanceView => "get_course_attendance_view",
            Self::GetCourseWorkflow => "get_course_workflow",
            Self::GetNotebookHistory => "get_notebook_history",
            Self::ExportCourseReport => "export_course_report",
            Self::SyncAttendance => "sync_attendance",
            Self::SyncStudent => "sync_student",
            Self::AppendEvents => "append_events",
            Self::SaveCourse => "save_course",
            Self::SetCourseStatus => "set_course_status",
            Self::SetCourseThresholds => "set_course_thresholds",
            Self::SaveEnrollment => "save_enrollment",
            Self::SaveGrades => "save_grades",
            Self::SaveGradeDecision => "save_grade_decision",
            Self::SetHandbookReceived => "set_handbook_received",
        }
    }

    pub(super) fn write(self) -> bool {
        match self {
            Self::GetNotebook
            | Self::GetAttendanceSummary
            | Self::GetTeacherMemorization
            | Self::GetAdminBoard
            | Self::ListStudentFlags
            | Self::ListQrCardStatus
            | Self::GetAccount
            | Self::GetProfile
            | Self::GetMyAttendance
            | Self::ListCourses
            | Self::FindStudents
            | Self::GetStudentDetails
            | Self::GetCourseAttendanceView
            | Self::GetCourseWorkflow
            | Self::GetNotebookHistory
            | Self::ExportCourseReport => false,
            Self::ListHomeworkPrograms
            | Self::PreviewHomeworkProgram
            | Self::GetHomeworkPreview
            | Self::ListStudentHomework => false,
            Self::SaveStudent
            | Self::CreateStudentInCourse
            | Self::MergeStudents
            | Self::UpdateProfile
            | Self::RecordTeacherMemorization
            | Self::RecordAwqafAssessments
            | Self::SetStudentFlag
            | Self::ClearStudentFlag
            | Self::SyncAttendance
            | Self::SyncStudent
            | Self::AppendEvents
            | Self::SaveCourse
            | Self::SetCourseStatus
            | Self::SetCourseThresholds
            | Self::SaveEnrollment
            | Self::SaveGrades
            | Self::SaveGradeDecision
            | Self::SetHandbookReceived => true,
            Self::ConfirmHomeworkProgram | Self::ClearStudentHomework => true,
        }
    }

    fn title(self, lang: Language) -> &'static str {
        match self {
            Self::SyncAttendance => lang.text("Save attendance", "حفظ الحضور"),
            Self::SyncStudent => lang.text("Save student change", "حفظ تعديل الطالب"),
            Self::AppendEvents => lang.text("Save notebook entry", "حفظ سجل المتابعة"),
            Self::SaveCourse => lang.text("Save course", "حفظ الدورة"),
            Self::SetCourseStatus => lang.text("Change course status", "تغيير حالة الدورة"),
            Self::SetCourseThresholds => lang.text("Change course thresholds", "تغيير حدود الدورة"),
            Self::SaveEnrollment => lang.text("Save enrollment", "حفظ التسجيل"),
            Self::SaveGrades => lang.text("Save grades", "حفظ الدرجات"),
            Self::SaveGradeDecision => lang.text("Save result decision", "حفظ قرار النتيجة"),
            Self::SetHandbookReceived => lang.text("Save handbook receipt", "حفظ استلام الدليل"),
            Self::SaveStudent => lang.text("Save student", "حفظ الطالب"),
            Self::CreateStudentInCourse => {
                lang.text("Create and enroll student", "إضافة طالب وتسجيله")
            }
            Self::MergeStudents => lang.text(
                "Merge into active student and trash inactive duplicate",
                "دمج في سجل الطالب النشط ونقل السجل غير النشط إلى سلة المحذوفات",
            ),
            Self::UpdateProfile => lang.text("Update profile", "تعديل الملف الشخصي"),
            Self::RecordTeacherMemorization => lang.text("Record memorization", "تسجيل الحفظ"),
            Self::RecordAwqafAssessments => lang.text(
                "Record Awqaf assessments in Points",
                "تسجيل سبر الأوقاف في النقاط",
            ),
            Self::SetStudentFlag => lang.text("Change student flag", "تعديل علامة الطالب"),
            Self::ClearStudentFlag => {
                lang.text("Clear flag for all students", "إزالة العلامة عن جميع الطلاب")
            }
            Self::ClearStudentHomework => {
                lang.text("Clear student homework records", "مسح سجلات واجبات الطالب")
            }
            _ => "",
        }
    }
}

fn field(key: &str, lang: Language) -> &str {
    match key {
        "keepId" => lang.text("Keep active", "إبقاء النشط"),
        "duplicateId" => lang.text("Archive inactive", "أرشفة غير النشط"),
        "studentId" => lang.text("Student", "الطالب"),
        "courseId" => lang.text("Course", "الدورة"),
        "enrollmentId" => lang.text("Enrollment", "التسجيل"),
        "teacherId" => lang.text("Teacher", "المعلم"),
        "targetId" => lang.text("Entry to correct", "السجل المراد تصحيحه"),
        "id" => lang.text("Record", "السجل"),
        "name" => lang.text("Name", "الاسم"),
        "firstName" => lang.text("First name", "الاسم الأول"),
        "lastName" => lang.text("Last name", "الكنية"),
        "profile-v1" => lang.text("Student profile", "بيانات الطالب"),
        "sabr" => lang.text("Assessment", "السبر"),
        "mark" => lang.text("Mark", "العلامة"),
        "studentName" => lang.text("Student", "الطالب"),
        "courseName" => lang.text("Course", "الدورة"),
        "teacherName" => lang.text("Teacher", "المعلم"),
        "level" => lang.text("Level", "المستوى"),
        "group" => lang.text("Group", "الحلقة"),
        "active" => lang.text("Active", "نشط"),
        "open" => lang.text("Open", "مفتوحة"),
        "date" => lang.text("Date", "التاريخ"),
        "status" => lang.text("Status", "الحالة"),
        "savedStatus" => lang.text("Saved status", "الحالة المسجّلة"),
        "effectiveStatus" => lang.text("Attendance status", "حالة الحضور"),
        "present" => lang.text("Present", "حاضر"),
        "absent" => lang.text("Absent", "غائب"),
        "excused" => lang.text("Excused", "معذور"),
        "unmarked" => lang.text("Unmarked", "غير مسجل"),
        "marked" => lang.text("Marked", "مسجل"),
        "total" => lang.text("Total", "المجموع"),
        "theory" => lang.text("Theory", "النظري"),
        "practical" => lang.text("Practical", "العملي"),
        "result" => lang.text("Result", "النتيجة"),
        "calculatedResult" => lang.text("Calculated result", "النتيجة المحسوبة"),
        "effectiveResult" => lang.text("Final result", "النتيجة النهائية"),
        "attendanceMinimum" => lang.text("Minimum attendance", "الحد الأدنى للحضور"),
        "practicalMinimum" => lang.text("Minimum practical", "الحد الأدنى للعملي"),
        "theoryMinimum" => lang.text("Minimum theory", "الحد الأدنى للنظري"),
        "handbookReceived" => lang.text("Handbook received", "استلم الدليل"),
        "text" => lang.text("Note", "الملاحظة"),
        "note" => lang.text("Reason", "السبب"),
        "notes" => lang.text("Notes", "الملاحظات"),
        "reason" => lang.text("Reason", "السبب"),
        "tags" => lang.text("Tags", "الوسوم"),
        "kind" => lang.text("Type", "النوع"),
        "attendance" => lang.text("Attendance", "الحضور"),
        "reversal" => lang.text("Correction", "تصحيح"),
        "whatsapp" => lang.text("WhatsApp", "واتساب"),
        "phone" => lang.text("Phone", "الهاتف"),
        "address" => lang.text("Address", "العنوان"),
        _ => key,
    }
}

const MODEL_FIELDS: &[&str] = &[
    "flags",
    "flag",
    "hasMore",
    "events",
    "accounts",
    "enrollments",
    "recordedEnrollmentIds",
    "cardPrinted",
    "hasQrToken",
    "inactiveTwinHasCard",
    "presentDays",
    "displayName",
    "id",
    "studentId",
    "courseId",
    "enrollmentId",
    "eventId",
    "targetId",
    "teacherId",
    "name",
    "studentName",
    "courseName",
    "teacherName",
    "firstName",
    "lastName",
    "group",
    "level",
    "rosterLevel",
    "active",
    "studentActive",
    "membershipActive",
    "provisional",
    "open",
    "requiresEnrollment",
    "recordedOnDate",
    "status",
    "savedStatus",
    "effectiveStatus",
    "inferred",
    "date",
    "kind",
    "role",
    "canRead",
    "canWrite",
    "view",
    "total",
    "offset",
    "limit",
    "present",
    "absent",
    "excused",
    "unmarked",
    "marked",
    "rate",
    "ratio",
    "enrolled",
    "result",
    "calculatedResult",
    "effectiveResult",
    "theory",
    "practical",
    "handbookReceived",
    "handbook",
    "missingTheory",
    "missingPractical",
    "missingAttendance",
    "lowTheory",
    "lowPractical",
    "course",
    "account",
    "profile",
    "student",
    "students",
    "courses",
    "teachers",
    "teacher",
    "enrollment",
    "notes",
    "tags",
    "text",
    "reason",
    "location",
    "birthYear",
    "session",
    "sessionCounts",
    "attendance",
    "attendanceSummary",
    "rows",
    "records",
    "event",
    "payload",
    "target",
    "undone",
    "readiness",
    "gradesClose",
    "missingScores",
    "followUp",
    "totals",
    "breakdown",
    "recentDates",
    "marks",
    "mark",
    "absences",
    "chart",
    "label",
    "evidence",
    "columns",
];

pub(super) const STUDENT_PROFILE_FIELDS: &[&str] =
    &["firstName", "lastName", "location", "birthYear"];

pub(super) struct Allowed {
    pub(super) name: Name,
    pub(super) description: String,
    pub(super) schema: Value,
}

impl Tool {
    /// Disallow unknown tools and keep transport checks in sync with the
    /// planner's read/proposal distinction. Hosts still enforce their grants.
    pub fn method(name: &str) -> Option<&'static str> {
        let name: Name = serde_json::from_value(json!(name)).ok()?;
        Some(if name.write() { "POST" } else { "GET" })
    }
}

impl Allowed {
    pub(super) fn from_tool(tool: Tool) -> Option<Self> {
        let name = serde_json::from_value(Value::String(tool.name)).ok()?;
        if tool.input_schema["type"] != "object" || !schema::supported(&tool.input_schema, 0) {
            return None;
        }
        Some(Self {
            name,
            description: bounded(tool.description.trim(), 600),
            schema: tool.input_schema,
        })
    }

    pub(super) fn validate(&self, args: &Value) -> Result<()> {
        if !args.is_object()
            || args.to_string().len() > 16_000
            || !schema::accepts(&self.schema, args)
        {
            return Err("invalid agent arguments".into());
        }
        if self.name.write() && (args.get("edit").is_some() || !safe_write(args, 0)) {
            return Err("protected agent fields".into());
        }
        let allowed = match self.name {
            Name::UpdateProfile => args["input"].get("image").is_none(),
            Name::SyncAttendance => args["records"].as_array().is_some_and(|items| {
                items.iter().all(|record| {
                    record.get("editTime").is_none()
                        && record.get("expectedRevision").is_none()
                        && record["event"].get("editTime").is_none()
                })
            }),
            Name::SyncStudent => valid_student_change(&args["operation"]),
            Name::SaveEnrollment => args["input"].get("level").is_none(),
            Name::AppendEvents => args["events"].as_array().is_some_and(|events| {
                !events.is_empty()
                    && events.iter().all(|event| {
                        matches!(event["payload"]["kind"].as_str(), Some("note" | "reversal"))
                            && event.get("editTime").is_none()
                    })
            }),
            Name::ClearStudentHomework => valid_homework_clear(args),
            _ => true,
        };
        if !allowed {
            return Err("agent operation denied".into());
        }
        Ok(())
    }

    pub(super) fn model_parameters(&self) -> Value {
        let mut parameters = self.schema.clone();
        match self.name {
            Name::RecordAwqafAssessments => {
                if let Some(record) = parameters.pointer_mut("/properties/records/items") {
                    hide_event_version(record);
                }
            }
            Name::ClearStudentHomework => {
                if let Some(item) = parameters.pointer_mut("/properties/reports/items") {
                    if let Some(fields) = item["properties"].as_object_mut() {
                        fields.remove("requestId");
                    }
                    if let Some(required) = item["required"].as_array_mut() {
                        required.retain(|key| key != "requestId");
                    }
                }
            }
            Name::UpdateProfile => {
                if let Some(fields) = parameters
                    .pointer_mut("/properties/input/properties")
                    .and_then(Value::as_object_mut)
                {
                    fields.remove("image");
                }
                if let Some(fields) = parameters["properties"].as_object_mut() {
                    fields.remove("edit");
                }
            }
            Name::RecordTeacherMemorization => {
                if let Some(fields) = parameters
                    .get_mut("properties")
                    .and_then(Value::as_object_mut)
                {
                    fields.remove("id");
                }
                if let Some(required) = parameters.get_mut("required").and_then(Value::as_array_mut)
                {
                    required.retain(|key| key != "id");
                }
            }
            Name::AppendEvents => {
                if let Some(kinds) = parameters
                    .pointer_mut("/properties/events/items/properties/payload/oneOf")
                    .and_then(Value::as_array_mut)
                {
                    kinds.retain(|schema| {
                        matches!(
                            schema["properties"]["kind"]["const"].as_str(),
                            Some("note" | "reversal")
                        )
                    });
                }
                if let Some(event) = parameters.pointer_mut("/properties/events/items") {
                    hide_event_version(event);
                }
            }
            Name::SyncAttendance => {
                if let Some(record) = parameters
                    .pointer_mut("/properties/records/items/properties")
                    .and_then(Value::as_object_mut)
                {
                    record.remove("expectedRevision");
                    record.remove("editTime");
                    if let Some(event) = record.get_mut("event") {
                        hide_event_version(event);
                    }
                }
            }
            Name::SyncStudent => {
                if let Some(operations) = parameters
                    .pointer_mut("/properties/operation/oneOf")
                    .and_then(Value::as_array_mut)
                {
                    operations.retain(|operation| {
                        matches!(
                            operation["properties"]["kind"]["const"].as_str(),
                            Some("note" | "profile-v1")
                        )
                    });
                    for operation in operations {
                        if let Some(event) = operation.pointer_mut("/properties/event") {
                            hide_event_version(event);
                            continue;
                        }
                        hide_event_version(operation);
                        if let Some(fields) = operation["properties"].as_object_mut() {
                            fields.remove("expected");
                        }
                        if let Some(keys) = operation["required"].as_array_mut() {
                            keys.retain(|key| key != "expected");
                        }
                        if let Some(fields) =
                            operation["properties"]["changes"]["properties"].as_object_mut()
                        {
                            fields.retain(|field, _| {
                                STUDENT_PROFILE_FIELDS.contains(&field.as_str())
                            });
                        }
                    }
                }
            }
            _ if self.name.write() => {
                if let Some(properties) = parameters
                    .get_mut("properties")
                    .and_then(Value::as_object_mut)
                {
                    properties.remove("edit");
                }
            }
            _ => {}
        }
        parameters
    }
}

fn valid_student_change(operation: &Value) -> bool {
    if operation.get("editTime").is_some() {
        return false;
    }
    match operation["kind"].as_str() {
        Some("note") => operation["event"].get("editTime").is_none(),
        Some("profile-v1") => {
            let (Some(expected), Some(changes)) = (
                operation["expected"].as_object(),
                operation["changes"].as_object(),
            ) else {
                return false;
            };
            !changes.is_empty()
                && expected.len() == changes.len()
                && changes.keys().all(|field| {
                    STUDENT_PROFILE_FIELDS.contains(&field.as_str()) && expected.contains_key(field)
                })
        }
        _ => false,
    }
}

fn valid_homework_clear(args: &Value) -> bool {
    let reports = args.get("reports").and_then(Value::as_array);
    let drafts = args.get("drafts").and_then(Value::as_array);
    if (args.get("reports").is_some() && reports.is_none())
        || (args.get("drafts").is_some() && drafts.is_none())
    {
        return false;
    }
    let reports = reports.map_or(&[][..], Vec::as_slice);
    let drafts = drafts.map_or(&[][..], Vec::as_slice);
    if reports.is_empty() && drafts.is_empty() {
        return false;
    }
    let mut seen_reports = BTreeSet::new();
    for item in reports {
        let Some(id) = item["occurrenceId"].as_str() else {
            return false;
        };
        if !seen_reports.insert(id.to_ascii_lowercase()) {
            return false;
        }
    }
    let mut seen_drafts = BTreeSet::new();
    for item in drafts {
        let (Some(enrollment), Some(assignment), Some(date)) = (
            item["enrollmentId"].as_str(),
            item["assignmentId"].as_str(),
            item["date"].as_str(),
        ) else {
            return false;
        };
        if !seen_drafts.insert((
            enrollment.to_ascii_lowercase(),
            assignment.to_ascii_lowercase(),
            date.to_owned(),
        )) {
            return false;
        }
    }
    true
}

fn hide_event_version(schema: &mut Value) {
    if let Some(fields) = schema["properties"].as_object_mut() {
        for key in ["id", "clientTime", "editTime"] {
            fields.remove(key);
        }
    }
    if let Some(fields) = schema["required"].as_array_mut() {
        fields.retain(|field| !matches!(field.as_str(), Some("id" | "clientTime" | "editTime")));
    }
}

fn safe_write(value: &Value, depth: usize) -> bool {
    depth <= 12
        && match value {
            Value::Array(items) => {
                items.len() <= 20 && items.iter().all(|item| safe_write(item, depth + 1))
            }
            Value::Object(items) => items.iter().all(|(key, item)| {
                !matches(
                    r"(?i)password|secret|token|credential|authorization|phone|whatsapp",
                    key,
                ) && safe_write(item, depth + 1)
            }),
            Value::String(value) => value.chars().count() <= 2000 && single_line(value),
            _ => true,
        }
}

pub(super) fn uuid() -> Result<String> {
    let mut bytes = [0; 16];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "agent random generation failed")?;
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    ))
}

pub(super) fn prepare(name: Name, mut args: Value) -> Result<Value> {
    fn stamp(event: &mut Value) -> Result<()> {
        let event = event.as_object_mut().ok_or("missing agent event")?;
        event.insert("id".into(), json!(uuid()?));
        event.insert(
            "clientTime".into(),
            json!(Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)),
        );
        event.remove("editTime");
        Ok(())
    }
    match name {
        Name::RecordTeacherMemorization => args["id"] = json!(uuid()?),
        Name::RecordAwqafAssessments => {
            for record in args["records"]
                .as_array_mut()
                .ok_or("missing assessments")?
            {
                record
                    .as_object_mut()
                    .ok_or("invalid assessment")?
                    .insert("id".into(), json!(uuid()?));
            }
        }
        Name::ClearStudentHomework => {
            let object = args.as_object_mut().ok_or("invalid homework cleanup")?;
            if !object.contains_key("reports") {
                object.insert("reports".into(), json!([]));
            }
            if !object.contains_key("drafts") {
                object.insert("drafts".into(), json!([]));
            }
            for item in object
                .get_mut("reports")
                .and_then(Value::as_array_mut)
                .ok_or("invalid homework reports")?
            {
                item.as_object_mut()
                    .ok_or("invalid homework report")?
                    .insert("requestId".into(), json!(uuid()?));
            }
        }
        Name::AppendEvents => {
            for event in args["events"]
                .as_array_mut()
                .ok_or("missing agent events")?
            {
                stamp(event)?;
            }
        }
        Name::SyncAttendance => {
            for record in args["records"]
                .as_array_mut()
                .ok_or("missing attendance records")?
            {
                let record = record.as_object_mut().ok_or("invalid attendance record")?;
                record.remove("editTime");
                record.remove("expectedRevision");
                stamp(record.get_mut("event").ok_or("missing attendance event")?)?;
            }
        }
        Name::SyncStudent => match args["operation"]["kind"].as_str() {
            Some("note") => stamp(&mut args["operation"]["event"])?,
            Some("profile-v1") => stamp(&mut args["operation"])?,
            _ => return Err("invalid student operation".into()),
        },
        _ => {
            if let Some(object) = args.as_object_mut() {
                object.remove("edit");
            }
        }
    }
    Ok(args)
}

pub(super) fn prepare_proposal(
    question: &str,
    name: Name,
    args: Value,
    labels: &mut Labels,
) -> Result<Value> {
    fn replace_id(
        input: &mut Value,
        field: &str,
        label: String,
        labels: &mut Labels,
    ) -> Result<()> {
        let id = uuid()?;
        input
            .as_object_mut()
            .ok_or("missing agent record")?
            .insert(field.into(), json!(id));
        labels.insert(id, label);
        Ok(())
    }

    let mut args = prepare(name, args)?;
    let create = matches(
        r"(?i)\b(add|create|new)\b|أضف|اضف|أضِف|انشئ|أنشئ|جديد",
        question,
    );
    match name {
        Name::CreateStudentInCourse | Name::SaveStudent if create => {
            let input = args.get_mut("input").ok_or("missing student")?;
            let student = if name == Name::CreateStudentInCourse {
                replace_id(&mut input["enrollment"], "id", "Enrollment".into(), labels)?;
                &mut input["student"]
            } else {
                input
            };
            if name == Name::CreateStudentInCourse
                || !student["studentId"]
                    .as_str()
                    .is_some_and(|id| labels.contains_key(id))
            {
                let label = student["name"]
                    .as_str()
                    .or_else(|| student["firstName"].as_str())
                    .filter(|name| safe_label(name))
                    .ok_or("missing student name")?
                    .to_owned();
                replace_id(student, "studentId", label, labels)?;
            }
        }
        Name::SaveCourse if create => {
            let input = args.get_mut("input").ok_or("missing agent record")?;
            if !input["id"]
                .as_str()
                .is_some_and(|id| labels.contains_key(id))
            {
                let label = input["name"]
                    .as_str()
                    .map(str::trim)
                    .filter(|name| safe_label(name))
                    .ok_or("missing name for new agent record")?
                    .to_owned();
                replace_id(input, "id", label, labels)?;
            }
        }
        Name::SaveEnrollment if matches(r"(?i)\benroll\b|سجّل|سجل|ضم", question) => {
            let input = args.get_mut("input").ok_or("missing agent enrollment")?;
            if input["active"] == true
                && !input["id"]
                    .as_str()
                    .is_some_and(|id| labels.contains_key(id))
            {
                let course = input["courseId"]
                    .as_str()
                    .and_then(|id| labels.get(id))
                    .ok_or("unresolved course")?;
                let student = input["studentId"]
                    .as_str()
                    .and_then(|id| labels.get(id))
                    .ok_or("unresolved student")?;
                let label = bounded(&format!("{student} · {course}"), 200);
                replace_id(input, "id", label, labels)?;
            }
        }
        Name::SaveGradeDecision => {
            let input = args["input"]
                .as_object_mut()
                .ok_or("missing agent result decision")?;
            input.insert("requestId".into(), json!(uuid()?));
        }
        _ => {}
    }
    Ok(args)
}

// A model-supplied value must not be able to insert or reorder review fields.
fn single_line(value: &str) -> bool {
    !value.chars().any(|ch| {
        ch.is_control()
            || matches!(ch,
        '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    })
}

pub(super) fn safe_label(value: &str) -> bool {
    !value.trim().is_empty()
        && value.encode_utf16().count() <= 200
        && single_line(value)
        && !has_private_input(value)
        && !matches(
            r"(?i)/(?:menu|cancel|linkaccount|sharephone|unlink|language)\b",
            value,
        )
}

pub(super) fn safe_result(raw: &Value) -> Option<Value> {
    fn visit(value: &Value, depth: usize, key: &str) -> Value {
        if depth > 8 {
            return Value::Null;
        }
        match value {
            Value::Array(items) => Value::Array(
                items
                    .iter()
                    .take(120)
                    .map(|item| {
                        if item.is_object()
                            || item.is_array()
                            || matches!(
                                key,
                                "recordedEnrollmentIds"
                                    | "marks"
                                    | "recentDates"
                                    | "columns"
                                    | "tags"
                            )
                        {
                            visit(item, depth + 1, key)
                        } else {
                            Value::Null
                        }
                    })
                    .collect(),
            ),
            Value::Object(items) => Value::Object(
                items
                    .iter()
                    .filter(|(key, _)| MODEL_FIELDS.contains(&key.as_str()))
                    .map(|(key, item)| (key.clone(), visit(item, depth + 1, key)))
                    .collect(),
            ),
            Value::String(value) => {
                if schema::uuid(value) {
                    return if key == "id" || key.ends_with("Id") {
                        json!(value)
                    } else {
                        Value::Null
                    };
                }
                if key == "text" || key == "reason" {
                    let cleaned = bounded(value, 500);
                    if !cleaned.trim().is_empty() && !has_private_input(&cleaned) {
                        return json!(cleaned);
                    }
                    return Value::Null;
                }
                if safe_label(value) {
                    return json!(bounded(value, 200));
                }
                Value::Null
            }
            _ => value.clone(),
        }
    }
    (raw.is_object() || raw.is_array()).then(|| visit(raw, 0, ""))
}

fn row_is_marked(row: &Value) -> bool {
    row["eventId"].as_str().is_some_and(schema::uuid)
        || row["savedStatus"]
            .as_str()
            .is_some_and(|status| status != "unmarked")
        || row["status"]
            .as_str()
            .is_some_and(|status| status != "unmarked")
}

pub(super) fn serialize_for_model(value: &Value) -> String {
    const LIMIT: usize = 24 * 1024;
    let raw = value.to_string();
    if raw.len() <= LIMIT {
        return raw;
    }
    // Trim large top-level arrays gracefully so the model still receives valid JSON.
    // Put marked session rows ahead of unmarked rows so large sparse sessions stay visible.
    let mut trimmed = value.clone();
    if let Some(session) = trimmed.get_mut("session").and_then(Value::as_array_mut) {
        let mut marked = Vec::new();
        let mut unmarked = Vec::new();
        for row in session.drain(..) {
            if row_is_marked(&row) {
                marked.push(row);
            } else {
                unmarked.push(row);
            }
        }
        marked.extend(unmarked);
        *session = marked;
    }
    for cap in [60usize, 30, 15, 8] {
        if let Some(array) = trimmed.as_array_mut() {
            array.truncate(cap);
        } else if let Some(object) = trimmed.as_object_mut() {
            for field in [
                "attendance",
                "session",
                "rows",
                "records",
                "reports",
                "drafts",
                "students",
                "totals",
                "followUp",
                "notes",
            ] {
                if let Some(array) = object.get_mut(field).and_then(Value::as_array_mut)
                    && array.len() > cap
                {
                    array.truncate(cap);
                    object.insert("truncated".into(), json!(true));
                }
            }
        }
        let mut candidate = trimmed.to_string();
        if candidate.len() > LIMIT
            && let Some(object) = trimmed.as_object_mut()
            && let Some(array) = object.get_mut("breakdown").and_then(Value::as_array_mut)
            && array.len() > cap
        {
            array.truncate(cap);
            object.insert("truncated".into(), json!(true));
            candidate = trimmed.to_string();
        }
        if candidate.len() <= LIMIT {
            return candidate;
        }
    }
    json!({"truncated": true, "note": "Result exceeded size limit; narrow the query with filters."})
        .to_string()
}

pub(super) fn collect_labels(
    value: &Value,
    labels: &mut Labels,
    depth: usize,
    parent_course: &str,
) {
    collect_labels_bounded(value, labels, depth, parent_course, "", MAX_LABELS);
}

pub(super) fn collect_labels_bounded(
    value: &Value,
    labels: &mut Labels,
    depth: usize,
    parent_course: &str,
    parent_date: &str,
    max_labels: usize,
) {
    if depth > 8 || labels.len() >= max_labels {
        return;
    }
    if let Some(items) = value.as_array() {
        for item in items {
            collect_labels_bounded(
                item,
                labels,
                depth + 1,
                parent_course,
                parent_date,
                max_labels,
            );
        }
    }
    if let Some(items) = value.as_object() {
        let course = value["courseName"]
            .as_str()
            .or_else(|| value["course"]["name"].as_str())
            .unwrap_or(parent_course);
        let date = value["date"]
            .as_str()
            .filter(|date| schema::date(date))
            .unwrap_or(parent_date);
        // Visit primary entities before child arrays so event labels can resolve student names.
        for priority in ["course", "student"] {
            if let Some(item) = items.get(priority) {
                collect_labels_bounded(item, labels, depth + 1, course, date, max_labels);
            }
        }
        let full_name = [value["firstName"].as_str(), value["lastName"].as_str()]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" ");
        let name = [
            value["name"].as_str(),
            value["studentName"].as_str(),
            value["student"]["name"].as_str(),
            value["courseName"].as_str(),
            Some(&full_name),
        ]
        .into_iter()
        .flatten()
        .find(|name| !name.trim().is_empty() && !name.contains(char::is_control));
        if let Some(name) = name {
            for key in ["id", "studentId", "enrollmentId", "courseId"] {
                if labels.len() >= max_labels {
                    break;
                }
                if key == "courseId" && course.is_empty()
                    || matches!(key, "studentId" | "enrollmentId") && name == course
                {
                    continue;
                }
                if let Some(id) = value[key].as_str().filter(|id| schema::uuid(id)) {
                    labels.entry(id.into()).or_insert_with(|| match key {
                        "courseId" => bounded(course, 200),
                        "enrollmentId" if !course.is_empty() => {
                            bounded(&format!("{name} · {course}"), 200)
                        }
                        _ => bounded(name, 200),
                    });
                }
            }
            if labels.len() < max_labels
                && let Some(id) = value["enrollment"]["id"]
                    .as_str()
                    .filter(|id| schema::uuid(id))
            {
                labels.entry(id.into()).or_insert_with(|| {
                    if course.is_empty() {
                        name.into()
                    } else {
                        bounded(&format!("{name} · {course}"), 200)
                    }
                });
            }
        }
        if labels.len() < max_labels
            && let (Some(id), Some(name)) =
                (value["teacherId"].as_str(), value["teacherName"].as_str())
            && schema::uuid(id)
            && !name.is_empty()
            && !name.contains(char::is_control)
        {
            labels
                .entry(id.into())
                .or_insert_with(|| bounded(name, 200));
        }
        let payload = value.get("payload").unwrap_or(value);
        if labels.len() < max_labels
            && value["undone"] != true
            && let (Some(id), Some(kind), Some(event_date)) = (
                value["id"].as_str().or_else(|| value["eventId"].as_str()),
                payload["kind"].as_str(),
                payload["date"].as_str(),
            )
            && schema::uuid(id)
            && schema::date(event_date)
            && matches!(kind, "attendance" | "note")
        {
            let student = payload["studentId"]
                .as_str()
                .and_then(|id| labels.get(id).map(String::as_str))
                .or_else(|| value["studentName"].as_str())
                .or_else(|| value["name"].as_str().filter(|n| *n != course));
            let label = bounded(
                &[Some(kind), student, Some(event_date)]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>()
                    .join(" · "),
                200,
            );
            labels.entry(id.into()).or_insert(label);
        } else if labels.len() < max_labels
            && let Some(id) = value["eventId"].as_str().filter(|id| schema::uuid(id))
            && let Some(student) = value["name"]
                .as_str()
                .or_else(|| value["studentName"].as_str())
                .filter(|student| safe_label(student) && *student != course)
        {
            let label = bounded(
                &[
                    Some("attendance"),
                    Some(student),
                    (!date.is_empty()).then_some(date),
                ]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join(" · "),
                200,
            );
            labels.entry(id.into()).or_insert(label);
        }
        for (key, item) in items {
            if matches!(key.as_str(), "course" | "student" | "target")
                || (key == "event" && value["undone"] == true)
            {
                continue;
            }
            if key == "session"
                && let Some(rows) = item.as_array()
            {
                for row in rows.iter().filter(|row| row_is_marked(row)) {
                    collect_labels_bounded(row, labels, depth + 1, course, date, max_labels);
                }
                for row in rows.iter().filter(|row| !row_is_marked(row)) {
                    collect_labels_bounded(row, labels, depth + 1, course, date, max_labels);
                }
                continue;
            }
            collect_labels_bounded(item, labels, depth + 1, course, date, max_labels);
        }
    }
}

fn display(key: &str, value: &Value, lang: Language) -> String {
    match value {
        Value::Null => lang.text("Blank", "فارغ").into(),
        Value::Bool(true) => lang.text("Yes", "نعم").into(),
        Value::Bool(false) => lang.text("No", "لا").into(),
        Value::String(value)
            if matches!(key, "status" | "savedStatus" | "effectiveStatus" | "kind") =>
        {
            field(value, lang).into()
        }
        Value::String(value) => value.clone(),
        _ => value.to_string(),
    }
}

pub(super) fn render_result(value: &Value, lang: Language) -> String {
    fn visit(value: &Value, key: &str, depth: usize, lines: &mut Vec<String>, lang: Language) {
        if depth > 8 || lines.len() >= 60 {
            return;
        }
        match value {
            Value::Array(items) => {
                for item in items {
                    visit(item, key, depth + 1, lines, lang);
                }
            }
            Value::Object(items) => {
                for (key, item) in items {
                    if key != "id" && !key.ends_with("Id") {
                        visit(item, key, depth + 1, lines, lang);
                    }
                }
            }
            Value::Null => {}
            _ if !key.is_empty() => lines.push(format!(
                "{}: {}",
                field(key, lang),
                display(key, value, lang)
            )),
            _ => {}
        }
    }
    let mut lines = Vec::new();
    visit(value, "", 0, &mut lines, lang);
    if lines.is_empty() {
        return lang
            .text("No results to display.", "لا توجد نتائج للعرض.")
            .into();
    }
    bounded(&lines.join("\n"), 3500)
}

pub(super) fn preview(name: Name, args: &Value, lang: Language, labels: &Labels) -> Result<String> {
    fn visit(
        value: &Value,
        key: &str,
        parent: &str,
        labels: &Labels,
        lines: &mut Vec<String>,
        lang: Language,
    ) -> Result<()> {
        if matches!(
            key,
            "expected"
                | "expectedEventId"
                | "expectedRevision"
                | "clientTime"
                | "requestId"
                | "edit"
        ) {
            return Ok(());
        }
        match value {
            Value::Array(items) => {
                for (index, item) in items.iter().enumerate() {
                    if items.len() > 1 {
                        lines.push(format!("{} {}", lang.text("Item", "عنصر"), index + 1));
                    }
                    visit(item, key, parent, labels, lines, lang)?;
                }
            }
            Value::Object(items) => {
                for (field, item) in items {
                    visit(item, field, key, labels, lines, lang)?;
                }
            }
            Value::String(id) if key == "studentId" && parent == "payload" && id.is_empty() => {
                lines.push(format!(
                    "{}: {}",
                    field(key, lang),
                    lang.text("General notebook", "دفتر المتابعة العام")
                ));
            }
            Value::String(id)
                if matches!(
                    key,
                    "keepId"
                        | "duplicateId"
                        | "studentIds"
                        | "studentId"
                        | "courseId"
                        | "enrollmentId"
                        | "teacherId"
                        | "targetId"
                ) || key == "id" && parent == "input" =>
            {
                let label = labels.get(id).ok_or("unresolved agent target")?;
                lines.push(format!("{}: {label}", field(key, lang)));
            }
            _ if key != "id" => lines.push(format!(
                "{}: {}",
                field(key, lang),
                display(key, value, lang)
            )),
            _ => {}
        }
        Ok(())
    }
    let title = if name == Name::AppendEvents
        && args["events"].as_array().is_some_and(|events| {
            !events.is_empty()
                && events
                    .iter()
                    .all(|event| event["payload"]["kind"] == "reversal")
        }) {
        lang.text("Reverse notebook entry", "التراجع عن سجل المتابعة")
    } else {
        name.title(lang)
    };
    let mut lines = Vec::new();
    visit(args, "", "", labels, &mut lines, lang)?;
    if title.is_empty() || lines.is_empty() {
        return Err("agent write has no preview".into());
    }
    let text = format!(
        "{}: {title}\n{}",
        lang.text("Confirm", "تأكيد"),
        lines.join("\n")
    );
    if text.encode_utf16().count() > 3500 {
        return Err("agent preview too large".into());
    }
    Ok(text)
}
