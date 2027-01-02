use axum::{
    Json,
    extract::Path,
    routing::{get, post},
};
use serde_json::Value;
use std::{collections::VecDeque, sync::Mutex};

use super::*;

#[derive(Default)]
struct Fixtures {
    updates: Mutex<VecDeque<Value>>,
    calls: Mutex<Vec<(String, Value)>>,
    origin: Mutex<String>,
    mark: Mutex<Option<Value>>,
    course_name: Mutex<Option<String>>,
    student_name: Mutex<Option<String>>,
    notebook: Mutex<Option<Value>>,
    fail_poll: AtomicBool,
    agent_catalog: AtomicBool,
    assistant_courses: Mutex<Option<Value>>,
    teacher_revoked: AtomicBool,
    teacher_workflow: AtomicBool,
    memorize_then_lose_response: AtomicBool,
    memorization: Mutex<Vec<Value>>,
}

const SECRET: &str = "synthetic-secret-that-is-over-32-characters";
const STUDENT: &str = "88888888-8888-4888-8888-888888888888";
const COURSE: &str = "99999999-9999-4999-8999-999999999999";
const ENROLLMENT: &str = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const SECOND_STUDENT: &str = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const SECOND_COURSE: &str = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SECOND_ENROLLMENT: &str = "dddddddd-dddd-4ddd-dddd-dddddddddddd";

impl Fixtures {
    fn record(&self, method: &str, body: Value) {
        self.calls.lock().unwrap().push((method.into(), body));
    }
    fn count(&self, method: &str) -> usize {
        self.calls
            .lock()
            .unwrap()
            .iter()
            .filter(|(key, _)| key == method)
            .count()
    }
    fn last(&self, method: &str) -> Value {
        self.calls
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find(|(key, _)| key == method)
            .unwrap_or_else(|| panic!("expected recorded call {method}"))
            .1
            .clone()
    }
    fn update(&self, value: Value) {
        self.updates.lock().unwrap().push_back(value);
    }
}

async fn telegram(
    Path(method): Path<String>,
    State(mock): State<Arc<Fixtures>>,
    Json(body): Json<Value>,
) -> Response {
    mock.record(&method, body.clone());
    let result = match method.as_str() {
        "GetUpdates" => {
            if mock.fail_poll.load(Ordering::Relaxed) {
                return (StatusCode::BAD_GATEWAY, Json(json!({"ok": false, "error_code": 502, "description": "synthetic polling failure"}))).into_response();
            }
            json!(mock.updates.lock().unwrap().drain(..).collect::<Vec<_>>())
        }
        "AnswerCallbackQuery" => json!(true),
        "SendMessage" | "EditMessageText" => json!({
            "message_id": body["message_id"].as_i64().unwrap_or(mock.count("SendMessage") as i64),
            "date": 1, "chat": {"id": body["chat_id"], "type": "private"}, "text": body["text"],
        }),
        _ => panic!("unexpected Telegram method {method}"),
    };
    Json(json!({"ok": true, "result": result})).into_response()
}

async fn student(
    State(mock): State<Arc<Fixtures>>,
    headers: axum::http::HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    assert_eq!(headers["authorization"], format!("Bearer {SECRET}"));
    let action = body["action"].as_str().unwrap();
    mock.record(action, body.clone());
    let value = match action {
        "login-phone" => {
            assert_eq!(body["phone"], "+963912345678");
            json!({"token": "synthetic-student", "role": "student"})
        }
        "attendance" => {
            assert_eq!(body["token"], "synthetic-student");
            json!({
                "student": {"studentId": STUDENT, "name": "Synthetic Student", "group": ""},
                "attendance": [{"date": "2026-11-23", "course":"Synthetic Course", "status":"excused"}],
            })
        }
        "unlink" => json!({"ok": true}),
        _ => panic!("unexpected phone request"),
    };
    Json(value)
}

