use crate::{
    access::Grant,
    ledger::{js_trim, valid_uuid},
    student_writes::{contact_keys, contact_patch},
    writes::{Error, StudentNameError, with_duplicate_candidates},
};
use ashbal_common::{
    father_names_compatible, is_one_letter_apart, normalize_name_key, student_name_keys,
};
use serde_json::{Value, json};
use tokio_postgres::Transaction;

fn strict(value: &Value, keys: &[&str]) -> Result<(), Error> {
    let object = value.as_object().ok_or(Error::Invalid)?;
    if object.keys().any(|key| !keys.contains(&key.as_str())) {
        return Err(Error::Invalid);
    }
    Ok(())
}
fn uuid<'a>(value: &'a Value, key: &str) -> Result<&'a str, Error> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|s| valid_uuid(s))
        .ok_or(Error::Invalid)
}
fn string<'a>(value: &'a Value, key: &str, min: usize, max: usize) -> Result<&'a str, Error> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(js_trim)
        .filter(|s| (min..=max).contains(&s.encode_utf16().count()))
        .ok_or(Error::Invalid)
}
fn optional_string<'a>(value: &'a Value, key: &str, max: usize) -> Result<Option<&'a str>, Error> {
    match value.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(_) => Ok(Some(string(value, key, 0, max)?).filter(|s| !s.is_empty())),
    }
}

pub(crate) fn father_name(value: Option<&str>) -> Result<Option<&str>, Error> {
    let value = value.map(js_trim).filter(|s| !s.is_empty());
    if value.is_some_and(|s| s.encode_utf16().count() > 200) {
        return Err(Error::Invalid);
    }
    Ok(value)
}

pub(crate) fn optional_father_name(value: Option<&Value>) -> Result<Option<&str>, Error> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(value) => father_name(Some(value.as_str().ok_or(Error::Invalid)?)),
    }
}

pub(crate) fn optional_birth_year(value: Option<&Value>) -> Result<Option<i64>, Error> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value.as_i64().map(Some).ok_or(Error::Invalid),
    }
}

pub(crate) async fn validate_birth_year(
    tx: &Transaction<'_>,
    year: Option<i64>,
) -> Result<Option<i32>, Error> {
    let Some(year) = year else {
        return Ok(None);
    };
    let current: i32 = tx
        .query_one("SELECT EXTRACT(YEAR FROM now())::int", &[])
        .await?
        .get(0);
    if !(1900..=i64::from(current)).contains(&year) {
        return Err(Error::Invalid);
    }
    Ok(Some(year as i32))
}

pub(crate) async fn lock_student_id(tx: &Transaction<'_>, id: &str) -> Result<(), Error> {
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended(($1::text::uuid)::text, 0))",
        &[&id],
    )
    .await?;
    Ok(())
}

pub(crate) async fn lock_name_keys(tx: &Transaction<'_>, keys: &[String]) -> Result<(), Error> {
    // Take the lock in a separate statement so the lookup sees the preceding commit.
    for key in keys {
        tx.query_one(
            "SELECT pg_advisory_xact_lock(hashtextextended($1, 35))",
            &[key],
        )
        .await?;
    }
    Ok(())
}

pub(crate) fn allow_duplicate(value: &Value) -> Result<bool, Error> {
    value
        .get("allowDuplicate")
        .map_or(Ok(false), |flag| flag.as_bool().ok_or(Error::Invalid))
}

pub(crate) struct StudentName<'a> {
    pub id: Option<&'a str>,
    pub name: &'a str,
    pub first: Option<&'a str>,
    pub last: Option<&'a str>,
    pub father: Option<&'a str>,
    pub year: Option<i32>,
    pub allow_duplicate: bool,
}

