use crate::{
    oauth::{self, App, Code, Error, Resources},
    oauth_client::{self, Client},
    oauth_dpop, oauth_private_jwt,
};
use axum::{
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use sanad_core::auth::oauth::verify_pkce_s256;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::{GenericClient, Row};
use url::form_urlencoded;

#[derive(Clone)]
pub(crate) struct Grant {
    pub(crate) user_id: String,
    pub(crate) scopes: Vec<String>,
    hash: String,
    resource: String,
}

pub(crate) fn allows_attendance_scopes(grant: &crate::access::Grant, scopes: &[String]) -> bool {
    !grant.requires_setup()
        && (!scopes.iter().any(|scope| scope == "attendance:courses")
            || (!grant.is_student() && grant.can_read()))
        && (!scopes.iter().any(|scope| scope == "attendance:students")
            || (grant.is_admin() && grant.can_read() && grant.can_write()))
        && (!scopes
            .iter()
            .any(|scope| scope == "attendance:fingerprints")
            || grant.can_write_desktop())
        && (!scopes
            .iter()
            .any(|scope| scope == oauth_client::ATTENDANCE_CHECKINS)
            || can_sync_attendance(grant))
}

pub(crate) fn can_sync_attendance(grant: &crate::access::Grant) -> bool {
    !grant.requires_setup()
        && !grant.is_student()
        && grant.can_read()
        && grant.can_write()
        && grant.can_write_desktop()
}

impl Grant {
    pub(crate) async fn still_active(
        &self,
        db: &impl GenericClient,
    ) -> Result<bool, tokio_postgres::Error> {
        Ok(access_row(db, &self.hash, Some(&self.resource))
            .await?
            .is_some_and(|row| {
                row.get::<_, String>("user") == self.user_id
                    && serde_json::from_value::<Vec<String>>(row.get("scopes"))
                        .is_ok_and(|scopes| scopes == self.scopes)
            }))
    }
}

pub(crate) async fn access_row(
    db: &impl GenericClient,
    hash: &str,
    required_resource: Option<&str>,
) -> Result<Option<Row>, tokio_postgres::Error> {
    db.query_opt(
        r#"SELECT s."userId"::text AS "user", t."sessionId"::text AS session, t."clientId" AS client,
                  t.scopes, t.resources, t.confirmation, c."clientDiscoveryId" AS discovery, floor(extract(epoch FROM t."expiresAt"))::bigint AS expires,
                  floor(extract(epoch FROM t."createdAt"))::bigint AS issued
           FROM neon_auth."oauthAccessToken" t
           JOIN neon_auth."oauthClient" c ON c."clientId"=t."clientId"
           JOIN neon_auth.session s ON s.id=t."sessionId" AND s."userId"=t."userId"
           WHERE t.token=$1 AND t.revoked IS NULL AND t."expiresAt">statement_timestamp()
             AND s."expiresAt">statement_timestamp() AND NOT COALESCE(c.disabled,false)
             AND ($2::text IS NULL OR t.resources ? $2)
             AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(t.resources,'[]'::jsonb)) r(id)
               WHERE NOT EXISTS (SELECT 1 FROM neon_auth."oauthResource" p WHERE p.identifier=r.id))"#,
        &[&hash, &required_resource],
    ).await
}

pub(crate) async fn validate_resource(
    db: &tokio_postgres::Client,
    origin: &str,
    headers: &HeaderMap,
    method: &Method,
) -> Result<Option<Grant>, Error> {
    let Ok(Some(value)) = oauth_dpop::one_header(headers, "authorization", 4096) else {
        return Ok(None);
    };
    let Some((scheme, token)) = oauth_dpop::authorization(value) else {
        return Ok(None);
    };
    let dpop = scheme.eq_ignore_ascii_case("DPoP");
    if !dpop && !scheme.eq_ignore_ascii_case("Bearer") {
        return Ok(None);
    }
    let resource = format!("{origin}/mcp");
    let hash = oauth::hash(token.as_bytes());
    let Some(row) = access_row(db, &hash, Some(&resource)).await? else {
        return Ok(None);
    };
    if !access_client_active(db, origin, &resource, &row).await? {
        return Ok(None);
    }
    let value: Option<Value> = row.get("confirmation");
    let jkt = value.as_ref().and_then(oauth_dpop::jkt);
    if jkt.is_some() != dpop {
        return Ok(None);
    }
    if let Some(jkt) = jkt {
        let Ok(Some(raw)) = oauth_dpop::one_header(headers, "dpop", 8192) else {
            return Ok(None);
        };
        let Some(proof) =
            oauth_dpop::verify(raw, method.as_str(), &resource, Some(jkt), Some(token))
        else {
            return Ok(None);
        };
        if !proof.reserve(db).await? {
            return Ok(None);
        }
    }
    let Ok(scopes) = serde_json::from_value(row.get("scopes")) else {
        return Ok(None);
    };
    Ok(Some(Grant {
        user_id: row.get("user"),
        scopes,
        hash,
        resource,
    }))
}

async fn access_client_active(
    db: &tokio_postgres::Client,
    origin: &str,
    resource: &str,
    row: &Row,
) -> Result<bool, Error> {
    let discovery: Option<String> = row.get("discovery");
    if discovery.is_none() {
        return Ok(true);
    }
    let client_id: String = row.get("client");
    match oauth_client::lookup(db, origin, resource, &client_id).await {
        Ok(client) => Ok(client.is_some_and(|client| client.disabled != Some(true))),
        Err(Error::Protocol(..)) => Ok(false),
        Err(error @ Error::Internal) => Err(error),
    }
}

pub(crate) struct Policy {
    scopes: Vec<String>,
    access_ttl: i32,
    refresh_ttl: i32,
    dpop: bool,
}