async fn mcp(
    State(mock): State<Arc<Fixtures>>,
    headers: axum::http::HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let teacher = headers.contains_key("x-telegram-grant");
    if teacher {
        assert_eq!(headers["authorization"], format!("Bearer {SECRET}"));
        assert_eq!(headers["x-telegram-grant"], "synthetic-teacher");
        if mock.teacher_revoked.load(Ordering::Relaxed) {
            return StatusCode::FORBIDDEN.into_response();
        }
    } else {
        assert_eq!(headers["authorization"], "Bearer synthetic-access");
    }
    let teacher_workflow = mock.teacher_workflow.load(Ordering::Relaxed)
        && (teacher
            || headers
                .get("x-telegram-worker-secret")
                .is_some_and(|value| value == SECRET));
    let result = match body["method"].as_str().unwrap() {
        "tools/list" => {
            let mut names = vec!["get_account", "get_notebook", "sync_attendance"];
            if !teacher {
                names.extend(["get_admin_board", "save_course"]);
            }
            if teacher_workflow {
                names.extend(["get_teacher_memorization", "record_teacher_memorization"]);
            }
            if mock.agent_catalog.load(Ordering::Relaxed) {
                names.extend(["list_courses", "get_course_attendance_view"]);
                let catalog: Value =
                    serde_json::from_str(include_str!("../../rust-sync/src/mcp_tool_catalog.json"))
                        .unwrap();
                json!({"tools": names.iter().map(|name| &catalog[*name]).collect::<Vec<_>>()})
            } else {
                json!({ "tools": names.into_iter().map(|name| json!({"name": name})).collect::<Vec<_>>() })
            }
        }
        "tools/call" => {
            let name = body["params"]["name"].as_str().unwrap();
            let args = &body["params"]["arguments"];
            mock.record(name, args.clone());
            let result = match name {
                "get_account" => json!({"account":{
                    "name":"Synthetic Teacher", "role": if teacher_workflow { "teacher" } else { "" },
                }}),
                "get_notebook" => {
                    let mut notebook = mock.notebook.lock().unwrap().clone().unwrap_or_else(|| json!({
                        "courses":[{"id":COURSE,"name":mock.course_name.lock().unwrap().as_deref().unwrap_or("Synthetic Course"),"open":true}],
                        "students":[{"studentId":STUDENT,"name":mock.student_name.lock().unwrap().as_deref().unwrap_or("Synthetic Student"),"active":true,"group":""}],
                        "enrollments":[{"id":ENROLLMENT,"studentId":STUDENT,"courseId":COURSE,"active":true}],
                    }));
                    let mut events = notebook["events"].as_array().cloned().unwrap_or_default();
                    events.extend(mock.mark.lock().unwrap().iter().cloned());
                    notebook["events"] = json!(events);
                    if teacher_workflow {
                        notebook["teacher"] = json!({"id":"synthetic-teacher-id","name":"Synthetic Teacher","role":"teacher"});
                    }
                    notebook
                }
                "save_course" => {
                    assert!(!teacher);
                    assert_eq!(args["input"]["id"], COURSE);
                    *mock.course_name.lock().unwrap() =
                        Some(args["input"]["name"].as_str().unwrap().to_owned());
                    json!({"ok": true})
                }
                "list_courses" => mock
                    .assistant_courses
                    .lock()
                    .unwrap()
                    .clone()
                    .unwrap_or_else(
                        || json!([{"id":COURSE,"name":"Synthetic Course","open":true}]),
                    ),
                "get_course_attendance_view" => {
                    let course = if args["courseId"] == COURSE {
                        "Synthetic Course"
                    } else {
                        assert_eq!(args["courseId"], SECOND_COURSE);
                        "Synthetic Follow-up"
                    };
                    let mark = mock.mark.lock().unwrap();
                    json!({
                        "course":{"id":args["courseId"],"name":course,"open":true},
                        "date":args["date"], "session":[{
                            "studentId":STUDENT,"enrollmentId":ENROLLMENT,"name":"Synthetic Student",
                            "eventId":mark.as_ref().map_or(Value::Null, |entry| entry["id"].clone()),
                            "status":mark.as_ref().map_or("unmarked", |entry| entry["payload"]["status"].as_str().unwrap()),
                        }],
                    })
                }
                "sync_attendance" => {
                    let record = &args["records"][0];
                    let payload = &record["event"]["payload"];
                    assert!(
                        (payload["studentId"] == STUDENT && payload["enrollmentId"] == ENROLLMENT)
                            || (payload["studentId"] == SECOND_STUDENT
                                && payload["enrollmentId"] == SECOND_ENROLLMENT)
                    );
                    let mut mark = mock.mark.lock().unwrap();
                    let mut kind = "conflict";
                    if record["expectedEventId"]
                        == mark
                            .as_ref()
                            .map_or(Value::Null, |entry| entry["id"].clone())
                    {
                        *mark = Some(record["event"].clone());
                        kind = "saved";
                    }
                    let current = mark.as_ref().map(|event| {
                        json!({
                            "eventId":event["id"],"status":event["payload"]["status"]
                        })
                    });
                    json!({"outcomes":[{"id": record["event"]["id"],"kind":kind,"current":current}]})
                }
                "get_teacher_memorization" => {
                    assert!(teacher_workflow);
                    let notebook = mock.notebook.lock().unwrap();
                    let entries = notebook.as_ref().unwrap()["enrollments"]
                        .as_array()
                        .unwrap();
                    let records = mock.memorization.lock().unwrap();
                    let ids: Vec<_> = records
                        .iter()
                        .filter(|record| {
                            record["memorizedOn"] == args["date"]
                                && entries.iter().any(|entry| {
                                    entry["courseId"] == args["courseId"]
                                        && entry["id"] == record["enrollmentId"]
                                })
                        })
                        .map(|record| &record["enrollmentId"])
                        .collect();
                    json!({"recordedEnrollmentIds": ids, "pointsPerPage": 13})
                }
                "record_teacher_memorization" => {
                    assert!(teacher_workflow);
                    let mut records = mock.memorization.lock().unwrap();
                    if records.iter().any(|old| old == args) {
                        json!({"kind":"saved"})
                    } else if records.iter().any(|old| {
                        old["studentId"] == args["studentId"]
                            && old["fromPage"].as_u64() <= args["toPage"].as_u64()
                            && args["fromPage"].as_u64() <= old["toPage"].as_u64()
                    }) {
                        json!({"kind":"conflict"})
                    } else {
                        records.push(args.clone());
                        if mock
                            .memorize_then_lose_response
                            .swap(false, Ordering::Relaxed)
                        {
                            return StatusCode::BAD_GATEWAY.into_response();
                        }
                        json!({"kind":"saved"})
                    }
                }
                _ => panic!("unexpected MCP call {name}"),
            };
            json!({"structuredContent": result})
        }
        _ => panic!("unexpected MCP method"),
    };
    Json(json!({"jsonrpc":"2.0","id":body["id"],"result":result})).into_response()
}

fn private(id: u64) -> Value {
    json!({"id":id,"type":"private"})
}

fn sender(id: u64) -> Value {
    json!({"id":id,"is_bot":false,"first_name":"Synthetic"})
}

fn message(update: i32, who: u64, text: &str) -> Value {
    json!({"update_id":update,"message":{"message_id":update,"date":1,"chat":private(who),"from":sender(who),"text":text}})
}

fn contact(update: i32, who: u64, owner: u64, reply: Value) -> Value {
    json!({"update_id":update,"message":{"message_id":update,"date":1,"chat":private(who),"from":sender(who),
        "contact":{"first_name":"Synthetic","user_id":owner,"phone_number":"963912345678"},
        "reply_to_message":{"message_id":reply,"date":1,"chat":private(who)}}})
}

fn press(update: i32, who: u64, sent: i32, handle: &str) -> Value {
    json!({"update_id":update,"callback_query":{"id":format!("callback-{update}"),"from":sender(who),"chat_instance":"synthetic","data":handle,
        "message":{"message_id":sent,"date":1,"chat":private(who)}}})
}

fn handle(body: Value, label: &str) -> String {
    body["reply_markup"]["inline_keyboard"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|row| row.as_array().unwrap())
        .find(|button| button["text"] == label)
        .unwrap()["callback_data"]
        .as_str()
        .unwrap()
        .into()
}

fn button_labels(body: &Value) -> impl Iterator<Item = &str> {
    body["reply_markup"]["inline_keyboard"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|row| row.as_array().unwrap())
        .map(|button| button["text"].as_str().unwrap())
}

async fn poll(worker: &Worker, poller: &mut Poller<'_>) -> Result<()> {
    poller
        .poll_once(
            &mut |_| true,
            &mut |update| worker.handle(update),
            &mut |update| worker.notify_failure(update),
        )
        .await
}

