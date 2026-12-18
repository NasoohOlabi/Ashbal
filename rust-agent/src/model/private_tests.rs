use std::sync::{Arc, Mutex};

use axum::{Json, Router, routing::post};
use tokio::net::TcpListener;

use super::*;
use crate::{Agent, Tool};

const COURSE_ID: &str = "10000000-0000-4000-8000-000000000001";
const STUDENT_ID: &str = "20000000-0000-4000-8000-000000000002";
const FOREIGN_ID: &str = "30000000-0000-4000-8000-000000000003";
const COURSE: &str = "جبل العنبر";
const STUDENT: &str = "سامح الغريب";
const FOREIGN: &str = "Private Other Learner";
const DAY: &str = "2026-03-19";
const CORRECTION: &str = "2026-03-20";

fn catalog(names: &[&str]) -> Vec<Tool> {
    let catalog: Value =
        serde_json::from_str(include_str!("../../../rust-sync/src/mcp_tool_catalog.json")).unwrap();
    names
        .iter()
        .map(|name| serde_json::from_value(catalog[name].clone()).unwrap())
        .collect()
}

fn handle(facts: &Value, purpose: &str) -> Value {
    facts["references"]
        .as_array()
        .unwrap()
        .iter()
        .find(|reference| reference["purpose"] == purpose)
        .unwrap()["handle"]
        .clone()
}

#[test]
fn private_facts_and_tool_definitions_are_closed_and_handles_are_turn_local() {
    let current = "ابحث عن الطالب «سامح الغريب» ودرجات 97";
    let mut context = Context::default();
    context
        .turns
        .push("Previous transcript of Private Example".into());
    context
        .labels
        .insert(STUDENT_ID.into(), "Private Previous Label".into());
    let today = NaiveDate::from_ymd_opt(2026, 3, 21).unwrap();
    let mut recorder = Recorder::new();
    recorder.request(current, today, &context);
    let mut plan = private::Plan::new(current, today, Language::Ar, &context, &recorder).unwrap();
    let messages = plan.messages();
    let facts: Value = serde_json::from_str(messages[1]["content"].as_str().unwrap()).unwrap();
    let query = handle(&facts, "request_phrase");
    let tool = Allowed::from_tool(catalog(&["find_students"]).pop().unwrap()).unwrap();
    let (args, wire) = plan
        .arguments(&tool, &json!({"query":query}).to_string())
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&args).unwrap()["query"],
        STUDENT
    );
    assert_eq!(wire["query"], query);
    let other = private::Plan::new(current, today, Language::Ar, &context, &recorder).unwrap();
    assert!(other.arguments(&tool, &wire.to_string()).is_err());
    assert!(
        plan.arguments(&tool, &json!({"query":STUDENT}).to_string())
            .is_err()
    );
    assert!(
        plan.arguments(&tool, &json!({"query":"ref_invalid"}).to_string())
            .is_err()
    );
    assert!(
        plan.arguments(
            &tool,
            &json!({"query":query,"courseId":STUDENT_ID}).to_string()
        )
        .is_err()
    );
    assert!(
        plan.arguments(&tool, &json!({"query":query,"courseId":query}).to_string())
            .is_err()
    );
    assert!(
        plan.arguments(&tool, &json!({"query":query,"limit":97}).to_string())
            .is_err()
    );
    assert_eq!(facts["language"], "ar");
    assert!(
        facts["cues"]
            .as_array()
            .unwrap()
            .contains(&json!("student"))
    );
    let payload = json!({"input":messages,"tools":[private_schema::definition(&tool)]}).to_string();
    for private in [
        STUDENT,
        STUDENT_ID,
        current,
        "Private Example",
        "Private Previous Label",
        "2026-03-21",
        "\"97\"",
    ] {
        assert!(!payload.contains(private), "{payload}");
    }
}

#[derive(Default)]
struct Fixture {
    calls: Mutex<Vec<(String, Value)>>,
}

impl Backend for Fixture {
    fn current(&self) -> Result<()> {
        Ok(())
    }

    async fn catalog(&self) -> Result<Vec<Tool>> {
        Ok(catalog(&[
            "list_courses",
            "get_course_attendance_view",
            "export_course_report",
        ]))
    }

    async fn call(&self, name: &str, args: Value) -> Result<Value> {
        self.calls.lock().unwrap().push((name.into(), args.clone()));
        Ok(match name {
            "list_courses" => json!([
                {"id":COURSE_ID, "name":COURSE, "open":true, "teacherPhone":"+12025550000"},
                {"id":FOREIGN_ID, "name":"Another Private Course", "open":true}
            ]),
            "get_course_attendance_view" => {
                assert_eq!(args["courseId"], COURSE_ID);
                json!({
                    "course":{"id":COURSE_ID,"name":COURSE,"open":true},
                    "date":args["date"],
                    "session":[
                        {"name":STUDENT,"status":"present","studentId":STUDENT_ID,"score":9797,"note":"Private note contents"},
                        {"name":FOREIGN,"status":"absent","studentId":FOREIGN_ID,"whatsapp":"+12025550000"}
                    ]
                })
            }
            "export_course_report" => {
                assert_eq!(args["courseId"], COURSE_ID);
                assert_eq!(args["format"], "xlsx");
                json!({"blob":STANDARD.encode(b"PK\x03\x04Private file content")})
            }
            _ => panic!("unexpected local tool"),
        })
    }
}