pub(crate) async fn policy(
    db: &impl GenericClient,
    app: &App,
    client_id: &str,
    resources: &[String],
    scopes: &[String],
) -> Result<Policy, Error> {
    let invalid = || {
        Error::bad(
            "invalid_target",
            "Requested resource is unavailable or unauthorized",
        )
    };
    let mut result = Policy {
        scopes: scopes.to_vec(),
        access_ttl: 3600,
        refresh_ttl: 2_592_000,
        dpop: false,
    };
    let identity = format!("{}/oauth2/userinfo", app.issuer);
    if client_id == oauth_client::ATTENDANCE {
        if resources != [identity.as_str()] || !oauth_client::attendance_scopes(scopes) {
            return Err(invalid());
        }
        result.access_ttl = 300;
    } else if scopes.iter().any(|scope| scope == "identity")
        || scopes.iter().any(|scope| {
            matches!(
                scope.as_str(),
                "attendance:courses"
                    | "attendance:fingerprints"
                    | "attendance:students"
                    | oauth_client::ATTENDANCE_CHECKINS
                    | oauth_client::ATTENDANCE_PROFILES
            )
        })
        || resources.iter().any(|resource| resource == &identity)
    {
        return Err(invalid());
    }
    if resources.len() > 16 {
        return Err(invalid());
    }
    for resource in resources {
        let row = db
            .query_opt(
                r#"SELECT p."allowedScopes", p."accessTokenTtl", p."refreshTokenTtl",
                      COALESCE(p."dpopBoundAccessTokensRequired", false)
                 FROM neon_auth."oauthResource" p JOIN neon_auth."oauthClientResource" cr
                   ON cr."resourceId"=p.identifier AND cr."clientId"=$2
                 WHERE p.identifier=$1 AND NOT COALESCE(p.disabled,false)"#,
                &[&resource, &client_id],
            )
            .await?
            .ok_or_else(invalid)?;
        if let Some(allowed) = row.get::<_, Option<Value>>(0) {
            let allowed: Vec<String> =
                serde_json::from_value(allowed).map_err(|_| Error::Internal)?;
            result.scopes.retain(|scope| allowed.contains(scope));
            if result.scopes.is_empty() {
                return Err(Error::bad(
                    "invalid_scope",
                    "No scopes are available for the requested resource",
                ));
            }
        }
        if let Some(ttl) = row.get::<_, Option<i32>>(1) {
            result.access_ttl = result.access_ttl.min(ttl);
        }
        if let Some(ttl) = row.get::<_, Option<i32>>(2) {
            result.refresh_ttl = result.refresh_ttl.min(ttl);
        }
        result.dpop |= row.get::<_, bool>(3);
    }
    if client_id == oauth_client::ATTENDANCE && result.scopes != scopes {
        return Err(Error::bad(
            "invalid_scope",
            "Requested scope is unavailable",
        ));
    }
    Ok(result)
}

#[derive(Deserialize)]
struct MachineRequest {
    client_id: Option<String>,
    client_secret: Option<String>,
    client_assertion: Option<String>,
    client_assertion_type: Option<String>,
    grant_type: Option<String>,
    code: Option<String>,
    code_verifier: Option<String>,
    redirect_uri: Option<String>,
    refresh_token: Option<String>,
    desktop_retry: Option<String>,
    token: Option<String>,
    token_type_hint: Option<String>,
    resource: Option<Resources>,
    scope: Option<String>,
}

const ASSERTION_TYPE: &str = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

enum Presented<'a> {
    Public(&'a str),
    Basic(String, String),
    Post(&'a str, &'a str),
    Assertion(Option<&'a str>, &'a str),
}

impl Presented<'_> {
    fn id(&self) -> Option<&str> {
        match self {
            Self::Public(id) | Self::Post(id, _) => Some(id),
            Self::Basic(id, _) => Some(id),
            Self::Assertion(id, _) => *id,
        }
    }
}

fn invalid_client() -> Error {
    Error::Protocol(
        StatusCode::UNAUTHORIZED,
        "invalid_client",
        "Invalid client authentication",
    )
}

fn presented<'a>(headers: &HeaderMap, raw: &'a MachineRequest) -> Result<Presented<'a>, Error> {
    if let Some(value) = oauth_dpop::one_header(headers, "authorization", 4096)? {
        if raw.client_secret.is_some()
            || raw.client_assertion.is_some()
            || raw.client_assertion_type.is_some()
        {
            return Err(Error::bad(
                "invalid_request",
                "Multiple client authentication methods",
            ));
        }
        let (scheme, encoded) = oauth_dpop::authorization(value).ok_or_else(invalid_client)?;
        if !scheme.eq_ignore_ascii_case("Basic") {
            return Err(invalid_client());
        }
        let decoded = String::from_utf8(STANDARD.decode(encoded).map_err(|_| invalid_client())?)
            .map_err(|_| invalid_client())?;
        let (id, secret) = decoded.split_once(':').ok_or_else(invalid_client)?;
        let decode = |value: &str| {
            form_urlencoded::parse(format!("v={value}").as_bytes())
                .next()
                .map(|(_, v)| v.into_owned())
                .unwrap_or_default()
        };
        let (id, secret) = (decode(id), decode(secret));
        if id.is_empty()
            || secret.is_empty()
            || raw.client_id.as_ref().is_some_and(|body| body != &id)
        {
            return Err(invalid_client());
        }
        return Ok(Presented::Basic(id, secret));
    }
    match (
        raw.client_assertion_type.as_deref(),
        raw.client_assertion.as_deref(),
        raw.client_secret.as_deref(),
        raw.client_id.as_deref(),
    ) {
        (Some(ASSERTION_TYPE), Some(assertion), None, id) if assertion.len() <= 8192 => {
            Ok(Presented::Assertion(id, assertion))
        }
        (None, None, Some(secret), Some(id)) if !secret.is_empty() && !id.is_empty() => {
            Ok(Presented::Post(id, secret))
        }
        (None, None, None, Some(id)) if !id.is_empty() => Ok(Presented::Public(id)),
        _ => Err(invalid_client()),
    }
}

fn assertion_subject(assertion: &str) -> Option<String> {
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let body = assertion.split('.').nth(1)?;
    let value: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(body).ok()?).ok()?;
    Some(value.get("sub")?.as_str()?.to_owned())
}

async fn authenticate(
    db: &tokio_postgres::Client,
    app: &App,
    path: &str,
    presented: Presented<'_>,
) -> Result<Client, Error> {
    let subject = match &presented {
        Presented::Assertion(None, assertion) => assertion_subject(assertion),
        _ => None,
    };
    let id = presented
        .id()
        .or(subject.as_deref())
        .ok_or_else(invalid_client)?;
    let client = oauth_client::lookup(db, &app.origin, &app.resource, id)
        .await?
        .ok_or_else(invalid_client)?;
    if client.disabled == Some(true) {
        return Err(invalid_client());
    }
    let verified = match presented {
        Presented::Public(_) => client.method() == "none",
        Presented::Basic(_, secret) => {
            client.method() == "client_secret_basic"
                && client.client_secret.as_deref().is_some_and(|encrypted| {
                    oauth_client::verify_secret(&app.secret, encrypted, &secret)
                })
        }
        Presented::Post(_, secret) => {
            client.method() == "client_secret_post"
                && client.client_secret.as_deref().is_some_and(|encrypted| {
                    oauth_client::verify_secret(&app.secret, encrypted, secret)
                })
        }
        Presented::Assertion(_, assertion) => {
            client.method() == "private_key_jwt"
                && oauth_private_jwt::verify(
                    db,
                    assertion,
                    id,
                    &app.issuer,
                    &format!("{}{}", app.origin, path),
                    client.jwks.as_deref(),
                    client.jwks_uri.as_deref(),
                )
                .await?
        }
    };
    if !verified {
        return Err(invalid_client());
    }
    Ok(client)
}