#[tokio::test]
async fn attendance_stays_in_the_selected_course_and_preserves_the_date_on_switch() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    *mock.notebook.lock().unwrap() = Some(json!({
        "courses": [
            { "id": COURSE, "name": "Synthetic Course", "open": true },
            { "id": SECOND_COURSE, "name": "Alternate Course", "open": true },
        ],
        "students": [
            { "studentId": STUDENT, "name": "Synthetic Student", "active": true, "group": "" },
            { "studentId": SECOND_STUDENT, "name": "Synthetic Partner", "active": true, "group": "" },
        ],
        "enrollments": [
            { "id": ENROLLMENT, "studentId": STUDENT, "courseId": COURSE, "active": true },
            { "id": SECOND_ENROLLMENT, "studentId": SECOND_STUDENT, "courseId": SECOND_COURSE, "active": true, "provisional": true },
        ],
    }));
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route("/api/telegram/teacher-mcp", post(mcp));
    let (url, task) = spawn(server.with_state(mock.clone())).await?;
    let worker = test_worker(&url, &url)?;
    worker
        .auth
        .store
        .set("teacher:9", &json!("synthetic-teacher"), 0)?;
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    let chat = PrivateChat {
        id: ChatId(9),
        user: 9,
    };
    worker
        .show(
            chat,
            Action::new("nb.attendance.student")
                .arg("studentId", STUDENT)
                .arg("date", "2026-11-23"),
            None,
            None,
        )
        .await?;
    let picker = mock.last("SendMessage");
    assert_eq!(
        button_labels(&picker).collect::<Vec<_>>(),
        ["Synthetic Course", "Alternate Course", "Cancel"]
    );
    assert_eq!(mock.count("sync_attendance"), 0);

    let first_course = handle(picker, "Synthetic Course");
    mock.update(press(1, 9, 1, &first_course));
    poll(&worker, &mut poller).await?;
    let change_date = handle(mock.last("EditMessageText"), "Change date");
    mock.update(press(2, 9, 1, &change_date));
    mock.update(message(3, 9, "2026-11-24"));
    mock.update(message(4, 9, "Synthetic"));
    poll(&worker, &mut poller).await?;
    let first_matches = mock.last("SendMessage");
    assert!(
        first_matches["text"]
            .as_str()
            .unwrap()
            .starts_with("Synthetic Course · 2026-11-24")
    );
    assert_eq!(
        button_labels(&first_matches).next(),
        Some("Synthetic Student")
    );
    assert!(!button_labels(&first_matches).any(|label| label == "Synthetic Partner"));
    let change_course = handle(first_matches, "Change course");
    mock.update(press(5, 9, 3, &change_course));
    poll(&worker, &mut poller).await?;
    let picker = mock.last("EditMessageText");
    assert!(picker["text"].as_str().unwrap().starts_with("2026-11-24"));
    let alternate = handle(picker, "Alternate Course");
    mock.update(press(6, 9, 3, &alternate));
    mock.update(message(7, 9, "Synthetic"));
    poll(&worker, &mut poller).await?;
    let alternate_matches = mock.last("SendMessage");
    assert!(
        alternate_matches["text"]
            .as_str()
            .unwrap()
            .starts_with("Alternate Course · 2026-11-24")
    );
    assert!(!button_labels(&alternate_matches).any(|label| label == "Synthetic Student"));
    let partner = handle(alternate_matches, "Synthetic Partner");
    assert_eq!(mock.count("sync_attendance"), 0);

    mock.notebook.lock().unwrap().as_mut().unwrap()["enrollments"][1]["active"] = json!(false);
    mock.update(press(8, 9, 4, &partner));
    poll(&worker, &mut poller).await?;
    assert!(
        mock.last("EditMessageText")["text"]
            .as_str()
            .unwrap()
            .contains("student is unavailable")
    );
    assert_eq!(mock.count("sync_attendance"), 0);
    mock.notebook.lock().unwrap().as_mut().unwrap()["enrollments"][1]["active"] = json!(true);
    mock.update(message(9, 9, "Synthetic"));
    poll(&worker, &mut poller).await?;
    let partner = handle(mock.last("SendMessage"), "Synthetic Partner");
    mock.update(press(10, 9, 5, &partner));
    poll(&worker, &mut poller).await?;
    let receipt = mock.last("EditMessageText");
    assert!(
        receipt["text"]
            .as_str()
            .unwrap()
            .contains("Alternate Course · 2026-11-24")
    );
    let write = mock.last("sync_attendance");
    let payload = &write["records"][0]["event"]["payload"];
    assert_eq!(payload["enrollmentId"], SECOND_ENROLLMENT);
    assert_eq!(payload["date"], "2026-11-24");
    assert_eq!(payload["status"], "present");

    mock.update(message(11, 9, "Synthetic"));
    poll(&worker, &mut poller).await?;
    let next = mock.last("SendMessage");
    assert!(
        next["text"]
            .as_str()
            .unwrap()
            .starts_with("Alternate Course · 2026-11-24")
    );
    assert_eq!(button_labels(&next).next(), Some("Synthetic Partner"));
    assert!(!button_labels(&next).any(|label| label == "Synthetic Student"));
    let change_date = handle(next, "Change date");
    mock.update(press(12, 9, 6, &change_date));
    poll(&worker, &mut poller).await?;
    mock.notebook.lock().unwrap().as_mut().unwrap()["courses"][1]["open"] = json!(false);
    mock.update(message(13, 9, "2026-11-25"));
    poll(&worker, &mut poller).await?;
    let picker = mock.last("SendMessage");
    assert!(picker["text"].as_str().unwrap().starts_with("2026-11-25"));
    assert_eq!(
        button_labels(&picker).collect::<Vec<_>>(),
        ["Synthetic Course", "Cancel"]
    );
    let first_course = handle(picker, "Synthetic Course");
    mock.update(press(14, 9, 7, &first_course));
    poll(&worker, &mut poller).await?;
    assert!(
        mock.last("EditMessageText")["text"]
            .as_str()
            .unwrap()
            .contains("Send a student name")
    );
    assert_eq!(mock.count("sync_attendance"), 1);
    task.abort();
    Ok(())
}

