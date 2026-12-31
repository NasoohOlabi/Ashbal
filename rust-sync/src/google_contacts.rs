use crate::{ledger::valid_uuid, writes::Error};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::Transaction;

#[derive(Deserialize)]
struct Client {
    client_id: String,
    client_secret: String,
}

fn config() -> Option<(Client, String, String)> {
    let raw: Value =
        serde_json::from_str(&std::env::var("GOOGLE_CONTACTS_CLIENT_JSON").ok()?).ok()?;
    let client = serde_json::from_value(raw["installed"].clone()).ok()?;
    let token = std::env::var("GOOGLE_CONTACTS_REFRESH_TOKEN").ok()?;
    let email = std::env::var("GOOGLE_CONTACTS_EMAIL").ok()?;
    if token.trim().is_empty() || email.trim().is_empty() {
        return None;
    }
    Some((client, token, email))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Contact {
    student_id: String,
    phone: String,
    account: String,
}

pub(crate) async fn prepare(
    tx: &Transaction<'_>,
    input: Value,
) -> Result<(Contact, String), Error> {
    let contact: Contact = serde_json::from_value(input).map_err(|_| Error::Invalid)?;
    if !valid_uuid(&contact.student_id)
        || !contact.phone.starts_with('+')
        || !(8..=16).contains(&contact.phone.len())
        || !contact.phone[1..].bytes().all(|b| b.is_ascii_digit())
    {
        return Err(Error::Invalid);
    }
    let row=tx.query_opt("SELECT name FROM students WHERE id=$1::text::uuid AND active AND deleted_at IS NULL AND $2 IN (whatsapp, personal_phone, father_phone, mother_phone, other_phone, unspecified_phone)", &[&contact.student_id,&contact.phone]).await?.ok_or(Error::Conflict)?;
    Ok((contact, row.get(0)))
}

pub(crate) fn account() -> Option<String> {
    config().map(|(_, _, email)| email)
}

async fn response(request: reqwest::RequestBuilder) -> Option<Value> {
    request
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()
}

pub(crate) async fn create(contact: Contact, name: String) -> Option<Value> {
    let (client, refresh, email) = config()?;
    if email != contact.account {
        return None;
    }
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .ok()?;
    let auth = response(http.post("https://oauth2.googleapis.com/token").form(&[
        ("grant_type", "refresh_token"),
        ("client_id", &client.client_id),
        ("client_secret", &client.client_secret),
        ("refresh_token", &refresh),
    ]))
    .await?;
    let bearer = auth["access_token"].as_str()?;
    let identity = response(
        http.get("https://openidconnect.googleapis.com/v1/userinfo")
            .bearer_auth(bearer),
    )
    .await?;
    if identity["email_verified"] != true
        || !identity["email"].as_str()?.eq_ignore_ascii_case(&email)
    {
        return None;
    }
    let saved = response(
        http.post("https://people.googleapis.com/v1/people:createContact")
            .bearer_auth(bearer)
            .json(&json!({"names":[{"givenName":name}],"phoneNumbers":[{"value":contact.phone}]})),
    )
    .await?;
    saved["resourceName"].as_str()?;
    Some(json!({"saved":true}))
}
