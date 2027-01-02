use serde_json::json;
use tokio_postgres::NoTls;

use super::{
    model::{Answer, Answers, Rubric},
    presets::catalog,
    report::{Operation, Report},
    stored,
};

fn daily() -> Rubric {
    catalog()
        .into_iter()
        .find(|(id, _)| id == "daily")
        .unwrap()
        .1
}

fn answers() -> Answers {
    [
        ("fajr", Answer::Choice("alone".into())),
        ("dhuhr", Answer::Choice("mosque".into())),
        ("asr", Answer::Choice("mosque".into())),
        ("maghrib", Answer::Choice("mosque".into())),
        ("isha", Answer::Choice("mosque".into())),
        ("kindness", Answer::Count(10)),
        ("reading", Answer::Count(10)),
    ]
    .into_iter()
    .map(|(key, value)| (key.to_owned(), value))
    .collect()
}

#[test]
fn preset_awards_match_the_contract_and_safe_forms_hide_the_scales() {
    let catalog = catalog();
    assert_eq!(
        catalog
            .iter()
            .map(|(_, rubric)| rubric.example(true).available)
            .collect::<Vec<_>>(),
        [20, 26, 5]
    );
    assert_eq!(
        catalog
            .iter()
            .map(|(_, rubric)| rubric.example(true).points)
            .collect::<Vec<_>>(),
        [10, 10, 5]
    );
    let score = daily().score(&answers());
    assert_eq!(
        (score.earned, score.available, score.grade, score.points),
        (16.0, 20, Some(80.0), 8)
    );
    let form = catalog[2].1.form();
    assert!(!form.to_string().contains("\"marks\""));
}

#[test]
fn change_then_remove_one_answer_preserves_other_and_prior_official_credit() {
    let rubric = daily();
    let mut report = Report::default();
    assert!(report.submit(&rubric, answers()).unwrap());
    assert_eq!(rubric.score(&report.official).points, 0);
    report.decide(Operation::Approve, &[]).unwrap();
    assert_eq!(rubric.score(&report.official).points, 8);

    report
        .submit(
            &rubric,
            [("fajr".into(), Answer::Choice("mosque".into()))].into(),
        )
        .unwrap();
    assert_eq!(rubric.score(&report.answers).points, 9);
    assert_eq!(rubric.score(&report.official).points, 8);
    report
        .decide(Operation::RemoveSelectedAndApproveRest, &["dhuhr".into()])
        .unwrap();
    assert_eq!(rubric.score(&report.answers).points, 8);
    assert_eq!(rubric.score(&report.official).available, 20);
    assert_eq!(rubric.score(&report.official).earned, 15.0);
    assert!(report.pending.is_empty());
    assert!(!report.answers.contains_key("dhuhr"));

    report
        .submit(
            &rubric,
            [("dhuhr".into(), Answer::Choice("group".into()))].into(),
        )
        .unwrap();
    assert_eq!(rubric.score(&report.answers).points, 9);
    assert_eq!(rubric.score(&report.official).points, 8);
    assert_eq!(report.pending.into_iter().collect::<Vec<_>>(), ["dhuhr"]);
}

#[test]
fn validates_quantities_duplicates_and_unanswered_work() {
    let rubric = daily();
    for entries in [
        json!([{"key":"reading","answer":605}]),
        json!([{"key":"reading","answer":-1}]),
        json!([{"key":"reading","answer":1.5}]),
        json!([{"key":"kindness","answer":0}]),
        json!([{"key":"kindness","answer":11}]),
        json!([{"key":"kindness","answer":5.5}]),
        json!([{"key":"kindness","answer":"yes"}]),
        json!([{"key":"reading","answer":5},{"key":"reading","answer":6}]),
        json!([{"key":"unknown","answer":"yes"}]),
    ] {
        assert!(
            serde_json::from_value(entries)
                .ok()
                .and_then(|entries| rubric.changes(entries))
                .is_none()
        );
    }
    let mut report = Report::default();
    assert!(
        report
            .submit(&rubric, [("reading".into(), Answer::Count(0))].into())
            .is_err()
    );
    assert!(
        rubric
            .changes(serde_json::from_value(json!([{"key":"reading","answer":604}])).unwrap())
            .is_some()
    );
}

#[test]
fn rounds_cap_ties_once_and_distinguishes_excused_from_missing_items() {
    let rubric = daily();
    let mut entries = answers();
    entries.insert("fajr".into(), Answer::Choice("qada".into()));
    assert_eq!(
        (rubric.score(&entries).earned, rubric.score(&entries).points),
        (15.0, 8)
    );
    entries.insert("kindness".into(), Answer::Count(5));
    assert_eq!(rubric.score(&entries).earned, 14.5);
    assert_eq!(rubric.score(&entries).points, 7);
    entries.remove("fajr");
    entries.insert("kindness".into(), Answer::Count(10));
    assert_eq!(
        (
            rubric.score(&entries).available,
            rubric.score(&entries).points
        ),
        (20, 8)
    );
    let ramadan = catalog()
        .into_iter()
        .find(|(id, _)| id == "ramadan")
        .unwrap()
        .1;
    entries.insert("charity".into(), Answer::Choice("excused".into()));
    assert_eq!(ramadan.score(&entries).available, 25);
}