pub(crate) async fn check_student_name(
    tx: &Transaction<'_>,
    student: StudentName<'_>,
    grant: Option<&Grant>,
    reveal: bool,
) -> Result<Vec<Value>, Error> {
    let keys = student_name_keys(student.name, student.first, student.last);
    if keys.is_empty() {
        return Ok(Vec::new());
    }
    lock_name_keys(tx, &keys).await?;
    let father = father_key(student.father);
    let teacher = grant.filter(|grant| !grant.all_students()).map(Grant::id);
    let rows = tx
        .query(
            "SELECT s.id::text, s.name, s.active,
                COALESCE(NULLIF(g.name, ''), NULLIF(s.group_name, '')) AS group_name,
                t.name AS teacher_name, s.father_name, s.birth_year
         FROM students s LEFT JOIN groups g ON g.id = s.group_id
         LEFT JOIN teachers t ON t.id = s.teacher_id
         WHERE (s.name_key = ANY($1) OR s.split_name_key = ANY($1))
           AND ($2::text IS NULL OR s.id <> $2::text::uuid)
           AND s.deleted_at IS NULL AND ($3::text IS NULL OR (s.active AND s.teacher_id = $3::text::uuid))
         ORDER BY s.active DESC, s.name, s.id",
            &[&keys, &student.id, &teacher],
        )
        .await?
        .into_iter()
        .filter(|row| father_names_compatible(&father, &father_key(row.get(5))))
        .collect::<Vec<_>>();
    let mut candidates = Vec::new();
    if reveal {
        for row in &rows {
            let id: String = row.get(0);
            let enrollments: Vec<Value> = tx.query(
                "SELECT jsonb_build_object('courseId',c.id::text,'name',c.name,'active',ce.active)
                 FROM course_enrollments ce JOIN courses c ON c.id = ce.course_id
                 WHERE ce.student_id = $1::text::uuid ORDER BY c.name,c.id",
                &[&id],
            ).await?.iter().map(|row| row.get(0)).collect();
            let events: Vec<Value> = tx.query(
                "SELECT jsonb_build_object('id',id::text,'payload',wartaq_event_payload(payload,payload_packed,student_id,enrollment_id))
                 FROM events WHERE student_id = $1::text::uuid
                 AND payload->>'kind' IN ('attendance','reversal') ORDER BY sequence",
                &[&id],
            ).await?.iter().map(|row| row.get(0)).collect();
            let projection = crate::mcp_notebook::Projection::new(&events);
            let mut marks: Vec<_> = projection.attendance().map(|(_, value)| value).collect();
            marks.sort_by(|a, b| b["date"].as_str().cmp(&a["date"].as_str()));
            let recent: Vec<_> = marks
                .into_iter()
                .take(5)
                .map(|mark| json!({"date":mark["date"],"status":mark["status"]}))
                .collect();
            candidates.push(json!({
                "studentId":id, "name":row.get::<_, String>(1), "active":row.get::<_, bool>(2),
                "group":row.get::<_, Option<String>>(3), "teacher":row.get::<_, Option<String>>(4),
                "fatherName":if grant.is_none_or(|g| g.has_browser_scope() || g.is_admin()) { row.get::<_,Option<String>>(5) } else {None}, "birthYear":row.get::<_, Option<i32>>(6),
                "enrollments":enrollments, "recentAttendance":recent
            }));
        }
    }
    let active = || rows.iter().filter(|row| row.get::<_, bool>(2));
    if !student.allow_duplicate && active().next().is_some() {
        let same_father = active().any(|row| father_key(row.get(5)) == father);
        let problem = if !reveal || grant.is_some() {
            StudentNameError::Duplicate
        } else if father.is_empty() {
            StudentNameError::FatherNameRequired
        } else if same_father && student.year.is_none() {
            StudentNameError::BirthYearRequired
        } else {
            StudentNameError::Duplicate
        };
        return Err(Error::StudentDuplicate(problem, candidates));
    }
    Ok(candidates)
}

fn father_key(father: Option<&str>) -> String {
    normalize_name_key(father.unwrap_or_default())
}