#[tokio::test]
async fn teacher_memorization_checks_attendance_and_retries_the_reviewed_range() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    mock.teacher_workflow.store(true, Ordering::Relaxed);
    let students = [
        ("lina", "Lina Saved", COURSE, true),
        ("mona", "Mona Waiting", COURSE, true),
        ("zayd", "Zayd Absent", COURSE, true),
        ("sami", "Sami Excused", COURSE, true),
        ("omar", "Omar Unmarked", COURSE, true),
        ("basil", "Basil Withdrawn", COURSE, false),
        ("hadi", "Hadi Outside", SECOND_COURSE, true),
    ];
    let enrollment = |id: &str| format!("enrollment-{id}");
    *mock.notebook.lock().unwrap() = Some(json!({
        "courses": [
            {"id":COURSE,"name":"Synthetic Course","open":true},
            {"id":SECOND_COURSE,"name":"Alternate Course","open":false}
        ],
        "students": students.iter().map(|(id, name, _, _)| json!({
            "studentId":id, "name":name, "active":true, "group":"",
        })).collect::<Vec<_>>(),
        "enrollments":students.iter().map(|(id, _, course, active)| json!({
            "id":enrollment(id), "studentId":id, "courseId":course, "active":active,
        })).collect::<Vec<_>>(),
    }));
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route("/api/telegram/teacher-mcp", post(mcp));
    let (url, task) = spawn(server.with_state(mock.clone())).await?;
    let worker = test_worker(&url, &url)?;
    worker
        .auth
        .store
        .set("teacher:9", &json!("synthetic-teacher"), 0)?;
    let send = |text| worker.handle(crate::decode_update(message(1, 9, text)).unwrap());
    let tap = |label, method| {
        let body = mock.last(method);
        let id = body["message_id"]
            .as_i64()
            .unwrap_or(mock.count("SendMessage") as i64);
        worker.handle(crate::decode_update(press(2, 9, id as i32, &handle(body, label))).unwrap())
    };
    let sent = "SendMessage";
    let edited = "EditMessageText";
    send("/menu").await?;
    let menu = mock.last(sent);
    assert!(
        menu["text"]
            .as_str()
            .unwrap()
            .ends_with("Course: Synthetic Course")
    );
    assert_eq!(
        button_labels(&menu).collect::<Vec<_>>(),
        [
            "Take attendance",
            "Record memorization",
            "My students",
            "More",
        ]
    );
    tap("Take attendance", sent).await?;
    assert!(
        mock.last(edited)["text"]
            .as_str()
            .unwrap()
            .contains("Send a student name")
    );
    send("Lina").await?;
    assert_eq!(button_labels(&mock.last(sent)).next(), Some("Lina Saved"));
    send("/menu").await?;
    send("Lina").await?;
    assert!(mock.last(sent)["text"].as_str().unwrap().contains("/menu"));
    assert_eq!(mock.count("sync_attendance"), 0);

    send("/menu").await?;
    tap("More", sent).await?;
    let more = mock.last(edited);
    assert!(button_labels(&more).any(|label| label == "Attendance summary"));
    tap("Back", edited).await?;
    tap("My students", edited).await?;
    let roster = mock.last(edited);
    assert!(button_labels(&roster).any(|label| label == "Omar Unmarked"));
    assert!(
        !button_labels(&roster).any(|label| matches!(label, "Hadi Outside" | "Basil Withdrawn"))
    );
    tap("Home", edited).await?;
    tap("Record memorization", edited).await?;
    let list = mock.last(edited);
    for label in [
        "Lina Saved",
        "Mona Waiting",
        "Zayd Absent",
        "Sami Excused",
        "Omar Unmarked",
    ] {
        assert!(button_labels(&list).any(|candidate| candidate == label));
    }

    tap("Lina Saved", edited).await?;
    send("605").await?;
    assert!(
        mock.last(sent)["text"]
            .as_str()
            .unwrap()
            .contains("1 to 604")
    );
    send("٥٩٦-٥٩٧").await?;
    let draft = mock.last(sent);
    let review = draft["text"].as_str().unwrap();
    assert!(review.contains("Synthetic Course\nLina Saved"));
    assert!(review.contains("Pages: 596–597\nEstimated points: 26"));
    let day = mock.last("get_teacher_memorization")["date"].clone();
    tap("Cancel", sent).await?;
    assert_eq!(mock.count("record_teacher_memorization"), 0);

    let marks = [
        ("lina", "present"),
        ("mona", "early"),
        ("zayd", "absent"),
        ("sami", "excused"),
    ];
    mock.notebook.lock().unwrap().as_mut().unwrap()["events"] = json!(
        marks
            .iter()
            .map(|(student, status)| {
                json!({"id":student, "payload":{"kind":"attendance","studentId":student,
            "enrollmentId":enrollment(student), "date":day,"status":status}})
            })
            .collect::<Vec<_>>()
    );
    mock.memorization.lock().unwrap().extend([
        json!({"studentId":"mona","enrollmentId":enrollment("mona"),"memorizedOn":"2026-01-01","fromPage":100,"toPage":100}),
        json!({"studentId":"hadi","enrollmentId":enrollment("hadi"),"memorizedOn":day,"fromPage":100,"toPage":100}),
    ]);
    tap("Record memorization", edited).await?;
    tap("Lina Saved", edited).await?;
    send("٥٩٦–٥٩٧").await?;
    mock.memorize_then_lose_response
        .store(true, Ordering::Relaxed);
    tap("Confirm", sent).await?;
    let original = mock.last("record_teacher_memorization");
    tap("Retry", edited).await?;
    assert_eq!(mock.last("record_teacher_memorization"), original);
    assert_eq!(original["enrollmentId"], enrollment("lina"));
    assert_eq!(original["memorizedOn"], day);
    assert_eq!(mock.memorization.lock().unwrap().len(), 3);
    assert!(
        mock.last(edited)["text"]
            .as_str()
            .unwrap()
            .contains("Memorization saved")
    );
    tap("Next student", edited).await?;
    assert_eq!(
        button_labels(&mock.last(edited)).collect::<Vec<_>>(),
        ["Mona Waiting", "✓ Lina Saved", "Show all", "Home",]
    );
    for (query, name) in [
        ("Zayd", "Zayd Absent"),
        ("Sami", "Sami Excused"),
        ("Omar", "Omar Unmarked"),
    ] {
        send(query).await?;
        assert_eq!(button_labels(&mock.last(sent)).next(), Some(name));
    }
    tap("Clear search", sent).await?;
    tap("Show all", edited).await?;
    let all = mock.last(edited);
    assert!(button_labels(&all).any(|label| label == "Omar Unmarked"));
    assert!(!button_labels(&all).any(|label| matches!(label, "Hadi Outside" | "Basil Withdrawn")));
    tap("✓ Lina Saved", edited).await?;
    send("597-598").await?;
    tap("Confirm", sent).await?;
    assert!(
        mock.last(edited)["text"]
            .as_str()
            .unwrap()
            .contains("already recorded")
    );
    assert_eq!(mock.memorization.lock().unwrap().len(), 3);

    mock.notebook.lock().unwrap().as_mut().unwrap()["courses"][1]["open"] = json!(true);
    send("/menu").await?;
    tap("Change course", sent).await?;
    tap("Alternate Course", edited).await?;
    send("/language").await?;
    let arabic = mock.last(sent);
    assert!(
        arabic["text"]
            .as_str()
            .unwrap()
            .ends_with("الدورة: Alternate Course")
    );
    assert_eq!(
        button_labels(&arabic).take(3).collect::<Vec<_>>(),
        ["تسجيل الحضور", "تسجيل الحفظ", "طلابي",]
    );
    tap("طلابي", sent).await?;
    assert!(button_labels(&mock.last(edited)).any(|label| label == "Hadi Outside"));
    assert!(!button_labels(&mock.last(edited)).any(|label| label == "Lina Saved"));
    task.abort();
    Ok(())
}

#[tokio::test]
async fn phone_sign_in_directs_administrators_to_browser_linking() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route(
            "/api/telegram/student",
            post(|| async { StatusCode::FORBIDDEN }),
        );
    let (url, server_task) = spawn(server.with_state(mock.clone())).await?;
    let worker = test_worker(&url, &url)?;
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);

    for (start, who, language, guidance) in [
        (1, 1, "en", "Administrators use /linkaccount"),
        (4, 2, "ar", "يستخدم المسؤولون /linkaccount"),
    ] {
        let mut opening = message(start, who, "/start");
        opening["message"]["from"]["language_code"] = json!(language);
        mock.update(opening);
        poll(&worker, &mut poller).await?;
        let prompt = mock.last("SendMessage");

        mock.update(message(start + 1, who, "/sharephone"));
        poll(&worker, &mut poller).await?;
        let reply = json!(mock.count("SendMessage"));
        mock.update(contact(start + 2, who, who, reply));
        poll(&worker, &mut poller).await?;
        let denied = mock.last("SendMessage");

        assert!(
            denied["text"].as_str().unwrap().contains(guidance),
            "{denied}"
        );
        assert!(
            prompt["text"].as_str().unwrap().contains(guidance),
            "{prompt}"
        );
    }
    server_task.abort();
    Ok(())
}