#[test]
fn private_note_changes_do_not_reopen_approved_answers_or_award_credit() {
    let rubric = daily();
    let mut report = Report::default();
    report.submit(&rubric, answers()).unwrap();
    report.decide(Operation::Approve, &[]).unwrap();
    assert!(report.note(Some("Private synthetic note".into())).unwrap());
    assert!(report.pending.is_empty());
    assert_eq!(
        rubric.score(&report.answers),
        rubric.score(&report.official)
    );
    assert!(report.note(Some("a".repeat(501))).is_err());
}

#[tokio::test]
#[ignore = "requires migrated disposable PostgreSQL"]
async fn publication_reports_reviews_and_standings_reconcile_in_postgres() {
    let (mut client, connection) =
        tokio_postgres::connect(&crate::test_support::database_url(), NoTls)
            .await
            .unwrap();
    tokio::spawn(connection);
    let mut tx = client.transaction().await.unwrap();
    let teacher: String = tx.query_one("INSERT INTO teachers (id,auth_user_id,name,access_mode)
        VALUES (gen_random_uuid(),'homework-synthetic-staff','Synthetic Teacher','read_write') RETURNING id::text",&[]).await.unwrap().get(0);
    let student: String = tx.query_one("INSERT INTO students (id,name) VALUES (gen_random_uuid(),'Synthetic Pupil') RETURNING id::text",&[]).await.unwrap().get(0);
    let course: String = tx.query_one("INSERT INTO courses(id,name,open) VALUES(gen_random_uuid(),'Synthetic Homework Course',true) RETURNING id::text",&[]).await.unwrap().get(0);
    let group: String = tx.query_one("INSERT INTO groups(id,name,teacher_id,course_id)
        VALUES (gen_random_uuid(),'Synthetic Group',$1::text::uuid,$2::text::uuid) RETURNING id::text",&[&teacher,&course]).await.unwrap().get(0);
    tx.execute(
        "INSERT INTO course_enrollments(id,course_id,student_id,group_id,teacher_id)
       VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid,$3::text::uuid,$4::text::uuid)",
        &[&course, &student, &group, &teacher],
    )
    .await
    .unwrap();
    let teacher_actor = "homework-synthetic-staff";
    let student_actor: String = tx
        .query_one(
            r#"INSERT INTO neon_auth."user"(id,name,email)
        VALUES(gen_random_uuid(),'Synthetic Pupil','draft@example.test') RETURNING id::text"#,
            &[],
        )
        .await
        .unwrap()
        .get(0);
    tx.execute(
        r#"WITH login AS (INSERT INTO neon_auth.session ("userId",token,"expiresAt")
      VALUES($1::text::uuid,$1,now()+interval '1 hour') RETURNING id)
      INSERT INTO direct_message_push_subscriptions(endpoint,session_id,p256dh,auth,language)
      SELECT 'https://example.test/draft',id,'synthetic','synthetic','en' FROM login"#,
        &[&student_actor],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO app_accounts(auth_user_id,role,teacher_id,student_id)
        VALUES($1,'teacher',$2::text::uuid,NULL),($3,'student',NULL,$4::text::uuid)",
        &[&teacher_actor, &teacher, &student_actor, &student],
    )
    .await
    .unwrap();
    let mut staff = crate::access::load(&tx, teacher_actor)
        .await
        .unwrap()
        .unwrap();
    staff.enable_browser_scope();
    let mut pupil = crate::access::load(&tx, &student_actor)
        .await
        .unwrap()
        .unwrap();
    pupil.enable_browser_scope();
    let day: String = tx
        .query_one("SELECT homework_today()::text", &[])
        .await
        .unwrap()
        .get(0);
    let draft = super::assistant(
        &mut tx,
        "synthetic-admin",
        "preview_homework_program",
        json!({"candidate":{"operation":"create","rubric":daily(),"template":"daily"}}),
    )
    .await
    .unwrap();
    let draft = super::assistant(
        &mut tx,
        "synthetic-admin",
        "confirm_homework_program",
        json!({"proposal":draft["proposal"]}),
    )
    .await
    .unwrap();
    let candidate = json!({
      "operation":"publish","rubric":daily(),"program":draft["result"]["program"],"expectedRevision":1,
      "schedule":{"course":course,"audience":{"kind":"group","id":group},"cadence":{"kind":"daily"},"startsOn":day},
    });
    let mut edited = candidate.clone();
    edited["rubric"]["cap"] = json!(1);
    assert!(matches!(
        super::programs::propose(&tx, "synthetic-admin", stored(edited).unwrap(), false).await,
        Err(crate::writes::Error::Conflict)
    ));
    let preview =
        super::programs::propose(&tx, "synthetic-admin", stored(candidate).unwrap(), false)
            .await
            .unwrap();
    assert_eq!(preview["context"]["count"], 1);
    assert!(preview["context"].get("audienceSnapshot").is_none());
    let mine = super::request(
        &mut tx,
        &pupil,
        &student_actor,
        "/api/homework/mine",
        &format!("course={course}&through={day}"),
        &[],
    )
    .await
    .unwrap();
    assert_eq!(mine["assignments"], json!([]));
    let confirmation = json!({"proposal":preview["proposal"]});
    let activated = super::programs::confirm(
        &tx,
        "synthetic-admin",
        stored(confirmation.clone()).unwrap(),
        false,
    )
    .await
    .unwrap();
    assert_eq!(
        activated,
        super::programs::confirm(&tx, "synthetic-admin", stored(confirmation).unwrap(), false,)
            .await
            .unwrap()
    );
    let assignment = activated["assignment"].as_str().unwrap();
    let mine = super::request(
        &mut tx,
        &pupil,
        &student_actor,
        "/api/homework/mine",
        &format!("course={course}&through={day}"),
        &[],
    )
    .await
    .unwrap();
    assert_eq!(mine["assignments"][0]["calendar"]["scheduled"], 1);
    tx.batch_execute("SAVEPOINT inactive").await.unwrap();
    tx.execute(
        "UPDATE course_enrollments SET active=false WHERE student_id=$1::text::uuid",
        &[&student],
    )
    .await
    .unwrap();
    let mut attendance = json!({"attendance":[]});
    crate::ledger::attach_student_courses(&tx, &student, &mut attendance, Default::default())
        .await
        .unwrap();
    let listed = attendance["courses"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == course)
        .unwrap();
    assert_eq!(listed["enrolled"], false);
    let inactive = super::request(
        &mut tx,
        &pupil,
        &student_actor,
        "/api/homework/mine",
        "",
        &[],
    )
    .await
    .unwrap();
    assert_eq!(inactive["assignments"], json!([]));
    tx.batch_execute("ROLLBACK TO inactive").await.unwrap();
    let form = super::request(
        &mut tx,
        &pupil,
        &student_actor,
        "/api/homework/day",
        &format!("assignment={assignment}&date={day}"),
        &[],
    )
    .await
    .unwrap();
    assert_eq!(form["answers"], json!({}));
    let items: Vec<_> = answers()
        .into_iter()
        .map(|(key, answer)| json!({"key":key,"answer":answer}))
        .collect();
    let write = |value: &serde_json::Value| serde_json::to_vec(value).unwrap();
    let draft_path = "/api/homework/draft";
    let partial = json!({"assignment":assignment,"date":day,"version":1,
       "requestId":"10000000-0000-4000-8000-000000000011","answers":[{"key":"fajr","answer":"alone"}],"familyNote":"Private"});
    for _ in 0..2 {
        let working = super::request(
            &mut tx,
            &pupil,
            &student_actor,
            draft_path,
            "",
            &write(&partial),
        )
        .await
        .unwrap();
        assert_eq!(working["draft"]["answers"], json!({"fajr":"alone"}));
        assert_eq!(working["answers"], json!({}));
        assert_eq!(working["familyNote"], "");
        assert!(working["revision"].is_null());
    }
    let reminder = include_str!("../direct_messages/reminders.sql");
    let morning = reminder.replace(
        "(statement_timestamp() AT TIME ZONE 'Asia/Damascus')::time",
        "time '07:00'",
    );
    let evening = reminder.replace(
        "(statement_timestamp() AT TIME ZONE 'Asia/Damascus')::time",
        "time '21:00'",
    );
    assert!(tx.query(&morning, &[]).await.unwrap().is_empty());
    assert_eq!(tx.query(&evening, &[]).await.unwrap().len(), 1);
    assert!(tx.query(&evening, &[]).await.unwrap().is_empty());
    tx.execute("UPDATE direct_message_push_subscriptions SET homework_reminded_on=NULL WHERE endpoint='https://example.test/draft'",&[]).await.unwrap();
    let mut stale = partial.clone();
    stale["requestId"] = json!("10000000-0000-4000-8000-000000000012");
    assert!(matches!(
        super::request(
            &mut tx,
            &pupil,
            &student_actor,
            draft_path,
            "",
            &write(&stale)
        )
        .await,
        Err(crate::writes::Error::Conflict)
    ));
    let submission = json!({"draftRevision":partial["requestId"],"assignment":assignment,"date":day,"version":1,"expectedRevision":null,
        "requestId":"10000000-0000-4000-8000-000000000001","answers":items,"familyNote":"Synthetic <b>plain text</b>"});
    let submit = "/api/homework/submit";
    let toggle = "UPDATE courses SET points_enabled=$2 WHERE id=$1::text::uuid";
    let visibility = "UPDATE courses SET visible_to_parents=$2 WHERE id=$1::text::uuid";
    for setting in [toggle, visibility] {
        tx.execute(setting, &[&course, &false]).await.unwrap();
        assert!(tx.query(&evening, &[]).await.unwrap().is_empty());
        let mine = super::request(
            &mut tx,
            &pupil,
            &student_actor,
            "/api/homework/mine",
            "",
            &[],
        )
        .await
        .unwrap();
        assert_eq!(mine["assignments"], json!([]));
        for (path, body) in [(draft_path, &partial), (submit, &submission)] {
            assert!(matches!(
                super::request(&mut tx, &pupil, &student_actor, path, "", &write(body)).await,
                Err(crate::writes::Error::NotFound)
            ));
        }
        tx.execute(setting, &[&course, &true]).await.unwrap();
    }
    let saved = super::request(
        &mut tx,
        &pupil,
        &student_actor,
        submit,
        "",
        &write(&submission),
    )
    .await
    .unwrap();
    assert!(saved["draft"].is_null());
    assert!(tx.query(&evening, &[]).await.unwrap().is_empty());
    assert_eq!(saved["points"], 8);
    assert_eq!(saved["familyNote"], submission["familyNote"]);
    assert_eq!(
        saved,
        super::request(
            &mut tx,
            &pupil,
            &student_actor,
            submit,
            "",
            &write(&submission)
        )
        .await
        .unwrap()
    );
    assert_eq!(
        crate::api::points_records::read(
            &tx,
            &pupil,
            &format!("kind=homework&scope=self&course={course}")
        )
        .await
        .unwrap()["summary"]["homework"],
        8
    );
    for params in [
        format!("course={course}"),
        format!("course={course}&group={group}&metric=homework"),
    ] {
        assert!(matches!(
            super::standings::read(&tx, &pupil, &params).await,
            Err(crate::writes::Error::Forbidden)
        ));
    }
    let standings = |metric: &str| format!("course={course}&group={group}&metric={metric}");
    tx.execute(visibility, &[&course, &false]).await.unwrap();
    assert!(matches!(
        super::request(
            &mut tx,
            &pupil,
            &student_actor,
            "/api/homework/day",
            &format!("assignment={assignment}&date={day}"),
            &[]
        )
        .await,
        Err(crate::writes::Error::NotFound)
    ));
    assert!(matches!(
        crate::api::points_records::read(
            &tx,
            &pupil,
            &format!("kind=homework&scope=self&course={course}")
        )
        .await,
        Err(crate::writes::Error::Forbidden)
    ));
    assert_eq!(
        super::standings::read(&tx, &staff, &standings("homework"))
            .await
            .unwrap()["rows"][0]["score"],
        0
    );
    let notifications = "/api/homework/notifications";
    let inbox = super::request(&mut tx, &staff, teacher_actor, notifications, "", &[])
        .await
        .unwrap();
    assert_eq!(inbox["unread"], 1);
    tx.execute(visibility, &[&course, &true]).await.unwrap();
    assert!(inbox["rows"][0].get("familyNote").is_none());
    let first = &inbox["rows"][0];
    let read = json!({"occurrence":first["id"],"reportRevision":first["reportRevision"]});
    let ack = "/api/homework/notifications/read";
    tx.execute(toggle, &[&course, &false]).await.unwrap();
    let hidden = super::request(&mut tx, &staff, teacher_actor, notifications, "", &[])
        .await
        .unwrap();
    assert_eq!(hidden["rows"], json!([]));
    assert_eq!(hidden["unread"], 0);
    assert!(matches!(
        super::request(&mut tx, &staff, teacher_actor, ack, "", &write(&read)).await,
        Err(crate::writes::Error::Forbidden)
    ));
    tx.execute(toggle, &[&course, &true]).await.unwrap();
    super::request(&mut tx, &staff, teacher_actor, ack, "", &write(&read))
        .await
        .unwrap();
    let inbox = super::request(&mut tx, &staff, teacher_actor, notifications, "", &[])
        .await
        .unwrap();
    assert_eq!(
        (inbox["unread"].as_i64(), inbox["outstanding"].as_i64()),
        (Some(0), Some(1))
    );
    let command = |row: &serde_json::Value,
                   operation: &str,
                   items: serde_json::Value,
                   index: u8| {
        json!({
            "occurrence":row["id"],"revision":row["revision"],"reportRevision":row["reportRevision"],
            "requestId":format!("10000000-0000-4000-8000-{index:012}"),"operation":operation,"items":items,
        })
    };
    let actions = "/api/homework/decisions";
    let reviewed = super::request(
        &mut tx,
        &staff,
        teacher_actor,
        "/api/homework/reviews",
        "filter=reviewed",
        &[],
    )
    .await
    .unwrap();
    assert_eq!(reviewed["rows"].as_array().unwrap().len(), 0);
    let approval = command(first, "approve", json!([]), 2);
    let approved = super::request(
        &mut tx,
        &staff,
        teacher_actor,
        actions,
        "",
        &write(&json!([approval])),
    )
    .await
    .unwrap();
    assert_eq!(approved["results"][0]["outcome"]["status"], "ok");
    let reviewed = super::request(
        &mut tx,
        &staff,
        teacher_actor,
        "/api/homework/reviews",
        "filter=reviewed",
        &[],
    )
    .await
    .unwrap();
    assert_eq!(reviewed["rows"].as_array().unwrap().len(), 1);
    let correction = json!({"assignment":assignment,"date":day,"version":1,
        "expectedRevision":approved["results"][0]["outcome"]["revision"],
        "requestId":"10000000-0000-4000-8000-000000000003","answers":[{"key":"fajr","answer":"mosque"}]});
    let saved = super::request(
        &mut tx,
        &pupil,
        &student_actor,
        submit,
        "",
        &write(&correction),
    )
    .await
    .unwrap();
    assert_eq!(saved["points"], 9);
    super::request(&mut tx, &staff, teacher_actor, ack, "", &write(&read))
        .await
        .unwrap();
    let inbox = super::request(&mut tx, &staff, teacher_actor, notifications, "", &[])
        .await
        .unwrap();
    assert_eq!(inbox["unread"], 1);
    let stale = command(first, "approve", json!([]), 4);
    let remove = command(
        &inbox["rows"][0],
        "removeSelectedAndApproveRest",
        json!(["dhuhr"]),
        5,
    );
    let decisions = super::request(
        &mut tx,
        &staff,
        teacher_actor,
        actions,
        "",
        &write(&json!([stale, remove])),
    )
    .await
    .unwrap();
    assert_eq!(decisions["results"][0]["outcome"]["status"], "conflict");
    assert_eq!(decisions["results"][1]["outcome"]["status"], "ok");
    let standings = super::standings::read(&tx, &staff, &standings("homework"))
        .await
        .unwrap();
    assert_eq!(
        standings["rows"],
        json!([{"name":"Synthetic Pupil","isSelf":false,"score":8,"rank":1}])
    );
    let row = crate::api::points_records::course_tally(&tx, &course)
        .await
        .unwrap();
    assert_eq!(row["students"][0]["homeworkPoints"], 8);
    let personal = super::request(
        &mut tx,
        &pupil,
        &student_actor,
        submit,
        "",
        &write(&correction),
    )
    .await
    .unwrap();
    assert_eq!(personal["points"], 8);
    assert!(personal["answers"].get("dhuhr").is_none());
    assert!(personal.get("pending").is_none());
    let active_program = tx
        .query_one(
            "SELECT program_id::text FROM homework_assignments WHERE id=$1::text::uuid",
            &[&assignment],
        )
        .await
        .unwrap()
        .get::<_, String>(0);
    let change = json!({"operation":"updateGuidance","program":active_program,"expectedRevision":2,
        "changes":{"reading":{"en":"<b>Independent reading</b>","ar":"قراءة مستقلة"}}});
    assert!(matches!(
        super::request(
            &mut tx,
            &staff,
            teacher_actor,
            "/api/homework/programs/preview",
            "",
            &write(&change)
        )
        .await,
        Err(crate::writes::Error::Forbidden)
    ));
    let proposal = super::programs::propose(
        &tx,
        "synthetic-admin",
        serde_json::from_value(change).unwrap(),
        false,
    )
    .await
    .unwrap();
    super::programs::confirm(
        &tx,
        "synthetic-admin",
        serde_json::from_value(json!({"proposal":proposal["proposal"]})).unwrap(),
        false,
    )
    .await
    .unwrap();
    let catalog = super::programs::list(&tx).await.unwrap();
    let draft = &catalog["programs"][0]["draft"];
    assert!(draft.to_string().contains("<b>Independent reading</b>"));
    let schedule = super::assistant(&mut tx,"synthetic-admin","preview_homework_program",json!({"candidate":{
      "operation":"schedule","assignment":assignment,"expectedRevision":1,"rubric":draft,"effectiveOn":day,
    }})).await.unwrap();
    let result = super::assistant(
        &mut tx,
        "synthetic-admin",
        "confirm_homework_program",
        json!({"proposal":schedule["proposal"]}),
    )
    .await
    .unwrap();
    assert_eq!(result["saved"], true);
    let mut edit = json!({"operation":"schedule","assignment":assignment,"expectedRevision":2,"rubric":draft,"effectiveOn":day});
    edit["rubric"]["label"]["en"] = json!("Evening check-in");
    edit["rubric"]["sections"][0]["items"][0]["guidance"] =
        json!({"en":"Before bed","ar":"Before bed"});
    let mut invalid = edit.clone();
    invalid["rubric"]["cap"] = json!(11);
    assert!(matches!(
        super::programs::propose(
            &tx,
            "synthetic-admin",
            serde_json::from_value(invalid).unwrap(),
            false
        )
        .await,
        Err(crate::writes::Error::Forbidden)
    ));
    let wording = super::programs::propose(
        &tx,
        "synthetic-admin",
        serde_json::from_value(edit.clone()).unwrap(),
        false,
    )
    .await
    .unwrap();
    let updated = super::programs::confirm(
        &tx,
        "synthetic-admin",
        serde_json::from_value(json!({"proposal":wording["proposal"]})).unwrap(),
        false,
    )
    .await
    .unwrap();
    assert_eq!(updated["assignment"], assignment);
    let catalog = super::programs::list(&tx).await.unwrap();
    assert_eq!(catalog["programs"][0]["draft"], edit["rubric"]);
    assert_eq!(
        catalog["assignments"][0]["versions"][2]["rubric"],
        edit["rubric"]
    );
    assert!(matches!(
        super::programs::propose(
            &tx,
            "synthetic-admin",
            serde_json::from_value(edit).unwrap(),
            false
        )
        .await,
        Err(crate::writes::Error::Conflict)
    ));
    let pinned = super::request(
        &mut tx,
        &pupil,
        &student_actor,
        "/api/homework/day",
        &format!("assignment={assignment}&date={day}"),
        &[],
    )
    .await
    .unwrap();
    assert_eq!(pinned["version"], 1);
    assert_eq!(pinned["points"], 8);
    assert!(
        !pinned["form"]
            .to_string()
            .contains("Independent reading</b>")
    );
    assert!(matches!(
        super::request(&mut tx, &pupil, &student_actor, notifications, "", &[]).await,
        Err(crate::writes::Error::Forbidden)
    ));
    let pause_preview = super::assistant(
        &mut tx,
        "synthetic-admin",
        "preview_homework_program",
        json!({"candidate":{"operation":"pause","assignment":assignment,"expectedRevision":3}}),
    )
    .await
    .unwrap();
    assert_eq!(
        pause_preview["context"]["courseName"],
        "Synthetic Homework Course"
    );
    assert_eq!(
        pause_preview["context"]["programLabel"]["en"],
        "Evening check-in"
    );
    let active_retire_preview = super::assistant(
        &mut tx,
        "synthetic-admin",
        "preview_homework_program",
        json!({"candidate":{"operation":"retire","program":active_program,"expectedRevision":4}}),
    )
    .await
    .unwrap();
    assert_eq!(
        active_retire_preview["context"]["courses"],
        json!(["Synthetic Homework Course"])
    );
    let spare_draft = super::assistant(
        &mut tx,
        "synthetic-admin",
        "preview_homework_program",
        json!({"candidate":{"operation":"create","rubric":daily(),"template":"daily"}}),
    )
    .await
    .unwrap();
    let spare_saved = super::assistant(
        &mut tx,
        "synthetic-admin",
        "confirm_homework_program",
        json!({"proposal":spare_draft["proposal"]}),
    )
    .await
    .unwrap();
    let spare_retire_preview = super::assistant(
        &mut tx,
        "synthetic-admin",
        "preview_homework_program",
        json!({"candidate":{"operation":"retire","program":spare_saved["result"]["program"],"expectedRevision":1}}),
    )
    .await
    .unwrap();
    assert_eq!(spare_retire_preview["context"]["courses"], json!([]));
    tx.rollback().await.unwrap();
}

