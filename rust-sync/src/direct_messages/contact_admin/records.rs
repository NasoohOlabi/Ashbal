//! Staff-only suggestions. Parsing can propose one page, never authorize a write.
use super::drafts::{self, Kind};
use super::{Context, Problem, Transaction, Value, json};
use crate::{access, ledger, memorization, writes::Error};
use regex::Regex;
use std::sync::LazyLock;

#[derive(Debug, PartialEq)]
enum Intent {
    PreviousWeek,
    SevenDays,
    Report(i32, String),
    Clarify,
    Manual,
}

fn intent(body: &str, day: &str, child: &str) -> Intent {
    static REPORT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"^(?:(?:my (?:son|daughter|child)|i|he|she) (?:have |has )?memori[sz]ed page ",
            r"|(?:حفظ(?:ت)?(?: ابني| ابنتي| بنتي)?|(?:ابني|ابنتي|بنتي) حفظت?) (?:ال)?صفحة )",
            r"([0-9]{1,3}) (?:at home )?(?:on |يوم |بتاريخ )?(today|اليوم|[0-9]{4}-[0-9]{2}-[0-9]{2})(?: بالبيت| في البيت| at home)?[.!]?$"
        ))
        .expect("page report")
    });
    let text: String = ashbal_common::normalize_name(body)
        .chars()
        .map(|c| match c {
            '٠'..='٩' => (b'0' + (c as u32 - '٠' as u32) as u8) as char,
            '۰'..='۹' => (b'0' + (c as u32 - '۰' as u32) as u8) as char,
            _ => c,
        })
        .collect();
    // Recognize a named report only for the already selected child. Never
    // use a name from the message to choose a roster record.
    let text = text.strip_prefix("الله يجزيكم الخير، ").unwrap_or(&text);
    let text = text
        .strip_suffix(" ممكن تسجلوها؟")
        .or_else(|| text.strip_suffix(" could you record it?"))
        .unwrap_or(text);
    let name = ashbal_common::normalize_name(child);
    let named = name
        .split_whitespace()
        .next()
        .and_then(|first| text.strip_prefix(first))
        .and_then(|rest| rest.strip_prefix(' '));
    let normalized;
    let text = match named {
        Some(rest) if rest.starts_with("حفظ") => rest,
        Some(rest) if rest.starts_with("memori") => {
            normalized = format!("i {rest}");
            &normalized
        }
        _ => text,
    };
    let has = |phrases: &[&str]| phrases.iter().any(|phrase| text.contains(phrase));
    if !has(&["memoriz", "memoris", "حفظ"]) {
        return Intent::Manual;
    }
    if let Some(report) = REPORT.captures(text) {
        let date = match &report[2] {
            "today" | "اليوم" => day,
            other => other,
        };
        if let Ok(page @ 1..=604) = report[1].parse::<i32>()
            && ledger::date(date)
            && !date.starts_with("0000")
            && date <= day
        {
            return Intent::Report(page, date.to_owned());
        }
        return Intent::Clarify;
    }
    let previous = has(&[
        "last week",
        "previous week",
        "الاسبوع الماضي",
        "الاسبوع الفائت",
    ]);
    let seven = has(&[
        "last seven days",
        "last 7 days",
        "past seven days",
        "past 7 days",
        "اخر سبعة ايام",
        "اخر 7 ايام",
        "الايام السبعة الماضية",
    ]);
    match (previous, seven) {
        (true, false) => Intent::PreviousWeek,
        (false, true) => Intent::SevenDays,
        (false, false) if has(&["page", "صفحة", "صفحه"]) => Intent::Clarify,
        _ => Intent::Manual,
    }
}

struct Course {
    enrollment: String,
    student_name: String,
    today: String,
    can_record: bool,
    stamp: Value,
}

