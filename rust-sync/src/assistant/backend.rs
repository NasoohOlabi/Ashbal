use std::sync::{
    OnceLock,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};

use ashbal_agent::{Backend, Result, Tool};
use axum::http::StatusCode;
use deadpool_postgres::Pool;
use serde_json::{Value, json};

use crate::{
    mcp_operations::{self, BrowserSession, Identity, Session},
    mcp_tools::{self, Role},
};

const MAX_TOOL_CALLS: usize = 16;
const MAX_TOOL_INPUT: usize = 32 * 1024;
const MAX_TOOL_OUTPUT: usize = 6 * 1024 * 1024;

pub(super) struct Browser<'a> {
    pool: &'a Pool,
    origin: &'a str,
    identity: Identity<'a>,
    confirming: bool,
    unavailable: OnceLock<StatusCode>,
    write_attempted: AtomicBool,
    calls: AtomicUsize,
}

impl<'a> Browser<'a> {
    pub(super) fn new(
        pool: &'a Pool,
        origin: &'a str,
        session: &'a BrowserSession,
        confirming: bool,
    ) -> Self {
        Self {
            pool,
            origin,
            identity: Identity::Browser(session),
            confirming,
            unavailable: OnceLock::new(),
            write_attempted: AtomicBool::new(false),
            calls: AtomicUsize::new(0),
        }
    }

    async fn open(&self) -> super::HttpResult<Session> {
        if let Some(&status) = self.unavailable.get() {
            return Err(status);
        }
        let error = match mcp_operations::open(self.pool, self.identity, false).await {
            Ok(Some(session)) => return Ok(session),
            Ok(None) => StatusCode::UNAUTHORIZED,
            Err(_) => StatusCode::SERVICE_UNAVAILABLE,
        };
        // A failed lookup must stay retryable. The browser treats a 401 as revocation.
        Err(*self.unavailable.get_or_init(|| error))
    }

    pub(super) async fn revalidate(&self) -> super::HttpResult<()> {
        self.open().await.map(|_| ())
    }
}

// Keep browser credentials and account administration outside the assistant catalog.
// The role-specific catalog and dispatcher still validate each exposed tool.
pub(super) fn method(name: &str) -> Option<&'static str> {
    match name {
        "get_account"
        | "get_profile"
        | "get_my_attendance"
        | "list_courses"
        | "find_students"
        | "get_student_details"
        | "get_course_attendance_view"
        | "get_course_workflow"
        | "get_notebook_history"
        | "export_course_report" => Some("GET"),
        "sync_attendance"
        | "sync_student"
        | "append_events"
        | "save_course"
        | "set_course_status"
        | "set_course_thresholds"
        | "save_enrollment"
        | "save_grades"
        | "save_grade_decision"
        | "set_handbook_received" => Some("POST"),
        _ => None,
    }
}

fn allowed(role: Role, name: &str) -> bool {
    method(name).is_some()
        && (role != Role::Student || matches!(name, "get_account" | "get_my_attendance"))
}

fn permitted_student_patch(args: &Value) -> bool {
    let operation = &args["operation"];
    match operation["kind"].as_str() {
        Some("note") => true,
        Some("profile-v1") => ["expected", "changes"].iter().all(|field| {
            operation[*field].as_object().is_some_and(|patch| {
                patch.keys().all(|key| {
                    matches!(
                        key.as_str(),
                        "firstName" | "lastName" | "location" | "birthYear"
                    )
                })
            })
        }),
        _ => false,
    }
}

