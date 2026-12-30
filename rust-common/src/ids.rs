//! Validated string values for domain boundaries. UUIDs normalize to lowercase.
//! Use the borrowed validators for existing wire values that must retain their spelling.
//!
//! ```compile_fail,E0308
//! use ashbal_common::ids::{CourseId, StudentId};
//! fn enroll(student: StudentId, course: CourseId) {}
//! fn swapped(student: StudentId, course: CourseId) {
//!     enroll(course, student);
//! }
//! ```

use std::{fmt, str::FromStr};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IdError {
    InvalidUuid,
    InvalidDate,
}

impl fmt::Display for IdError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidUuid => "expected a canonical UUID",
            Self::InvalidDate => "expected a valid YYYY-MM-DD date",
        })
    }
}

impl std::error::Error for IdError {}

/// Match the ledger UUID grammar, including the nil and lowercase max sentinels.
pub fn valid_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    (s == "00000000-0000-0000-0000-000000000000" || s == "ffffffff-ffff-ffff-ffff-ffffffffffff")
        || b.len() == 36
            && b.iter().enumerate().all(|(i, c)| {
                if [8, 13, 18, 23].contains(&i) {
                    *c == b'-'
                } else {
                    c.is_ascii_hexdigit()
                }
            })
            && matches!(b[14], b'1'..=b'8')
            && matches!(b[19], b'8' | b'9' | b'a' | b'b' | b'A' | b'B')
}

/// Check a four-digit proleptic Gregorian date without allocating.
pub fn valid_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10
        || b[4] != b'-'
        || b[7] != b'-'
        || !b
            .iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
    {
        return false;
    }
    let year: u32 = s[0..4].parse().unwrap_or(0);
    let month: usize = s[5..7].parse().unwrap_or(0);
    let day: u32 = s[8..10].parse().unwrap_or(0);
    let days = [
        0,
        31,
        if year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400)) {
            29
        } else {
            28
        },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    month > 0 && month <= 12 && day > 0 && day <= days[month]
}

fn parse_uuid(mut value: String) -> Result<String, IdError> {
    if !valid_uuid(&value) {
        return Err(IdError::InvalidUuid);
    }
    value.make_ascii_lowercase();
    Ok(value)
}

fn parse_date(value: String) -> Result<String, IdError> {
    valid_date(&value)
        .then_some(value)
        .ok_or(IdError::InvalidDate)
}

macro_rules! string_type {
    ($name:ident, $parse:ident) => {
        #[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
        #[repr(transparent)]
        pub struct $name(String);

        impl $name {
            pub fn parse(value: impl Into<String>) -> Result<Self, IdError> {
                $parse(value.into()).map(Self)
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }

            pub fn into_inner(self) -> String {
                self.0
            }
        }

        impl FromStr for $name {
            type Err = IdError;

            fn from_str(value: &str) -> Result<Self, Self::Err> {
                Self::parse(value)
            }
        }

        impl TryFrom<String> for $name {
            type Error = IdError;

            fn try_from(value: String) -> Result<Self, Self::Error> {
                Self::parse(value)
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(self.as_str())
            }
        }
    };
}

string_type!(StudentId, parse_uuid);
string_type!(CourseId, parse_uuid);
string_type!(EnrollmentId, parse_uuid);
string_type!(GroupId, parse_uuid);
string_type!(EventId, parse_uuid);
string_type!(TeacherId, parse_uuid);
string_type!(IsoDate, parse_date);

#[cfg(test)]
mod tests {
    use super::*;
    use std::{any::TypeId, collections::HashSet};

    const UUID: &str = "123e4567-e89b-42d3-a456-426614174000";

    #[test]
    fn domain_types_are_distinct_and_round_trip_as_strings() {
        let types = [
            TypeId::of::<StudentId>(),
            TypeId::of::<CourseId>(),
            TypeId::of::<EnrollmentId>(),
            TypeId::of::<GroupId>(),
            TypeId::of::<EventId>(),
            TypeId::of::<TeacherId>(),
            TypeId::of::<IsoDate>(),
            TypeId::of::<String>(),
        ];
        assert_eq!(HashSet::from(types).len(), types.len());
        assert_eq!(StudentId::parse(UUID).unwrap().as_str(), UUID);
        assert_eq!(CourseId::parse(UUID).unwrap().into_inner(), UUID);
        assert_eq!(UUID.parse::<EnrollmentId>().unwrap().to_string(), UUID);
        assert_eq!(GroupId::try_from(UUID.to_owned()).unwrap().as_str(), UUID);
        assert_eq!(EventId::parse(UUID).unwrap().to_string(), UUID);
        assert_eq!(TeacherId::parse(UUID).unwrap().into_inner(), UUID);
    }

    #[test]
    fn uuid_case_is_normalized_before_comparison_and_hashing() {
        let lower = StudentId::parse(UUID).unwrap();
        let upper = StudentId::parse(UUID.to_ascii_uppercase()).unwrap();
        assert_eq!(upper.as_str(), UUID);
        assert_eq!(lower, upper);
        assert!(HashSet::from([lower.clone()]).contains(&upper));
        assert!(lower < StudentId::parse("123e4567-e89b-42d3-a456-426614174001").unwrap());
    }

    #[test]
    fn accepts_ledger_sentinels_and_uuid_version_and_variant_boundaries() {
        for value in [
            "00000000-0000-0000-0000-000000000000",
            "ffffffff-ffff-ffff-ffff-ffffffffffff",
            "123e4567-e89b-12d3-8456-426614174000",
            "123e4567-e89b-82d3-B456-426614174000",
        ] {
            assert!(EventId::parse(value).is_ok(), "{value}");
        }
    }

    #[test]
    fn rejects_bad_uuid_shape_hex_version_and_variant() {
        for value in [
            "",
            "123e4567e89b42d3a456426614174000",
            "123e4567_e89b-42d3-a456-426614174000",
            "123e4567-e89b-42d3-a456-42661417400g",
            "123e4567-e89b-02d3-a456-426614174000",
            "123e4567-e89b-92d3-a456-426614174000",
            "123e4567-e89b-42d3-7456-426614174000",
            "123e4567-e89b-42d3-c456-426614174000",
            " 123e4567-e89b-42d3-a456-426614174000",
            "123e4567-e89b-42d3-a456-4266141740é",
        ] {
            assert_eq!(
                StudentId::parse(value),
                Err(IdError::InvalidUuid),
                "{value}"
            );
        }
    }

    #[test]
    fn dates_round_trip_and_sort_chronologically() {
        let dates = [
            "0000-02-29",
            "1900-02-28",
            "2000-02-29",
            "2024-02-29",
            "2024-04-30",
            "9999-12-31",
        ];
        let parsed = dates.map(|value| IsoDate::parse(value).unwrap());
        assert!(parsed.is_sorted());
        assert_eq!(parsed.map(IsoDate::into_inner), dates);
    }

    #[test]
    fn rejects_invalid_calendar_dates_and_noncanonical_text() {
        for value in [
            "",
            "1900-02-29",
            "2100-02-29",
            "2025-02-29",
            "2024-02-30",
            "2026-04-31",
            "2026-01-00",
            "2026-01-32",
            "2026-00-01",
            "2026-13-01",
            "2026-1-01",
            "2026-01-1",
            "2026/01/01",
            "2026-01-01 ",
            "2026-01-01T00:00:00Z",
            "202é01-01",
        ] {
            assert_eq!(IsoDate::parse(value), Err(IdError::InvalidDate), "{value}");
        }
    }
}