pub(crate) async fn machine(
    db: &mut deadpool_postgres::Client,
    app: &App,
    path: &str,
    headers: &HeaderMap,
    raw: Value,
) -> Result<Response, Error> {
    let raw: MachineRequest = serde_json::from_value(raw)
        .map_err(|_| Error::bad("invalid_request", "Invalid OAuth parameters"))?;
    if path.ends_with("/token")
        && !oauth_client::GRANTS.contains(&raw.grant_type.as_deref().unwrap_or_default())
    {
        return Err(Error::bad(
            "unsupported_grant_type",
            "Unsupported grant type",
        ));
    }
    let credentials = match presented(headers, &raw) {
        Ok(credentials) => credentials,
        Err(error) => return Ok(auth_error(headers, error)),
    };
    let client = match authenticate(db, app, path, credentials).await {
        Ok(client) => client,
        Err(error) => return Ok(auth_error(headers, error)),
    };
    match path {
        "/api/auth/oauth2/token" => {
            let raw_grant = raw.grant_type.as_deref().unwrap_or_default();
            if !client.allows_grant(raw_grant) {
                return Err(Error::bad(
                    "unauthorized_client",
                    "Client cannot use the requested grant",
                ));
            }
            let proof = oauth_dpop::one_header(headers, "dpop", 8192)?;
            let response = if raw_grant == "authorization_code" {
                from_code(db, app, &client, &raw, proof).await?
            } else {
                from_refresh(db, app, &client, &raw, proof).await?
            };
            Ok(oauth::json_response(StatusCode::OK, response))
        }
        "/api/auth/oauth2/revoke" => {
            revoke(db, &client, &raw).await?;
            Ok(StatusCode::OK.into_response())
        }
        "/api/auth/oauth2/introspect" => {
            if client.method() == "none" {
                return Ok(auth_error(headers, invalid_client()));
            }
            Ok(oauth::json_response(
                StatusCode::OK,
                introspect(db, app, &client, &raw).await?,
            ))
        }
        _ => unreachable!("the router owns the machine endpoints"),
    }
}

fn auth_error(headers: &HeaderMap, error: Error) -> Response {
    let basic = headers
        .get(header::AUTHORIZATION)
        .and_then(|raw| raw.to_str().ok())
        .is_some_and(|raw| {
            raw.get(..6)
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case("basic "))
        });
    let mut response = error.response();
    if basic && response.status() == StatusCode::UNAUTHORIZED {
        response.headers_mut().insert(
            header::WWW_AUTHENTICATE,
            HeaderValue::from_static("Basic error=\"invalid_client\""),
        );
    }
    response
}

fn invalid_grant() -> Error {
    Error::bad("invalid_grant", "Invalid or expired grant")
}

fn required(raw: Option<&str>) -> Result<&str, Error> {
    raw.filter(|value| !value.is_empty() && value.len() <= 4096)
        .ok_or_else(|| Error::bad("invalid_request", "Missing or invalid token parameter"))
}

fn valid_verifier(verifier: &str) -> bool {
    (43..=128).contains(&verifier.len())
        && verifier
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-._~".contains(&byte))
}

fn validated_proof(
    app: &App,
    client: &Client,
    policy: &Policy,
    proof: Option<&str>,
    jkt: Option<&str>,
) -> Result<Option<oauth_dpop::Proof>, Error> {
    let invalid = || {
        Error::bad(
            "invalid_dpop_proof",
            "DPoP proof is missing, invalid or already used",
        )
    };
    match proof {
        Some(proof) => oauth_dpop::verify(
            proof,
            "POST",
            &format!("{}/oauth2/token", app.issuer),
            jkt,
            None,
        )
        .map(Some)
        .ok_or_else(invalid),
        None if jkt.is_some() || client.requires_dpop() || policy.dpop => Err(invalid()),
        None => Ok(None),
    }
}

async fn reserve_proof(
    db: &impl GenericClient,
    proof: Option<oauth_dpop::Proof>,
) -> Result<Option<Value>, Error> {
    let Some(proof) = proof else { return Ok(None) };
    if !proof.reserve(db).await? {
        return Err(Error::bad(
            "invalid_dpop_proof",
            "DPoP proof is missing, invalid or already used",
        ));
    }
    Ok(Some(json!({"jkt":proof.jkt})))
}

async fn lock_family(db: &impl GenericClient, client: &str, user: &str) -> Result<(), Error> {
    db.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        &[&format!("oauth-refresh:{client}:{user}")],
    )
    .await?;
    Ok(())
}

async fn active_session(db: &impl GenericClient, session: &str, user: &str) -> Result<bool, Error> {
    Ok(db
        .query_opt(
            r#"SELECT id FROM neon_auth.session WHERE id=$1::text::uuid AND "userId"=$2::text::uuid
           AND "expiresAt">statement_timestamp() FOR KEY SHARE"#,
            &[&session, &user],
        )
        .await?
        .is_some())
}

async fn guard_session_mutations(db: &impl GenericClient) -> Result<(), Error> {
    // Session deletion updates token foreign keys. Take the same lock as sign-out and
    // password rotation before touching either token table.
    db.query_one(
        "SELECT pg_advisory_xact_lock_shared(hashtextextended('auth-mutations', 0))",
        &[],
    )
    .await?;
    Ok(())
}

fn renewable(client: &Client, scopes: &[String]) -> bool {
    client.allows_grant("refresh_token")
        && (scopes.iter().any(|scope| scope == "offline_access")
            || (client.client_id == oauth_client::ATTENDANCE
                && scopes.iter().any(|scope| {
                    matches!(
                        scope.as_str(),
                        "attendance:courses" | "attendance:fingerprints"
                    )
                })))
}