#[tokio::test]
async fn mini_app_contact_is_consumed_only_when_web_accepts() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route("/api/telegram/student", post(student))
        .route(
            "/api/telegram/web-sign-in",
            post(
                |State(mock): State<Arc<Fixtures>>,
                 headers: axum::http::HeaderMap,
                 Json(body): Json<Value>| async move {
                    assert_eq!(headers["authorization"], format!("Bearer {SECRET}"));
                    mock.record("web-sign-in", body.clone());
                    match body["telegramUserId"].as_str().unwrap() {
                        "1" => Json(json!({"accepted": true})).into_response(),
                        "2" => Json(json!({"accepted": false})).into_response(),
                        "3" => StatusCode::NOT_FOUND.into_response(),
                        _ => panic!("unexpected web sign-in attempt"),
                    }
                },
            ),
        );
    let (url, task) = spawn(server.with_state(mock.clone())).await?;
    let worker = test_worker(&url, &url)?;
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    mock.update(message(1, 1, "/sharephone"));
    poll(&worker, &mut poller).await?;
    let messages = mock.count("SendMessage");
    let prompt = worker.auth.store.get("phone:1")?;
    assert!(prompt.is_some());
    worker
        .auth
        .store
        .set("assistant-epoch:1", &json!("existing"), 0)?;

    let date = now()? / 1000;
    let standalone = |update, who| {
        let mut own = contact(update, who, who, json!(messages));
        own["message"]["date"] = json!(date);
        own["message"]
            .as_object_mut()
            .unwrap()
            .remove("reply_to_message");
        own
    };
    let mut own = standalone(2, 1);
    own["message"]["from"]["language_code"] = json!("ar");
    mock.update(own);
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("web-sign-in"), 1);
    assert_eq!(
        mock.last("web-sign-in"),
        json!({
            "telegramUserId":"1", "phone":"+963912345678", "messageDate":date,
        })
    );
    assert_eq!(mock.count("SendMessage"), messages);
    assert_eq!(mock.count("login-phone"), 0);
    assert_eq!(worker.auth.store.get("phone:1")?, prompt);
    assert_eq!(
        worker.auth.store.get("assistant-epoch:1")?,
        Some(json!("existing"))
    );
    assert!(worker.auth.store.get("lang:1")?.is_none());
    assert!(!worker.auth.linked("1")?);

    let mut reply = contact(3, 1, 1, json!(messages));
    reply["message"]["date"] = json!(date);
    mock.update(reply);
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("web-sign-in"), 1);
    assert_eq!(mock.count("login-phone"), 1);
    assert!(worker.auth.linked("1")?);

    let messages = mock.count("SendMessage");
    mock.update(standalone(4, 2));
    mock.update(standalone(5, 3));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("web-sign-in"), 3);
    assert_eq!(mock.count("SendMessage"), messages + 2);
    assert!(
        mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .contains("Use /sharephone")
    );

    for (index, (field, value)) in [
        ("forward_date", json!(date)),
        (
            "via_bot",
            json!({"id":9,"is_bot":true,"first_name":"Another Bot"}),
        ),
        ("date", json!(date - PHONE_TTL / 1000 - 1)),
        ("date", json!(date + 60)),
        (
            "from",
            json!({"id":4,"is_bot":true,"first_name":"Another Bot"}),
        ),
        (
            "contact",
            json!({"first_name":"Another User","user_id":5,"phone_number":"963912345678"}),
        ),
        ("chat", json!({"id":4,"type":"group"})),
        ("chat", private(5)),
    ]
    .into_iter()
    .enumerate()
    {
        let mut invalid = standalone(6 + index as i32, 4);
        invalid["message"][field] = value;
        mock.update(invalid);
    }
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("web-sign-in"), 3);
    assert_eq!(mock.count("login-phone"), 1);
    task.abort();
    Ok(())
}

#[tokio::test]
async fn poller_enforces_phone_ownership_and_attendance_replay() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route("/api/telegram/student", post(student))
        .route("/api/telegram/teacher-mcp", post(mcp));
    let (url, server_task) = spawn(server.with_state(mock.clone())).await?;
    let worker = test_worker(&url, &url)?;
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    let (http, http_task) = spawn(worker.router(poller.readiness())).await?;
    let client = reqwest::Client::new();
    assert_eq!(
        client.get(http.join("/health")?).send().await?.status(),
        503
    );
    let mut malformed = message(1, 8, "/sharephone");
    malformed["update_id"] = json!("invalid");
    mock.update(malformed);
    mock.update(message(1, 1, "/sharephone"));
    poll(&worker, &mut poller).await?;
    assert_eq!(
        client.get(http.join("/health")?).send().await?.status(),
        200
    );
    let first = mock.count("SendMessage");
    assert_eq!(first, 1);
    assert_eq!(worker.auth.store.get("offset")?, Some(json!(2)));
    assert!(worker.auth.store.get("phone:8")?.is_none());
    assert_eq!(
        mock.last("SendMessage")["reply_markup"]["keyboard"][0][0]["request_contact"],
        true
    );
    mock.update(contact(2, 1, 2, json!(first)));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("login-phone"), 0);
    let second = mock.count("SendMessage");
    mock.update(contact(3, 1, 1, json!(second)));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("login-phone"), 1);
    assert_eq!(mock.count("attendance"), 1);
    let sent = mock.last("SendMessage");
    assert!(sent.get("protect_content").is_none());
    assert!(
        sent["text"]
            .as_str()
            .unwrap()
            .contains("2026-11-23 · Synthetic Course · excused")
    );
    assert_eq!(worker.auth.store.get("offset")?, Some(json!(4)));
    let mut group = message(4, 1, "/menu");
    group["message"]["chat"]["type"] = json!("group");
    mock.update(group);
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("attendance"), 1);
    worker
        .auth
        .store
        .set("teacher:9", &json!("synthetic-teacher"), 0)?;
    mock.update(message(5, 9, "/menu"));
    poll(&worker, &mut poller).await?;
    let menu_id = mock.count("SendMessage") as i32;
    let attendance = handle(mock.last("SendMessage"), "Take attendance");
    mock.update(press(6, 9, menu_id, &attendance));
    poll(&worker, &mut poller).await?;
    let picker = mock.last("EditMessageText");
    assert!(picker["text"].as_str().unwrap().contains("Choose a course"));
    assert_eq!(mock.count("sync_attendance"), 0);
    let course = handle(picker, "Synthetic Course");
    mock.update(press(7, 9, menu_id, &course));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("sync_attendance"), 0);
    assert!(
        mock.last("EditMessageText")["text"]
            .as_str()
            .unwrap()
            .contains("Send a student name")
    );
    mock.update(message(8, 9, "Synthetc Student"));
    poll(&worker, &mut poller).await?;
    let candidates_id = mock.count("SendMessage") as i32;
    let student = handle(mock.last("SendMessage"), "Synthetic Student");
    mock.update(press(9, 9, candidates_id, &student));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("sync_attendance"), 1);
    let receipt = mock.last("EditMessageText");
    let receipt_text = receipt["text"].as_str().unwrap();
    assert!(receipt_text.contains("Attendance saved: Synthetic Student · Present"));
    assert!(receipt_text.contains("Synthetic Course"));
    let write = mock.last("sync_attendance");
    assert!(
        receipt_text.contains(
            write["records"][0]["event"]["payload"]["date"]
                .as_str()
                .unwrap()
        )
    );
    assert_eq!(
        button_labels(&receipt).collect::<Vec<_>>(),
        ["Absent", "Excused", "Clear", "Cancel"]
    );
    let mark = handle(receipt, "Absent");
    mock.update(press(10, 9, candidates_id + 1, &mark));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("sync_attendance"), 1);
    mock.update(press(11, 9, candidates_id, &mark));
    mock.update(press(12, 9, candidates_id, &mark));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("sync_attendance"), 2);
    let clear = handle(mock.last("EditMessageText"), "Clear");
    mock.update(press(13, 9, candidates_id, &clear));
    poll(&worker, &mut poller).await?;
    assert!(mock.last("sync_attendance")["records"][0]["event"]["payload"]["status"].is_null());
    assert!(
        mock.last("EditMessageText")["text"]
            .as_str()
            .unwrap()
            .contains("Attendance cleared")
    );
    // Clearing a mark leaves the explicit attendance prompt active.
    mock.update(message(14, 9, "Synthetic Student"));
    poll(&worker, &mut poller).await?;
    let cancel = handle(mock.last("SendMessage"), "Cancel");
    mock.update(press(15, 9, mock.count("SendMessage") as i32, &cancel));
    poll(&worker, &mut poller).await?;
    for (id, text) in [(16, "Synthetic Student"), (17, "سام")] {
        mock.update(message(id, 9, text));
        poll(&worker, &mut poller).await?;
        assert!(
            mock.last("SendMessage")["text"]
                .as_str()
                .unwrap()
                .contains("/menu")
        );
    }
    assert_eq!(mock.count("sync_attendance"), 3);
    assert_eq!(worker.auth.store.get("offset")?, Some(json!(18)));
    mock.fail_poll.store(true, Ordering::Relaxed);
    assert!(poll(&worker, &mut poller).await.is_err());
    assert_eq!(
        client.get(http.join("/health")?).send().await?.status(),
        503
    );
    server_task.abort();
    http_task.abort();
    Ok(())
}

