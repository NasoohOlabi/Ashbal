use serde::{Deserialize, Serialize};

use super::*;

mod memorization;

pub(super) fn account(notebook: &Notebook) -> Option<&NotebookTeacher> {
    notebook
        .teacher
        .as_ref()
        .filter(|teacher| teacher.role == "teacher")
}

pub(super) fn eligible_courses(notebook: &Notebook) -> Vec<&Course> {
    let active: HashSet<_> = notebook
        .students
        .iter()
        .filter(|student| student.active && !student.deleted)
        .map(|student| student.student_id.as_str())
        .collect();
    let enrolled: HashSet<_> = notebook
        .enrollments
        .iter()
        .filter(|entry| entry.active && active.contains(entry.student_id.as_str()))
        .map(|entry| entry.course_id.as_str())
        .collect();
    notebook
        .courses
        .iter()
        .filter(|course| course.open && enrolled.contains(course.id.as_str()))
        .collect()
}

pub(super) fn members<'a>(
    notebook: &'a Notebook,
    course: &Course,
) -> Vec<(&'a Student, &'a Enrollment)> {
    let enrolled: HashMap<_, _> = notebook
        .enrollments
        .iter()
        .filter(|entry| entry.active && entry.course_id == course.id)
        .map(|entry| (entry.student_id.as_str(), entry))
        .collect();
    notebook
        .students
        .iter()
        .filter(|student| student.active && !student.deleted)
        .filter_map(|student| {
            enrolled
                .get(student.student_id.as_str())
                .map(|entry| (student, *entry))
        })
        .collect()
}

#[derive(Deserialize, Serialize)]
struct Preference {
    teacher: String,
    course: String,
}

pub(super) struct CourseSelection<'a> {
    auth: &'a Auth,
    key: String,
}

impl<'a> CourseSelection<'a> {
    pub(super) fn new(auth: &'a Auth, chat: &str) -> Self {
        Self {
            auth,
            key: format!("teacher-course:{chat}"),
        }
    }

    pub(super) fn selected<'b>(
        &self,
        notebook: &Notebook,
        courses: &[&'b Course],
    ) -> Result<Option<&'b Course>> {
        let Some(teacher) = account(notebook) else {
            return Ok(None);
        };
        let saved = self
            .auth
            .get::<Preference>(&self.key)?
            .filter(|saved| saved.teacher == teacher.id)
            .and_then(|saved| {
                courses
                    .iter()
                    .copied()
                    .find(|course| course.id == saved.course)
            });
        if saved.is_none()
            && let [course] = courses
        {
            self.remember(notebook, course)?;
            return Ok(Some(course));
        }
        Ok(saved)
    }

    pub(super) fn remember(&self, notebook: &Notebook, course: &Course) -> Result<()> {
        if let Some(teacher) = account(notebook) {
            let value = Preference {
                teacher: teacher.id.clone(),
                course: course.id.clone(),
            };
            self.auth
                .store
                .set(&self.key, &serde_json::to_value(value)?, 0)?;
        }
        Ok(())
    }
}

fn can_record(tools: &HashSet<String>) -> bool {
    tools.contains("get_teacher_memorization") && tools.contains("record_teacher_memorization")
}