pub(crate) async fn name_suggestions(
    tx: &Transaction<'_>,
    grant: &Grant,
    body: &Value,
) -> Result<Value, Error> {
    strict(body, &["studentId", "firstName", "lastName", "fatherName"])?;
    let first = string(body, "firstName", 1, 200)?;
    let last = string(body, "lastName", 0, 200)?;
    let name = if last.is_empty() {
        first.to_owned()
    } else {
        format!("{first} {last}")
    };
    if name.encode_utf16().count() > 200 {
        return Err(Error::Invalid);
    }
    let student = body
        .get("studentId")
        .map(|_| uuid(body, "studentId"))
        .transpose()?;
    let teacher = (!grant.all_students()).then(|| grant.id());
    let current_father: Option<String> = match student {
        Some(id) => tx
            .query_opt(
                "SELECT father_name FROM students WHERE id = $1::text::uuid
             AND ($2::text IS NULL OR (active AND teacher_id = $2::text::uuid))",
                &[&id, &teacher],
            )
            .await?
            .ok_or(Error::Forbidden)?
            .get(0),
        None if grant.is_admin() => None,
        None => return Err(Error::Forbidden),
    };
    let father = if grant.is_admin() && body.get("fatherName").is_some() {
        optional_father_name(body.get("fatherName"))?
    } else {
        current_father.as_deref()
    };
    let father = father_key(father);
    let keys = student_name_keys(&name, Some(first), Some(last));
    const MIN_LENGTH: usize = 6;
    const MAX_SUGGESTIONS: usize = 5;
    if !keys.iter().any(|key| key.chars().count() >= MIN_LENGTH) {
        return Ok(json!({"suggestions":[]}));
    }
    let rows = tx
        .query(
            "SELECT s.id::text, s.name, COALESCE(NULLIF(g.name, ''), NULLIF(s.group_name, '')),
                s.name_key, s.split_name_key, s.father_name
         FROM students s LEFT JOIN groups g ON g.id = s.group_id
         WHERE s.active AND ($1::text IS NULL OR s.id <> $1::text::uuid)
           AND ($2::text IS NULL OR s.teacher_id = $2::text::uuid)
         ORDER BY s.name, s.id",
            &[&student, &teacher],
        )
        .await?;
    let mut suggestions = Vec::new();
    for row in rows {
        let candidate_keys = [row.get::<_, Option<&str>>(3), row.get(4)];
        let exact = candidate_keys
            .iter()
            .flatten()
            .any(|candidate| keys.iter().any(|key| key == candidate));
        let near = !exact
            && suggestions.len() < MAX_SUGGESTIONS
            && candidate_keys.iter().flatten().any(|candidate| {
                candidate.chars().count() >= MIN_LENGTH
                    && keys.iter().any(|key| {
                        key.chars().count() >= MIN_LENGTH && is_one_letter_apart(key, candidate)
                    })
            });
        if (exact || near) && father_names_compatible(&father, &father_key(row.get(5))) {
            if exact {
                return Ok(json!({"suggestions":[]}));
            }
            suggestions.push(json!({
                "studentId": row.get::<_, &str>(0), "name": row.get::<_, &str>(1),
                "group": row.get::<_, Option<&str>>(2)
            }));
        }
    }
    Ok(json!({"suggestions":suggestions}))
}

struct AdminStudent<'a> {
    id: &'a str,
    teacher: Option<&'a str>,
    group: &'a str,
    active: bool,
    name: String,
    first: Option<&'a str>,
    last: Option<&'a str>,
    whatsapp: Option<&'a str>,
    location: Option<&'a str>,
    father: Option<&'a str>,
    birth_year: Option<i64>,
    split: bool,
    has_whatsapp: bool,
    has_location: bool,
    has_year: bool,
    has_father: bool,
    contacts: Value,
    allow_duplicate: bool,
}

impl AdminStudent<'_> {
    fn name_check<'a>(&'a self, father: Option<&'a str>, year: Option<i32>) -> StudentName<'a> {
        StudentName {
            id: Some(self.id),
            name: &self.name,
            first: self.first,
            last: self.last,
            father,
            year,
            allow_duplicate: self.allow_duplicate,
        }
    }
}

