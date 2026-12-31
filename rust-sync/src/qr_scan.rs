use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::json;
use tokio_postgres::Transaction;

use crate::{access::Grant, automatic_enrollment, ledger, ledger_writes, writes::Error};

pub(crate) struct ScanOutcome {
    pub outcome: &'static str,
    pub student_id: Option<String>,
    pub student_name: Option<String>,
    pub status: Option<String>,
}

pub(crate) enum ScanMode {
    Record,
    Submit,
    Revalidate,
}

enum StudentSelector<'a> {
    Card(&'a str),
    Id(&'a str),
}

fn unavailable() -> ScanOutcome {
    ScanOutcome {
        outcome: "unavailable",
        student_id: None,
        student_name: None,
        status: None,
    }
}

// The caller must authenticate and reload the writable staff grant in this transaction.
// It must also serialize session sequence/replay and commit before replying.
pub(crate) async fn scan(
    tx: &Transaction<'_>,
    grant: &Grant,
    course_id: &str,
    date: &str,
    qr: &str,
    mode: ScanMode,
) -> Result<ScanOutcome, Error> {
    let Some(encoded) = qr.strip_prefix("ABQ1.") else {
        return Ok(unavailable());
    };
    if encoded.len() != 22 {
        return Ok(unavailable());
    }
    let Ok(bytes) = URL_SAFE_NO_PAD.decode(encoded) else {
        return Ok(unavailable());
    };
    if bytes.len() != 16 || URL_SAFE_NO_PAD.encode(&bytes) != encoded {
        return Ok(unavailable());
    }
    process(tx, grant, course_id, date, StudentSelector::Card(qr), mode).await
}

pub(crate) async fn approve(
    tx: &Transaction<'_>,
    grant: &Grant,
    course_id: &str,
    date: &str,
    student_id: &str,
) -> Result<bool, Error> {
    let outcome = process(
        tx,
        grant,
        course_id,
        date,
        StudentSelector::Id(student_id),
        ScanMode::Record,
    )
    .await?;
    Ok(outcome.outcome == "saved")
}

async fn process(
    tx: &Transaction<'_>,
    grant: &Grant,
    course_id: &str,
    date: &str,
    selector: StudentSelector<'_>,
    mode: ScanMode,
) -> Result<ScanOutcome, Error> {
    if grant.is_student() || !grant.can_read() || !grant.can_write() || grant.requires_setup() {
        return Err(Error::Forbidden);
    }
    if !ledger::valid_uuid(course_id) || !ledger::date(date) {
        return Err(Error::Invalid);
    }
    let (student_id, card) = match selector {
        StudentSelector::Card(token) => {
            let Some(row) = tx
                .query_opt("SELECT id::text FROM students WHERE qr_token=$1", &[&token])
                .await?
            else {
                return Ok(unavailable());
            };
            (row.get::<_, String>(0), Some(token))
        }
        StudentSelector::Id(id) => (id.to_owned(), None),
    };
    ledger_writes::lock_students(tx, &[&student_id]).await?;
    // Recheck the token after the lock so a concurrent card replacement cannot use an old card.
    let Some(student) = tx.query_opt(
        "SELECT name, first_name, last_name,
                public.ashbal_student_name_qualifier(id, name, first_name, last_name, father_name, birth_year) AS qualifier
         FROM students WHERE id=$1::text::uuid AND active AND ($2 OR teacher_id=$3::text::uuid)
           AND ($4::text IS NULL OR qr_token=$4) FOR SHARE",
        &[&student_id, &grant.all_students(), &grant.id(), &card],
    ).await? else { return Ok(unavailable()) };
    let name = crate::student_names::qualified_student_name(&student, student.get("name"));
    let membership = tx.query_opt("SELECT id::text,active FROM course_enrollments WHERE course_id=$1::text::uuid AND student_id=$2::text::uuid FOR SHARE", &[&course_id, &student_id]).await?;
    let Some(course) = tx.query_opt("SELECT open,requires_enrollment,ashbal_provisional_enrollment(id,$2::text::uuid)::text AS provisional FROM courses WHERE id=$1::text::uuid FOR SHARE", &[&course_id, &student_id]).await? else { return Ok(unavailable()) };
    if !course.get::<_, bool>("open") {
        return Ok(unavailable());
    }
    let enrollment = match membership {
        Some(row) if row.get::<_, bool>("active") => row.get::<_, String>("id"),
        Some(_) => return Ok(unavailable()),
        None if !course.get::<_, bool>("requires_enrollment") => {
            course.get::<_, String>("provisional")
        }
        None => return Ok(unavailable()),
    };
    if matches!(mode, ScanMode::Revalidate) {
        return Ok(ScanOutcome {
            outcome: "eligible",
            student_id: Some(student_id),
            student_name: Some(name),
            status: None,
        });
    }
    let payload = json!({"kind":"attendance","studentId":student_id,"enrollmentId":enrollment,"date":date,"status":"present"});
    let current = ledger_writes::sync_version(tx, &payload).await?;
    let status = current.get("status").and_then(|v| v.as_str());
    let outcome = match status {
        Some("present") => "already_present",
        Some("absent" | "excused") => "already_marked",
        Some(_) => return Err(Error::Invalid),
        None if matches!(mode, ScanMode::Submit) => "submitted",
        None => {
            automatic_enrollment::materialize(tx, &student_id, &enrollment).await?;
            let row = tx.query_one("SELECT gen_random_uuid()::text AS id, to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS time", &[]).await?;
            let event = json!({"id":row.get::<_, String>("id"),"clientTime":row.get::<_, String>("time"),"payload":payload});
            ledger_writes::insert(tx, grant, &event, &payload, false, None).await?;
            "saved"
        }
    };
    Ok(ScanOutcome {
        outcome,
        student_id: Some(student_id),
        student_name: Some(name),
        status: status.map(str::to_owned),
    })
}