// The caller checks the narrower contact assignment, and locks it, the student
// and enrollment before regenerating a preview in the decision transaction.
async fn course(
    tx: &Transaction<'_>,
    context: &Context<'_>,
    grant: &access::Grant,
) -> Result<Option<Course>, Problem> {
    let Some(id) = context.course else {
        return Ok(None);
    };
    let row = tx.query_opt(
        "SELECT e.id::text, (statement_timestamp() AT TIME ZONE 'Asia/Damascus')::date::text,
                e.xmin::text, c.xmin::text,
                (SELECT max(sequence)::text FROM events WHERE student_id=s.id AND
                  payload->>'kind' IN ('memorization','memorization_correction','memorization_receipt')),
                t.access_mode='read_write',s.name
         FROM course_enrollments e JOIN courses c ON c.id=e.course_id
         JOIN students s ON s.id=e.student_id
         JOIN teachers t ON t.id=$3::text::uuid AND t.access_mode <> 'write_only'
         WHERE s.id=$1::text::uuid AND c.id=$2::text::uuid AND s.active AND s.deleted_at IS NULL
           AND e.active AND c.open AND c.visible_to_parents AND c.points_enabled",
        &[&context.student, &id, &grant.id()],
    ).await?;
    Ok(row.map(|row| Course {
        enrollment: row.get(0),
        student_name: row.get(6),
        today: row.get(1),
        can_record: grant.can_write() && row.get(5),
        stamp: json!([
            row.get::<_, &str>(0),
            row.get::<_, &str>(2),
            row.get::<_, &str>(3),
            row.get::<_, Option<&str>>(4)
        ]),
    }))
}

