use ring::digest;
use tokio_postgres::Transaction;

use crate::{auth_sign_in::session_token, writes::Error};

pub(crate) const PREFIX: &str = "wartaq:invitation-link:";

pub(crate) fn valid(code: &str) -> bool {
    code.len() == 32 && code.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

pub(crate) fn identifier(code: &str) -> String {
    let hash = digest::digest(&digest::SHA256, code.as_bytes());
    let hex: String = hash
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("{PREFIX}{hex}")
}

pub(crate) async fn revoke(
    tx: &Transaction<'_>,
    subject: &str,
) -> Result<(), tokio_postgres::Error> {
    tx.execute(
        "DELETE FROM neon_auth.verification WHERE starts_with(identifier, $1) AND value = $2",
        &[&PREFIX, &subject],
    )
    .await?;
    Ok(())
}

pub(crate) async fn issue(tx: &Transaction<'_>, subject: &str) -> Result<String, Error> {
    let code =
        session_token().map_err(|_| Error::Other("Invitation code generation failed".into()))?;
    revoke(tx, subject).await?;
    tx.execute(
        r#"INSERT INTO neon_auth.verification (identifier, value, "expiresAt")
           VALUES ($1, $2, statement_timestamp() + interval '7 days')"#,
        &[&identifier(&code), &subject],
    )
    .await?;
    Ok(code)
}
