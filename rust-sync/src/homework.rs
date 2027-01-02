mod model;
mod presets;
mod programs;
mod report;
mod reports;
mod standings;
#[cfg(test)]
mod tests;

use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio_postgres::Transaction;

use crate::{access::Grant, ledger, writes::Error};

pub(super) const READ_PATHS: &[&str] = &[
    "/api/homework/mine",
    "/api/homework/day",
    "/api/homework/reviews",
    "/api/homework/summary",
    "/api/homework/notifications",
    "/api/homework/standings",
    "/api/homework/programs",
];
pub(super) const WRITE_PATHS: &[&str] = &[
    "/api/homework/draft",
    "/api/homework/submit",
    "/api/homework/decisions",
    "/api/homework/notifications/read",
    "/api/homework/programs/preview",
    "/api/homework/programs/confirm",
];

pub(super) async fn installed(tx: &Transaction<'_>) -> Result<bool, Error> {
    Ok(tx
        .query_one(
            "SELECT to_regclass('public.homework_occurrences') IS NOT NULL",
            &[],
        )
        .await?
        .get(0))
}

pub(super) async fn request(
    tx: &mut Transaction<'_>,
    grant: &Grant,
    actor: &str,
    path: &str,
    query: &str,
    body: &[u8],
) -> Result<Value, Error> {
    let tail = path.strip_prefix("/api/homework/").ok_or(Error::NotFound)?;
    if !grant.can_read() || !grant.has_browser_scope() {
        return Err(Error::Forbidden);
    }
    if !installed(tx).await? {
        return Err(Error::NotFound);
    }
    if tail == "standings" {
        return standings::read(tx, grant, query).await;
    }
    if grant.is_student() {
        return match tail {
            "mine" => reports::mine(tx, grant, query).await,
            "day" => reports::day(tx, grant, query).await,
            "draft" => reports::save_draft(tx, grant, parse(body)?).await,
            "submit" => reports::submit(tx, grant, actor, parse(body)?).await,
            _ => Err(Error::Forbidden),
        };
    }
    match tail {
        "reviews" | "notifications" => reports::reviews(tx, grant, actor, tail, query).await,
        "summary" => reports::summary(tx, grant, query).await,
        "decisions" if grant.can_write() => {
            reports::decisions(tx, grant, actor, parse(body)?).await
        }
        "notifications/read" => reports::acknowledge(tx, grant, actor, parse(body)?).await,
        "programs" if grant.is_admin() => programs::list(tx).await,
        "programs/preview" if grant.is_admin() && grant.can_write() => {
            programs::propose(tx, actor, parse(body)?, false).await
        }
        "programs/confirm" if grant.is_admin() && grant.can_write() => {
            programs::confirm(tx, actor, parse(body)?, false).await
        }
        _ => Err(Error::Forbidden),
    }
}

pub(super) async fn assistant(
    tx: &mut Transaction<'_>,
    actor: &str,
    name: &str,
    args: Value,
) -> Result<Value, Error> {
    match name {
        "list_homework_programs" => {
            programs::assistant_catalog(
                tx,
                actor,
                serde_json::from_value(args).map_err(|_| Error::Invalid)?,
            )
            .await
        }
        "preview_homework_program" => {
            let candidate =
                serde_json::from_value(args["candidate"].clone()).map_err(|_| Error::Invalid)?;
            programs::propose(tx, actor, candidate, true).await
        }
        "get_homework_preview" => {
            programs::preview_for(tx, actor, args["proposal"].as_str().ok_or(Error::Invalid)?).await
        }
        "confirm_homework_program" => {
            let confirmation: programs::Confirmation = stored(args)?;
            let proposal = confirmation.proposal.clone();
            let result = programs::confirm(tx, actor, confirmation, true).await;
            match result {
                Ok(result) => {
                    Ok(serde_json::json!({"proposal":proposal,"saved":true,"result":result}))
                }
                Err(Error::Conflict | Error::Forbidden | Error::NotFound) => {
                    Ok(serde_json::json!({"proposal":proposal,"saved":false}))
                }
                Err(error) => Err(error),
            }
        }
        "list_student_homework" => reports::assistant_list(tx, args).await,
        "clear_student_homework" => {
            let savepoint = tx.transaction().await?;
            match reports::assistant_clear(&savepoint, actor, args).await {
                Ok(result) => {
                    savepoint.commit().await?;
                    Ok(result)
                }
                Err(Error::Conflict | Error::Forbidden | Error::NotFound) => {
                    savepoint.rollback().await?;
                    Ok(serde_json::json!({"cleared": false}))
                }
                Err(error) => {
                    savepoint.rollback().await?;
                    Err(error)
                }
            }
        }
        _ => Err(Error::Forbidden),
    }
}

fn parse<T: DeserializeOwned>(body: &[u8]) -> Result<T, Error> {
    serde_json::from_slice(body).map_err(|_| Error::Invalid)
}

fn stored<T: DeserializeOwned>(value: Value) -> Result<T, Error> {
    serde_json::from_value(value).map_err(|error| Error::Other(error.into()))
}

fn uuid(value: &str) -> Result<&str, Error> {
    ledger::valid_uuid(value)
        .then_some(value)
        .ok_or(Error::Invalid)
}

fn date(value: &str) -> Result<&str, Error> {
    (ledger::date(value) && &value[..4] != "0000")
        .then_some(value)
        .ok_or(Error::Invalid)
}

fn query<T: DeserializeOwned>(query: &str) -> Result<T, Error> {
    let mut fields = serde_json::Map::new();
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        if fields
            .insert(key.into_owned(), Value::String(value.into_owned()))
            .is_some()
        {
            return Err(Error::Invalid);
        }
    }
    serde_json::from_value(Value::Object(fields)).map_err(|_| Error::Invalid)
}