fn parse_student(student: &Value, include_contacts: bool) -> Result<AdminStudent<'_>, Error> {
    let split = student.get("name").is_none();
    let mut keys = vec![
        "studentId",
        "teacherId",
        "group",
        "active",
        "whatsapp",
        "location",
        "birthYear",
        "fatherName",
        "allowDuplicate",
    ];
    if split {
        keys.extend(["firstName", "lastName"]);
    } else {
        keys.push("name");
    }
    if include_contacts {
        keys.extend(contact_keys());
    }
    strict(student, &keys)?;
    let id = uuid(student, "studentId")?;
    let teacher = match student.get("teacherId") {
        Some(Value::Null) => None,
        Some(Value::String(s)) if valid_uuid(s) => Some(s.as_str()),
        _ => return Err(Error::Invalid),
    };
    let group = string(student, "group", 0, 100)?;
    let active = student
        .get("active")
        .and_then(Value::as_bool)
        .ok_or(Error::Invalid)?;
    let (name, first, last) = if split {
        let first = string(student, "firstName", 1, 200)?;
        let last = student
            .get("lastName")
            .filter(|value| !value.is_null())
            .map(|_| string(student, "lastName", 0, 200))
            .transpose()?;
        let name = match last.filter(|last| !last.is_empty()) {
            Some(last) => format!("{first} {last}"),
            None => first.to_owned(),
        };
        if name.encode_utf16().count() > 200 {
            return Err(Error::Invalid);
        }
        (name, Some(first), last)
    } else {
        (string(student, "name", 1, 200)?.to_owned(), None, None)
    };
    Ok(AdminStudent {
        id,
        teacher,
        group,
        active,
        name,
        first,
        last,
        whatsapp: optional_string(student, "whatsapp", 40)?,
        location: optional_string(student, "location", 200)?,
        father: optional_father_name(student.get("fatherName"))?,
        birth_year: optional_birth_year(student.get("birthYear"))?,
        split,
        has_whatsapp: student.get("whatsapp").is_some(),
        has_location: student.get("location").is_some(),
        has_year: student.get("birthYear").is_some(),
        has_father: student.get("fatherName").is_some(),
        contacts: contact_patch(student)?,
        allow_duplicate: allow_duplicate(student)?,
    })
}

async fn lock_course(tx: &Transaction<'_>, course: &str) -> Result<(), Error> {
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        &[&course],
    )
    .await?;
    Ok(())
}

async fn assigned_teacher(tx: &Transaction<'_>, teacher: &str) -> Result<bool, Error> {
    // Staff grant loading locks the account before the teacher.
    Ok(tx
        .query_opt(
            "WITH assigned_account AS MATERIALIZED (
               SELECT teacher_id FROM app_accounts WHERE teacher_id = $1::text::uuid
                 AND role = 'teacher' AND active AND (expires_at IS NULL OR expires_at > now())
               FOR SHARE
             )
             SELECT t.id FROM teachers t JOIN assigned_account a ON a.teacher_id = t.id
             WHERE t.active AND (t.expires_at IS NULL OR t.expires_at > now()) FOR SHARE OF t",
            &[&teacher],
        )
        .await?
        .is_some())
}

pub(crate) async fn desktop_enrollment_teachers(tx: &Transaction<'_>) -> Result<Value, Error> {
    let teachers = tx
        .query(
            "SELECT t.id::text, t.name FROM teachers t
             WHERE t.active AND (t.expires_at IS NULL OR t.expires_at > now())
               AND EXISTS (SELECT 1 FROM app_accounts a WHERE a.teacher_id = t.id
                   AND a.role = 'teacher' AND a.active AND (a.expires_at IS NULL OR a.expires_at > now()))
             ORDER BY t.name, t.id",
            &[],
        )
        .await?
        .into_iter()
        .map(|row| json!({"id": row.get::<_, String>(0), "name": row.get::<_, String>(1)}))
        .collect::<Vec<_>>();
    Ok(json!({"teachers": teachers}))
}

async fn provision_student(tx: &Transaction<'_>, id: &str) -> Result<(), Error> {
    tx.query_one(
        "SELECT ashbal_provision_roster_student($1::text::uuid)",
        &[&id],
    )
    .await?;
    Ok(())
}