pub(super) fn menu(
    lang: Language,
    selection: &CourseSelection<'_>,
    notebook: &Notebook,
    tools: &HashSet<String>,
) -> Result<Screen> {
    let Some(teacher) = account(notebook) else {
        return Ok(unavailable(lang));
    };
    let courses = eligible_courses(notebook);
    let course = selection.selected(notebook, &courses)?;
    let mut rows = Vec::new();
    if tools.contains("sync_attendance") {
        rows.push(vec![choice(
            lang.text("Take attendance", "تسجيل الحضور"),
            Action::new("nb.attendance"),
        )]);
    }
    if can_record(tools) {
        rows.push(vec![choice(
            lang.text("Record memorization", "تسجيل الحفظ"),
            Action::new("tm.list"),
        )]);
    }
    rows.push(vec![choice(
        lang.text("My students", "طلابي"),
        Action::new("tc.students"),
    )]);
    let mut navigation = Vec::new();
    if courses.len() > 1 {
        let label = if course.is_some() {
            lang.text("Change course", "تغيير الدورة")
        } else {
            lang.text("Choose course", "اختر الدورة")
        };
        navigation.push(choice(label, Action::new("tc.course")));
    }
    navigation.push(choice(lang.text("More", "المزيد"), Action::new("tc.more")));
    rows.push(navigation);
    let mut screen = welcome(lang, &teacher.name, rows);
    let course_line = match course {
        Some(course) => format!(
            "{}: {}",
            lang.text("Course", "الدورة"),
            short(&course.name, 120)
        ),
        None if courses.is_empty() => lang
            .text(
                "You have no open courses with eligible students.",
                "لا توجد دورات مفتوحة فيها طلاب مؤهلون لك.",
            )
            .to_owned(),
        None => lang
            .text("Choose a course to get started.", "اختر دورة للبدء.")
            .to_owned(),
    };
    screen.text.push('\n');
    screen.text.push_str(&course_line);
    Ok(screen)
}

pub(super) fn is_route(route: &str) -> bool {
    matches!(route, "tc.course" | "tc.select" | "tc.students" | "tc.more")
        || memorization::is_route(route)
}

fn picker(lang: Language, courses: &[&Course], target: &str, index: usize) -> Screen {
    let picker = Action::new("tc.course").arg("target", target);
    let mut rows = courses
        .iter()
        .skip(index * PAGE)
        .take(PAGE)
        .map(|course| {
            vec![choice(
                &course.name,
                Action::new("tc.select")
                    .arg("courseId", &course.id)
                    .arg("target", target),
            )]
        })
        .collect::<Vec<_>>();
    rows.extend(nav(lang, picker, index, courses.len()));
    rows.push(vec![home(lang)]);
    Screen::new(
        if courses.is_empty() {
            lang.text(
                "You have no open courses with eligible students.",
                "لا توجد دورات مفتوحة فيها طلاب مؤهلون لك.",
            )
        } else {
            lang.text("Choose a course.", "اختر دورة.")
        },
        rows,
    )
}

pub(super) async fn render(
    mcp: &Mcp<'_>,
    tools: &HashSet<String>,
    lang: Language,
    selection: &CourseSelection<'_>,
    action: &Action,
    input: Option<&str>,
    notebook: &Notebook,
) -> Result<Screen> {
    if account(notebook).is_none() {
        return Ok(unavailable(lang));
    }
    let courses = eligible_courses(notebook);
    if action.route == "tc.more" {
        let mut rows = secondary_menu(lang, tools);
        rows.push(vec![back(lang, Action::new("home"))]);
        return Ok(Screen::new(lang.text("More", "المزيد"), rows));
    }
    let target = match action.route.as_str() {
        "tc.course" | "tc.select" => action.value("target"),
        route => route,
    };
    if action.route == "tc.course" {
        return Ok(picker(lang, &courses, target, page(action)));
    }
    let id = action.value("courseId");
    let course = if id.is_empty() {
        selection.selected(notebook, &courses)?
    } else {
        courses.iter().copied().find(|course| course.id == id)
    };
    let Some(course) = course else {
        return Ok(if id.is_empty() {
            picker(lang, &courses, target, 0)
        } else {
            unavailable(lang)
        });
    };
    if action.route == "tc.select" {
        selection.remember(notebook, course)?;
    }
    match target {
        "" => menu(lang, selection, notebook, tools),
        "tc.students" => Ok(roster(
            lang,
            &Action::new("nb.students").arg("courseId", &course.id),
            None,
            notebook,
            tools,
        )),
        route if memorization::is_route(route) && can_record(tools) => {
            let action = action.clone().arg("courseId", &course.id);
            memorization::render(mcp, lang, route, &action, input, notebook, course).await
        }
        _ => Ok(unavailable(lang)),
    }
}
