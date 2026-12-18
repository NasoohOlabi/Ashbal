use std::sync::{Arc, Mutex};

use axum::{Json, Router, routing::post};
use tokio::net::TcpListener;

use super::*;
use crate::{Agent, Tool, TurnInput};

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

#[test]
fn private_discovery_uses_the_authorized_catalog_and_checks_choices_locally() {
    let tools: Vec<_> = catalog(&["list_courses", "find_students", "get_course_workflow"])
        .into_iter()
        .map(|tool| Allowed::from_tool(tool).unwrap())
        .collect();
    let available: Vec<_> = tools.iter().collect();
    let today = NaiveDate::from_ymd_opt(2026, 3, 21).unwrap();
    let context = Context::default();
    for (question, lang, name, day) in [
        (
            "Did \"Example Learner\" attend yesterday?",
            Language::En,
            "Example Learner",
            "2026-03-20",
        ),
        (
            "Did Example Finch attend yesterday?",
            Language::En,
            "Example Finch",
            "2026-03-20",
        ),
        (
            "هل حضر سامح الغريب مبارح؟",
            Language::Ar,
            STUDENT,
            "2026-03-20",
        ),
    ] {
        let mut recorder = Recorder::new();
        recorder.request(question, today, &context);
        let mut plan = private::Plan::new(question, today, lang, &context, &recorder).unwrap();
        assert!(plan.discovery(Clarification::Course, &[]).is_none());
        assert!(
            plan.discovery(Clarification::Student, &available[..1])
                .is_none()
        );

        let (tool, args) = plan.discovery(Clarification::Course, &available).unwrap();
        assert!(tool == Name::ListCourses);
        let (local, masked) = plan.arguments(available[0], &args.to_string()).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&local).unwrap(),
            json!({"attendanceDate":day})
        );
        assert!(!masked.to_string().contains(day));

        let (tool, args) = plan.discovery(Clarification::Student, &available).unwrap();
        assert!(tool == Name::FindStudents);
        let (local, masked) = plan.arguments(available[1], &args.to_string()).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&local).unwrap(),
            json!({"query":name})
        );
        assert!(!masked.to_string().contains(name));

        let duplicate = Read {
            name: Name::FindStudents,
            session: false,
            raw: json!({"total":2,"students":[
                {"studentId":STUDENT_ID,"name":name},
                {"studentId":FOREIGN_ID,"name":name},
            ]}),
            safe: Value::Null,
        };
        let ambiguous = plan.evidence(&duplicate, &local);
        assert_eq!(ambiguous, json!({"status":"choose_student"}));
        assert!(!plan.selection_resolved(Clarification::Student));
        assert!(plan.discovery(Clarification::Student, &available).is_none());
        let pending = Context {
            clarifying: true,
            choices: plan.choices(Clarification::Student, today, lang),
            ..Context::default()
        };
        assert_eq!(pending.choices.len(), 2);
        assert!(pending.typed_choice(name).is_none());
        assert!(pending.typed_choice("Option 3").is_none());
        assert_eq!(
            pending.typed_choice(lang.text("Option 2", "الخيار ٢")),
            Some(AttendanceSelection::Model(ModelSelection::Student(
                FOREIGN_ID.into()
            )))
        );

        let unique = Read {
            raw: json!({"total":1,"students":[{"studentId":STUDENT_ID,"name":name}]}),
            ..duplicate
        };
        let resolved = plan.evidence(&unique, &local);
        assert!(plan.selection_resolved(Clarification::Student));
        let replay = json!(plan.replay(tool, &masked, resolved, 1)).to_string();
        for value in [name, STUDENT_ID, FOREIGN_ID, question] {
            assert!(!replay.contains(value));
        }
    }
}