pub(crate) async fn create_desktop_student(
    tx: &Transaction<'_>,
    mut input: Value,
) -> Result<Value, Error> {
    let legacy = input.get("name").is_some();
    if legacy {
        strict(
            &input,
            &[
                "studentId",
                "name",
                "fatherName",
                "birthYear",
                "allowDuplicate",
            ],
        )?;
        let name = input["name"].as_str().ok_or(Error::Invalid)?;
        if name != js_trim(name) {
            return Err(Error::Invalid);
        }
    } else {
        strict(
            &input,
            &[
                "studentId",
                "firstName",
                "lastName",
                "fatherName",
                "birthYear",
                "whatsapp",
                "location",
                "teacherId",
                "active",
                "allowDuplicate",
            ],
        )?;
    }
    let fields = input.as_object_mut().ok_or(Error::Invalid)?;
    fields.insert("group".into(), json!(""));
    fields.entry("teacherId").or_insert(Value::Null);
    fields.entry("active").or_insert(Value::Bool(true));
    let student = parse_student(&input, false)?;
    lock_student_id(tx, student.id).await?;
    let result = json!({"studentId": student.id, "name": student.name});
    let year = validate_birth_year(tx, student.birth_year).await?;
    let existing = tx
        .query_opt(
            "SELECT name, first_name, last_name, father_name, birth_year, whatsapp, location,
                    teacher_id IS NOT DISTINCT FROM $2::text::uuid AS same_teacher, active, deleted_at IS NOT NULL
             FROM students WHERE id = $1::text::uuid FOR UPDATE",
            &[&student.id, &student.teacher],
        )
        .await?;
    if let Some(row) = existing {
        if row.get::<_, bool>(9) {
            return Err(Error::Conflict);
        }
        let same_profile = legacy
            || (row.get::<_, Option<String>>(1).as_deref() == student.first
                && row.get::<_, Option<String>>(2).as_deref() == student.last
                && row.get::<_, Option<String>>(3).as_deref() == student.father
                && row.get::<_, Option<i32>>(4) == year
                && row.get::<_, Option<String>>(5).as_deref() == student.whatsapp
                && row.get::<_, Option<String>>(6).as_deref() == student.location
                && row.get::<_, bool>(7)
                && row.get::<_, bool>(8) == student.active);
        return if same_profile && row.get::<_, String>(0) == student.name {
            Ok(result)
        } else {
            Err(Error::Conflict)
        };
    }

    if student.first.is_some() && student.last.is_none_or(str::is_empty) {
        return Err(StudentNameError::LastNameRequired.into());
    }
    let candidates =
        check_student_name(tx, student.name_check(student.father, year), None, true).await?;
    if let Some(teacher) = student.teacher
        && !assigned_teacher(tx, teacher).await?
    {
        return Err(Error::Invalid);
    }
    tx.execute(
        "INSERT INTO students (id, teacher_id, name, group_name, active, first_name, last_name, whatsapp, location, birth_year, father_name)
         VALUES ($1::text::uuid, $2::text::uuid, $3, '', $4, $5, $6, $7, $8, $9, $10)",
        &[&student.id, &student.teacher, &student.name, &student.active, &student.first,
          &student.last, &student.whatsapp, &student.location, &year, &student.father],
    )
    .await?;
    provision_student(tx, student.id).await?;
    Ok(with_duplicate_candidates(result, candidates))
}

