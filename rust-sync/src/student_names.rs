use crate::ledger::js_trim;
use tokio_postgres::Row;

pub(crate) fn qualified_student_name(row: &Row, name: String) -> String {
    format_student_name(
        name,
        row.get::<_, Option<&str>>("first_name"),
        row.get::<_, Option<&str>>("last_name"),
        row.get::<_, Option<&str>>("qualifier"),
    )
}

fn legacy_father(name: &str) -> Option<(&str, &str)> {
    let (base, father) = name.strip_suffix(')')?.rsplit_once('(')?;
    let trimmed = js_trim(base);
    (trimmed.len() < base.len() && !father.contains(['(', ')']))
        .then_some((trimmed, js_trim(father)))
}

fn legacy_name_parts(name: &str) -> (&str, &str) {
    let Some((first, last)) = name.rsplit_once(' ') else {
        return (name, "");
    };
    // Older records may only have a full name. Keep common Syrian family-name prefixes together.
    if let Some((given, "أبو" | "ابو" | "أبي" | "ابي" | "آل")) = first.rsplit_once(' ')
    {
        return (given, &name[given.len() + 1..]);
    }
    (first, last)
}

fn format_student_name(
    name: String,
    first: Option<&str>,
    last: Option<&str>,
    qualifier: Option<&str>,
) -> String {
    let legacy = legacy_father(&name);
    let qualifier = js_trim(qualifier.unwrap_or_default());
    if legacy.is_none() && qualifier.is_empty() {
        return name;
    }
    let (base, stored_father) = legacy.unwrap_or((&name, ""));
    let words = |value: &str| value.split_whitespace().collect::<Vec<_>>().join(" ");
    let base = words(base);
    let (label, tail) = qualifier.rsplit_once(',').unwrap_or(("", qualifier));
    let tail = js_trim(tail);
    let year = (tail.len() == 4 && tail.bytes().all(|byte| byte.is_ascii_digit())).then_some(tail);
    let father = js_trim(if year.is_some() { label } else { qualifier });
    let father = if father.is_empty() {
        stored_father
    } else {
        father
    };
    let first = first.map(js_trim).unwrap_or_default();
    let last = last.map(js_trim).unwrap_or_default();
    let last = legacy_father(last).map_or(last, |(base, _)| base);
    let (first, last) =
        if !first.is_empty() && !last.is_empty() && words(&format!("{first} {last}")) == base {
            (first, last)
        } else {
            legacy_name_parts(&base)
        };
    let mut display = [first, father, last]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if let Some(year) = year {
        display.push_str(", ");
        display.push_str(year);
    }
    display
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_structured_and_legacy_names_in_syrian_order() {
        for (name, first, last, qualifier, expected) in [
            (
                "عبد النور آل المثال",
                Some("عبد النور"),
                Some("آل المثال"),
                Some("أبو المثال, 2011"),
                "عبد النور أبو المثال آل المثال, 2011",
            ),
            (
                "طالب أبو المثال (والد الطالب)",
                None,
                None,
                None,
                "طالب والد الطالب أبو المثال",
            ),
            (
                "Sample Family (Old Parent)",
                Some("Sample"),
                Some("Family (Old Parent)"),
                Some("2005"),
                "Sample Old Parent Family, 2005",
            ),
            (
                "Sample Family",
                None,
                None,
                Some("2005"),
                "Sample Family, 2005",
            ),
            ("Sample", None, None, Some("Parent"), "Sample Parent"),
            ("Sample Family", None, None, None, "Sample Family"),
        ] {
            assert_eq!(
                format_student_name(name.into(), first, last, qualifier),
                expected
            );
        }
    }
}
