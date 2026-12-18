use serde_json::{Value, json};

use super::{Allowed, Name};

pub(super) fn definition(tool: &Allowed) -> Value {
    json!({
        "type":"function",
        "function":{
            "name":tool.name.wire(),
            "description":description(tool.name),
            "parameters":structure(&tool.model_parameters(), ""),
        }
    })
}

fn description(name: Name) -> &'static str {
    use Name::*;
    match name {
        GetAccount => "Check the signed-in account and its role.",
        GetProfile => "Read the signed-in account profile.",
        GetMyAttendance => {
            "Read only the signed-in student's projected attendance. Takes no arguments."
        }
        ListCourses => {
            "Discover accessible courses and their open or closed status. Pass the requested day as attendanceDate to check for saved attendance on that day. A locally resolved course is returned as courseId."
        }
        FindStudents => {
            "Find accessible students using a request_phrase handle as query. An optional courseId limits the search to active members of that course. A locally resolved student is returned as studentId."
        }
        GetStudentDetails => {
            "Read the profile, enrollments, attendance and notes of a discovered student. Optionally scope the records to a discovered course."
        }
        GetCourseAttendanceView => {
            "Read course attendance. For the roster and saved marks of one session, use view=session with a requested day and discovered course. Use overview for summarized attendance and chart for chart data."
        }
        GetCourseWorkflow => {
            "Read a discovered course's membership (view=membership), grades (view=grades) or readiness (view=readiness). Use missingScores for incomplete grades and a request_phrase handle as search for a named student."
        }
        GetNotebookHistory => {
            "Read saved notebook history for a discovered course. Pass studentId, kind, from or to to focus the results when requested."
        }
        ExportCourseReport => {
            "Return saved course report rows using the requested report type and filters. Use xlsx for an explicit workbook download request."
        }
        SyncAttendance => {
            "Propose a change from the currently verified attendance session using its course, student, enrollment, day and expected mark event."
        }
        SyncStudent => {
            "Propose a note or change to a student's name, location or birth year. Include the current value of each changed field in expected."
        }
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
