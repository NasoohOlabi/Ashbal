use crate::{
    ledger::{js_trim, valid_uuid},
    writes::{Error, StudentNameError},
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

pub(crate) async fn validate_new_student_name(
    tx: &Transaction<'_>,
    name: &str,
    first: Option<&str>,
    last: Option<&str>,
    father: Option<&str>,
    year: Option<i32>,
) -> Result<(), Error> {
    if first.is_some() && last.is_none_or(str::is_empty) {
        return Err(StudentNameError::LastNameRequired.into());
    }

    // Take the lock in a separate statement so the lookup sees the preceding commit.
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended(public.ashbal_student_name_key($1, $2, $3), 35))",
        &[&name, &first, &last],
    )
    .await?;
    let collisions = tx
        .query_one(
            "WITH matches AS (
                SELECT public.ashbal_normalize_student_name(father_name) = public.ashbal_normalize_student_name($4) AS same_father,
                       birth_year = $5 AS same_year
                FROM public.ashbal_matching_student_names($1, $2, $3)
             )
             SELECT count(*) > 0, coalesce(bool_or(same_father), false),
                    coalesce(bool_or(same_father AND same_year), false)
             FROM matches",
            &[&name, &first, &last, &father, &year],
        )
        .await?;
    if father.is_none() && collisions.get::<_, bool>(0) {
        return Err(StudentNameError::FatherNameRequired.into());
    }
    if year.is_none() && collisions.get::<_, bool>(1) {
        return Err(StudentNameError::BirthYearRequired.into());
    }
    if collisions.get::<_, bool>(2) {
        return Err(StudentNameError::Duplicate.into());
    }
    Ok(())
}

pub(crate) async fn apply(tx: &Transaction<'_>, path: &str, body: Value) -> Result<Value, Error> {
    let combined = path == "/api/admin/students/enroll";
    if combined {
        strict(&body, &["student", "enrollment"])?;
    }
    let student = if combined {
        body.get("student").ok_or(Error::Invalid)?
    } else {
        &body
    };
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
    ];
    if split {
        keys.extend(["firstName", "lastName"]);
    } else {
        keys.push("name");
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
    let whatsapp = optional_string(student, "whatsapp", 40)?;
    let location = optional_string(student, "location", 200)?;
    let father = optional_father_name(student.get("fatherName"))?;
    let year = validate_birth_year(tx, optional_birth_year(student.get("birthYear"))?).await?;
    let mut enrollment = if combined {
        let value = body.get("enrollment").ok_or(Error::Invalid)?;
        strict(value, &["id", "courseId", "teacherId", "level"])?;
        let course = uuid(value, "courseId")?;
        uuid(value, "id")?;
        tx.query_one(
            "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
            &[&course],
        )
        .await?;
        Some(value.clone())
    } else {
        None
    };
    lock_student_id(tx, id).await?;
    let current = tx
        .query_opt(
            "SELECT teacher_id::text FROM students WHERE id = $1::text::uuid FOR UPDATE",
            &[&id],
        )
        .await?;
    if current.is_none() {
        validate_new_student_name(tx, &name, first, last, father, year).await?;
    } else if split && last.is_none() {
        return Err(Error::Invalid);
    }
    if let Some(teacher) = teacher {
        let old = current
            .as_ref()
            .and_then(|row| row.get::<_, Option<String>>(0));
        if old.as_deref() != Some(teacher) && tx.query_opt("SELECT t.id FROM teachers t JOIN app_accounts a ON a.teacher_id = t.id WHERE t.id = $1::text::uuid AND a.role = 'teacher' AND a.active AND (a.expires_at IS NULL OR a.expires_at > now()) AND t.active AND (t.expires_at IS NULL OR t.expires_at > now()) FOR SHARE OF t, a", &[&teacher]).await?.is_none() { return Err(Error::Invalid) }
    }
    let has_whatsapp = student.get("whatsapp").is_some();
    let has_location = student.get("location").is_some();
    let has_year = student.get("birthYear").is_some();
    let has_father = student.get("fatherName").is_some();
    tx.execute(
        "INSERT INTO students (id, teacher_id, name, group_name, active, first_name, last_name, whatsapp, location, birth_year, father_name)
         VALUES ($1::text::uuid, $2::text::uuid, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (id) DO UPDATE SET teacher_id = EXCLUDED.teacher_id, name = EXCLUDED.name, active = EXCLUDED.active,
            first_name = CASE WHEN EXCLUDED.first_name IS NULL AND students.name = EXCLUDED.name THEN students.first_name ELSE EXCLUDED.first_name END,
            last_name = CASE WHEN EXCLUDED.first_name IS NULL AND students.name = EXCLUDED.name THEN students.last_name ELSE EXCLUDED.last_name END,
            whatsapp = CASE WHEN $12 THEN EXCLUDED.whatsapp ELSE students.whatsapp END,
            location = CASE WHEN $13 THEN EXCLUDED.location ELSE students.location END,
            birth_year = CASE WHEN $14 THEN EXCLUDED.birth_year ELSE students.birth_year END,
            father_name = CASE WHEN $15 THEN EXCLUDED.father_name ELSE students.father_name END",
        &[&id, &teacher, &name, &group, &active, &first, &last, &whatsapp, &location, &year, &father,
          &has_whatsapp, &has_location, &has_year, &has_father],
    ).await?;
    if let Some(ref mut membership) = enrollment {
        membership["studentId"] = json!(id);
        membership["active"] = json!(true);
        crate::catalog::apply(
            tx,
            "/api/admin/enrollments/membership",
            "",
            membership.clone(),
        )
        .await?;
    }
    crate::staff_reads::admin_board(tx)
        .await
        .map_err(Error::Other)
}
