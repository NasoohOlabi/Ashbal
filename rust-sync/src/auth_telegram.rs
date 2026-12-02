use base64::{
    Engine as _,
    engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD},
};
use ring::{
    rand::{SecureRandom, SystemRandom},
    signature::{ED25519, UnparsedPublicKey},
};
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    time::{SystemTime, UNIX_EPOCH},
};
use tokio_postgres::{Client, Transaction};

use crate::{
    auth_browser,
    auth_sign_in::{self, SignInError, SignInOutcome},
    device_sessions::Account,
    telegram_student,
};

pub(crate) const PREFIX: &str = "wartaq:telegram-web:";
// https://core.telegram.org/bots/webapps#validating-data-for-third-party-use
const TELEGRAM_PRODUCTION_KEY: [u8; 32] = [
    0xe7, 0xbf, 0x03, 0xa2, 0xfa, 0x46, 0x02, 0xaf, 0x45, 0x80, 0x70, 0x3d, 0x88, 0xdd, 0xa5, 0xbb,
    0x59, 0xf3, 0x2e, 0xd8, 0xb0, 0x2a, 0x56, 0xc1, 0x87, 0xfe, 0x7d, 0x34, 0xca, 0xed, 0x24, 0x2d,
];

#[derive(Clone, Copy)]
pub(crate) struct Bot {
    id: u64,
    key: [u8; 32],
}

impl Bot {
    pub(crate) fn configured(worker_secret: Option<&str>) -> Option<Self> {
        worker_secret.filter(|value| !value.is_empty())?;
        Some(Self {
            id: telegram_id(&std::env::var("TELEGRAM_MINI_APP_BOT_ID").ok()?)?,
            key: TELEGRAM_PRODUCTION_KEY,
        })
    }

    fn identifier(self, user_id: u64) -> String {
        format!("{PREFIX}{}:{user_id}", self.id)
    }

    pub(crate) fn actor(self, init_data: &str) -> Option<u64> {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs();
        self.verify(init_data, now)
    }

    fn verify(self, init_data: &str, now: u64) -> Option<u64> {
        if init_data.len() > 8192 {
            return None;
        }
        let mut fields = BTreeMap::new();
        for (key, value) in url::form_urlencoded::parse(init_data.as_bytes()) {
            if key.is_empty()
                || !key
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
                || value.contains(['\n', '\r'])
                || fields.insert(key, value).is_some()
            {
                return None;
            }
        }
        fields.remove("hash");
        let encoded = fields.remove("signature")?;
        let signature = URL_SAFE_NO_PAD
            .decode(encoded.as_bytes())
            .or_else(|_| URL_SAFE.decode(encoded.as_bytes()))
            .ok()?;
        let date = fields.get("auth_date")?.parse::<u64>().ok()?;
        if !(now.saturating_sub(300)..=now.saturating_add(5)).contains(&date) {
            return None;
        }
        let mut message = format!("{}:WebAppData", self.id);
        for (key, value) in &fields {
            message.push_str(&format!("\n{key}={value}"));
        }
        UnparsedPublicKey::new(&ED25519, self.key)
            .verify(message.as_bytes(), &signature)
            .ok()?;
        let user: User = serde_json::from_str(fields.get("user")?).ok()?;
        (valid_id(user.id) && !user.is_bot).then_some(user.id)
    }
}

#[derive(Deserialize)]
struct User {
    id: u64,
    #[serde(default)]
    is_bot: bool,
}

fn valid_id(id: u64) -> bool {
    (1..(1 << 52)).contains(&id)
}

