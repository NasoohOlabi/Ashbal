use crate::{auth::RequestFailure, worker::normalize_digits};

use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DayStatus {
    recorded_enrollment_ids: HashSet<String>,
    points_per_page: u32,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Save {
    Saved,
    Conflict,
    Unavailable,
}

pub(super) fn is_route(route: &str) -> bool {
    matches!(route, "tm.list" | "tm.pages" | "tm.save")
}

pub(super) async fn render(
    mcp: &Mcp<'_>,
    lang: Language,
    route: &str,
    action: &Action,
    input: Option<&str>,
    notebook: &Notebook,
    course: &Course,
) -> Result<Screen> {
    let members = members(notebook, course);
    let all = action.value("all") == "1";
    let list = list_action(course, all);
    if route == "tm.list" {
        let day = today();
        let status = status(mcp, course, day).await?;
        return Ok(list_screen(
            lang, action, input, notebook, course, members, day, status,
        ));
    }
    let Some((student, enrollment)) = members
        .into_iter()
        .find(|(student, _)| student.student_id == action.value("studentId"))
    else {
        return Ok(unavailable(lang));
    };
    let Some(day) = parse_date(action.value("date")) else {
        return Ok(unavailable(lang));
    };
    let heading = format!(
        "{}\n{}\n{day}",
        short(&course.name, 120),
        short(&student.name, 120),
    );
    let pages = Action::new("tm.pages")
        .arg("courseId", &course.id)
        .arg("all", list.value("all"))
        .arg("date", day.to_string())
        .arg("studentId", &student.student_id);
    if route == "tm.pages" {
        let Some((from, to)) = input.and_then(page_range) else {
            let instruction = if input.is_some() {
                lang.text(
                    "Enter a page or an ascending range from 1 to 604, for example 596–597.",
                    "أدخل صفحة أو نطاقًا تصاعديًا من ١ إلى ٦٠٤، مثل ٥٩٦–٥٩٧.",
                )
            } else {
                lang.text(
                    "Send a page number or range, for example 596–597.",
                    "أرسل رقم صفحة أو نطاقًا، مثل ٥٩٦–٥٩٧.",
                )
            };
            return Ok(Screen::new(
                format!("{heading}\n{instruction}"),
                vec![vec![back(lang, list), cancel(lang)]],
            )
            .prompt(pages));
        };
        let points =
            u64::from(to - from + 1) * u64::from(status(mcp, course, day).await?.points_per_page);
        let save = Action {
            route: "tm.save".into(),
            args: pages.args.clone(),
        }
        .arg("requestId", uuid()?)
        .arg("enrollmentId", &enrollment.id)
        .arg("from", from.to_string())
        .arg("to", to.to_string());
        return Ok(Screen::new(
            format!(
                "{}\n{}: {points}",
                review(lang, &heading, from, to),
                lang.text("Estimated points", "النقاط المقدّرة")
            ),
            vec![
                vec![choice(lang.text("Confirm", "تأكيد"), save)],
                vec![back(lang, pages), cancel(lang)],
            ],
        ));
    }
    let id = action.value("requestId");
    let (Some(from), Some(to)) = (
        page_number(action.value("from")),
        page_number(action.value("to")),
    ) else {
        return Ok(unavailable(lang));
    };
    if from > to || !id_shape(id) || action.value("enrollmentId") != enrollment.id {
        return Ok(unavailable(lang));
    }
    let result = mcp
        .call(
            "record_teacher_memorization",
            json!({
                "id": id, "enrollmentId": enrollment.id, "studentId": student.student_id,
                "fromPage": from, "toPage": to, "memorizedOn": day,
            }),
        )
        .await
        .and_then(|data| Ok(serde_json::from_value::<Save>(data)?));
    let review = review(lang, &heading, from, to);
    let (message, buttons) = match result {
        Ok(Save::Saved) => (
            lang.text("Memorization saved.", "تم تسجيل الحفظ."),
            vec![choice(lang.text("Next student", "الطالب التالي"), list)],
        ),
        Ok(Save::Conflict) => (
            lang.text(
                "At least one page is already recorded. Enter a different range.",
                "إحدى الصفحات مسجّلة بالفعل. أدخل نطاقًا آخر.",
            ),
            vec![choice(lang.text("Edit pages", "تعديل الصفحات"), pages)],
        ),
        Ok(Save::Unavailable) => (
            lang.text(
                "This student or enrollment is no longer available for recording.",
                "لم يعد الطالب أو تسجيله في الدورة متاحًا لإضافة الحفظ.",
            ),
            vec![back(lang, list)],
        ),
        Err(error)
            if error
                .downcast_ref::<RequestFailure>()
                .is_some_and(|failure| matches!(failure.0.as_u16(), 401 | 403)) =>
        {
            return Err(error);
        }
        Err(_) => (
            lang.text(
                "The save could not be confirmed. Retry this same entry.",
                "تعذّر تأكيد الحفظ. أعد محاولة تسجيل الإدخال نفسه.",
            ),
            vec![choice(lang.text("Retry", "إعادة المحاولة"), action.clone())],
        ),
    };
    Ok(Screen::new(
        format!("{review}\n{message}"),
        vec![buttons, vec![home(lang)]],
    ))
}

async fn status(mcp: &Mcp<'_>, course: &Course, day: NaiveDate) -> Result<DayStatus> {
    Ok(serde_json::from_value(
        mcp.call(
            "get_teacher_memorization",
            json!({
                "courseId": course.id, "date": day,
            }),
        )
        .await?,
    )?)
}

fn list_action(course: &Course, all: bool) -> Action {
    Action::new("tm.list")
        .arg("courseId", &course.id)
        .arg("all", if all { "1" } else { "" })
}

#[allow(clippy::too_many_arguments)]
fn list_screen(
    lang: Language,
    action: &Action,
    input: Option<&str>,
    notebook: &Notebook,
    course: &Course,
    members: Vec<(&Student, &Enrollment)>,
    day: NaiveDate,
    status: DayStatus,
) -> Screen {
    let marks = projected_marks(&notebook.events);
    let today_status = |enrollment: &Enrollment| {
        marks
            .get(&(
                enrollment.student_id.as_str(),
                Some(enrollment.id.as_str()),
                day,
            ))
            .and_then(|(_, status)| *status)
    };
    let attendance_exists = notebook
        .enrollments
        .iter()
        .any(|entry| entry.course_id == course.id && today_status(entry).is_some());
    let query: String = input
        .unwrap_or_else(|| action.value("q"))
        .trim()
        .chars()
        .take(200)
        .collect();
    let all = action.value("all") == "1";
    let mut eligible: Vec<_> = members
        .into_iter()
        .filter_map(|(student, enrollment)| {
            let present = matches!(today_status(enrollment), Some(Status::Present));
            let recorded = status.recorded_enrollment_ids.contains(&enrollment.id);
            (all || !query.is_empty() || !attendance_exists || present)
                .then_some((student, present, recorded))
        })
        .collect();
    if query.is_empty() {
        eligible.sort_by_key(|(_, present, recorded)| (*recorded, !*present));
    }
    let results = rank_students_by_name(
        &eligible,
        &query,
        |(student, _, _)| &student.name,
        |(student, _, _)| student.name_keys(),
    );
    let index = if input.is_some() { 0 } else { page(action) };
    let list = list_action(course, all);
    let mut rows = results
        .iter()
        .skip(index * PAGE)
        .take(PAGE)
        .map(|(student, _, recorded)| {
            let label = if *recorded {
                format!("✓ {}", student.name)
            } else {
                student.name.clone()
            };
            let entry = Action::new("tm.pages")
                .arg("courseId", &course.id)
                .arg("all", list.value("all"))
                .arg("studentId", &student.student_id)
                .arg("date", day.to_string());
            vec![choice(&label, entry)]
        })
        .collect::<Vec<_>>();
    rows.extend(nav(
        lang,
        list.clone().arg("q", &query),
        index,
        results.len(),
    ));
    if !query.is_empty() {
        rows.push(vec![choice(
            lang.text("Clear search", "مسح البحث"),
            list.clone(),
        )]);
    } else if attendance_exists {
        rows.push(vec![choice(
            if all {
                lang.text("Show present", "عرض الحاضرين")
            } else {
                lang.text("Show all", "عرض الجميع")
            },
            list_action(course, !all),
        )]);
    }
    rows.push(vec![home(lang)]);
    let instruction = if results.is_empty() {
        lang.text(
            "No students to show. Send a name to search.",
            "لا يوجد طلاب للعرض. أرسل اسمًا للبحث.",
        )
    } else {
        lang.text(
            "Choose a student or send a name to search.",
            "اختر طالبًا أو أرسل اسمًا للبحث.",
        )
    };
    Screen::new(
        format!(
            "{} · {day}\n{}\n{instruction}",
            short(&course.name, 120),
            lang.text("Record memorization", "تسجيل الحفظ")
        ),
        rows,
    )
    .prompt(list)
}

fn page_number(input: &str) -> Option<u16> {
    let input = input.trim();
    if !input.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    input.parse().ok().filter(|page| (1..=604).contains(page))
}

fn page_range(input: &str) -> Option<(u16, u16)> {
    let normalized = normalize_digits(input);
    let mut parts = normalized.split(['-', '–', '—', '−', '→']);
    let from = page_number(parts.next()?)?;
    let to = parts.next().map_or(Some(from), page_number)?;
    (from <= to && parts.next().is_none()).then_some((from, to))
}

fn review(lang: Language, heading: &str, from: u16, to: u16) -> String {
    let pages = if from == to {
        from.to_string()
    } else {
        format!("{from}–{to}")
    };
    format!("{heading}\n{}: {pages}", lang.text("Pages", "الصفحات"))
}