pub(crate) async fn apply(
    tx: &Transaction<'_>,
    grant: &Grant,
    path: &str,
    body: Value,
    update_only: bool,
) -> Result<Value, Error> {
    let combined = path == "/api/admin/students/enroll";
    if combined {
        strict(&body, &["student", "enrollment"])?;
    }
    let include_contacts = grant.has_browser_scope();
    let student = parse_student(
        if combined {
            body.get("student").ok_or(Error::Invalid)?
        } else {
            &body
        },
        include_contacts,
    )?;
    let year = validate_birth_year(tx, student.birth_year).await?;
    let mut enrollment = if combined {
        let value = body.get("enrollment").ok_or(Error::Invalid)?;
        strict(value, &["id", "courseId", "teacherId", "level"])?;
        let course = uuid(value, "courseId")?;
        uuid(value, "id")?;
        lock_course(tx, course).await?;
        Some(value.clone())
    } else {
        None
    };
    lock_student_id(tx, student.id).await?;
    crate::student_writes::lock_student_account(tx, student.id).await?;
    let current = tx
        .query_opt(
            "SELECT teacher_id::text, name, first_name, last_name, active, father_name, birth_year, deleted_at IS NOT NULL
             FROM students WHERE id = $1::text::uuid FOR UPDATE",
            &[&student.id],
        )
        .await?;
    if (update_only && current.is_none()) || current.as_ref().is_some_and(|r| r.get::<_, bool>(7)) {
        return Err(Error::Conflict);
    }
    if current.is_none() && student.first.is_some() && student.last.is_none_or(str::is_empty) {
        return Err(StudentNameError::LastNameRequired.into());
    }
    if current.is_some() && student.split && student.last.is_none() {
        return Err(Error::Invalid);
    }
    let mut identity_changed = current.is_none();
    let mut check = student.name_check(student.father, year);
    if let Some(row) = &current {
        let old_name: &str = row.get(1);
        let old_first: Option<&str> = row.get(2);
        let old_last: Option<&str> = row.get(3);
        if !student.split && old_name == student.name {
            check.first = old_first;
            check.last = old_last;
        }
        let old_father = row.get(5);
        if !student.has_father {
            check.father = old_father;
        }
        identity_changed = old_name != student.name
            || check.first != old_first
            || check.last != old_last
            || father_key(check.father) != father_key(old_father)
            || (student.active && !row.get::<_, bool>(4));
        if !student.has_year {
            check.year = row.get(6);
        }
    }
    let candidates = if identity_changed {
        check_student_name(tx, check, None, true).await?
    } else {
        Vec::new()
    };
    if let Some(teacher) = student.teacher {
        let old = current
            .as_ref()
            .and_then(|row| row.get::<_, Option<String>>(0));
        if old.as_deref() != Some(teacher) && !assigned_teacher(tx, teacher).await? {
            return Err(Error::Invalid);
        }
    }
    tx.execute(
        "INSERT INTO students (id, teacher_id, name, group_name, active, first_name, last_name, whatsapp, location, birth_year, father_name,
                               personal_phone, father_phone, mother_phone, other_phone, other_phone_label, unspecified_phone)
         VALUES ($1::text::uuid, $2::text::uuid, $3, $4, $5, $6, $7, $8, $9, $10, $11,
                 $16::jsonb ->> 'personalPhone', $16::jsonb ->> 'fatherPhone', $16::jsonb ->> 'motherPhone',
                 $16::jsonb ->> 'otherPhone', $16::jsonb ->> 'otherPhoneLabel', $16::jsonb ->> 'unspecifiedPhone')
         ON CONFLICT (id) DO UPDATE SET teacher_id = EXCLUDED.teacher_id, name = EXCLUDED.name, active = EXCLUDED.active,
            first_name = CASE WHEN EXCLUDED.first_name IS NULL AND students.name = EXCLUDED.name THEN students.first_name ELSE EXCLUDED.first_name END,
            last_name = CASE WHEN EXCLUDED.first_name IS NULL AND students.name = EXCLUDED.name THEN students.last_name ELSE EXCLUDED.last_name END,
            whatsapp = CASE WHEN $12 THEN EXCLUDED.whatsapp ELSE students.whatsapp END,
            location = CASE WHEN $13 THEN EXCLUDED.location ELSE students.location END,
            birth_year = CASE WHEN $14 THEN EXCLUDED.birth_year ELSE students.birth_year END,
            father_name = CASE WHEN $15 THEN EXCLUDED.father_name ELSE students.father_name END,
            personal_phone = CASE WHEN $16 ? 'personalPhone' THEN EXCLUDED.personal_phone ELSE students.personal_phone END,
            father_phone = CASE WHEN $16 ? 'fatherPhone' THEN EXCLUDED.father_phone ELSE students.father_phone END,
            mother_phone = CASE WHEN $16 ? 'motherPhone' THEN EXCLUDED.mother_phone ELSE students.mother_phone END,
            other_phone = CASE WHEN $16 ? 'otherPhone' THEN EXCLUDED.other_phone ELSE students.other_phone END,
            other_phone_label = CASE WHEN $16 ? 'otherPhoneLabel' THEN EXCLUDED.other_phone_label ELSE students.other_phone_label END,
            unspecified_phone = CASE WHEN $16 ? 'unspecifiedPhone' THEN EXCLUDED.unspecified_phone ELSE students.unspecified_phone END",
        &[&student.id, &student.teacher, &student.name, &student.group, &student.active, &student.first, &student.last, &student.whatsapp, &student.location, &year, &student.father,
          &student.has_whatsapp, &student.has_location, &student.has_year, &student.has_father, &student.contacts],
    ).await?;
    if current.is_none() {
        provision_student(tx, student.id).await?;
    }
    if let Some(ref mut membership) = enrollment {
        membership["studentId"] = json!(student.id);
        membership["active"] = json!(true);
        crate::catalog::apply(
            tx,
            "/api/admin/enrollments/membership",
            "",
            membership.clone(),
        )
        .await?;
    }
    let board = crate::staff_reads::admin_board(tx, include_contacts)
        .await
        .map_err(Error::Other)?;
    Ok(with_duplicate_candidates(board, candidates))
}

struct PresentAttendance<'a> {
    id: &'a str,
    client_time: &'a str,
    date: &'a str,
}

