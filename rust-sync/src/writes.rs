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
            .is_some_and(|code| matches!(code.code(), "23505" | "W0001"))
        {
            Self::Conflict
        } else {
            Self::Other(error.into())
        }
    }
}