async fn provider(State(mock): State<Arc<Fixtures>>) -> Json<Value> {
    let origin = mock.origin.lock().unwrap().clone();
    Json(
        json!({"issuer": format!("{origin}/api/auth"), "authorization_endpoint":format!("{origin}/api/auth/authorize"),
        "token_endpoint":format!("{origin}/api/auth/token"), "registration_endpoint":format!("{origin}/api/auth/register")}),
    )
}

#[tokio::test]
async fn browser_callback_checks_pkce_and_binds_code_to_originating_chat() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let server = Router::new().route("/bottest/{method}", post(telegram))
        .route("/mcp", post(mcp))
        .route("/.well-known/oauth-protected-resource/mcp", get(|State(mock): State<Arc<Fixtures>>| async move {
            let origin = mock.origin.lock().unwrap().clone();
            Json(json!({"resource":format!("{origin}/mcp"), "authorization_servers":[format!("{origin}/api/auth")]}))
        }))
        .route("/.well-known/oauth-authorization-server/api/auth", get(provider))
        .route("/api/auth/register", post(|State(mock): State<Arc<Fixtures>>, Json(body): Json<Value>| async move {
            mock.record("register", body);
            Json(json!({"client_id":"synthetic-client"}))
        }))
        .route("/api/auth/token", post(|State(mock): State<Arc<Fixtures>>, axum::Form(form): axum::Form<HashMap<String,String>>| async move {
            assert_eq!(form["code"], "synthetic-browser-code");
            assert_eq!(form["client_id"], "synthetic-client");
            assert_eq!(form["grant_type"], "authorization_code");
            mock.record("token", json!(form));
            Json(json!({"access_token":"synthetic-access","refresh_token":"synthetic-refresh","expires_in":3600}))
        }));
    let (url, server_task) = spawn(server.with_state(mock.clone())).await?;
    *mock.origin.lock().unwrap() = url.origin().ascii_serialization();
    let mut worker = test_worker(&url, &url)?;
    worker.bot_username = "alboutibot".into();
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    let (http, http_task) = spawn(worker.router(poller.readiness())).await?;
    mock.update(message(1, 1, "/linkaccount"));
    mock.update(message(2, 1, "/linkaccount"));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("register"), 1);
    let login: Url = mock.last("SendMessage")["reply_markup"]["inline_keyboard"][0][0]["url"]
        .as_str()
        .unwrap()
        .parse()?;
    let params: HashMap<_, _> = login.query_pairs().into_owned().collect();
    assert_eq!(params["code_challenge_method"], "S256");
    assert_eq!(params["resource"], url.join("/mcp")?.as_str());
    let mut callback = http.join("/callback")?;
    callback
        .query_pairs_mut()
        .append_pair("state", &params["state"])
        .append_pair("code", "synthetic-browser-code");
    let client = reqwest::Client::new();
    let response = client.get(callback.clone()).send().await?;
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["cache-control"], "no-store");
    assert!(
        response.headers()["content-security-policy"]
            .to_str()?
            .contains("frame-ancestors 'none'")
    );
    let markup = response.text().await?;
    assert!(markup.contains(ashbal_common::SITE_NAME_EN));
    assert!(markup.contains(ashbal_common::SITE_NAME_AR));
    assert!(markup.contains(r#"href="https://t.me/alboutibot?start=link""#));
    let code = markup
        .split_once("<strong>")
        .unwrap()
        .1
        .split_once("</strong>")
        .unwrap()
        .0;
    assert_eq!(code.len(), 8);
    let verifier = mock.last("token")["code_verifier"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        params["code_challenge"],
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(digest::digest(&digest::SHA256, verifier.as_bytes()))
    );
    assert_eq!(client.get(callback).send().await?.status(), 400);
    assert_eq!(mock.count("token"), 1);
    mock.update(message(3, 2, code));
    poll(&worker, &mut poller).await?;
    assert!(worker.auth.store.get("credentials:2")?.is_none());
    mock.update(message(4, 1, code));
    poll(&worker, &mut poller).await?;
    assert!(worker.auth.store.get("credentials:1")?.is_some());
    assert_eq!(mock.count("get_account"), 1);
    assert!(
        mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .starts_with("Welcome, Synthetic Teacher")
    );
    server_task.abort();
    http_task.abort();
    Ok(())
}

#[tokio::test]
async fn course_rename_requires_current_record_and_single_confirmation() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route("/mcp", post(mcp));
    let (url, task) = spawn(server.with_state(mock.clone())).await?;
    let worker = test_worker(&url, &url)?;
    worker.auth.store.set(
        "credentials:7",
        &json!({
            "access_token": "synthetic-access", "refresh_token": "synthetic-refresh",
            "client": "synthetic-client", "expires": now()? + 3_600_000,
        }),
        0,
    )?;
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    let mut updates = 0;
    for (name, rename, concurrent) in [
        (
            "Synthetic Course",
            "First Proposed Name",
            Some("Newer Course Name"),
        ),
        ("Newer Course Name", "Confirmed Course Name", None),
    ] {
        updates += 1;
        mock.update(message(updates, 7, "/menu"));
        poll(&worker, &mut poller).await?;
        let id = mock.count("SendMessage") as i32;
        let courses = handle(mock.last("SendMessage"), "Courses");
        updates += 1;
        mock.update(press(updates, 7, id, &courses));
        poll(&worker, &mut poller).await?;
        let course = handle(mock.last("EditMessageText"), name);
        updates += 1;
        mock.update(press(updates, 7, id, &course));
        poll(&worker, &mut poller).await?;
        let rename_button = handle(mock.last("EditMessageText"), "Rename");
        updates += 1;
        mock.update(press(updates, 7, id, &rename_button));
        poll(&worker, &mut poller).await?;
        updates += 1;
        mock.update(message(updates, 7, rename));
        poll(&worker, &mut poller).await?;
        let confirm_id = mock.count("SendMessage") as i32;
        let proposal = mock.last("SendMessage");
        assert!(proposal["text"].as_str().unwrap().contains(rename));
        assert_eq!(mock.count("save_course"), 0);
        let confirm = handle(proposal, "Confirm");
        if let Some(concurrent) = concurrent {
            *mock.course_name.lock().unwrap() = Some(concurrent.into());
        }
        updates += 1;
        mock.update(press(updates, 7, confirm_id, &confirm));
        poll(&worker, &mut poller).await?;
        if concurrent.is_some() {
            assert_eq!(mock.count("save_course"), 0);
            assert!(
                mock.last("EditMessageText")["text"]
                    .as_str()
                    .unwrap()
                    .contains("The record changed")
            );
        } else {
            assert_eq!(mock.count("save_course"), 1);
            assert_eq!(mock.course_name.lock().unwrap().as_deref(), Some(rename));
        }
        updates += 1;
        mock.update(press(updates, 7, confirm_id, &confirm));
        poll(&worker, &mut poller).await?;
        assert_eq!(mock.count("save_course"), usize::from(concurrent.is_none()));
    }
    task.abort();
    Ok(())
}