fn telegram_id(value: &str) -> Option<u64> {
    if value.starts_with('0') || !value.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    value.parse().ok().filter(|&id| valid_id(id))
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    deny_unknown_fields,
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Action {
    Begin { init_data: String },
    Finish { attempt: String },
    Cancel { attempt: String },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Contact {
    telegram_user_id: String,
    phone: String,
    message_date: i64,
}

pub(crate) struct Attempt {
    identifier: String,
    hash: String,
}

impl Attempt {
    pub(crate) fn parse(bot: Bot, proof: &str) -> Option<Self> {
        let (actor, secret) = proof.split_once('.')?;
        let actor = telegram_id(actor)?;
        if secret.len() != 43 || URL_SAFE_NO_PAD.decode(secret).ok()?.len() != 32 {
            return None;
        }
        Some(Self {
            identifier: bot.identifier(actor),
            hash: telegram_student::hash(secret.as_bytes()),
        })
    }
}

pub(crate) async fn begin(
    db: &mut Client,
    bot: Bot,
    actor: u64,
) -> Result<Option<String>, SignInError> {
    let identifier = bot.identifier(actor);
    let tx = db.transaction().await?;
    // The verification table has an identifier index, without a unique constraint.
    tx.execute(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        &[&identifier],
    )
    .await?;
    tx.execute(
        r#"DELETE FROM neon_auth.verification WHERE identifier = $1 AND "expiresAt" <= statement_timestamp()"#,
        &[&identifier],
    ).await?;
    if tx
        .query_opt(
            "SELECT 1 FROM neon_auth.verification WHERE identifier = $1",
            &[&identifier],
        )
        .await?
        .is_some()
    {
        return Ok(None);
    }
    let mut random = [0; 32];
    SystemRandom::new()
        .fill(&mut random)
        .map_err(|_| SignInError::Random)?;
    let secret = URL_SAFE_NO_PAD.encode(random);
    let hash = telegram_student::hash(secret.as_bytes());
    // Telegram dates use whole seconds, so contact dates in the attempt's
    // creation second are valid. Expiry aligns to the next attempt's boundary.
    tx.execute(
        r#"INSERT INTO neon_auth.verification (identifier, value, "createdAt", "updatedAt", "expiresAt")
           VALUES ($1, $2, statement_timestamp(), statement_timestamp(),
                   date_trunc('second', statement_timestamp()) + interval '121 seconds')"#,
        &[&identifier, &hash],
    ).await?;
    tx.commit().await?;
    Ok(Some(format!("{actor}.{secret}")))
}

pub(crate) async fn approve(
    db: &Client,
    bot: Bot,
    contact: Contact,
) -> Result<bool, tokio_postgres::Error> {
    let Some(actor) = telegram_id(&contact.telegram_user_id) else {
        return Ok(false);
    };
    let Some(phone) = contact_phone(&contact.phone) else {
        return Ok(false);
    };
    // Bound the conversion to a range Postgres can represent, even for malformed input.
    if !(1..=253_402_300_799).contains(&contact.message_date) {
        return Ok(false);
    }
    let identifier = bot.identifier(actor);
    let approved = db.execute(
        r#"UPDATE neon_auth.verification
           SET value = value || ':' || $2, "updatedAt" = greatest("createdAt", to_timestamp($3::bigint))
           WHERE identifier = $1 AND "expiresAt" > clock_timestamp()
             AND value <> '' AND strpos(value, ':') = 0
             AND to_timestamp($3::bigint) >= date_trunc('second', "createdAt")
             AND to_timestamp($3::bigint) < "expiresAt"
             AND to_timestamp($3::bigint) <= date_trunc('second', clock_timestamp()) + interval '5 seconds'"#,
        &[&identifier, &phone, &contact.message_date],
    ).await?;
    Ok(approved == 1)
}

fn contact_phone(input: &str) -> Option<String> {
    // Telegram sometimes omits the leading plus on international numbers.
    let trimmed = crate::ledger::js_trim(input);
    if !trimmed.starts_with('0') && trimmed.bytes().all(|c| c.is_ascii_digit()) {
        auth_browser::phone(&format!("+{trimmed}"))
    } else {
        auth_browser::phone(trimmed)
    }
}

async fn retire(tx: &Transaction<'_>, attempt: &Attempt) -> Result<bool, tokio_postgres::Error> {
    // Erase the proof and phone, retaining the actor's slot through the last
    // second that a previously accepted contact could authorize.
    let changed = tx.execute(
        r#"UPDATE neon_auth.verification
           SET value = '', "expiresAt" = date_trunc('second', greatest("updatedAt", clock_timestamp())) + interval '1 second'
           WHERE identifier = $1 AND split_part(value, ':', 1) = $2 AND "expiresAt" > clock_timestamp()"#,
        &[&attempt.identifier, &attempt.hash],
    ).await?;
    Ok(changed == 1)
}

pub(crate) async fn cancel(
    db: &mut Client,
    attempt: &Attempt,
) -> Result<bool, tokio_postgres::Error> {
    let tx = db.transaction().await?;
    let cancelled = retire(&tx, attempt).await?;
    tx.commit().await?;
    Ok(cancelled)
}

pub(crate) enum Finish {
    Pending,
    Invalid,
    Completed(SignInOutcome, String),
}

pub(crate) async fn finish(
    db: &mut Client,
    attempt: &Attempt,
    ip_address: &str,
    user_agent: &str,
    held_accounts: &[Account],
) -> Result<Finish, SignInError> {
    let tx = db.transaction().await?;
    let Some(row) = tx.query_opt(
        r#"SELECT value FROM neon_auth.verification
           WHERE identifier = $1 AND split_part(value, ':', 1) = $2 AND "expiresAt" > clock_timestamp() FOR UPDATE"#,
        &[&attempt.identifier, &attempt.hash],
    ).await? else {
        return Ok(Finish::Invalid);
    };
    let value: &str = row.get(0);
    let Some((_, phone)) = value.split_once(':') else {
        return Ok(Finish::Pending);
    };
    auth_sign_in::lock_auth_mutations(&tx).await?;
    if !retire(&tx, attempt).await? {
        return Ok(Finish::Invalid);
    }
    let outcome = auth_sign_in::sign_in_with_telegram_contact(
        &tx,
        phone,
        ip_address,
        user_agent,
        held_accounts,
    )
    .await?;
    tx.commit().await?;
    Ok(Finish::Completed(outcome, phone.to_owned()))
}

#[cfg(test)]
mod tests;