impl Backend for Browser<'_> {
    fn current(&self) -> Result<()> {
        if self.unavailable.get().is_some() {
            return Err("Assistant access unavailable".into());
        }
        Ok(())
    }

    async fn catalog(&self) -> Result<Vec<Tool>> {
        let session = self
            .open()
            .await
            .map_err(|_| "Assistant access unavailable")?;
        let mut tools = Vec::new();
        for item in mcp_tools::discovery(&session.access, session.year) {
            let name = item["name"].as_str().ok_or("Invalid tool catalog")?;
            if allowed(session.access.role, name) {
                let mut input_schema = item["inputSchema"].clone();
                let description = if name == "sync_student" {
                    let profile =
                        &mut input_schema["properties"]["operation"]["oneOf"][1]["properties"];
                    for field in ["expected", "changes"] {
                        if let Some(fields) = profile[field]["properties"].as_object_mut() {
                            fields.remove("whatsapp");
                        }
                    }
                    "Compare and update basic profile fields or append a note with a stable ID and time."
                } else {
                    item["description"].as_str().ok_or("Invalid tool catalog")?
                };
                tools.push(Tool {
                    name: name.into(),
                    description: description.into(),
                    input_schema,
                });
            }
        }
        Ok(tools)
    }

    async fn call(&self, name: &str, args: Value) -> Result<Value> {
        if self.calls.fetch_add(1, Ordering::Relaxed) >= MAX_TOOL_CALLS
            || serde_json::to_vec(&args)?.len() > MAX_TOOL_INPUT
        {
            return Err("Assistant tool limit reached".into());
        }
        let expected = method(name).ok_or("Assistant tool unavailable")?;
        let session = self
            .open()
            .await
            .map_err(|_| "Assistant access unavailable")?;
        if !allowed(session.access.role, name)
            || (name == "sync_student" && !permitted_student_patch(&args))
        {
            return Err("Assistant tool unavailable".into());
        }
        let operation = mcp_tools::operation(&session.access, name, &args, session.year)
            .map_err(|_| "Invalid assistant tool arguments")?;
        if operation.method != expected
            || (expected == "POST"
                && (!self.confirming || self.write_attempted.swap(true, Ordering::Relaxed)))
        {
            return Err("Assistant write unavailable".into());
        }
        let result =
            mcp_operations::call(self.pool, self.origin, None, self.identity, operation).await;
        self.revalidate()
            .await
            .map_err(|_| "Assistant access unavailable")?;
        if serde_json::to_vec(&result)?.len() > MAX_TOOL_OUTPUT {
            return Err("Assistant tool result exceeds size limit".into());
        }
        let mut value = unwrap_result(result)?;
        if name == "get_account"
            && let Some(account) = value.get_mut("account").and_then(Value::as_object_mut)
        {
            account.remove("invitationProfile");
        }
        if name == "sync_student"
            && let Some(result) = value.as_object_mut()
        {
            result.remove("currentWhatsapp");
            if let Some(profile) = result.get_mut("profile").and_then(Value::as_object_mut) {
                profile.retain(|key, _| {
                    matches!(
                        key.as_str(),
                        "firstName" | "lastName" | "location" | "birthYear"
                    )
                });
            }
        }
        Ok(value)
    }
}

fn unwrap_result(result: Value) -> Result<Value> {
    if result["isError"] == true {
        return Err("Assistant tool failed".into());
    }
    if let Some(value) = result.get("structuredContent") {
        return Ok(value.clone());
    }
    let items = result["content"]
        .as_array()
        .ok_or("Missing assistant tool result")?;
    for item in items {
        if item["type"] == "resource"
            && item["resource"]["mimeType"].as_str()
                == Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
            && let Some(blob) = item["resource"]["blob"].as_str()
        {
            return Ok(json!({ "blob": blob }));
        }
    }
    for item in items {
        if item["type"] == "text"
            && let Some(text) = item["text"].as_str()
        {
            return Ok(serde_json::from_str(text).unwrap_or_else(|_| json!(text)));
        }
    }
    Err("Missing assistant tool result".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn assistant_student_patches_exclude_contact_and_sign_in_fields() {
        assert!(permitted_student_patch(&json!({
            "operation": {"kind":"profile-v1", "expected":{"location":null}, "changes":{"location":"Classroom"}}
        })));
        assert!(permitted_student_patch(&json!({
            "operation": {"kind":"note"}
        })));
        for field in [
            "whatsapp",
            "verifiedPhone",
            "personalPhone",
            "fatherPhone",
            "motherPhone",
            "otherPhone",
        ] {
            for section in ["expected", "changes"] {
                let mut args = json!({
                    "operation": {"kind":"profile-v1", "expected":{}, "changes":{}}
                });
                args["operation"][section][field] = Value::Null;
                assert!(!permitted_student_patch(&args));
            }
        }
        for name in [
            "update_student",
            "save_student",
            "create_student_in_course",
            "update_profile",
        ] {
            assert!(!allowed(Role::Administrator, name));
        }
    }
}