#[tokio::test]
async fn refreshed_grant_cannot_be_replayed_or_restore_unlinked_account() -> Result<()> {
    use tokio::sync::Notify;
    let mock = Arc::new(Fixtures::default());
    let started = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let token = {
        let started = started.clone();
        let release = release.clone();
        |State(mock): State<Arc<Fixtures>>,
         axum::Form(form): axum::Form<HashMap<String, String>>| async move {
            assert_eq!(form["grant_type"], "refresh_token");
            assert_eq!(form["refresh_token"], "synthetic-refresh");
            mock.record("refresh", json!(form));
            started.notify_one();
            release.notified().await;
            Json(
                json!({"access_token":"synthetic-rotated", "refresh_token":"synthetic-next", "expires_in":3600}),
            )
        }
    };
    let server = Router::new()
        .route("/.well-known/oauth-protected-resource/mcp", get(|State(mock): State<Arc<Fixtures>>| async move {
            let origin = mock.origin.lock().unwrap().clone();
            Json(json!({"resource":format!("{origin}/mcp"), "authorization_servers":[format!("{origin}/api/auth")]}))
        }))
        .route("/.well-known/oauth-authorization-server/api/auth", get(provider))
        .route("/api/auth/token", post(token));
    let (url, task) = spawn(server.with_state(mock.clone())).await?;
    *mock.origin.lock().unwrap() = url.origin().ascii_serialization();
    let worker = test_worker(&url, &url)?;
    worker.auth.store.set(
        "credentials:1",
        &json!({
            "access_token": "synthetic-access", "refresh_token": "synthetic-refresh",
            "client": "synthetic-client", "expires": now()? - 1,
        }),
        0,
    )?;
    let auth = worker.auth.clone();
    let request = tokio::spawn(async move { auth.access("1").await });
    tokio::time::timeout(std::time::Duration::from_secs(2), started.notified()).await?;
    assert!(worker.auth.access("1").await?.is_none());
    assert_eq!(mock.count("refresh"), 1);
    worker.auth.unlink("1").await?;
    release.notify_one();
    assert!(request.await??.is_none());
    assert!(worker.auth.store.get("credentials:1")?.is_none());
    assert!(worker.auth.store.get("oauth-refresh:1")?.is_none());
    task.abort();
    Ok(())
}

#[tokio::test]
async fn disabled_assistant_uses_menu_help_and_rejects_private_input() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route(
            "/api/telegram/conversations",
            post(|State(mock): State<Arc<Fixtures>>| async move {
                mock.record("transcript", Value::Null);
                StatusCode::CREATED
            }),
        );
    let (url, task) = spawn(server.with_state(mock.clone())).await?;
    let worker = test_worker(&url, &url)?;
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    mock.update(message(1, 1, "How do I sign in?"));
    poll(&worker, &mut poller).await?;
    assert!(
        mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .contains("Open /menu")
    );
    mock.update(message(2, 1, "password: synthetic-passcode"));
    poll(&worker, &mut poller).await?;
    assert!(
        mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .contains("Leave out passwords")
    );
    assert_eq!(mock.count("transcript"), 0);
    task.abort();
    Ok(())
}

#[tokio::test]
async fn student_questions_return_to_menu_and_discard_old_agent_state() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route("/api/telegram/student", post(student));
    let (url, task) = spawn(server.with_state(mock.clone())).await?;
    let mut worker = test_worker(&url, &url)?;
    worker.agent = Some(Arc::new(Agent::without_model()));
    worker
        .auth
        .store
        .set("student:9", &json!("synthetic-student"), 0)?;
    worker
        .auth
        .store
        .set("native-agent-context:9", &json!({}), 0)?;
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    mock.update(message(1, 9, "Show my attendance"));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "SendMessage", 1).await?;
    assert!(
        mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .contains("/menu")
    );
    assert!(worker.auth.store.get("native-agent-context:9")?.is_none());
    assert_eq!(mock.count("attendance"), 0);
    mock.update(message(2, 9, "/menu"));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("attendance"), 1);
    task.abort();
    Ok(())
}

#[tokio::test]
async fn signed_out_chat_stays_in_the_telegram_router() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let server = Router::new().route("/bottest/{method}", post(telegram));
    let (url, task) = spawn(server.with_state(mock.clone())).await?;
    let mut worker = test_worker(&url, &url)?;
    worker.agent = Some(Arc::new(Agent::without_model()));
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    for (id, text) in [(1, "/help"), (2, "Who was absent?")] {
        mock.update(message(id, 9, text));
        poll(&worker, &mut poller).await?;
        assert!(
            mock.last("SendMessage")["text"]
                .as_str()
                .unwrap()
                .contains("/linkaccount")
        );
        assert!(worker.auth.store.get("assistant-epoch:9")?.is_none());
    }
    task.abort();
    Ok(())
}

#[tokio::test]
async fn feedback_binds_to_original_answer() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let server = Router::new().route("/bottest/{method}", post(telegram));
    let (url, task) = spawn(server.with_state(mock.clone())).await?;
    let worker = test_worker(&url, &url)?;
    let mut screen = Screen {
        text: "Demo".into(),
        rows: vec![],
        prompt: None,
        document: None,
    };
    add_feedback(&mut screen, "synthetic");
    let chat = PrivateChat {
        id: teloxide_core::types::ChatId(9),
        user: 9,
    };
    worker.deliver_bound(chat, screen, None, true).await?;
    let down = handle(mock.last("SendMessage"), "👎");
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    mock.update(press(1, 9, 2, &down));
    poll(&worker, &mut poller).await?;
    assert!(
        !mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .contains("Feedback saved")
    );
    mock.update(press(2, 9, 1, &down));
    poll(&worker, &mut poller).await?;
    assert!(
        mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .contains("Feedback saved")
    );
    let mut vote = message(3, 9, "💩");
    vote["message"]["reply_to_message"] =
        json!({"message_id":1,"date":1,"chat":private(9),"text":"Demo"});
    mock.update(vote);
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("SendMessage"), 4);
    assert!(
        mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .contains("Feedback saved")
    );
    mock.update(message(4, 9, "👍"));
    poll(&worker, &mut poller).await?;
    assert!(
        mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .contains("rating buttons")
    );
    task.abort();
    Ok(())
}

