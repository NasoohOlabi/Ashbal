use serde_json::{Value, json};

use super::{Allowed, Name};

pub(super) fn definition(tool: &Allowed) -> Value {
    let standard = tool.model_definition();
    json!({
        "type":"function",
        "function":{
            "name":tool.name.wire(),
            "description":description(tool.name),
            "parameters":structure(&standard["function"]["parameters"], ""),
        }
    })
}

fn description(name: Name) -> &'static str {
    use Name::*;
    match name {
        GetAccount => "Check the current account.",
        GetProfile => "Read the current account profile.",
        GetMyAttendance => "Read the signed-in student's own attendance.",
        ListCourses => {
            "Find available courses. Returns a course handle when a local match is unique."
        }
        FindStudents => {
            "Search with a phrase handle. Returns a student handle for a unique local match."
        }
        GetStudentDetails => "Read a discovered student's details.",
        GetCourseAttendanceView => "Read a dated attendance session or course overview.",
        GetCourseWorkflow => "Read course membership, grades or readiness.",
        GetNotebookHistory => "Read notebook history for a course and optional student.",
        ExportCourseReport => "Read a course report or return a requested workbook.",
        SyncAttendance => "Propose a change from the currently verified attendance session.",
        SyncStudent => "Propose a basic profile patch or note.",
        AppendEvents => "Propose a note or correction.",
        SaveCourse => "Propose creating or renaming a course.",
        SetCourseStatus => "Propose opening or closing a course.",
        SetCourseThresholds => "Propose setting course thresholds.",
        SaveEnrollment => "Propose adding or updating an enrollment.",
        SaveGrades => "Propose saving grades for an enrollment.",
        SaveGradeDecision => "Propose setting an enrollment result decision.",
        SetHandbookReceived => "Propose a handbook receipt change.",
    }
}

pub(super) fn field(key: &str) -> bool {
    matches!(
        key,
        "attendanceDate"
            | "query"
            | "status"
            | "courseId"
            | "offset"
            | "limit"
            | "studentId"
            | "date"
            | "view"
            | "language"
            | "search"
            | "missingScores"
            | "kind"
            | "from"
            | "to"
            | "report"
            | "format"
            | "columns"
            | "enrollment"
            | "level"
            | "coverage"
            | "result"
            | "mark"
            | "records"
            | "event"
            | "id"
            | "payload"
            | "enrollmentId"
            | "expectedEventId"
            | "operation"
            | "tags"
            | "text"
            | "expected"
            | "changes"
            | "firstName"
            | "lastName"
            | "location"
            | "birthYear"
            | "events"
            | "targetId"
            | "reason"
            | "input"
            | "name"
            | "open"
            | "attendanceMinimum"
            | "practicalMinimum"
            | "theoryMinimum"
            | "teacherId"
            | "active"
            | "notes"
            | "practical"
            | "theory"
            | "note"
            | "handbookReceived"
    )
}

pub(super) fn public_value(key: &str, value: &str) -> bool {
    match key {
        "status" => matches!(
            value,
            "all" | "active" | "inactive" | "present" | "absent" | "excused"
        ),
        "view" => matches!(
            value,
            "session" | "overview" | "chart" | "membership" | "grades" | "readiness"
        ),
        "language" => matches!(value, "en" | "ar"),
        "kind" => matches!(
            value,
            "student" | "attendance" | "note" | "reversal" | "profile-v1"
        ),
        "courseId" => value == "none",
        "report" => matches!(
            value,
            "full" | "grades" | "students" | "attendance" | "participants"
        ),
        "format" => matches!(value, "rows" | "xlsx"),
        "columns" => matches!(
            value,
            "firstName"
                | "lastName"
                | "level"
                | "enrolled"
                | "theory"
                | "practical"
                | "present"
                | "absent"
                | "excused"
                | "total"
                | "ratio"
                | "result"
                | "rosterLevel"
                | "studentActive"
                | "teacher"
                | "handbook"
                | "location"
                | "birthYear"
                | "date"
                | "mark"
        ),
        "enrollment" => matches!(value, "all" | "active" | "withdrawn"),
        "coverage" => matches!(
            value,
            "all" | "any" | "both" | "theory" | "practical" | "none"
        ),
        "result" => matches!(value, "all" | "pass" | "fail" | "pending" | "calculated"),
        "mark" => matches!(value, "all" | "present" | "absent" | "excused"),
        _ => false,
    }
}

fn structure(source: &Value, key: &str) -> Value {
    if let Some(fields) = source["properties"].as_object() {
        let fields = fields
            .iter()
            .filter(|(key, _)| field(key))
            .map(|(key, value)| (key.clone(), structure(value, key)))
            .collect::<serde_json::Map<_, _>>();
        let required = source["required"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|key| fields.contains_key(*key))
            .collect::<Vec<_>>();
        return json!({"type":"object", "properties":fields, "required":required, "additionalProperties":false});
    }
    for variant in ["oneOf", "anyOf"] {
        if let Some(branches) = source[variant].as_array() {
            let branches = branches
                .iter()
                .filter_map(|branch| {
                    let schema = structure(branch, key);
                    (schema["enum"] != json!([])).then_some(schema)
                })
                .collect::<Vec<_>>();
            if branches.is_empty() {
                return json!({"enum":[]});
            }
            // Masking can make separate string branches overlap. Exact original
            // types and restrictions are asserted again on the resolved call.
            return json!({"anyOf":branches});
        }
    }
    if source["type"] == "array" {
        return json!({"type":"array", "items":structure(&source["items"], key)});
    }
    if source["type"] == "null" {
        return json!({"type":"null"});
    }
    if source["type"] == "boolean" {
        return json!({"type":"boolean"});
    }
    if let Some(value) = source["const"].as_str() {
        return json!({"enum":if public_value(key, value) { vec![value] } else { Vec::new() }});
    }
    if let Some(values) = source["enum"].as_array() {
        let values = values
            .iter()
            .filter_map(Value::as_str)
            .filter(|value| public_value(key, value))
            .collect::<Vec<_>>();
        return json!({"enum":values});
    }
    if source["type"]
        .as_array()
        .is_some_and(|types| types.contains(&json!("null")))
    {
        return json!({"type":["string","null"]});
    }
    if key.is_empty() && source["type"] == "object" {
        return json!({"type":"object","properties":{},"additionalProperties":false});
    }
    json!({
        "type":"string",
        "description":"Use a matching opaque handle issued by this request."
    })
}