fn present_attendance(attendance: &Value) -> Result<PresentAttendance<'_>, Error> {
    strict(attendance, &["id", "date", "clientTime"])?;
    let id = uuid(attendance, "id")?;
    let date = attendance
        .get("date")
        .and_then(Value::as_str)
        .filter(|value| crate::ledger::date(value))
        .ok_or(Error::Invalid)?;
    let client_time = attendance
        .get("clientTime")
        .and_then(Value::as_str)
        .filter(|value| crate::ledger::iso_datetime(value))
        .ok_or(Error::Invalid)?;
    Ok(PresentAttendance {
        id,
        client_time,
        date,
    })
}

impl PresentAttendance<'_> {
    fn event(&self, student_id: &str, enrollment_id: &str) -> Value {
        json!({
            "id": self.id,
            "clientTime": self.client_time,
            "payload": {
                "kind": "attendance",
                "studentId": student_id,
                "date": self.date,
                "status": "present",
                "enrollmentId": enrollment_id,
            },
        })
    }
}

pub(crate) async fn enroll_present(
    tx: &Transaction<'_>,
    grant: &Grant,
    body: Value,
) -> Result<Value, Error> {
    strict(&body, &["courseId", "studentId", "attendance"])?;
    let course = uuid(&body, "courseId")?.to_ascii_lowercase();
    let student_id = uuid(&body, "studentId")?.to_ascii_lowercase();
    let attendance = present_attendance(&body["attendance"])?;
    crate::ledger_writes::lock_event_ids(tx, &[attendance.id]).await?;
    crate::ledger_writes::lock_students(tx, &[&student_id]).await?;
    lock_course(tx, &course).await?;
    lock_student_id(tx, &student_id).await?;
    // Membership changes lock the student for update. Ordinary attendance takes a share lock
    // before checking eligibility, so it cannot mark this student while we enroll them.
    let student = tx
        .query_opt(
            "SELECT active AND deleted_at IS NULL FROM students WHERE id = $1::text::uuid FOR UPDATE",
            &[&student_id],
        )
        .await?;
    if tx
        .query_opt(
            "SELECT 1 FROM events WHERE id = $1::text::uuid",
            &[&attendance.id],
        )
        .await?
        .is_some()
    {
        let enrollment = tx.query_opt(
            "SELECT id::text FROM course_enrollments WHERE course_id = $1::text::uuid AND student_id = $2::text::uuid",
            &[&course, &student_id],
        ).await?.ok_or(Error::Conflict)?;
        let event = attendance.event(&student_id, enrollment.get(0));
        if !crate::ledger_writes::same_stored_event(tx, grant, &event, &event["payload"]).await? {
            return Err(Error::Conflict);
        }
        return Ok(json!({"saved": true}));
    }
    if !student.is_some_and(|row| row.get::<_, bool>(0)) {
        return Err(Error::Conflict);
    }
    let course_row = tx
        .query_opt(
            "SELECT open, CASE WHEN requires_enrollment THEN gen_random_uuid()
                               ELSE ashbal_provisional_enrollment(id, $2::text::uuid) END::text
             FROM courses WHERE id = $1::text::uuid FOR SHARE",
            &[&course, &student_id],
        )
        .await?
        .ok_or(Error::Invalid)?;
    if !course_row.get::<_, bool>(0) {
        return Err(Error::Conflict);
    }
    let new_enrollment: &str = course_row.get(1);
    let enrollment = tx
        .query_opt(
            "INSERT INTO course_enrollments (id, course_id, student_id, active)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, true)
             ON CONFLICT (course_id, student_id) DO UPDATE SET active = true
               WHERE NOT course_enrollments.active
             RETURNING id::text",
            &[&new_enrollment, &course, &student_id],
        )
        .await?
        .ok_or(Error::Conflict)?;
    let event = attendance.event(&student_id, enrollment.get(0));
    crate::ledger_writes::insert(tx, grant, &event, &event["payload"], false, None).await?;
    Ok(json!({"saved": true}))
}