// Match My points: apply removals and credit changes across *all* enrollments
// first. A split page contributes only portions credited to this course.
async fn weekly(
    tx: &Transaction<'_>,
    context: &Context<'_>,
    enrollment: &str,
    previous_week: bool,
    ar: bool,
) -> Result<(String, Vec<String>, bool), Problem> {
    // Relative to the family's message in Damascus, even if staff reply days later.
    // The previous completed Saturday–Friday ends the day before this Saturday.
    let rows = tx.query(&format!(
        "WITH effective(id,page,day,enrollment,removed,parts,partial,operation) AS ({}),
              anchor AS (SELECT $3::text::date AS d),
              bounds AS (SELECT CASE WHEN $4 THEN d - (extract(dow FROM d)::int+1)%7 - 1 ELSE d END AS last_day FROM anchor),
              records AS (
                SELECT day, page, NULL::jsonb AS verses FROM effective
                WHERE NOT removed AND NOT partial AND enrollment=$2 AND page BETWEEN 1 AND 604
                UNION ALL
                SELECT part->>'memorizedOn',page,part
                  FROM effective CROSS JOIN LATERAL jsonb_array_elements(parts) part
                  WHERE NOT removed AND (partial OR enrollment IS NULL) AND part->>'enrollmentId'=$2
                UNION ALL
                SELECT payload->>'memorizedOn', NULL, payload->'verses' FROM events
                WHERE student_id=$1::text::uuid AND enrollment_id=$2::text::uuid
                  AND payload->>'kind'='memorization_receipt' AND payload ? 'verses'
              )
         SELECT (last_day-6)::text,last_day::text,day,page,verses
         FROM bounds LEFT JOIN records ON day BETWEEN (last_day-6)::text AND last_day::text
         ORDER BY day,page,verses LIMIT 101", memorization::EFFECTIVE),
         &[&context.student,&enrollment,&context.message_day,&previous_week]
    ).await?;
    let start: &str = rows[0].get(0);
    let end: &str = rows[0].get(1);
    let mut evidence = vec![format!("{start} – {end}")];
    for row in &rows {
        let Some(day) = row.get::<_, Option<&str>>(2) else {
            continue;
        };
        let item = if let Some(page) = row.get::<_, Option<i32>>(3) {
            let part = row.get::<_, Option<Value>>(4);
            match (ar, part) {
                (true, Some(part)) => format!("السورة {} من الصفحة {page}", part["surah"]),
                (false, Some(part)) => format!("surah {} on page {page}", part["surah"]),
                (true, None) => format!("الصفحة {page}"),
                (false, None) => format!("page {page}"),
            }
        } else {
            let verses: Value = row.get(4);
            let (surah, from, to) = (&verses["surah"], &verses["from"], &verses["to"]);
            if ar {
                format!("السورة {surah}، الآيات {from}–{to}")
            } else {
                format!("surah {surah}, verses {from}–{to}")
            }
        };
        evidence.push(format!("{day} · {item}"));
    }
    if rows.len() > 100 {
        evidence.truncate(101);
        evidence.push(
            if ar {
                "راجع بقية السجلات في النقاط."
            } else {
                "Check Points for the remaining entries."
            }
            .into(),
        );
        return Ok((String::new(), evidence, false));
    }
    let kind = if evidence.len() == 1 {
        Kind::Empty
    } else {
        Kind::Progress
    };
    drafts::prepare(kind, ar);
    let (draft, ai) = kind.render(
        ar,
        &[
            ("{start}", start),
            ("{end}", end),
            ("{records}", &evidence[1..].join("\n")),
        ],
    );
    // Keep evidence for manual review when it cannot fit in one message.
    Ok((
        if draft.chars().count() > 2000 {
            String::new()
        } else {
            draft
        },
        evidence,
        ai,
    ))
}

async fn proposal(
    tx: &Transaction<'_>,
    student: &str,
    course: &Course,
    page: i32,
    date: &str,
    ar: bool,
) -> Result<(Value, Vec<String>, bool), Problem> {
    if !(1..=604).contains(&page)
        || !ledger::date(date)
        || date.starts_with("0000")
        || date > course.today.as_str()
    {
        return Err(Problem::Invalid);
    }
    let mut evidence = Vec::new();
    if let Some(row) = tx
        .query_opt(
            &format!(
                "SELECT * FROM ({}) latest WHERE page=$2",
                memorization::EFFECTIVE
            ),
            &[&student, &page],
        )
        .await?
        && !row.get::<_, bool>(4)
    {
        let partial = row.get::<_, bool>(6);
        let same_course = if partial {
            row.get::<_, Option<Value>>(5)
                .as_ref()
                .and_then(Value::as_array)
                .is_some_and(|parts| {
                    !parts.is_empty()
                        && parts.iter().all(|p| p["enrollmentId"] == course.enrollment)
                })
        } else {
            row.get::<_, Option<&str>>(3) == Some(course.enrollment.as_str())
        };
        // Do not surface other courses or move existing credit through this flow.
        if !same_course {
            evidence.push(
                if ar {
                    "يوجد تداخل يمنع تسجيل الصفحة هنا."
                } else {
                    "Existing credit prevents recording this page here."
                }
                .into(),
            );
            return Ok((Value::Null, evidence, false));
        }
        let day: &str = row.get(2);
        if !partial {
            evidence.push(if ar {
                format!("الصفحة {page} مسجّلة بتاريخ {day}.")
            } else {
                format!("Page {page} already recorded on {day}.")
            });
            return Ok((Value::Null, evidence, true));
        }
        evidence.push(if ar {
            format!("الصفحة {page} مسجّلة جزئيًا بتاريخ {day}. ستُضاف الأجزاء الناقصة فقط.")
        } else {
            format!("Page {page} partly recorded on {day}. Only missing portions will be added.")
        });
    } else {
        evidence.push(
            if ar {
                "الصفحة غير مسجّلة"
            } else {
                "No existing credit"
            }
            .into(),
        );
    }
    Ok((
        json!({"page":page,"date":date,"points":memorization::DEFAULT_POINTS_PER_PAGE}),
        evidence,
        false,
    ))
}

pub(super) async fn preview(
    tx: &Transaction<'_>,
    context: &Context<'_>,
    messages: &[String],
    edit: Option<(i32, &str)>,
) -> Result<Value, Problem> {
    let grant = access::load_with_lock(tx, context.reviewer, false)
        .await?
        .ok_or(Problem::Forbidden)?;
    if grant.is_student() || grant.requires_setup() {
        return Err(Problem::Forbidden);
    }
    let Some(course) = course(tx, context, &grant)
        .await?
        .filter(|_| grant.can_read())
    else {
        return Ok(
            json!({"draft":"","replyOnlyDraft":"","aiDraft":false,"evidence":[],"action":null,"canRecord":false,"stamp":null}),
        );
    };
    let body = messages.last().ok_or(Problem::Invalid)?;
    let ar = body.chars().any(|c| matches!(c, '\u{0621}'..='\u{064a}'));
    let request = match edit {
        Some((page, day)) => Intent::Report(page, day.to_owned()),
        None => intent(body, context.message_day, &course.student_name),
    };
    let (mut draft, mut evidence, mut action) = (String::new(), Vec::new(), Value::Null);
    let weekly_question = matches!(request, Intent::PreviousWeek | Intent::SevenDays);
    let mut ai = false;
    let mut reply_only = "";
    match request {
        Intent::PreviousWeek | Intent::SevenDays if !context.guardian => {
            (draft, evidence, ai) = weekly(
                tx,
                context,
                &course.enrollment,
                request == Intent::PreviousWeek,
                ar,
            )
            .await?;
        }
        Intent::Report(page, day) => {
            let already_recorded;
            (action, evidence, already_recorded) =
                proposal(tx, context.student, &course, page, &day, ar).await?;
            if !action.is_null() {
                reply_only = if ar {
                    "بارك الله فيه! نرجو تسميع الصفحة للمعلّم في الحلقة القادمة."
                } else {
                    "Thank you for letting us know. Please have the page recited to the teacher at the next session."
                };
                if course.can_record {
                    drafts::prepare(Kind::Recorded, ar);
                    (draft, ai) = Kind::Recorded
                        .render(ar, &[("{date}", &day), ("{page}", &page.to_string())]);
                } else {
                    draft = reply_only.into();
                }
            } else if !context.guardian && already_recorded {
                draft = evidence[0].clone();
            }
        }
        Intent::Clarify => {
            drafts::prepare(Kind::Clarify, ar);
            (draft, ai) = Kind::Clarify.render(ar, &[]);
        }
        _ => {}
    }
    Ok(
        json!({"draft":draft,"aiDraft":ai,"replyOnlyDraft":reply_only,"evidence":evidence,"action":action,
        "canRecord":course.can_record && !weekly_question,"stamp":course.stamp}),
    )
}

pub(super) async fn record(
    tx: &Transaction<'_>,
    context: &Context<'_>,
    page: i32,
    date: &str,
    operation_id: &str,
) -> Result<(), Problem> {
    let mut grant = access::load_with_lock(tx, context.reviewer, false)
        .await?
        .ok_or(Problem::Forbidden)?;
    if grant.is_student() || grant.requires_setup() || !grant.can_read() || !grant.can_write() {
        return Err(Problem::Forbidden);
    }
    grant.enable_browser_scope();
    let course = course(tx, context, &grant)
        .await?
        .filter(|course| course.can_record)
        .ok_or(Problem::Forbidden)?;
    // A replay of this decision has its own receipt. A prior operation in the
    // memorization API (even one since undone) cannot stand in for a new write.
    if proposal(tx, context.student, &course, page, date, false)
        .await?
        .0
        .is_null()
        || tx
            .query_opt(
                "SELECT 1 FROM events WHERE id=$1::text::uuid",
                &[&operation_id],
            )
            .await?
            .is_some()
    {
        return Err(Problem::Conflict);
    }
    let input = json!({"id":operation_id,"studentId":context.student,
        "fromPage":page,"toPage":page,"memorizedOn":date,"enrollmentId":course.enrollment});
    memorization::write(tx, memorization::RECORD, context.reviewer, &grant, &input)
        .await
        .map_err(|error| match error {
            Error::Forbidden => Problem::Forbidden,
            Error::Conflict | Error::NotFound => Problem::Conflict,
            Error::Other(_) => Problem::Unavailable,
            _ => Problem::Invalid,
        })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_single_explicit_page_and_date_make_a_proposal() {
        let day = "2026-03-16";
        assert_eq!(
            intent(
                "الله يجزيكم الخير، آدم حفظ الصفحة ٤٢ اليوم بالبيت. ممكن تسجّلوها؟",
                day,
                "آدم نور"
            ),
            Intent::Report(42, day.into())
        );
        assert_eq!(
            intent(
                "Adam memorized page 42 at home today. Could you record it?",
                day,
                "Ali"
            ),
            Intent::Clarify
        );
        for claim in [
            "Adam memorized page 42 at home today. Could you record it?",
            "My son memorized page 42 on 2026-03-16.",
            "I memorised page 42 today",
            "حَفِظَ ابني الصفحة ٤٢ اليوم",
            "ابنتي حفظت الصفحة ۴۲ بتاريخ ۲۰۲۶-۰۳-۱۶",
        ] {
            assert_eq!(intent(claim, day, "Adam"), Intent::Report(42, day.into()));
        }
        for claim in [
            "My son memorized this page",
            "حفظ ابني الصفحة ٤٢",
            "My son memorized page 605 today",
            "My son memorized page 42 on 2026-02-29",
            "My son memorized page 42 on 2026-03-17",
            "My son memorized page 42 and page 43 today",
            "Did my son memorize page 42 today?",
            "He didn't memorize page 42 today",
        ] {
            assert_eq!(intent(claim, day, "Adam"), Intent::Clarify);
        }
    }

    #[test]
    fn weekly_questions_have_distinct_periods() {
        let day = "2026-03-16";
        assert_eq!(
            intent(
                "What was my son's memorization record last week?",
                day,
                "Adam"
            ),
            Intent::PreviousWeek
        );
        assert_eq!(
            intent("ماذا حفظ ابني الأسبوع الماضي؟", day, "Adam"),
            Intent::PreviousWeek
        );
        assert_eq!(
            intent("What did he memorize in the last seven days?", day, "Adam"),
            Intent::SevenDays
        );
        assert_eq!(
            intent("ما حفظه في آخر ٧ أيام؟", day, "Adam"),
            Intent::SevenDays
        );
        assert_eq!(intent("Attendance last week?", day, "Adam"), Intent::Manual);
        assert_eq!(
            intent("Memorization last week or last 7 days?", day, "Adam"),
            Intent::Manual
        );
    }

    #[tokio::test]
    #[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
    async fn review_uses_credited_dates_and_ignores_removed_and_invisible_credit() {
        let (mut client, connection) =
            tokio_postgres::connect(&crate::test_support::database_url(), tokio_postgres::NoTls)
                .await
                .unwrap();
        tokio::spawn(connection);
        let tx = client.transaction().await.unwrap();
        let ids: Vec<String> = tx
            .query_one(
                "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,8))",
                &[],
            )
            .await
            .unwrap()
            .get(0);
        let (reviewer, student, course, enrollment) = (&ids[0], &ids[1], &ids[2], &ids[3]);
        tx.execute(
            "INSERT INTO teachers(id,auth_user_id,name,access_mode)
                    VALUES ($1::text::uuid,$1,'Synthetic reviewer','read_write')",
            &[reviewer],
        )
        .await
        .unwrap();
        tx.execute(
            "INSERT INTO app_accounts(auth_user_id,role,teacher_id)
                    VALUES ($1,'teacher',$1::text::uuid)",
            &[reviewer],
        )
        .await
        .unwrap();
        tx.execute(
            "INSERT INTO students(id,name,teacher_id) VALUES($1::text::uuid,'Synthetic student',$2::text::uuid)",
            &[student,reviewer],
        )
        .await
        .unwrap();
        tx.execute(
            "INSERT INTO courses(id,name) VALUES($1::text::uuid,$1)",
            &[course],
        )
        .await
        .unwrap();
        tx.execute(
            "INSERT INTO course_enrollments(id,course_id,student_id)
                    VALUES($1::text::uuid,$2::text::uuid,$3::text::uuid)",
            &[enrollment, course, student],
        )
        .await
        .unwrap();

        let context = Context {
            student,
            course: Some(course),
            guardian: false,
            reviewer,
            message_day: "2025-01-08",
        };
        let report = ["My son memorized page 42 on 2025-01-01".into()];
        let query = ["What did my son memorize last week?".into()];
        let before = preview(&tx, &context, &report, None).await.unwrap();
        assert_eq!(
            before["action"],
            json!({"page":42,"date":"2025-01-01","points":10})
        );
        assert_eq!(
            before,
            preview(&tx, &context, &report, Some((42, "2025-01-01")))
                .await
                .unwrap()
        );
        assert_eq!(
            tx.query_one(
                "SELECT count(*) FROM events WHERE student_id=$1::text::uuid",
                &[student]
            )
            .await
            .unwrap()
            .get::<_, i64>(0),
            0
        );

        record(&tx, &context, 42, "2025-01-01", &ids[4])
            .await
            .unwrap();
        assert!(matches!(
            record(&tx, &context, 42, "2025-01-01", &ids[5]).await,
            Err(Problem::Conflict)
        ));
        let duplicate = preview(&tx, &context, &report, None).await.unwrap();
        assert!(duplicate["action"].is_null());
        assert_ne!(before["stamp"], duplicate["stamp"]);
        let previous = preview(&tx, &context, &query, None).await.unwrap();
        assert_eq!(
            previous["evidence"],
            json!(["2024-12-28 – 2025-01-03", "2025-01-01 · page 42"])
        );
        let recent = preview(
            &tx,
            &context,
            &["What did I memorize in the last 7 days?".into()],
            None,
        )
        .await
        .unwrap();
        assert_eq!(recent["evidence"], json!(["2025-01-02 – 2025-01-08"]));
        let guarded = preview(
            &tx,
            &Context {
                guardian: true,
                ..context
            },
            &query,
            None,
        )
        .await
        .unwrap();
        assert_eq!(guarded["draft"], "");
        assert_eq!(guarded["evidence"], json!([]));

        let grant = access::load(&tx, reviewer).await.unwrap().unwrap();
        memorization::write(
            &tx,
            "/api/memorization/correct",
            reviewer,
            &grant,
            &json!({"kind":"undo","id":ids[5],"studentId":student,"eventId":ids[4]}),
        )
        .await
        .unwrap();
        let corrected = preview(&tx, &context, &query, None).await.unwrap();
        assert_eq!(corrected["evidence"], json!(["2024-12-28 – 2025-01-03"]));
        assert!(matches!(
            record(&tx, &context, 42, "2025-01-01", &ids[4]).await,
            Err(Problem::Conflict)
        ));

        tx.execute(
            "UPDATE teachers SET access_mode='read_only' WHERE id=$1::text::uuid",
            &[reviewer],
        )
        .await
        .unwrap();
        let restricted = preview(&tx, &context, &report, None).await.unwrap();
        assert_eq!(restricted["canRecord"], false);
        assert!(matches!(
            record(&tx, &context, 42, "2025-01-01", &ids[6]).await,
            Err(Problem::Forbidden)
        ));
        tx.execute(
            "UPDATE teachers SET access_mode='read_write' WHERE id=$1::text::uuid",
            &[reviewer],
        )
        .await
        .unwrap();
        tx.execute(
            "UPDATE courses SET visible_to_parents=false WHERE id=$1::text::uuid",
            &[course],
        )
        .await
        .unwrap();
        let hidden = preview(&tx, &context, &report, None).await.unwrap();
        assert_eq!(hidden["canRecord"], false);
        assert!(hidden["action"].is_null());
        assert!(matches!(
            record(&tx, &context, 42, "2025-01-01", &ids[6]).await,
            Err(Problem::Forbidden)
        ));
        tx.rollback().await.unwrap();
    }
}