#[tokio::test]
#[ignore = "requires migrated disposable PostgreSQL"]
async fn assistant_lists_and_clears_student_homework_preserving_audit_and_reopenability() {
    let (mut client, connection) =
        tokio_postgres::connect(&crate::test_support::database_url(), NoTls)
            .await
            .unwrap();
    tokio::spawn(connection);
    let mut tx = client.transaction().await.unwrap();
    let teacher: String = tx
        .query_one(
            "INSERT INTO teachers (id,auth_user_id,name,access_mode)
             VALUES (gen_random_uuid(),'hw-cleanup-staff','Cleanup Staff','read_write') RETURNING id::text",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let student: String = tx
        .query_one(
            "INSERT INTO students (id,name) VALUES (gen_random_uuid(),'Cleanup Pupil') RETURNING id::text",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let course: String = tx
        .query_one(
            "INSERT INTO courses(id,name,open) VALUES(gen_random_uuid(),'Cleanup Course',true) RETURNING id::text",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let group: String = tx
        .query_one(
            "INSERT INTO groups(id,name,teacher_id,course_id)
             VALUES (gen_random_uuid(),'Cleanup Group',$1::text::uuid,$2::text::uuid) RETURNING id::text",
            &[&teacher, &course],
        )
        .await
        .unwrap()
        .get(0);
    let enrollment: String = tx
        .query_one(
            "INSERT INTO course_enrollments(id,course_id,student_id,group_id,teacher_id)
             VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid,$3::text::uuid,$4::text::uuid) RETURNING id::text",
            &[&course, &student, &group, &teacher],
        )
        .await
        .unwrap()
        .get(0);
    let student_actor = "hw-cleanup-pupil";
    tx.execute(
        "INSERT INTO app_accounts(auth_user_id,role,teacher_id,student_id)
         VALUES('hw-cleanup-staff','teacher',$1::text::uuid,NULL),($2,'student',NULL,$3::text::uuid)",
        &[&teacher, &student_actor, &student],
    )
    .await
    .unwrap();
    let mut staff = crate::access::load(&tx, "hw-cleanup-staff")
        .await
        .unwrap()
        .unwrap();
    staff.enable_browser_scope();
    let mut pupil = crate::access::load(&tx, student_actor)
        .await
        .unwrap()
        .unwrap();
    pupil.enable_browser_scope();
    let dates = tx
        .query_one(
            "SELECT (homework_today()-2)::text, (homework_today()-1)::text, homework_today()::text",
            &[],
        )
        .await
        .unwrap();
    let day_one: String = dates.get(0);
    let day_two: String = dates.get(1);
    let today: String = dates.get(2);
    let preview = super::programs::propose(
        &tx,
        "synthetic-admin",
        stored(json!({
            "operation":"publish","rubric":daily(),"template":"daily",
            "schedule":{"course":course,"audience":{"kind":"group","id":group},"cadence":{"kind":"daily"},"startsOn":today},
        }))
        .unwrap(),
        true,
    )
    .await
    .unwrap();
    let activated = super::programs::confirm(
        &tx,
        "synthetic-admin",
        stored(json!({"proposal":preview["proposal"]})).unwrap(),
        true,
    )
    .await
    .unwrap();
    let assignment = activated["assignment"].as_str().unwrap().to_owned();
    tx.execute(
        "UPDATE homework_assignments SET starts_on=$1::text::date WHERE id=$2::text::uuid",
        &[&day_one, &assignment],
    )
    .await
    .unwrap();
    tx.execute(
        "UPDATE homework_assignment_versions SET effective_on=$1::text::date WHERE assignment_id=$2::text::uuid",
        &[&day_one, &assignment],
    )
    .await
    .unwrap();
    tx.execute(
        "UPDATE homework_membership SET joined_at=now()-interval '5 days', enrolled_at=now()-interval '5 days' WHERE enrollment_id=$1::text::uuid",
        &[&enrollment],
    )
    .await
    .unwrap();
    let items: Vec<_> = answers()
        .into_iter()
        .map(|(key, answer)| json!({"key":key,"answer":answer}))
        .collect();
    let write = |value: &serde_json::Value| serde_json::to_vec(value).unwrap();
    for (day, request_id) in [
        (&day_one, "20000000-0000-4000-8000-000000000001"),
        (&day_two, "20000000-0000-4000-8000-000000000002"),
    ] {
        super::request(
            &mut tx,
            &pupil,
            student_actor,
            "/api/homework/submit",
            "",
            &write(&json!({
                "assignment":assignment,"date":day,"version":1,"expectedRevision":null,
                "requestId":request_id,"answers":items,"familyNote":"Private handover note"
            })),
        )
        .await
        .unwrap();
    }
    super::request(
        &mut tx,
        &pupil,
        student_actor,
        "/api/homework/draft",
        "",
        &write(&json!({
            "assignment":assignment,"date":today,"version":1,
            "requestId":"20000000-0000-4000-8000-000000000003",
            "answers":[{"key":"fajr","answer":"alone"}],"familyNote":"Private draft note"
        })),
    )
    .await
    .unwrap();

    // Approve one of the reports so both personal and official points are exercised.
    let inbox = super::request(
        &mut tx,
        &staff,
        "hw-cleanup-staff",
        "/api/homework/reviews",
        &format!("course={course}&filter=outstanding"),
        &[],
    )
    .await
    .unwrap();
    let approved_row = &inbox["rows"][0];
    super::request(
        &mut tx,
        &staff,
        "hw-cleanup-staff",
        "/api/homework/decisions",
        "",
        &write(&json!([{
            "occurrence":approved_row["id"],
            "revision":approved_row["revision"],
            "reportRevision":approved_row["reportRevision"],
            "requestId":"20000000-0000-4000-8000-000000000004",
            "operation":"approve",
            "items":[]
        }])),
    )
    .await
    .unwrap();

    let listed = super::assistant(
        &mut tx,
        "synthetic-admin",
        "list_student_homework",
        json!({"studentId":student,"courseId":course}),
    )
    .await
    .unwrap();
    assert_eq!(listed["studentName"], "Cleanup Pupil");
    assert_eq!(listed["totals"]["reports"], 2);
    assert_eq!(listed["totals"]["drafts"], 1);
    assert_eq!(listed["totals"]["personalPoints"], 16);
    assert_eq!(listed["totals"]["officialPoints"], 8);
    assert!(!listed.to_string().contains("Private handover note"));
    assert!(!listed.to_string().contains("Private draft note"));
    assert!(!listed.to_string().contains("\"answers\""));

    let reports = listed["reports"].as_array().unwrap();
    let drafts = listed["drafts"].as_array().unwrap();

    // A stale revision on one target must roll back the entire cleanup atomically.
    let conflict = super::assistant(
        &mut tx,
        "synthetic-admin",
        "clear_student_homework",
        json!({
            "studentId": student,
            "courseId": course,
            "reports": [
                {
                    "occurrenceId": reports[0]["occurrenceId"],
                    "expectedRevision": reports[0]["revision"],
                    "requestId": "20000000-0000-4000-8000-000000000010"
                },
                {
                    "occurrenceId": reports[1]["occurrenceId"],
                    "expectedRevision": "20000000-0000-4000-8000-000000000999",
                    "requestId": "20000000-0000-4000-8000-000000000011"
                }
            ],
            "drafts": [{
                "enrollmentId": drafts[0]["enrollmentId"],
                "assignmentId": drafts[0]["assignmentId"],
                "date": drafts[0]["date"],
                "expectedRevision": drafts[0]["draftRevision"]
            }],
            "reason": "Account handover - remove test records"
        }),
    )
    .await
    .unwrap();
    assert_eq!(conflict, json!({"cleared": false}));
    let unchanged = super::assistant(
        &mut tx,
        "synthetic-admin",
        "list_student_homework",
        json!({"studentId":student,"courseId":course}),
    )
    .await
    .unwrap();
    assert_eq!(unchanged["totals"]["reports"], 2);
    assert_eq!(unchanged["totals"]["drafts"], 1);

    // Valid revisions clear all selected reports and drafts atomically while preserving audit history.
    let cleared = super::assistant(
        &mut tx,
        "synthetic-admin",
        "clear_student_homework",
        json!({
            "studentId": student,
            "courseId": course,
            "reports": [
                {
                    "occurrenceId": reports[0]["occurrenceId"],
                    "expectedRevision": reports[0]["revision"],
                    "requestId": "20000000-0000-4000-8000-000000000012"
                },
                {
                    "occurrenceId": reports[1]["occurrenceId"],
                    "expectedRevision": reports[1]["revision"],
                    "requestId": "20000000-0000-4000-8000-000000000013"
                }
            ],
            "drafts": [{
                "enrollmentId": drafts[0]["enrollmentId"],
                "assignmentId": drafts[0]["assignmentId"],
                "date": drafts[0]["date"],
                "expectedRevision": drafts[0]["draftRevision"]
            }],
            "reason": "Account handover - remove test records"
        }),
    )
    .await
    .unwrap();
    assert_eq!(
        cleared,
        json!({
            "cleared": true,
            "reports": 2,
            "drafts": 1,
            "personalPointsReset": 16,
            "officialPointsReset": 8
        })
    );

    let after = super::assistant(
        &mut tx,
        "synthetic-admin",
        "list_student_homework",
        json!({"studentId":student,"courseId":course}),
    )
    .await
    .unwrap();
    assert_eq!(after["reports"], json!([]));
    assert_eq!(after["drafts"], json!([]));
    assert_eq!(after["totals"]["personalPoints"], 0);
    assert_eq!(after["totals"]["officialPoints"], 0);
    assert_eq!(
        crate::api::points_records::read(
            &tx,
            &pupil,
            &format!("kind=homework&scope=self&course={course}")
        )
        .await
        .unwrap()["summary"]["homework"],
        0
    );
    assert_eq!(
        super::standings::read(
            &tx,
            &staff,
            &format!("course={course}&group={group}&metric=homework")
        )
        .await
        .unwrap()["rows"][0]["score"],
        0
    );
    let reviews_after = super::request(
        &mut tx,
        &staff,
        "hw-cleanup-staff",
        "/api/homework/reviews",
        &format!("course={course}&filter=all"),
        &[],
    )
    .await
    .unwrap();
    assert_eq!(reviews_after["rows"], json!([]));
    let audit_count: i64 = tx
        .query_one(
            "SELECT count(*) FROM homework_report_events r
             JOIN homework_occurrences o ON o.id=r.occurrence_id
             WHERE o.enrollment_id=$1::text::uuid
               AND r.actor='synthetic-admin'
               AND r.kind='undo'
               AND r.payload->>'operation'='adminClearReport'",
            &[&enrollment],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(audit_count, 2);

    // After clearing, the parent/student can save a fresh draft and submit on a previously cleared day.
    let reopened = super::request(
        &mut tx,
        &pupil,
        student_actor,
        "/api/homework/day",
        &format!("assignment={assignment}&date={day_one}"),
        &[],
    )
    .await
    .unwrap();
    assert_eq!(reopened["answers"], json!({}));
    assert_eq!(reopened["editable"], true);
    let fresh_draft = super::request(
        &mut tx,
        &pupil,
        student_actor,
        "/api/homework/draft",
        "",
        &write(&json!({
            "assignment":assignment,"date":day_one,"version":reopened["version"],
            "expectedRevision":reopened["revision"],
            "requestId":"20000000-0000-4000-8000-000000000020",
            "answers":[{"key":"fajr","answer":"mosque"}]
        })),
    )
    .await
    .unwrap();
    assert_eq!(fresh_draft["draft"]["answers"], json!({"fajr":"mosque"}));
    let resubmitted = super::request(
        &mut tx,
        &pupil,
        student_actor,
        "/api/homework/submit",
        "",
        &write(&json!({
            "assignment":assignment,"date":day_one,"version":reopened["version"],
            "expectedRevision":reopened["revision"],
            "draftRevision":fresh_draft["draft"]["revision"],
            "requestId":"20000000-0000-4000-8000-000000000021",
            "answers":items
        })),
    )
    .await
    .unwrap();
    assert_eq!(resubmitted["points"], 8);
    assert!(resubmitted["draft"].is_null());
    let reviews_resubmitted = super::request(
        &mut tx,
        &staff,
        "hw-cleanup-staff",
        "/api/homework/reviews",
        &format!("course={course}&filter=outstanding"),
        &[],
    )
    .await
    .unwrap();
    assert_eq!(reviews_resubmitted["rows"].as_array().unwrap().len(), 1);
    assert_eq!(reviews_resubmitted["rows"][0]["corrected"], false);
    tx.rollback().await.unwrap();
}