#[test]
fn a_grade_lookup_requires_grade_evidence_in_both_languages() {
    let today = NaiveDate::from_ymd_opt(2026, 3, 21).unwrap();
    let context = Context::default();
    for (question, lang) in [
        ("Show the course grades", Language::En),
        ("اعرض درجات الدورة", Language::Ar),
    ] {
        let mut recorder = Recorder::new();
        recorder.request(question, today, &context);
        let plan = private::Plan::new(question, today, lang, &context, &recorder).unwrap();
        let mut read = Read {
            name: Name::GetStudentDetails,
            session: false,
            raw: Value::Null,
            safe: Value::Null,
        };
        assert!(!plan.grounds(&read, "{}"));
        read.name = Name::GetCourseWorkflow;
        assert!(plan.grounds(&read, r#"{"view":"grades"}"#));
        assert!(!plan.grounds(&read, r#"{"view":"membership"}"#));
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

async fn wire_fixture(
    ask_first: bool,
) -> Result<(Agent, Arc<Mutex<Vec<Value>>>, tokio::task::JoinHandle<()>)> {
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
                } else if ask_first {
                    ("ask_question", json!({"kind":"course"}))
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
    let (agent, requests, server) = wire_fixture(false).await?;
    let backend = Fixture::default();
    let mut context = Context::default();
    let question = format!("Did {STUDENT} attend in course {COURSE} on {DAY}?");
    let reply = agent
        .turn(
            &backend,
            TurnInput::Question(&question),
            Language::En,
            &mut context,
        )
        .await?
        .reply;
    assert!(
        matches!(reply, Reply::Answer(text) if text.contains(STUDENT) && !text.contains(FOREIGN) && !text.contains("ref_"))
    );
    let reply = agent
        .turn(
            &backend,
            TurnInput::Question(&format!("Actually {CORRECTION}")),
            Language::En,
            &mut context,
        )
        .await?
        .reply;
    assert!(
        matches!(reply, Reply::Answer(text) if text.contains(STUDENT) && text.contains(CORRECTION) && !text.contains(FOREIGN))
    );
    let reply = agent
        .turn(
            &backend,
            TurnInput::Question(&format!("Download attendance workbook for course {COURSE}")),
            Language::En,
            &mut context,
        )
        .await?
        .reply;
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
async fn a_resolvable_question_gets_a_verified_answer_on_the_first_turn() -> Result<()> {
    let (agent, requests, server) = wire_fixture(true).await?;
    for question in [
        format!("Did {STUDENT} attend in course {COURSE} on {DAY}?"),
        format!("هل حضر {STUDENT} في دورة {COURSE} يوم {DAY}؟"),
    ] {
        let backend = Fixture::default();
        let mut context = Context::default();
        let result = agent
            .turn(
                &backend,
                TurnInput::Question(&question),
                Language::En,
                &mut context,
            )
            .await?;
        assert!(matches!(result.reply, Reply::Answer(text)
            if text.contains(STUDENT) && text.contains(DAY) && !text.contains(FOREIGN)));
        assert_eq!(result.observation.signal, "ok");
        assert_eq!(
            result.observation.tools,
            ["list_courses", "get_course_attendance_view"]
        );
        assert!(!context.clarifying);
        assert!(context.model_question.is_none());
    }
    server.abort();
    assert_eq!(requests.lock().unwrap().len(), 4);
    Ok(())
}

#[tokio::test]
async fn premature_course_question_checks_live_choices_and_revalidates_the_answer() -> Result<()> {
    let (agent, requests, server) = wire_fixture(true).await?;
    let backend = Fixture::default();
    let mut context = Context::default();
    let question = format!("Did {STUDENT} attend on {DAY}?");
    let mut first = agent
        .turn(
            &backend,
            TurnInput::Question(&question),
            Language::En,
            &mut context,
        )
        .await?;
    first.apply_website_choices();
    assert!(
        matches!(first.reply, Reply::Answer(text) if text.contains(COURSE)
        && text.contains("Another Private Course") && !text.contains(COURSE_ID))
    );
    assert_eq!(first.choices.len(), 2);
    let mut restored: Context = serde_json::from_value(serde_json::to_value(&context)?)?;
    let selected = first
        .choices
        .into_iter()
        .find(|choice| choice.label == COURSE)
        .unwrap();
    let AttendanceSelection::Model(selection) = selected.selection else {
        panic!("expected a model continuation choice");
    };
    let last = agent
        .turn(
            &backend,
            TurnInput::Choice(AttendanceSelection::Model(selection)),
            Language::En,
            &mut context,
        )
        .await?;
    let typed = agent
        .turn(
            &backend,
            TurnInput::Question(COURSE),
            Language::Ar,
            &mut restored,
        )
        .await?;
    assert!(
        matches!((last.reply, typed.reply), (Reply::Answer(text), Reply::Answer(other))
        if text == other && text.contains(STUDENT) && !text.contains(FOREIGN))
    );
    assert_eq!(last.observation.tools, typed.observation.tools);
    assert_eq!(last.observation.features, typed.observation.features);
    assert!(context == restored);
    assert!(last.choices.is_empty());
    server.abort();
    let calls = backend.calls.lock().unwrap();
    assert_eq!(calls.len(), 5);
    assert_eq!(calls[1..3], calls[3..5]);
    assert_eq!(
        calls[0],
        ("list_courses".into(), json!({"attendanceDate":DAY}))
    );
    assert_eq!(calls[1], calls[0]);
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 6);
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