async fn wire_fixture() -> Result<(Agent, Arc<Mutex<Vec<Value>>>, tokio::task::JoinHandle<()>)> {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let captured = requests.clone();
    let routes = Router::new().route(
        "/v1/responses",
        post(move |Json(body): Json<Value>| {
            captured.lock().unwrap().push(body.clone());
            async move {
                let input = body["input"].as_array().unwrap();
                let facts: Value = serde_json::from_str(input[1]["content"].as_str().unwrap()).unwrap();
                let evidence = input.iter().find(|item| item["type"] == "function_call_output");
                let (name, args) = if let Some(evidence) = evidence {
                    let evidence: Value = serde_json::from_str(evidence["output"].as_str().unwrap()).unwrap();
                    if evidence["status"] == "choose_course" {
                        ("ask_question", json!({"kind":"course"}))
                    } else if facts["cues"].as_array().unwrap().contains(&json!("file")) {
                        ("export_course_report", json!({"courseId":evidence["courseId"],"report":"attendance","format":"xlsx"}))
                    } else {
                        ("get_course_attendance_view", json!({"courseId":evidence["courseId"],"date":handle(&facts,"requested_day"),"view":"session"}))
                    }
                } else {
                    let args = if facts["dateScope"] == "exact" {
                        json!({"attendanceDate":handle(&facts,"requested_day")})
                    } else {
                        json!({})
                    };
                    ("list_courses", args)
                };
                Json(json!({"status":"completed","output":[
                    {"type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"Untrusted provider commentary"}]},
                    {"type":"function_call","name":name,"call_id":STUDENT_ID,"arguments":args.to_string()}
                ]}))
            }
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let agent =
        Agent::with_openai_fixture(&format!("http://{}/v1/responses", listener.local_addr()?))?;
    let task = tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });
    Ok((agent, requests, task))
}

#[tokio::test]
async fn openai_replays_only_masked_arguments_and_local_handles_and_renders_locally() -> Result<()>
{
    let (agent, requests, server) = wire_fixture().await?;
    let backend = Fixture::default();
    let mut context = Context::default();
    let question = format!("Did {STUDENT} attend in course {COURSE} on {DAY}?");
    let reply = agent
        .respond(&backend, &question, Language::En, &mut context)
        .await?;
    assert!(
        matches!(reply, Reply::Answer(text) if text.contains(STUDENT) && !text.contains(FOREIGN) && !text.contains("ref_"))
    );
    let reply = agent
        .respond(
            &backend,
            &format!("Actually {CORRECTION}"),
            Language::En,
            &mut context,
        )
        .await?;
    assert!(
        matches!(reply, Reply::Answer(text) if text.contains(STUDENT) && text.contains(CORRECTION) && !text.contains(FOREIGN))
    );
    let reply = agent
        .respond(
            &backend,
            &format!("Download attendance workbook for course {COURSE}"),
            Language::En,
            &mut context,
        )
        .await?;
    assert!(matches!(reply, Reply::Report(bytes) if bytes == b"PK\x03\x04Private file content"));
    server.abort();
    let calls = backend.calls.lock().unwrap();
    assert_eq!(calls[0].1["attendanceDate"], DAY);
    assert_eq!(calls[1].1["date"], DAY);
    assert_eq!(calls[3].1["date"], CORRECTION);
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 6);
    let first = serde_json::to_string(&requests[0])?;
    let second = serde_json::to_string(&requests[1])?;
    assert!(!first.contains("function_call_output"));
    assert!(second.contains("function_call_output"));
    assert!(second.contains("ref_"));
    let wire = serde_json::to_string(&*requests)?;
    for private in [
        STUDENT,
        COURSE,
        FOREIGN,
        STUDENT_ID,
        COURSE_ID,
        FOREIGN_ID,
        DAY,
        CORRECTION,
        "Another Private Course",
        "+12025550000",
        "Private note contents",
        "score",
        "Untrusted provider commentary",
        "Private file content",
    ] {
        assert!(!wire.contains(private), "wire includes {private}");
    }
    Ok(())
}

#[tokio::test]
async fn model_question_offers_authorized_choices_and_rechecks_selected_course() -> Result<()> {
    let (agent, requests, server) = wire_fixture().await?;
    let backend = Fixture::default();
    let mut context = Context::default();
    let question = format!("Did {STUDENT} attend on {DAY}?");
    let first = agent
        .respond_interactive(&backend, &question, Language::En, &mut context)
        .await?;
    assert!(
        matches!(first.reply, Reply::Answer(text) if text.contains("أي دورة") || text.contains("Which course"))
    );
    assert_eq!(first.choices.len(), 2);
    let selected = first
        .choices
        .into_iter()
        .find(|choice| choice.label == COURSE)
        .unwrap();
    let AttendanceSelection::Model(selection) = selected.selection else {
        panic!("expected a model continuation choice");
    };
    let last = agent
        .select_model(&backend, selection, Language::En, &mut context)
        .await?;
    assert!(
        matches!(last.reply, Reply::Answer(text) if text.contains(STUDENT) && !text.contains(FOREIGN))
    );
    assert!(last.choices.is_empty());
    server.abort();
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 4);
    assert!(
        requests[0]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| { tool["name"] == ASK_QUESTION && tool["strict"] == true })
    );
    let wire = serde_json::to_string(&*requests)?;
    for private in [COURSE, COURSE_ID, FOREIGN_ID, DAY, STUDENT] {
        assert!(!wire.contains(private));
    }
    Ok(())
}
