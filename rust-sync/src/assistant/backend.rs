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
const HOMEWORK_TOOLS: [&str; 6] = [
    "list_homework_programs",
    "preview_homework_program",
    "get_homework_preview",
    "confirm_homework_program",
    "list_student_homework",
    "clear_student_homework",
];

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
        let error = match mcp_operations::open(self.pool, self.identity, true).await {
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

fn allowed(role: Role, name: &str) -> bool {
    matches!(role, Role::Teacher | Role::Administrator)
        && Tool::method(name).is_some()
        && (!HOMEWORK_TOOLS.contains(&name) || role == Role::Administrator)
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
        if session.access.role == Role::Administrator && session.access.can_write {
            let proposal = json!({"type":"object","properties":{"proposal":{"type":"string","format":"uuid"}},
                "required":["proposal"],"additionalProperties":false});
            tools.extend([
                Tool { name: HOMEWORK_TOOLS[0].into(),
                    description: "List homework program, template, assignment and course/group references with view=overview. Read a full rubric with view=program, template, or assignment and an id from the list. The overview includes the latest open preview for follow-up edits. Use this instead of looking up student records.".into(),
                    input_schema: json!({"type":"object","properties":{
                        "view":{"type":"string","enum":["overview","program","template","assignment"]},
                        "id":{"type":"string","maxLength":48},"course":{"type":"string","format":"uuid"}},
                        "additionalProperties":false}) },
                Tool { name: HOMEWORK_TOOLS[1].into(),
                    description: "Preview a complete candidate. Operations: create {rubric,template?}, fork/update {program,expectedRevision,rubric}, updateGuidance {program,expectedRevision,changes}, publish {program?,expectedRevision?,template?,rubric,schedule:{course,audience:{kind:course|group|selected,id?,ids?},cadence:{kind:daily|weekdays|once,days?},startsOn,endsOn?,replaces?}}, schedule {assignment,expectedRevision,rubric,effectiveOn}, moveOnce {assignment,expectedRevision,startsOn}, pause/resume {assignment,expectedRevision}, retire {program,expectedRevision}. Use tomorrow for recurring revisions unless instructed otherwise. When multiple programs share a name, check which are drafts versus assigned courses and clarify if ambiguous before retiring.".into(),
                    input_schema: json!({"type":"object","properties":{"candidate":{"type":"object","additionalProperties":true}},
                        "required":["candidate"],"additionalProperties":false}) },
                Tool { name: HOMEWORK_TOOLS[2].into(),
                    description: "Read the normalized candidate for an open homework preview.".into(),
                    input_schema: proposal.clone() },
                Tool { name: HOMEWORK_TOOLS[3].into(),
                    description: "Present the saved homework preview for explicit administrator confirmation. Only call with a fresh proposal from preview_homework_program. For previews alone, stop after showing the preview and ask whether to proceed.".into(),
                    input_schema: proposal },
                Tool { name: HOMEWORK_TOOLS[4].into(),
                    description: "List a student's submitted homework reports and unfinished drafts with dates, points, status counts, and revision tokens. Optional courseId, from, and through (YYYY-MM-DD) filters. Use before proposing clear_student_homework.".into(),
                    input_schema: json!({
                        "type":"object",
                        "properties":{
                            "studentId":{"type":"string","format":"uuid"},
                            "courseId":{"type":"string","format":"uuid"},
                            "from":{"type":"string","format":"date"},
                            "through":{"type":"string","format":"date"}
                        },
                        "required":["studentId"],
                        "additionalProperties":false
                    }) },
                Tool { name: HOMEWORK_TOOLS[5].into(),
                    description: "Propose clearing selected submitted homework reports (resetting points to zero while preserving immutable audit history) and/or removing unfinished drafts for one student in one course. Read live targets with list_student_homework in this turn first and pass exact IDs and expectedRevision values.".into(),
                    input_schema: json!({
                        "type":"object",
                        "properties":{
                            "studentId":{"type":"string","format":"uuid"},
                            "courseId":{"type":"string","format":"uuid"},
                            "reports":{
                                "type":"array",
                                "maxItems":20,
                                "items":{
                                    "type":"object",
                                    "properties":{
                                        "occurrenceId":{"type":"string","format":"uuid"},
                                        "expectedRevision":{"type":"string","format":"uuid"},
                                        "requestId":{"type":"string","format":"uuid"}
                                    },
                                    "required":["occurrenceId","expectedRevision","requestId"],
                                    "additionalProperties":false
                                }
                            },
                            "drafts":{
                                "type":"array",
                                "maxItems":20,
                                "items":{
                                    "type":"object",
                                    "properties":{
                                        "enrollmentId":{"type":"string","format":"uuid"},
                                        "assignmentId":{"type":"string","format":"uuid"},
                                        "date":{"type":"string","format":"date"},
                                        "expectedRevision":{"type":"string","format":"uuid"}
                                    },
                                    "required":["enrollmentId","assignmentId","date","expectedRevision"],
                                    "additionalProperties":false
                                }
                            },
                            "reason":{"type":"string","maxLength":200}
                        },
                        "required":["studentId","courseId"],
                        "additionalProperties":false
                    }) },
            ]);
        }
        Ok(tools)
    }

    async fn call(&self, name: &str, args: Value) -> Result<Value> {
        if self.calls.fetch_add(1, Ordering::Relaxed) >= MAX_TOOL_CALLS
            || serde_json::to_vec(&args)?.len() > MAX_TOOL_INPUT
        {
            return Err("Assistant tool limit reached".into());
        }
        let expected = Tool::method(name).ok_or("Assistant tool unavailable")?;
        let session = self
            .open()
            .await
            .map_err(|_| "Assistant access unavailable")?;
        if !allowed(session.access.role, name)
            || (name == "sync_student" && !permitted_student_patch(&args))
        {
            return Err("Assistant tool unavailable".into());
        }
        if HOMEWORK_TOOLS.contains(&name) {
            let Identity::Browser(browser) = self.identity else {
                return Err("Assistant tool unavailable".into());
            };
            if expected == "POST"
                && (!self.confirming || self.write_attempted.swap(true, Ordering::Relaxed))
            {
                return Err("Assistant write unavailable".into());
            }
            let mut connection = self.pool.get().await?;
            let mut tx = connection.transaction().await?;
            let grant = browser
                .authorize(&tx)
                .await
                .map_err(|_| "Assistant access unavailable")?
                .ok_or("Assistant access unavailable")?;
            if !grant.is_admin()
                || !grant.can_read()
                || !grant.can_write()
                || grant.requires_setup()
            {
                return Err("Assistant tool unavailable".into());
            }
            let result = crate::homework::assistant(&mut tx, &browser.user_id, name, args)
                .await
                .map_err(|error| match error {
                    crate::writes::Error::Conflict => {
                        "Homework selection changed. Read the latest records and try again."
                    }
                    crate::writes::Error::Invalid => {
                        "Invalid homework fields. Verify the arguments and try again."
                    }
                    crate::writes::Error::NotFound => "Homework record unavailable.",
                    _ => "Homework tool unavailable.",
                })?;
            tx.commit().await?;
            return Ok(result);
        }
        let operation = mcp_tools::operation(&session.access, name, &args, session.year)
            .map_err(|_| "Invalid assistant tool arguments")?;
        // Filtered MCP queries carry a POST body but cannot mutate records.
        let transport = match name {
            "list_student_flags" | "list_qr_card_status" => "POST",
            _ => expected,
        };
        if operation.method != transport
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
    fn site_assistant_has_no_student_tools() {
        for name in [
            "get_account",
            "get_my_attendance",
            "get_profile",
            "update_profile",
        ] {
            assert!(!allowed(Role::Student, name));
        }
    }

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
        for name in ["update_student", "update_invitation_profile"] {
            assert!(!allowed(Role::Administrator, name));
        }
        for name in HOMEWORK_TOOLS {
            assert!(allowed(Role::Administrator, name));
            assert!(!allowed(Role::Teacher, name));
            assert!(!allowed(Role::Student, name));
        }
    }
}