struct TokenIssue<'a> {
    client_id: &'a str,
    user_id: &'a str,
    session_id: &'a str,
    code_id: Option<&'a str>,
    reference_id: Option<&'a str>,
    auth_time: Option<f64>,
    confirmation: Option<Value>,
    resources: &'a [String],
    refresh_resources: &'a [String],
    refresh: Option<String>,
    recovered_id: Option<String>,
    persistent: bool,
    policy: Policy,
}

impl TokenIssue<'_> {
    async fn save(self, db: &impl GenericClient) -> Result<Value, Error> {
        let now = oauth::now_seconds() as f64;
        let access_expires = now + f64::from(self.policy.access_ttl);
        let refresh_expires = now + f64::from(self.policy.refresh_ttl);
        let scope = json!(self.policy.scopes);
        let (refresh, refresh_id): (Option<String>, Option<String>) = if let Some(id) =
            self.recovered_id
        {
            (self.refresh, Some(id))
        } else if let Some(refresh) = self.refresh {
            let id = db.query_one(
                r#"INSERT INTO neon_auth."oauthRefreshToken" (token, "clientId", "sessionId", "userId",
                     "authorizationCodeId", "referenceId", "authTime", scopes, resources, confirmation, "createdAt", "expiresAt")
                   VALUES ($1, $2, $3::text::uuid, $4::text::uuid, $5, $6, to_timestamp($7), $8, $9, $10, to_timestamp($11), CASE WHEN $13 THEN 'infinity'::timestamptz ELSE to_timestamp($12) END)
                   RETURNING id::text"#,
                &[&oauth::hash(refresh.as_bytes()), &self.client_id, &self.session_id, &self.user_id,
                  &self.code_id, &self.reference_id, &self.auth_time, &scope, &json!(self.refresh_resources), &self.confirmation, &now, &refresh_expires, &self.persistent],
            ).await?.get(0);
            (Some(refresh), Some(id))
        } else {
            (None, None)
        };
        let access = oauth::random_token()?;
        db.execute(
            r#"INSERT INTO neon_auth."oauthAccessToken" (token, "clientId", "sessionId", "userId",
                 "authorizationCodeId", "referenceId", "refreshId", scopes, resources, confirmation, "createdAt", "expiresAt")
               VALUES ($1, $2, $3::text::uuid, $4::text::uuid, $5, $6, $7::text::uuid, $8, $9, $10, to_timestamp($11), to_timestamp($12))"#,
            &[&oauth::hash(access.as_bytes()), &self.client_id, &self.session_id, &self.user_id,
              &self.code_id, &self.reference_id, &refresh_id, &scope, &json!(self.resources), &self.confirmation, &now, &access_expires],
        ).await?;
        let mut response = json!({
            "token_type": if self.confirmation.is_some() { "DPoP" } else { "Bearer" },
            "access_token": access,
            "expires_in": self.policy.access_ttl,
            "expires_at": access_expires as i64,
            "scope": self.policy.scopes.join(" "),
        });
        if let Some(refresh) = refresh {
            response["refresh_token"] = json!(refresh);
        }
        Ok(response)
    }
}

async fn from_code(
    db: &mut deadpool_postgres::Client,
    app: &App,
    client: &Client,
    raw: &MachineRequest,
    proof: Option<&str>,
) -> Result<Value, Error> {
    let code = required(raw.code.as_deref())?;
    let code_id = oauth::hash(code.as_bytes());
    let tx = db.transaction().await?;
    guard_session_mutations(&*tx).await?;
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        &[&code_id],
    )
    .await?;
    let row = tx
        .query_opt(
            r#"SELECT id::text, value FROM neon_auth.verification
           WHERE identifier=$1 AND "expiresAt">statement_timestamp()
           ORDER BY "createdAt" DESC LIMIT 1 FOR UPDATE"#,
            &[&code_id],
        )
        .await?;
    let Some(row) = row else {
        if let Some(issued) = tx
            .query_opt(
                r#"SELECT "userId"::text FROM neon_auth."oauthRefreshToken"
               WHERE "authorizationCodeId"=$1 AND "clientId"=$2 LIMIT 1"#,
                &[&code_id, &client.client_id],
            )
            .await?
        {
            lock_family(&*tx, &client.client_id, &issued.get::<_, String>(0)).await?;
        }
        revoke_code(&*tx, &client.client_id, &code_id).await?;
        tx.commit().await?;
        return Err(invalid_grant());
    };
    let verification_id: String = row.get(0);
    let verification: Code = serde_json::from_str(row.get(1)).map_err(|_| invalid_grant())?;
    let query = &verification.query;
    if verification.kind != "authorization_code" || query.client_id != client.client_id {
        return Err(invalid_grant());
    }
    if query.redirect_uri.is_some() && raw.redirect_uri.is_none() {
        return Err(Error::bad("invalid_request", "redirect_uri is required"));
    }
    if raw.redirect_uri != query.redirect_uri {
        return Err(invalid_grant());
    }
    let scopes = oauth::scopes(query.scope.as_deref().ok_or_else(invalid_grant)?);
    if !client.allows_scopes(&scopes) {
        return Err(Error::bad(
            "invalid_scope",
            "Client cannot use the requested scopes",
        ));
    }
    match (&query.code_challenge, raw.code_verifier.as_deref()) {
        (Some(challenge), Some(verifier)) => {
            if query.code_challenge_method.as_deref() != Some("S256")
                || !verify_pkce_s256(verifier, challenge)
            {
                return Err(invalid_grant());
            }
        }
        (None, None) if !client.requires_pkce(&scopes) => (),
        _ => return Err(Error::bad("invalid_request", "Valid PKCE is required")),
    }
    let original = verification
        .resource
        .as_deref()
        .filter(|resources| !resources.is_empty())
        .or_else(|| {
            query
                .resource
                .as_ref()
                .map(Resources::list)
                .filter(|resources| !resources.is_empty())
        });
    let resources = raw
        .resource
        .as_ref()
        .map(Resources::list)
        .or(original)
        .unwrap_or_default();
    if original.is_some_and(|original| {
        resources
            .iter()
            .any(|resource| !original.contains(resource))
    }) {
        return Err(Error::bad(
            "invalid_target",
            "Requested resource is outside the grant",
        ));
    }
    let policy = policy(&*tx, app, &client.client_id, resources, &scopes).await?;
    let proof = validated_proof(app, client, &policy, proof, query.dpop_jkt.as_deref())?;
    lock_family(&*tx, &client.client_id, &verification.user_id).await?;
    if !active_session(&*tx, &verification.session_id, &verification.user_id).await? {
        return Err(invalid_grant());
    }
    if client.client_id == oauth_client::ATTENDANCE
        && !crate::access::load(&tx, &verification.user_id)
            .await?
            .is_some_and(|grant| allows_attendance_scopes(&grant, &scopes))
    {
        return Err(invalid_grant());
    }
    let confirmation = reserve_proof(&*tx, proof).await?;
    tx.execute(
        "DELETE FROM neon_auth.verification WHERE id=$1::text::uuid",
        &[&verification_id],
    )
    .await?;
    // Only the combined station consent authorizes access beyond the browser.
    // No browser ever receives this session's random cookie credential. Password
    // resets and account-wide session revocation still remove the station.
    let persistent = client.client_id == oauth_client::ATTENDANCE
        && scopes == oauth_client::ATTENDANCE_CHECKIN_PROFILE_SCOPES;
    let session_id = if persistent {
        tx.query_one(
            r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt", "userAgent")
               VALUES ($1::text::uuid, $2, 'infinity', 'Masjid Attendance') RETURNING id::text"#,
            &[&verification.user_id, &oauth::random_token()?],
        )
        .await?
        .get::<_, String>(0)
    } else {
        verification.session_id
    };
    let response = TokenIssue {
        persistent,
        client_id: &client.client_id,
        user_id: &verification.user_id,
        session_id: &session_id,
        code_id: Some(&code_id),
        reference_id: verification.reference_id.as_deref(),
        auth_time: verification.auth_time.map(|ms| ms as f64 / 1000.0),
        resources,
        refresh_resources: original.unwrap_or(resources),
        confirmation,
        recovered_id: None,
        refresh: renewable(client, &scopes)
            .then(oauth::random_token)
            .transpose()?,
        policy,
    }
    .save(&*tx)
    .await?;
    tx.commit().await?;
    Ok(response)
}

