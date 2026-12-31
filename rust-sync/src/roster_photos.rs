use axum::{extract::Query, http::Uri};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::Transaction;

use crate::{auth_profile, ledger::valid_uuid, writes::Error};

#[cfg(test)]
mod tests;

pub(crate) const READ_PATH: &str = "/api/roster-photos";
pub(crate) const WRITE_PATH: &str = "/api/admin/roster-photos";
pub(crate) const MAX_BODY_LENGTH: usize = auth_profile::MAX_IMAGE_LENGTH + 1024;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Student,
    Teacher,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Lookup {
    kind: Kind,
    id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    kind: Kind,
    id: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    image: Option<String>,
}

impl Change {
    fn parse(bytes: &[u8]) -> Result<Self, Error> {
        let change: Self = serde_json::from_slice(bytes).map_err(|_| Error::Invalid)?;
        if !valid_uuid(&change.id)
            || change
                .image
                .as_deref()
                .is_some_and(|image| !auth_profile::image_valid(image))
        {
            return Err(Error::Invalid);
        }
        Ok(change)
    }
}

pub(crate) async fn read(tx: &Transaction<'_>, uri: &Uri, admin: bool) -> Result<Value, Error> {
    let Query(lookup) = Query::<Lookup>::try_from_uri(uri).map_err(|_| Error::Invalid)?;
    if matches!(lookup.kind, Kind::Teacher) && !admin {
        return Err(Error::Forbidden);
    }
    if let Some(id) = lookup.id {
        if !valid_uuid(&id) {
            return Err(Error::Invalid);
        }
        let row = match lookup.kind {
            Kind::Student => {
                tx.query_opt(
                    "SELECT roster_photo FROM public.students WHERE id=$1::text::uuid AND ($2 OR deleted_at IS NULL)",
                    &[&id, &admin],
                )
                .await?
            }
            Kind::Teacher => {
                tx.query_opt(
                    "SELECT roster_photo FROM public.teachers WHERE id=$1::text::uuid AND archived_at IS NULL",
                    &[&id],
                )
                .await?
            }
        };
        let image = row.and_then(|row| row.get::<_, Option<String>>(0));
        return Ok(json!({ "image": image }));
    }
    let rows = match lookup.kind {
        Kind::Student => {
            tx.query(
                "SELECT id::text FROM public.students WHERE roster_photo IS NOT NULL AND ($1 OR deleted_at IS NULL) ORDER BY id",
                &[&admin],
            )
            .await?
        }
        Kind::Teacher => {
            tx.query(
                "SELECT id::text FROM public.teachers WHERE roster_photo IS NOT NULL AND archived_at IS NULL ORDER BY id",
                &[],
            )
            .await?
        }
    };
    let ids: Vec<String> = rows.into_iter().map(|row| row.get(0)).collect();
    Ok(json!({ "ids": ids }))
}

pub(crate) async fn write(tx: &Transaction<'_>, bytes: &[u8]) -> Result<Value, Error> {
    let Change { kind, id, image } = Change::parse(bytes)?;
    let sql = match kind {
        Kind::Student => "UPDATE public.students SET roster_photo=$2 WHERE id=$1::text::uuid",
        Kind::Teacher => {
            "UPDATE public.teachers SET roster_photo=$2 WHERE id=$1::text::uuid AND archived_at IS NULL"
        }
    };
    if tx.execute(sql, &[&id, &image]).await? == 0 {
        return Err(Error::NotFound);
    }
    Ok(json!({ "ok": true }))
}
