#[derive(Debug)]
pub(crate) enum StudentNameError {
    LastNameRequired,
    FatherNameRequired,
    BirthYearRequired,
    Duplicate,
}

impl StudentNameError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::LastNameRequired => "student_last_name_required",
            Self::FatherNameRequired => "student_father_name_required",
            Self::BirthYearRequired => "student_birth_year_required",
            Self::Duplicate => "student_name_duplicate",
        }
    }

    pub(crate) fn message(&self) -> &'static str {
        match self {
            Self::LastNameRequired => "Enter the student's last name.",
            Self::FatherNameRequired => "Another student has this name. Enter the father's name.",
            Self::BirthYearRequired => {
                "Another student has this name and father's name. Enter the birth year."
            }
            Self::Duplicate => {
                "A student with this name, father's name and birth year already exists."
            }
        }
    }
}

#[derive(Debug)]
pub(crate) enum Error {
    Invalid,
    Forbidden,
    Conflict,
    NotFound,
    TooLarge,
    StudentName(StudentNameError),
    Other(Box<dyn std::error::Error + Send + Sync>),
}

impl From<StudentNameError> for Error {
    fn from(error: StudentNameError) -> Self {
        Self::StudentName(error)
    }
}

impl From<tokio_postgres::Error> for Error {
    fn from(error: tokio_postgres::Error) -> Self {
        if error
            .code()
            .is_some_and(|code| matches!(code.code(), "23505" | "W0001" | "40001"))
        {
            Self::Conflict
        } else {
            Self::Other(error.into())
        }
    }
}

// Call inside a repeatable-read transaction. A concurrent UPDATE after this
// comparison then raises 40001 instead of silently replacing the newer row.
pub(crate) async fn check_revisions(
    tx: &tokio_postgres::Transaction<'_>,
    path: &str,
    input: &serde_json::Value,
    base: &str,
) -> Result<(), Error> {
    let (table, field) = match path {
        "/api/admin/students" => ("students", "studentId"),
        "/api/admin/teachers/save" => ("teachers", "id"),
        "/api/groups/save" => ("groups", "id"),
        "/api/admin/courses" | "/api/admin/courses/status" | "/api/admin/courses/settings" => {
            ("courses", "id")
        }
        p if p.starts_with("/api/admin/enrollments") => ("course_enrollments", "id"),
        _ => return Err(Error::Invalid),
    };
    let ids = input["ids"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_else(|| std::slice::from_ref(&input[field]));
    let ids = ids
        .iter()
        .map(|id| {
            id.as_str()
                .filter(|v| crate::ledger::valid_uuid(v))
                .ok_or(Error::Invalid)
        })
        .collect::<Result<Vec<_>, _>>()?;
    let revisions: Vec<_> = base.split(',').collect();
    if ids.len() != revisions.len() || revisions.iter().any(|r| r.parse::<u64>().is_err()) {
        return Err(Error::Invalid);
    }
    let revision = if matches!(table, "teachers" | "groups") {
        "saved.xmin::text"
    } else {
        "COALESCE(saved.edit_xid,0)::text"
    };
    let sql = format!(
        "SELECT EXISTS(SELECT FROM unnest($1::text[],$2::text[]) AS expected(id,revision)
        LEFT JOIN {table} AS saved ON saved.id=expected.id::uuid
        WHERE saved.id IS NULL OR {revision}<>expected.revision)"
    );
    if tx
        .query_one(&sql, &[&ids, &revisions])
        .await?
        .get::<_, bool>(0)
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

// Match PostgreSQL encode(sha256(convert_to(..., 'UTF8')), 'hex') for existing receipts.
pub(crate) fn receipt_fingerprint(serialized: &str) -> String {
    use ring::digest::{SHA256, digest};
    use std::fmt::Write;

    let hash = digest(&SHA256, serialized.as_bytes());
    let mut hex = String::with_capacity(64);
    for byte in hash.as_ref() {
        write!(hex, "{byte:02x}").unwrap();
    }
    hex
}

#[test]
fn receipt_fingerprint_preserves_utf8_and_leading_zeroes() {
    assert_eq!(
        receipt_fingerprint(r#"[8,"مرحبا 🐈"]"#),
        "05376d3036f4feef8929fd3c6dc774bcf9a66e767e7be73ae08b412fdb4ab5f3"
    );
}