async fn revoke_code(db: &impl GenericClient, client: &str, code_id: &str) -> Result<(), Error> {
    // One approval per station. Discard its private session, never the browser
    // session or another installation authorized by the same account.
    if client == oauth_client::ATTENDANCE {
        db.execute(
            r#"DELETE FROM neon_auth.session s USING neon_auth."oauthRefreshToken" r
               WHERE r."authorizationCodeId"=$1 AND r."clientId"=$2
                 AND s.id=r."sessionId" AND s."userId"=r."userId"
                 AND NOT isfinite(s."expiresAt") AND NOT isfinite(r."expiresAt")"#,
            &[&code_id, &client],
        )
        .await?;
    }
    db.execute(
        r#"UPDATE neon_auth."oauthAccessToken" SET revoked=now()
           WHERE "authorizationCodeId"=$1 AND "clientId"=$2 AND revoked IS NULL"#,
        &[&code_id, &client],
    )
    .await?;
    db.execute(
        r#"UPDATE neon_auth."oauthRefreshToken" SET revoked=now()
           WHERE "authorizationCodeId"=$1 AND "clientId"=$2 AND revoked IS NULL"#,
        &[&code_id, &client],
    )
    .await?;
    Ok(())
}

async fn revoke_family(db: &impl GenericClient, client: &str, user: &str) -> Result<(), Error> {
    db.execute(
        r#"UPDATE neon_auth."oauthAccessToken" SET revoked=now()
           WHERE "clientId"=$1 AND "userId"=$2::text::uuid AND "refreshId" IS NOT NULL AND revoked IS NULL"#,
        &[&client, &user],
    ).await?;
    db.execute(
        r#"UPDATE neon_auth."oauthRefreshToken" SET revoked=now()
           WHERE "clientId"=$1 AND "userId"=$2::text::uuid AND revoked IS NULL"#,
        &[&client, &user],
    )
    .await?;
    Ok(())
}

// A station saves a fresh random retry key alongside each encrypted grant.
// Reconstruct only the direct successor of this exact exchange. The database
// still stores just its digest, and a previous token alone cannot recover it.
fn desktop_successor(app: &App, hash: &str, retry: &str) -> Result<String, Error> {
    use ring::hmac;
    if retry.len() != 43 || !valid_verifier(retry) {
        return Err(Error::bad("invalid_request", "Invalid desktop retry key"));
    }
    let key = hmac::Key::new(hmac::HMAC_SHA256, app.secret.as_bytes());
    let message = format!("desktop-refresh:{hash}:{retry}");
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD
        .encode(hmac::sign(&key, message.as_bytes())))
}