#[tokio::test]
async fn worker_binds_detached_agent_approval_to_message_and_mutates_once() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    mock.agent_catalog.store(true, Ordering::Relaxed);
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route("/api/telegram/teacher-mcp", post(mcp));
    let (url, task) = spawn(server.with_state(mock.clone())).await?;
    let mut worker = test_worker(&url, &url)?;
    worker.agent = Some(Arc::new(Agent::without_model()));
    worker
        .auth
        .store
        .set("teacher:9", &json!("synthetic-teacher"), 0)?;
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    mock.update(message(
        1,
        9,
        "Mark Synthetic Student present in Synthetic Course on 2026-11-23.",
    ));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "SendMessage", 1).await?;
    let sent = mock.last("SendMessage");
    assert!(sent["text"].as_str().unwrap().contains("Synthetic Student"));
    let confirm = handle(sent, "Confirm");
    assert_eq!(mock.count("sync_attendance"), 0);
    mock.update(press(2, 9, 2, &confirm));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("sync_attendance"), 0);
    mock.update(press(3, 9, 1, &confirm));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "SendMessage", 3).await?;
    assert_eq!(mock.count("sync_attendance"), 1);
    assert!(
        mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .contains("Request submitted")
    );
    assert_eq!(
        mock.mark.lock().unwrap().as_ref().unwrap()["payload"]["date"],
        "2026-11-23"
    );
    mock.update(press(4, 9, 1, &confirm));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "SendMessage", 4).await?;
    assert_eq!(mock.count("sync_attendance"), 1);
    mock.update(message(5, 9, "Synthetic Student"));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "SendMessage", 5).await?;
    let _ = handle(mock.last("SendMessage"), "👎");
    assert_eq!(mock.count("sync_attendance"), 1);
    task.abort();
    Ok(())
}

#[tokio::test]
async fn assistant_attendance_buttons_are_read_only_localized_and_bound_to_the_message()
-> Result<()> {
    let mock = Arc::new(Fixtures::default());
    mock.agent_catalog.store(true, Ordering::Relaxed);
    *mock.assistant_courses.lock().unwrap() = Some(json!([
        {"id":COURSE,"name":"Synthetic Course","open":true,"recordedOnDate":true},
        {"id":SECOND_COURSE,"name":"Synthetic Follow-up","open":true,"recordedOnDate":true}
    ]));
    let app = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route("/api/telegram/teacher-mcp", post(mcp));
    let (url, task) = spawn(app.with_state(mock.clone())).await?;
    let mut worker = test_worker(&url, &url)?;
    worker.agent = Some(Arc::new(Agent::without_model()));
    for chat in [9, 10] {
        worker
            .auth
            .store
            .set(&format!("teacher:{chat}"), &json!("synthetic-teacher"), 0)?;
    }
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    mock.update(message(1, 9, "Who was absent on 2026-11-23?"));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "SendMessage", 1).await?;
    let review = mock.last("SendMessage");
    assert!(review["text"].as_str().unwrap().contains("type your reply"));
    let course = handle(review, "Synthetic Follow-up (Open)");
    assert!(course.len() <= 64 && !course.contains(SECOND_COURSE));
    assert_eq!(mock.count("get_course_attendance_view"), 0);

    for (update, chat, message) in [(2, 9, 2), (3, 10, 1)] {
        mock.update(press(update, chat, message, &course));
        poll(&worker, &mut poller).await?;
        assert!(
            mock.last("SendMessage")["text"]
                .as_str()
                .unwrap()
                .contains("expired")
        );
    }
    assert_eq!(mock.count("get_course_attendance_view"), 0);
    mock.update(press(4, 9, 1, &course));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "EditMessageText", 1)
        .await
        .map_err(|error| {
            format!(
                "{error}; last synthetic reply: {}; session reads: {}",
                mock.last("SendMessage")["text"],
                mock.count("get_course_attendance_view")
            )
        })?;
    assert_eq!(
        mock.last("get_course_attendance_view")["courseId"],
        SECOND_COURSE
    );
    assert_eq!(
        mock.last("get_course_attendance_view")["date"],
        "2026-11-23"
    );
    let answer = mock.last("EditMessageText");
    assert_eq!(answer["message_id"], 1);
    let unmarked = handle(answer, "Unmarked");
    mock.update(press(5, 9, 1, &course));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("get_course_attendance_view"), 1);
    mock.update(press(6, 9, 1, &unmarked));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "EditMessageText", 2).await?;
    assert!(
        mock.last("EditMessageText")["text"]
            .as_str()
            .unwrap()
            .contains("Synthetic Student: Unmarked")
    );

    let arabic = "ورجيني الحضور في دورة Synthetic Course";
    let notebook_reads = mock.count("get_notebook");
    mock.update(message(7, 9, arabic));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "SendMessage", 5).await?;
    let date_question = mock.last("SendMessage");
    assert_eq!(mock.count("get_notebook"), notebook_reads);
    assert!(date_question["text"].as_str().unwrap().contains("اكتب ردّك"));
    let yesterday = button_labels(&date_question)
        .find(|label| label.starts_with("مبارح"))
        .unwrap()
        .to_owned();
    let day = yesterday.split_once(" · ").unwrap().1.to_owned();
    let choice = handle(date_question, &yesterday);
    mock.update(press(8, 9, 5, &choice));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "EditMessageText", 3).await?;
    assert_eq!(mock.last("get_course_attendance_view")["date"], day);

    let followup = handle(mock.last("EditMessageText"), "غائب");
    mock.update(message(9, 9, "List courses"));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "SendMessage", 6).await?;
    mock.update(press(10, 9, 5, &followup));
    poll(&worker, &mut poller).await?;
    assert!(
        mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .contains("expired")
    );
    assert_eq!(mock.count("get_course_attendance_view"), 3);

    mock.update(message(11, 9, arabic));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "SendMessage", 8).await?;
    let date_question = mock.last("SendMessage");
    let today = button_labels(&date_question)
        .find(|label| label.starts_with("اليوم"))
        .unwrap()
        .to_owned();
    let choice = handle(date_question, &today);
    mock.teacher_revoked.store(true, Ordering::Relaxed);
    mock.update(press(12, 9, 8, &choice));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "SendMessage", 9).await?;
    assert!(
        mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .contains("Sign in to Ashbal again")
    );
    assert_eq!(mock.count("get_course_attendance_view"), 3);
    assert_eq!(mock.count("sync_attendance"), 0);
    task.abort();
    Ok(())
}

async fn wait_for_calls(mock: &Fixtures, method: &str, count: usize) -> Result<()> {
    tokio::time::timeout(std::time::Duration::from_secs(2), async {
        while mock.count(method) < count {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .map_err(|_| {
        format!(
            "expected {count} calls to {method}, observed {}",
            mock.count(method)
        )
    })?;
    Ok(())
}

fn test_worker(telegram: &Url, origin: &Url) -> Result<Worker> {
    let auth = Auth::new(
        Arc::new(Storage::open(":memory:", &STANDARD.encode([71; 32]))?),
        origin.clone(),
        origin.clone(),
        Some(SECRET.into()),
    )?;
    Ok(Worker {
        telegram: Telegram::new("test", telegram.clone())?,
        bot_username: DEFAULT_BOT_USERNAME.into(),
        auth: Arc::new(auth),
        agent: None,
        active_questions: Arc::default(),
    })
}

async fn spawn(router: Router) -> Result<(Url, tokio::task::JoinHandle<()>)> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let origin = format!("http://{}/", listener.local_addr()?).parse()?;
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    Ok((origin, server))
}
