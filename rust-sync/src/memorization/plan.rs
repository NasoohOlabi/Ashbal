use super::*;
use std::collections::HashMap;

// One-based Madani mushaf page boundaries, plus the exclusive end.
const START: [usize; 31] = [
    1, 22, 42, 62, 82, 102, 121, 142, 162, 182, 202, 222, 242, 262, 282, 302, 322, 342, 362, 382,
    402, 422, 442, 462, 482, 502, 522, 542, 562, 582, 605,
];

pub(crate) struct Plan {
    pub page: Option<usize>,
    pub pending: Option<Value>,
}

fn calculate(history: &[(usize, bool, String)], choices: &HashMap<String, bool>) -> Plan {
    let mut done = [false; 605];
    let mut active = None;
    let mut ascending = false;
    let mut pending = None;
    let mut run = Vec::new();
    let mut last_amma = 0;
    for (page, partial, id) in history {
        let p = *page;
        let j = START.partition_point(|&start| start <= p) - 1;
        if active.is_none() {
            active = Some(j);
            ascending = j == 0;
        }
        if j == 29 {
            last_amma = p;
        }
        if !partial {
            done[p] = true;
            if run.last().is_some_and(|&prev: &usize| {
                prev.abs_diff(p) != 1 || prev < START[j] || prev >= START[j + 1]
            }) {
                run.clear();
            }
            run.push(p);
            if run.len() == 3 && active != Some(j) {
                active = Some(j);
                pending = None;
                ascending = match j {
                    0 => true,
                    29 => false,
                    _ => *choices.get(id).unwrap_or_else(|| {
                        pending = Some(json!({"juz":j+1,"anchor":id}));
                        &false
                    }),
                };
            }
        }
        // Advance immediately on completion so the next ordinary run isn't a jump.
        let current = active.unwrap();
        if (START[current]..START[current + 1]).all(|n| done[n]) && pending.is_none() {
            active = (1..30)
                .map(|offset| {
                    if ascending {
                        (current + offset) % 30
                    } else {
                        (current + 30 - offset) % 30
                    }
                })
                .find(|&k| (START[k]..START[k + 1]).any(|n| !done[n]));
        }
    }
    let page = match active {
        None if history.is_empty() => Some(604),
        None => None,
        Some(29) if done[604] || last_amma == 0 => (582..=604).rev().find(|&n| !done[n]),
        Some(29) => (last_amma..=604).find(|&n| !done[n]),
        Some(j) => (START[j]..START[j + 1]).find(|&n| !done[n]),
    };
    Plan { page, pending }
}

pub(crate) async fn read(
    tx: &Transaction<'_>,
    student: &str,
    grant: &Grant,
) -> Result<Plan, Error> {
    let rows=tx.query("WITH effective AS (
        SELECT DISTINCT ON ((payload->>'page')::int) id::text, (payload->>'page')::int AS page, payload, sequence, enrollment_id
        FROM events WHERE student_id=$1::text::uuid AND payload->>'kind' IN ('memorization','memorization_correction')
        ORDER BY (payload->>'page')::int, sequence DESC)
        SELECT page, payload->>'partial' IS NOT DISTINCT FROM 'true', id FROM effective
        WHERE page BETWEEN 1 AND 604 AND payload->>'removed' IS DISTINCT FROM 'true'
        AND (NOT $2 OR enrollment_id IS NULL OR EXISTS (
            SELECT FROM course_enrollments e JOIN courses c ON c.id=e.course_id
            WHERE e.id=effective.enrollment_id AND c.visible_to_parents))
        ORDER BY sequence", &[&student,&grant.is_student()]).await?;
    let history: Vec<_> = rows
        .iter()
        .map(|r| (r.get::<_, i32>(0) as usize, r.get(1), r.get(2)))
        .collect();
    let choices=tx.query("SELECT payload->>'anchor',payload->>'direction'='ascending' FROM events WHERE student_id=$1::text::uuid AND payload->>'kind'='memorization_direction' ORDER BY sequence",&[&student]).await?.iter().map(|r|(r.get(0),r.get(1))).collect();
    Ok(calculate(&history, &choices))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn suggest(pages: impl IntoIterator<Item = usize>) -> Option<usize> {
        calculate(
            &pages
                .into_iter()
                .map(|p| (p, false, p.to_string()))
                .collect::<Vec<_>>(),
            &HashMap::new(),
        )
        .page
    }
    #[test]
    fn curriculum() {
        assert_eq!(suggest([]), Some(604));
        assert_eq!(suggest([600]), Some(601));
        assert_eq!(suggest(600..=604), Some(599));
        assert_eq!(suggest((582..=604).rev()), Some(562));
        assert_eq!(suggest((562..=604).rev()), Some(542));
        assert_eq!(suggest((542..=604).rev()), Some(522));
        assert_eq!(suggest([570, 571, 572]), Some(562));
        assert_eq!(suggest((562..=581).filter(|&p| p != 570)), Some(570));
        assert_eq!(suggest([604, 1, 2]), Some(603));
        assert_eq!(suggest([604, 1, 2, 3]), Some(4));
        assert_eq!(suggest(1..=21), Some(22));
        assert_eq!(suggest(1..=604), None);
        assert_eq!(
            calculate(&[(570, true, String::new())], &HashMap::new()).page,
            Some(562)
        );
    }
    #[test]
    fn unusual_switch() {
        let history: Vec<_> = std::iter::once(604)
            .chain(82..102)
            .map(|p| (p, false, p.to_string()))
            .collect();
        assert!(calculate(&history[..4], &HashMap::new()).pending.is_some());
        for (up, page) in [(true, 102), (false, 62)] {
            let plan = calculate(&history, &HashMap::from([("84".into(), up)]));
            assert_eq!(plan.page, Some(page));
            assert!(plan.pending.is_none());
        }
    }
}