async fn from_refresh(
    db: &mut deadpool_postgres::Client,
    app: &App,
    client: &Client,
    raw: &MachineRequest,
    proof: Option<&str>,
) -> Result<Value, Error> {
    let token = required(raw.refresh_token.as_deref())?;
    let hash = oauth::hash(token.as_bytes());
    let tx = db.transaction().await?;
    guard_session_mutations(&*tx).await?;
    let identity = tx
        .query_opt(
            r#"SELECT "userId"::text, "sessionId"::text FROM neon_auth."oauthRefreshToken"
           WHERE token=$1 AND "clientId"=$2 AND "expiresAt">statement_timestamp()"#,
            &[&hash, &client.client_id],
        )
        .await?
        .ok_or_else(invalid_grant)?;
    let user: String = identity.get(0);
    let session: String = identity
        .get::<_, Option<String>>(1)
        .ok_or_else(invalid_grant)?;
    lock_family(&*tx, &client.client_id, &user).await?;
    if !active_session(&*tx, &session, &user).await? {
        return Err(invalid_grant());
    }
    let row = tx.query_opt(
        r#"SELECT id::text, "sessionId"::text, scopes, resources, confirmation, (revoked IS NOT NULL),
                  "authorizationCodeId", "referenceId", extract(epoch FROM "authTime")::double precision, NOT isfinite("expiresAt")
           FROM neon_auth."oauthRefreshToken" WHERE token=$1 AND "clientId"=$2 AND "expiresAt">statement_timestamp()
             AND "sessionId"=$3::text::uuid AND "userId"=$4::text::uuid
           FOR UPDATE"#,
        &[&hash, &client.client_id, &session, &user],
    ).await?.ok_or_else(invalid_grant)?;
    let refresh_id: String = row.get(0);
    let prior_scopes: Vec<String> =
        serde_json::from_value(row.get(2)).map_err(|_| Error::Internal)?;
    let prior_resources: Option<Vec<String>> = row
        .get::<_, Option<Value>>(3)
        .map(|resources| serde_json::from_value(resources).map_err(|_| Error::Internal))
        .transpose()?;
    let confirmation: Option<Value> = row.get(4);
    let revoked: bool = row.get(5);
    let code_id: Option<String> = row.get(6);
    let reference_id: Option<String> = row.get(7);
    let auth_time: Option<f64> = row.get(8);
    let persistent = client.client_id == oauth_client::ATTENDANCE && row.get::<_, bool>(9);
    let scopes = raw
        .scope
        .as_deref()
        .map(oauth::scopes)
        .unwrap_or_else(|| prior_scopes.clone());
    if scopes.iter().any(|scope| !prior_scopes.contains(scope)) || !client.allows_scopes(&scopes) {
        return Err(Error::bad(
            "invalid_scope",
            "Requested scopes are outside the grant",
        ));
    }
    let resources = raw
        .resource
        .as_ref()
        .map(Resources::list)
        .or(prior_resources.as_deref())
        .unwrap_or_default();
    if prior_resources
        .as_ref()
        .is_some_and(|allowed| resources.iter().any(|resource| !allowed.contains(resource)))
    {
        return Err(Error::bad(
            "invalid_target",
            "Requested resource is outside the grant",
        ));
    }
    let successor = raw
        .desktop_retry
        .as_deref()
        .filter(|_| persistent && scopes == prior_scopes && confirmation.is_none())
        .map(|retry| desktop_successor(app, &hash, retry))
        .transpose()?;
    let mut recovered_id = None;
    if revoked {
        if let Some(next) = &successor {
            recovered_id = tx
                .query_opt(
                    r#"SELECT id::text FROM neon_auth."oauthRefreshToken"
                   WHERE token=$1 AND "sessionId"=$2::text::uuid AND "clientId"=$3
                     AND "userId"=$4::text::uuid AND revoked IS NULL AND "expiresAt">now()
                   FOR UPDATE"#,
                    &[
                        &oauth::hash(next.as_bytes()),
                        &session,
                        &client.client_id,
                        &user,
                    ],
                )
                .await?
                .map(|row| row.get::<_, String>(0));
        }
        if recovered_id.is_none() {
            if client.client_id == oauth_client::ATTENDANCE
                && let Some(code) = &code_id
            {
                revoke_code(&*tx, &client.client_id, code).await?;
            } else {
                revoke_family(&*tx, &client.client_id, &user).await?;
            }
            tx.commit().await?;
            return Err(invalid_grant());
        }
    }
    let policy = policy(&*tx, app, &client.client_id, resources, &scopes).await?;
    let proof = validated_proof(
        app,
        client,
        &policy,
        proof,
        confirmation.as_ref().and_then(oauth_dpop::jkt),
    )?;
    let confirmation = reserve_proof(&*tx, proof).await?;
    if client.client_id == oauth_client::ATTENDANCE
        && !crate::access::load(&tx, &user)
            .await?
            .is_some_and(|grant| !grant.is_student() && allows_attendance_scopes(&grant, &scopes))
    {
        return Err(invalid_grant());
    }
    let refresh = renewable(client, &prior_scopes);
    if refresh && !revoked {
        tx.execute(r#"UPDATE neon_auth."oauthRefreshToken" SET revoked=now(), "rotatedAt"=now() WHERE id=$1::text::uuid"#, &[&refresh_id]).await?;
    }
    let response = TokenIssue {
        client_id: &client.client_id,
        user_id: &user,
        session_id: &session,
        code_id: code_id.as_deref(),
        reference_id: reference_id.as_deref(),
        auth_time,
        resources,
        refresh_resources: prior_resources.as_deref().unwrap_or(resources),
        confirmation,
        refresh: if refresh {
            Some(successor.map_or_else(oauth::random_token, Ok)?)
        } else {
            None
        },
        recovered_id,
        persistent,
        policy,
    }
    .save(&*tx)
    .await?;
    tx.commit().await?;
    Ok(response)
}

async fn refresh_user(
    db: &impl GenericClient,
    hash: &str,
    client: &str,
) -> Result<Option<String>, Error> {
    Ok(db.query_opt(r#"SELECT "userId"::text FROM neon_auth."oauthRefreshToken" WHERE token=$1 AND "clientId"=$2"#,
        &[&hash, &client]).await?.map(|row| row.get(0)))
}

enum TokenHint {
    Access,
    Refresh,
    Unknown,
}

fn token_request(raw: &MachineRequest) -> Result<(String, TokenHint), Error> {
    let raw_token = required(raw.token.as_deref())?;
    let token = oauth_dpop::authorization(raw_token)
        .filter(|(scheme, _)| {
            scheme.eq_ignore_ascii_case("Bearer") || scheme.eq_ignore_ascii_case("DPoP")
        })
        .map_or(raw_token, |(_, token)| token);
    let hint = match raw.token_type_hint.as_deref() {
        Some("access_token") => TokenHint::Access,
        Some("refresh_token") => TokenHint::Refresh,
        _ => TokenHint::Unknown,
    };
    Ok((oauth::hash(token.as_bytes()), hint))
}

async fn revoke(
    db: &mut deadpool_postgres::Client,
    client: &Client,
    raw: &MachineRequest,
) -> Result<(), Error> {
    let (hash, hint) = token_request(raw)?;
    let tx = db.transaction().await?;
    guard_session_mutations(&*tx).await?;
    if !matches!(hint, TokenHint::Refresh) {
        let did_revoke = tx
            .execute(
                r#"UPDATE neon_auth."oauthAccessToken" SET revoked=now()
               WHERE token=$1 AND "clientId"=$2 AND revoked IS NULL"#,
                &[&hash, &client.client_id],
            )
            .await?;
        if did_revoke != 0 || matches!(hint, TokenHint::Access) {
            tx.commit().await?;
            return Ok(());
        }
    }
    if let Some(user) = refresh_user(&*tx, &hash, &client.client_id).await? {
        lock_family(&*tx, &client.client_id, &user).await?;
        if let Some(row) = tx
            .query_opt(
                r#"SELECT id::text, revoked IS NOT NULL, "authorizationCodeId" FROM neon_auth."oauthRefreshToken"
               WHERE token=$1 AND "clientId"=$2 FOR UPDATE"#,
                &[&hash, &client.client_id],
            )
            .await?
        {
            let id: String = row.get(0);
            if client.client_id == oauth_client::ATTENDANCE && let Some(code) = row.get::<_, Option<String>>(2) {
                revoke_code(&*tx, &client.client_id, &code).await?;
            } else if row.get::<_, bool>(1) {
                revoke_family(&*tx, &client.client_id, &user).await?;
            } else {
                tx.execute(r#"UPDATE neon_auth."oauthRefreshToken" SET revoked=now() WHERE id=$1::text::uuid"#, &[&id]).await?;
                tx.execute(r#"UPDATE neon_auth."oauthAccessToken" SET revoked=now() WHERE "refreshId"=$1::text::uuid AND revoked IS NULL"#, &[&id]).await?;
            }
        }
    }
    tx.commit().await?;
    Ok(())
}

async fn introspect(
    db: &tokio_postgres::Client,
    app: &App,
    client: &Client,
    raw: &MachineRequest,
) -> Result<Value, Error> {
    let (hash, hint) = token_request(raw)?;
    let inactive = || json!({"active":false});
    if !matches!(hint, TokenHint::Refresh) {
        if let Some(row) = access_row(db, &hash, None).await? {
            let resources: Option<Vec<String>> = row
                .get::<_, Option<Value>>("resources")
                .map(|resources| serde_json::from_value(resources).map_err(|_| Error::Internal))
                .transpose()?;
            let issuing_client: String = row.get("client");
            if issuing_client != client.client_id {
                let Some(resources) = &resources else {
                    return Ok(inactive());
                };
                let linked: bool = db.query_one(
                    r#"SELECT EXISTS (SELECT 1 FROM neon_auth."oauthClientResource" WHERE "clientId"=$1 AND "resourceId"=ANY($2))"#,
                    &[&client.client_id, resources],
                ).await?.get(0);
                if !linked {
                    return Ok(inactive());
                }
            }
            if !access_client_active(db, &app.origin, &app.resource, &row)
                .await
                .unwrap_or(false)
            {
                return Ok(inactive());
            }
            let mut result = introspection_response(&row, &app.issuer)?;
            result["azp"] = json!(issuing_client);
            if let Some(resources) = resources.filter(|resources| !resources.is_empty()) {
                result["aud"] = if resources.len() == 1 {
                    json!(resources[0])
                } else {
                    json!(resources)
                };
            }
            return Ok(result);
        }
        if matches!(hint, TokenHint::Access) {
            return Ok(inactive());
        }
    }
    let row = db.query_opt(
        r#"SELECT t."userId"::text AS "user", s.id::text AS session, t."clientId" AS client, t.scopes, t.confirmation,
                  floor(extract(epoch FROM t."expiresAt"))::bigint AS expires,
                  floor(extract(epoch FROM t."createdAt"))::bigint AS issued
           FROM neon_auth."oauthRefreshToken" t JOIN neon_auth.session s
             ON s.id=t."sessionId" AND s."userId"=t."userId"
           WHERE t.token=$1 AND t."clientId"=$2 AND t.revoked IS NULL
             AND t."expiresAt">statement_timestamp() AND s."expiresAt">statement_timestamp()"#,
        &[&hash, &client.client_id],
    ).await?;
    row.as_ref()
        .map(|row| introspection_response(row, &app.issuer))
        .unwrap_or_else(|| Ok(inactive()))
}

fn introspection_response(row: &Row, issuer: &str) -> Result<Value, Error> {
    let scopes: Vec<String> =
        serde_json::from_value(row.get("scopes")).map_err(|_| Error::Internal)?;
    let confirmation: Option<Value> = row.get("confirmation");
    let mut result = json!({
        "active":true, "iss":issuer, "client_id":row.get::<_, String>("client"),
        "sub":row.get::<_, String>("user"), "sid":row.get::<_, String>("session"),
        "iat":row.get::<_, i64>("issued"), "exp":row.get::<_, i64>("expires"), "scope":scopes.join(" "),
        "token_type":if confirmation.as_ref().and_then(oauth_dpop::jkt).is_some() { "DPoP" } else { "Bearer" },
    });
    if let Some(confirmation) = confirmation {
        result["cnf"] = confirmation;
    }
    Ok(result)
}

pub(crate) async fn userinfo(app: &App, headers: &HeaderMap) -> Result<Option<Value>, Error> {
    let Ok(Some(value)) = oauth_dpop::one_header(headers, "authorization", 4096) else {
        return Ok(None);
    };
    let Some((scheme, token)) = oauth_dpop::authorization(value) else {
        return Ok(None);
    };
    if !scheme.eq_ignore_ascii_case("Bearer") {
        return Ok(None);
    }
    let mut db = app.pool.get().await.map_err(|_| Error::Internal)?;
    let resource = format!("{}/oauth2/userinfo", app.issuer);
    let tx = db.transaction().await?;
    let Some(row) = access_row(&*tx, &oauth::hash(token.as_bytes()), Some(&resource)).await? else {
        return Ok(None);
    };
    let client: String = row.get("client");
    let scopes: Vec<String> =
        serde_json::from_value(row.get("scopes")).map_err(|_| Error::Internal)?;
    let resources: Vec<String> =
        serde_json::from_value(row.get("resources")).map_err(|_| Error::Internal)?;
    let confirmation: Option<Value> = row.get("confirmation");
    if client != oauth_client::ATTENDANCE
        || !oauth_client::attendance_scopes(&scopes)
        || resources != [resource.as_str()]
        || confirmation.is_some()
    {
        return Ok(None);
    }
    let available: bool = tx
        .query_one(
            r#"SELECT EXISTS (
                 SELECT 1 FROM neon_auth."oauthResource" r
                 JOIN neon_auth."oauthClientResource" cr ON cr."resourceId"=r.identifier
                 WHERE r.identifier=$1 AND cr."clientId"=$2 AND NOT COALESCE(r.disabled,false)
               )"#,
            &[&resource, &oauth_client::ATTENDANCE],
        )
        .await?
        .get(0);
    if !available {
        return Ok(None);
    }
    let user: String = row.get("user");
    let Some(grant) = crate::access::load(&tx, &user).await? else {
        return Ok(None);
    };
    if grant.requires_setup()
        || (scopes.iter().any(|scope| scope == "attendance:students")
            && !(grant.is_admin() && grant.can_read() && grant.can_write()))
        || (scopes
            .iter()
            .any(|scope| scope == oauth_client::ATTENDANCE_CHECKINS)
            && !can_sync_attendance(&grant))
    {
        return Ok(None);
    }
    let name: String = tx
        .query_one(
            r#"SELECT name FROM neon_auth."user" WHERE id=$1::text::uuid"#,
            &[&user],
        )
        .await?
        .get(0);
    let mut result = json!({"sub": user, "name": name});
    if scopes.iter().any(|scope| scope == "attendance:courses") {
        if grant.is_student() || !grant.can_read() {
            return Ok(None);
        }
        result["courses"] = desktop_course_list(&tx, &grant).await?;
    }
    tx.commit().await?;
    Ok(Some(result))
}

// The desktop stream and HTTP read share the same current authorization check.
pub(crate) async fn attendance_courses(
    pool: &deadpool_postgres::Pool,
    issuer: &str,
    headers: &HeaderMap,
    include_courses: bool,
) -> Result<Option<(Value, i64)>, Error> {
    let Ok(Some(value)) = oauth_dpop::one_header(headers, "authorization", 4096) else {
        return Ok(None);
    };
    let Some((scheme, token)) = oauth_dpop::authorization(value) else {
        return Ok(None);
    };
    if !scheme.eq_ignore_ascii_case("Bearer") {
        return Ok(None);
    }
    let mut db = pool.get().await.map_err(|_| Error::Internal)?;
    let tx = db.transaction().await?;
    let Some((grant, expires)) =
        attendance_course_grant(&tx, issuer, &oauth::hash(token.as_bytes())).await?
    else {
        return Ok(None);
    };
    let courses = if include_courses {
        desktop_course_list(&tx, &grant).await?
    } else {
        Value::Null
    };
    tx.commit().await?;
    Ok(Some((courses, expires)))
}

pub(crate) async fn attendance_course_grant(
    tx: &tokio_postgres::Transaction<'_>,
    issuer: &str,
    token_hash: &str,
) -> Result<Option<(crate::access::Grant, i64)>, Error> {
    let resource = format!("{issuer}/oauth2/userinfo");
    let Some(row) = access_row(tx, token_hash, Some(&resource)).await? else {
        return Ok(None);
    };
    let scopes: Vec<String> =
        serde_json::from_value(row.get("scopes")).map_err(|_| Error::Internal)?;
    let resources: Vec<String> =
        serde_json::from_value(row.get("resources")).map_err(|_| Error::Internal)?;
    if row.get::<_, String>("client") != oauth_client::ATTENDANCE
        || !oauth_client::attendance_scopes(&scopes)
        || !scopes.iter().any(|s| s == "attendance:courses")
        || resources != [resource.as_str()]
        || row.get::<_, Option<Value>>("confirmation").is_some()
    {
        return Ok(None);
    }
    let available: bool = tx.query_one(r#"SELECT EXISTS (SELECT 1 FROM neon_auth."oauthResource" r JOIN neon_auth."oauthClientResource" cr ON cr."resourceId"=r.identifier WHERE r.identifier=$1 AND cr."clientId"=$2 AND NOT COALESCE(r.disabled,false))"#, &[&resource, &oauth_client::ATTENDANCE]).await?.get(0);
    if !available {
        return Ok(None);
    }
    let user: String = row.get("user");
    let Some(grant) = crate::access::load(tx, &user).await? else {
        return Ok(None);
    };
    if grant.requires_setup() || grant.is_student() || !grant.can_read() {
        return Ok(None);
    }
    Ok(Some((grant, row.get("expires"))))
}

// Match the desktop picker, including automatic courses and retained enrollment history.
const DESKTOP_COURSE_VISIBLE: &str = "c.open AND ($1 OR EXISTS (
    SELECT 1 FROM students s WHERE s.teacher_id=$2::text::uuid AND s.active AND
      (NOT c.requires_enrollment OR EXISTS (
        SELECT 1 FROM course_enrollments ce WHERE ce.course_id=c.id AND ce.student_id=s.id
      ))
))";

async fn desktop_course_list(
    tx: &tokio_postgres::Transaction<'_>,
    grant: &crate::access::Grant,
) -> Result<Value, Error> {
    let rows = tx.query(
        &format!("SELECT c.id::text, c.name FROM courses c WHERE {DESKTOP_COURSE_VISIBLE} ORDER BY c.name,c.id"),
        &[&grant.is_admin(), &grant.id()],
    ).await?;
    Ok(json!(
        rows.iter()
            .map(|row| json!({"id":row.get::<_, String>(0),"name":row.get::<_, String>(1)}))
            .collect::<Vec<_>>()
    ))
}

pub(crate) async fn desktop_course_dashboard(
    tx: &tokio_postgres::Transaction<'_>,
    grant: &crate::access::Grant,
    course_id: &str,
) -> Result<Option<Value>, Error> {
    let course = format!(
        "SELECT c.id FROM courses c WHERE c.id=$3::text::uuid AND {DESKTOP_COURSE_VISIBLE}"
    );
    let today = "to_char(statement_timestamp() AT TIME ZONE 'Asia/Damascus', 'YYYY-MM-DD')";
    let scope = format!(
        "ce.active AND s.active AND ($1 OR s.teacher_id=$2::text::uuid) AND (e.payload->>'date') COLLATE \"C\" <= {today}"
    );
    let projection = crate::public_attendance::effective_attendance_ctes(&course, &scope);
    let query = format!(
        r#"{projection}, recent AS (
        SELECT day COLLATE "C" AS day,
               count(*) FILTER (WHERE status IN ('present', 'early', 'late')) AS count
        FROM latest
        WHERE status IN ('present', 'early', 'late', 'absent', 'excused')
          AND day COLLATE "C" ~ '^[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}$'
          AND pg_input_is_valid(CASE WHEN left(day, 4) = '0000' THEN '0400' || substring(day from 5) ELSE day END, 'date')
        GROUP BY day COLLATE "C" ORDER BY day DESC LIMIT 14
      )
      SELECT jsonb_build_object('days', COALESCE(
        (SELECT jsonb_agg(jsonb_build_object('date', day, 'count', count) ORDER BY day) FROM recent),
        '[]'::jsonb)) FROM course"#
    );
    Ok(tx
        .query_opt(&query, &[&grant.is_admin(), &grant.id(), &course_id])
        .await?
        .map(|row| row.get(0)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanad_pkce_accepts_legacy_s256_challenges() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
        assert_eq!(oauth::hash(verifier.as_bytes()), challenge);
        assert!(verify_pkce_s256(verifier, challenge));
        assert!(!verify_pkce_s256("wrong", challenge));
        assert!(!verify_pkce_s256(
            verifier,
            &oauth::hash(b"different verifier")
        ));
    }
}