pub(crate) async fn apply_attendance(
    tx: &Transaction<'_>,
    grant: &Grant,
    body: Value,
) -> Result<Value, Error> {
    strict(&body, &["student", "enrollment", "attendance"])?;
    let include_contacts = grant.has_browser_scope();
    let student = parse_student(body.get("student").ok_or(Error::Invalid)?, include_contacts)?;
    let enrollment = body.get("enrollment").ok_or(Error::Invalid)?;
    strict(enrollment, &["id", "courseId"])?;
    let course = uuid(enrollment, "courseId")?;
    let enrollment_id = uuid(enrollment, "id")?;
    let attendance = present_attendance(&body["attendance"])?;
    let year = validate_birth_year(tx, student.birth_year).await?;
    let event = attendance.event(student.id, enrollment_id);
    let payload = &event["payload"];
    // Acquire the assigned teacher/account locks before the ledger locks, as their own
    // attendance writes take the grant locks first. A retry can still succeed after revocation.
    let teacher_available = match student.teacher {
        Some(teacher) => assigned_teacher(tx, teacher).await?,
        None => true,
    };
    crate::ledger_writes::lock_event_ids(tx, &[attendance.id]).await?;
    crate::ledger_writes::lock_students(tx, &[student.id]).await?;
    lock_course(tx, course).await?;
    lock_student_id(tx, student.id).await?;
    let current = tx
        .query_opt(
            "SELECT 1 FROM students WHERE id = $1::text::uuid FOR UPDATE",
            &[&student.id],
        )
        .await?;
    // Read after the student lock so a simultaneous identical submission sees the committed event.
    if tx
        .query_opt(
            "SELECT 1 FROM events WHERE id = $1::text::uuid",
            &[&attendance.id],
        )
        .await?
        .is_some()
    {
        if !crate::ledger_writes::same_stored_event(tx, grant, &event, payload).await? {
            return Err(Error::Conflict);
        }
        let matched = tx
            .query_opt(
                "SELECT 1 FROM course_enrollments WHERE id = $1::text::uuid AND student_id = $2::text::uuid AND course_id = $3::text::uuid",
                &[&enrollment_id, &student.id, &course],
            )
            .await?;
        if matched.is_none() {
            return Err(Error::Conflict);
        }
        return crate::staff_reads::admin_board(tx, include_contacts)
            .await
            .map_err(Error::Other);
    }
    if current.is_some() {
        return Err(Error::Conflict);
    }
    if !student.active {
        return Err(Error::Invalid);
    }
    if student.first.is_some() && student.last.is_none_or(str::is_empty) {
        return Err(StudentNameError::LastNameRequired.into());
    }
    let candidates =
        check_student_name(tx, student.name_check(student.father, year), None, true).await?;
    if !teacher_available {
        return Err(Error::Invalid);
    }
    let open = tx
        .query_opt(
            "SELECT open FROM courses WHERE id = $1::text::uuid FOR SHARE",
            &[&course],
        )
        .await?;
    let Some(open) = open else {
        return Err(Error::Invalid);
    };
    if !open.get::<_, bool>(0) {
        return Err(Error::Conflict);
    }
    tx.execute(
        "INSERT INTO students (id, teacher_id, name, group_name, active, first_name, last_name, whatsapp, location, birth_year, father_name,
                               personal_phone, father_phone, mother_phone, other_phone, other_phone_label, unspecified_phone)
         VALUES ($1::text::uuid, $2::text::uuid, $3, $4, true, $5, $6, $7, $8, $9, $10,
                 $11::jsonb ->> 'personalPhone', $11::jsonb ->> 'fatherPhone', $11::jsonb ->> 'motherPhone',
                 $11::jsonb ->> 'otherPhone', $11::jsonb ->> 'otherPhoneLabel', $11::jsonb ->> 'unspecifiedPhone')",
        &[
            &student.id,
            &student.teacher,
            &student.name,
            &student.group,
            &student.first,
            &student.last,
            &student.whatsapp,
            &student.location,
            &year,
            &student.father,
            &student.contacts,
        ],
    )
    .await?;
    provision_student(tx, student.id).await?;
    crate::catalog::apply(
        tx,
        "/api/admin/enrollments/membership",
        "",
        json!({
            "id": enrollment_id,
            "courseId": course,
            "studentId": student.id,
            "teacherId": Value::Null,
            "level": "",
            "active": true,
        }),
    )
    .await?;
    crate::ledger_writes::insert(tx, grant, &event, payload, false, None).await?;
    let board = crate::staff_reads::admin_board(tx, include_contacts)
        .await
        .map_err(Error::Other)?;
    Ok(with_duplicate_candidates(board, candidates))
}
