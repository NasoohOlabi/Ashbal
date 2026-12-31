use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::{
    aead, digest,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tokio_postgres::Transaction;

use crate::{
    access,
    auth_browser::phone,
    auth_invite_link, credentials,
    ledger::{iso_datetime, js_trim, valid_uuid},
    roster_admin,
    staff_reads::admin_board,
    writes::{Error, StudentNameError},
};

const FAMILY: &str = "/api/admin/accounts/family";
const INVITE: &str = "/api/admin/accounts/invite";
const REISSUE: &str = "/api/admin/accounts/reissue-invitation";
const INVITE_MESSAGE: &str = "/api/admin/accounts/invite-message";
const VERIFY_PHONE: &str = "/api/admin/accounts/verify-phone";
const GRANT: &str = "/api/admin/accounts/grant";
const DISABLE: &str = "/api/admin/accounts/disable";
const DELETE: &str = "/api/admin/accounts/delete";
const RESET: &str = "/api/admin/accounts/reset-password";
const GENERATED_RESET: &str = "/api/admin/accounts/reset-password-generated";

#[cfg(test)]
#[path = "admin_accounts/roster_tests.rs"]
mod roster_tests;

pub(crate) const PATHS: &[&str] = &[
    FAMILY,
    INVITE,
    REISSUE,
    INVITE_MESSAGE,
    VERIFY_PHONE,
    GRANT,
    DISABLE,
    DELETE,
    RESET,
    GENERATED_RESET,
];

#[derive(Clone, Copy)]
pub(crate) enum InvitationDelivery<'a> {
    Browser(&'a str),
    Mcp(&'a str),
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    Administrator,
    Teacher,
    Student,
}

impl Role {
    fn name(self) -> &'static str {
        match self {
            Role::Administrator => "administrator",
            Role::Teacher => "teacher",
            Role::Student => "student",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct InviteInput {
    request_id: String,
    people: Vec<Person>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Person {
    first_name: String,
    last_name: String,
    father_name: Option<String>,
    birth_year: Option<i64>,
    allow_duplicate: Option<bool>,
    role: Role,
    phone: String,
    phone_confirmed: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Invitation {
    first_name: String,
    last_name: String,
    role: Role,
    phone: String,
    code: String,
}

#[derive(Deserialize, Serialize)]
struct Invitations {
    invitations: Vec<Invitation>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RevealInput {
    request_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct VerifyPhoneInput {
    auth_user_id: String,
    phone: String,
    phone_confirmed: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum LegacyMode {
    ReadWrite,
    ReadOnly,
    WriteOnly,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Expiry {
    Date(String),
    None,
}

impl Expiry {
    fn date(&self) -> Result<Option<&str>, Error> {
        match self {
            Self::None => Ok(None),
            Self::Date(value) if iso_datetime(value) => Ok(Some(value)),
            Self::Date(_) => Err(Error::Invalid),
        }
    }
}

#[derive(Deserialize)]
#[serde(
    deny_unknown_fields,
    tag = "role",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
enum GrantInput {
    Administrator {
        auth_user_id: String,
        name: String,
    },
    Teacher {
        auth_user_id: String,
        name: String,
        expires_at: Expiry,
    },
    Student {
        auth_user_id: String,
        student_id: String,
        expires_at: Expiry,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AccountInput {
    auth_user_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RoleChange {
    auth_user_id: String,
    role: Role,
    active: Option<bool>,
    #[serde(default, deserialize_with = "provided_expiry")]
    expires_at: Option<Expiry>,
}

fn provided_expiry<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Expiry>, D::Error> {
    Expiry::deserialize(deserializer).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PasswordInput {
    auth_user_id: String,
    password: String,
    password_confirmation: String,
}

fn input<T: DeserializeOwned>(body: Value) -> Result<T, Error> {
    serde_json::from_value(body).map_err(|_| Error::Invalid)
}

fn valid_name(value: &str, max: usize) -> Result<&str, Error> {
    let name = js_trim(value);
    if name.is_empty() || name.encode_utf16().count() > max {
        return Err(Error::Invalid);
    }
    Ok(name)
}

fn confirmed_phone(value: &str, confirmed: bool) -> Result<String, Error> {
    if !confirmed {
        return Err(Error::Invalid);
    }
    phone(value).ok_or(Error::Invalid)
}

fn other_account<'a>(id: &'a str, subject: &str, max: usize) -> Result<&'a str, Error> {
    if id.is_empty() || id.encode_utf16().count() > max {
        return Err(Error::Invalid);
    }
    if id == subject {
        return Err(Error::Forbidden);
    }
    Ok(id)
}

fn internal(message: &'static str) -> Error {
    Error::Other(message.into())
}

fn temporary_password() -> Result<String, Error> {
    let mut bytes = [0; 12];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| internal("Temporary password generation failed"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

async fn hash(password: &str) -> Result<String, Error> {
    let password = password.to_owned();
    tokio::task::spawn_blocking(move || credentials::hash_password(&password))
        .await
        .map_err(|error| Error::Other(error.into()))?
        .map_err(internal)
}

pub(crate) async fn lock_auth(tx: &Transaction<'_>, path: &str) -> Result<(), Error> {
    if matches!(
        path,
        FAMILY
            | INVITE
            | REISSUE
            | VERIFY_PHONE
            | GRANT
            | RESET
            | GENERATED_RESET
            | DISABLE
            | DELETE
            | "/api/me/profile"
    ) {
        tx.query_one(
            "SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))",
            &[],
        )
        .await?;
    }
    Ok(())
}

async fn lock_id(tx: &Transaction<'_>, id: &str) -> Result<(), Error> {
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        &[&id],
    )
    .await?;
    Ok(())
}

async fn revoke_access(tx: &Transaction<'_>, subject: &str, sessions: bool) -> Result<(), Error> {
    if sessions {
        tx.execute(
            r#"DELETE FROM neon_auth.session WHERE "userId"::text = $1"#,
            &[&subject],
        )
        .await?;
    }
    tx.execute(
        "DELETE FROM neon_auth.verification
         WHERE starts_with(identifier, 'wartaq:telegram:') AND right(identifier, length($1)) = $1",
        &[&format!(":{subject}")],
    )
    .await?;
    Ok(())
}

async fn invite(
    tx: &Transaction<'_>,
    subject: &str,
    payload: InviteInput,
    delivery: InvitationDelivery<'_>,
) -> Result<Value, Error> {
    let request = &payload.request_id;
    if !valid_uuid(request) || !(1..=50).contains(&payload.people.len()) {
        return Err(Error::Invalid);
    }
    let people = payload
        .people
        .iter()
        .map(|person| {
            if matches!(person.role, Role::Student) && js_trim(&person.last_name).is_empty() {
                return Err(StudentNameError::LastNameRequired.into());
            }
            Ok((
                valid_name(&person.first_name, 49)?,
                valid_name(&person.last_name, 49)?,
                person,
                confirmed_phone(&person.phone, person.phone_confirmed)?,
            ))
        })
        .collect::<Result<Vec<_>, Error>>()?;
    lock_id(tx, request).await?;
    if tx
        .query_opt(
            "SELECT 1 FROM app_accounts WHERE invitation_request_id = $1::text::uuid LIMIT 1",
            &[request],
        )
        .await?
        .is_some()
    {
        return Err(Error::Conflict);
    }
    let mut name_keys = people
        .iter()
        .filter(|(_, _, person, _)| matches!(person.role, Role::Student))
        .flat_map(|(first, last, _, _)| {
            ashbal_common::student_name_keys(&format!("{first} {last}"), Some(first), Some(last))
        })
        .collect::<Vec<_>>();
    name_keys.sort_unstable();
    name_keys.dedup();
    roster_admin::lock_name_keys(tx, &name_keys).await?;
    let mut duplicate_candidates = Vec::new();
    let mut invitations = Vec::with_capacity(people.len());
    for (first, last, person, phone) in people {
        let role = person.role;
        let name = format!("{first} {last}");
        let (father, year) = if matches!(role, Role::Student) {
            let father = roster_admin::father_name(person.father_name.as_deref())?;
            let year = roster_admin::validate_birth_year(tx, person.birth_year).await?;
            duplicate_candidates.extend(
                roster_admin::check_student_name(
                    tx,
                    roster_admin::StudentName {
                        id: None,
                        name: &name,
                        first: Some(first),
                        last: Some(last),
                        father,
                        year,
                        allow_duplicate: person.allow_duplicate.unwrap_or(false),
                    },
                    None,
                    true,
                )
                .await?,
            );
            (father, year)
        } else {
            if person.father_name.is_some()
                || person.birth_year.is_some()
                || person.allow_duplicate.is_some()
            {
                return Err(Error::Invalid);
            }
            (None, None)
        };
        let user: String = tx
            .query_one(
                r#"WITH identity AS (SELECT gen_random_uuid() AS id)
               INSERT INTO neon_auth."user" (id, name, email, "emailVerified")
               SELECT id, $1, id::text || '@invitation.invalid', true FROM identity
               RETURNING id::text"#,
                &[&name],
            )
            .await?
            .get(0);
        tx.execute(
            r#"INSERT INTO neon_auth.account ("accountId", "providerId", "userId")
               VALUES ($1, 'credential', $1::text::uuid)"#,
            &[&user],
        )
        .await?;
        match role {
            Role::Student => tx.execute(
                "WITH profile AS (
                    INSERT INTO students (id, name, first_name, last_name, teacher_id, father_name, birth_year)
                    VALUES (gen_random_uuid(), $1, $2, $3, NULL, $7, $8) RETURNING id
                 )
                 INSERT INTO app_accounts
                    (auth_user_id, role, student_id, invitation_request_id, verified_phone)
                 SELECT $4, 'student', id, $5::text::uuid, $6 FROM profile",
                &[&name, &first, &last, &user, &request, &phone, &father, &year],
            ).await?,
            Role::Teacher | Role::Administrator => tx.execute(
                "WITH profile AS (
                    INSERT INTO teachers (id, auth_user_id, name, access_mode)
                    VALUES (gen_random_uuid(), $1, $2, 'read_write') RETURNING id
                 )
                 INSERT INTO app_accounts
                    (auth_user_id, role, teacher_id, invitation_request_id, verified_phone)
                 SELECT $1, $3, id, $4::text::uuid, $5 FROM profile",
                &[&user, &name, &role.name(), &request, &phone],
            ).await?,
        };
        invitations.push(Invitation {
            first_name: first.to_owned(),
            last_name: last.to_owned(),
            role,
            phone,
            code: auth_invite_link::issue(tx, &user).await?,
        });
    }
    let invitations = Invitations { invitations };
    if let InvitationDelivery::Mcp(secret) = delivery {
        let sealed = seal(secret, subject, request, &invitations)?;
        tx.execute(
            r#"DELETE FROM neon_auth.verification
               WHERE identifier LIKE 'wartaq:invite-message:%' AND "expiresAt" <= now()"#,
            &[],
        )
        .await?;
        tx.execute(
            r#"INSERT INTO neon_auth.verification (id, identifier, value, "expiresAt")
               VALUES (gen_random_uuid(), $1, $2, now() + interval '15 minutes')"#,
            &[&receipt_id(subject, request), &sealed],
        )
        .await?;
        Ok(crate::writes::with_duplicate_candidates(
            json!({"requestId": request}),
            duplicate_candidates,
        ))
    } else {
        Ok(crate::writes::with_duplicate_candidates(
            json!(invitations),
            duplicate_candidates,
        ))
    }
}

async fn reissue(tx: &Transaction<'_>, subject: &str, data: AccountInput) -> Result<Value, Error> {
    let target = other_account(&data.auth_user_id, subject, 256)?;
    if !valid_uuid(target) || access::load(tx, target).await?.is_none() {
        return Err(Error::Invalid);
    }
    let account = tx
        .query_opt(
            r#"SELECT u.name, a.role, a.verified_phone FROM app_accounts a
           JOIN neon_auth."user" u ON u.id::text = a.auth_user_id
           WHERE a.auth_user_id = $1"#,
            &[&target],
        )
        .await?
        .ok_or(Error::Invalid)?;
    let credentials = tx
        .query(
            r#"SELECT "accountId" FROM neon_auth.account
           WHERE "userId" = $1::text::uuid AND "providerId" = 'credential' FOR UPDATE"#,
            &[&target],
        )
        .await?;
    if credentials.is_empty() {
        tx.execute(
            r#"INSERT INTO neon_auth.account ("accountId", "providerId", "userId")
               VALUES ($1, 'credential', $1::text::uuid)"#,
            &[&target],
        )
        .await?;
    } else if credentials.len() == 1 && credentials[0].get::<_, &str>(0) == target {
        tx.execute(
            r#"UPDATE neon_auth.account SET password = NULL, "updatedAt" = now()
               WHERE "userId" = $1::text::uuid AND "providerId" = 'credential' AND "accountId" = $1"#,
            &[&target],
        ).await?;
    } else {
        return Err(Error::Invalid);
    }
    tx.execute(
        "UPDATE app_accounts SET invitation_requires_setup = false,
           invitation_request_id = COALESCE(invitation_request_id, gen_random_uuid())
         WHERE auth_user_id = $1",
        &[&target],
    )
    .await?;
    revoke_access(tx, target, true).await?;
    let code = auth_invite_link::issue(tx, target).await?;
    Ok(json!({"invitations": [{
        "firstName": account.get::<_, &str>(0), "lastName": "",
        "role": account.get::<_, &str>(1), "phone": account.get::<_, Option<&str>>(2).unwrap_or_default(), "code": code
    }]}))
}

fn receipt_id(subject: &str, request: &str) -> String {
    format!("wartaq:invite-message:{request}:{subject}")
}

fn receipt_key(secret: &str) -> Result<aead::LessSafeKey, Error> {
    let mut key = digest::Context::new(&digest::SHA256);
    key.update(b"wartaq:invite-message:v1\0");
    key.update(secret.as_bytes());
    aead::UnboundKey::new(&aead::AES_256_GCM, key.finish().as_ref())
        .map(aead::LessSafeKey::new)
        .map_err(|_| internal("Invalid invitation receipt key"))
}

fn receipt_aad(subject: &str, request: &str) -> aead::Aad<Vec<u8>> {
    aead::Aad::from(json!([subject, request]).to_string().into_bytes())
}

// The existing wire format stores nonce and tag before the ciphertext.
fn seal(
    secret: &str,
    subject: &str,
    request: &str,
    invitations: &Invitations,
) -> Result<String, Error> {
    let mut nonce = [0; 12];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| internal("Invitation receipt nonce generation failed"))?;
    let mut bytes = serde_json::to_vec(invitations)
        .map_err(|_| internal("Invitation receipt serialization failed"))?;
    let tag = receipt_key(secret)?
        .seal_in_place_separate_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            receipt_aad(subject, request),
            &mut bytes,
        )
        .map_err(|_| internal("Invitation receipt encryption failed"))?;
    Ok(URL_SAFE_NO_PAD.encode([nonce.as_slice(), tag.as_ref(), &bytes].concat()))
}

fn open(secret: &str, subject: &str, request: &str, encoded: &str) -> Result<Value, Error> {
    let bytes = URL_SAFE_NO_PAD
        .decode(encoded)
        .map_err(|_| internal("Invalid invitation receipt encoding"))?;
    let Some((prefix, ciphertext)) = bytes.split_at_checked(28) else {
        return Err(internal("Invalid invitation receipt length"));
    };
    let (nonce, tag) = prefix.split_at(12);
    let nonce = aead::Nonce::try_assume_unique_for_key(nonce)
        .map_err(|_| internal("Invalid invitation receipt nonce"))?;
    let mut bytes = [ciphertext, tag].concat();
    let plain = receipt_key(secret)?
        .open_in_place(nonce, receipt_aad(subject, request), &mut bytes)
        .map_err(|_| internal("Invitation receipt authentication failed"))?;
    serde_json::from_slice(plain).map_err(|_| internal("Invalid invitation receipt content"))
}

async fn reveal(
    tx: &Transaction<'_>,
    subject: &str,
    body: RevealInput,
    secret: &str,
) -> Result<Value, Error> {
    if !valid_uuid(&body.request_id) {
        return Err(Error::Invalid);
    }
    let row = tx
        .query_opt(
            r#"DELETE FROM neon_auth.verification
           WHERE identifier = $1 AND "expiresAt" > now() RETURNING value"#,
            &[&receipt_id(subject, &body.request_id)],
        )
        .await?
        .ok_or(Error::NotFound)?;
    let decoded = open(secret, subject, &body.request_id, row.get(0))?;
    let invitations =
        serde_json::from_value::<Invitations>(decoded).map_err(|_| Error::NotFound)?;
    Ok(json!(invitations))
}

async fn verify_phone(
    tx: &Transaction<'_>,
    subject: &str,
    data: VerifyPhoneInput,
) -> Result<(), Error> {
    let phone = confirmed_phone(&data.phone, data.phone_confirmed)?;
    let target = other_account(&data.auth_user_id, subject, usize::MAX)?;
    let Some(row) = tx
        .query_opt(
            "SELECT verified_phone FROM app_accounts WHERE auth_user_id = $1 FOR UPDATE",
            &[&target],
        )
        .await?
    else {
        return Err(Error::Invalid);
    };
    let changed = tx.execute(
        "UPDATE app_accounts a SET verified_phone = $2
         WHERE auth_user_id = $1 AND active AND (expires_at IS NULL OR expires_at > now())
         AND ((role = 'student' AND EXISTS (SELECT 1 FROM students s WHERE s.id = a.student_id AND s.active AND s.deleted_at IS NULL))
           OR (role IN ('teacher', 'administrator') AND EXISTS (
               SELECT 1 FROM teachers t WHERE t.id = a.teacher_id AND t.active AND t.archived_at IS NULL
               AND (t.expires_at IS NULL OR t.expires_at > now()))))",
        &[&target, &phone],
    ).await?;
    if changed == 0 {
        return Err(Error::Invalid);
    }
    if row.get::<_, Option<&str>>(0) != Some(phone.as_str()) {
        revoke_access(tx, target, true).await?;
        auth_invite_link::revoke(tx, target).await?;
    }
    Ok(())
}

enum GrantTarget<'a> {
    Student(&'a str),
    Staff { role: Role, name: &'a str },
}

async fn lock_teacher_group(tx: &Transaction<'_>) -> Result<(), Error> {
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended('ashbal:teacher-group', 0))",
        &[],
    )
    .await?;
    Ok(())
}

async fn student_profile(tx: &Transaction<'_>, id: &str) -> Result<(), Error> {
    tx.query_opt(
        "SELECT id FROM students WHERE id = $1::text::uuid AND deleted_at IS NULL FOR SHARE",
        &[&id],
    )
    .await?
    .ok_or(Error::Conflict)?;
    Ok(())
}

async fn staff_profile(
    tx: &Transaction<'_>,
    user: &str,
    teacher: Option<&str>,
    name: &str,
) -> Result<String, Error> {
    let teacher = match teacher {
        Some(teacher) => teacher.to_owned(),
        None => tx
            .query_one(
                "INSERT INTO teachers (id, auth_user_id, name, access_mode)
             VALUES (gen_random_uuid(), $1, left(btrim($2), 100), 'read_write')
             ON CONFLICT (auth_user_id) DO UPDATE SET auth_user_id = EXCLUDED.auth_user_id
             RETURNING id::text",
                &[&user, &name],
            )
            .await?
            .get(0),
    };
    tx.query_opt(
        "SELECT id FROM teachers WHERE id = $1::text::uuid AND archived_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM app_accounts WHERE teacher_id = teachers.id AND auth_user_id <> $2)
         FOR UPDATE",
        &[&teacher, &user],
    )
    .await?
    .ok_or(Error::Conflict)?;
    Ok(teacher)
}

async fn change_role(tx: &Transaction<'_>, subject: &str, data: RoleChange) -> Result<(), Error> {
    let user = other_account(&data.auth_user_id, subject, 256)?;
    if data.active == Some(false) {
        return Err(Error::Invalid);
    }
    let expiry = data.expires_at.as_ref().map(Expiry::date).transpose()?;
    lock_teacher_group(tx).await?;
    lock_id(tx, user).await?;
    let account = tx.query_opt(
        r#"SELECT a.role, a.teacher_id::text, a.student_id::text,
                  COALESCE(CASE WHEN a.role = 'student' THEN s.name ELSE t.name END, u.name),
                  CASE WHEN a.role = 'student' THEN s.deleted_at IS NULL ELSE t.archived_at IS NULL END
           FROM app_accounts a JOIN neon_auth."user" u ON u.id::text = a.auth_user_id
           LEFT JOIN students s ON s.id = a.student_id LEFT JOIN teachers t ON t.id = a.teacher_id
           WHERE a.auth_user_id = $1 FOR UPDATE OF a"#,
        &[&user],
    ).await?.ok_or(Error::Invalid)?;
    let previous: &str = account.get(0);
    let mut teacher: Option<String> = account.get(1);
    let mut student: Option<String> = account.get(2);
    let name: &str = account.get(3);
    if !account.get::<_, bool>(4) {
        return Err(Error::Conflict);
    }
    let enable = data.active == Some(true);
    let role = data.role.name();
    match data.role {
        Role::Student => {
            if let Some(student) = &student {
                student_profile(tx, student).await?;
            } else {
                student = Some(tx.query_one(
                    "INSERT INTO students (id, name) VALUES (gen_random_uuid(), left($1, 200)) RETURNING id::text",
                    &[&name],
                ).await?.get(0));
            }
        }
        Role::Teacher | Role::Administrator => {
            let id = staff_profile(tx, user, teacher.as_deref(), name).await?;
            if enable || expiry.is_some() || role == "administrator" {
                tx.execute(
                    "UPDATE teachers SET active = active OR $2,
                      expires_at = CASE WHEN $3 THEN $4::text::timestamptz ELSE expires_at END,
                      access_mode = CASE WHEN $5 THEN 'read_write' ELSE access_mode END
                     WHERE id = $1::text::uuid",
                    &[
                        &id,
                        &enable,
                        &expiry.is_some(),
                        &expiry.flatten(),
                        &(role == "administrator"),
                    ],
                )
                .await?;
            }
            teacher = Some(id);
        }
    }
    tx.execute(
        "UPDATE app_accounts SET role = $2, teacher_id = $3::text::uuid, student_id = $4::text::uuid,
           active = active OR $5,
           expires_at = CASE WHEN $6 THEN $7::text::timestamptz ELSE expires_at END
         WHERE auth_user_id = $1",
        &[&user, &role, &teacher, &student, &enable, &expiry.is_some(), &expiry.flatten()],
    ).await?;
    if role != previous {
        auth_invite_link::revoke(tx, user).await?;
        revoke_access(tx, user, false).await?;
    }
    Ok(())
}

async fn grant(tx: &Transaction<'_>, subject: &str, mut body: Value) -> Result<(), Error> {
    if let Ok(change) = serde_json::from_value::<RoleChange>(body.clone()) {
        return change_role(tx, subject, change).await;
    }
    if let Some(mode) = body
        .as_object_mut()
        .and_then(|object| object.remove("mode"))
    {
        input::<LegacyMode>(mode)?;
    }
    let grant: GrantInput = input(body)?;
    let (user, target, expiry) = match &grant {
        GrantInput::Administrator { auth_user_id, name } => (
            auth_user_id,
            GrantTarget::Staff {
                role: Role::Administrator,
                name: valid_name(name, 100)?,
            },
            None,
        ),
        GrantInput::Teacher {
            auth_user_id,
            name,
            expires_at,
        } => (
            auth_user_id,
            GrantTarget::Staff {
                role: Role::Teacher,
                name: valid_name(name, 100)?,
            },
            expires_at.date()?,
        ),
        GrantInput::Student {
            auth_user_id,
            student_id,
            expires_at,
        } => {
            if !valid_uuid(student_id) {
                return Err(Error::Invalid);
            }
            (
                auth_user_id,
                GrantTarget::Student(student_id),
                expires_at.date()?,
            )
        }
    };
    let user = other_account(user, subject, 256)?;
    // Teacher archive and group reassignment use the same lock before taking row locks.
    lock_teacher_group(tx).await?;
    lock_id(tx, user).await?;
    if tx
        .query_opt(
            r#"SELECT id FROM neon_auth."user" WHERE id::text = $1 FOR SHARE"#,
            &[&user],
        )
        .await?
        .is_none()
    {
        return Err(Error::Invalid);
    }
    let current = tx.query_opt(
        "SELECT role, teacher_id::text, student_id::text FROM app_accounts WHERE auth_user_id = $1 FOR UPDATE",
        &[&user],
    )
    .await?;
    let mut teacher = current
        .as_ref()
        .and_then(|row| row.get::<_, Option<String>>(1));
    let mut student = current
        .as_ref()
        .and_then(|row| row.get::<_, Option<String>>(2));
    let role = match target {
        GrantTarget::Student(id) => {
            if student
                .as_deref()
                .is_some_and(|existing| !existing.eq_ignore_ascii_case(id))
            {
                return Err(Error::Conflict);
            }
            let released: bool = tx
                .query_one(
                    "SELECT ashbal_release_unused_roster_student($1::text::uuid, $2)",
                    &[&id, &user],
                )
                .await?
                .get(0);
            if !released {
                return Err(Error::Conflict);
            }
            student_profile(tx, id).await?;
            student = Some(id.to_owned());
            Role::Student
        }
        GrantTarget::Staff { role, name } => {
            let id = staff_profile(tx, user, teacher.as_deref(), name).await?;
            tx.execute(
                "UPDATE teachers SET name = $2, active = true, access_mode = 'read_write',
                   expires_at = $3::text::timestamptz WHERE id = $1::text::uuid",
                &[&id, &name, &expiry],
            )
            .await?;
            teacher = Some(id);
            role
        }
    };
    tx.execute(
        "INSERT INTO app_accounts (auth_user_id, role, teacher_id, student_id, active, expires_at)
         VALUES ($1, $2, $3::text::uuid, $4::text::uuid, true, $5::text::timestamptz)
         ON CONFLICT (auth_user_id) DO UPDATE SET role = EXCLUDED.role, teacher_id = EXCLUDED.teacher_id,
            student_id = EXCLUDED.student_id, active = true, expires_at = EXCLUDED.expires_at",
        &[&user, &role.name(), &teacher, &student, &expiry],
    ).await?;
    if current.is_some_and(|row| row.get::<_, &str>(0) != role.name()) {
        auth_invite_link::revoke(tx, user).await?;
    }
    revoke_access(tx, user, false).await
}

async fn reset(
    tx: &Transaction<'_>,
    target: &str,
    password: &str,
    generated: bool,
) -> Result<Option<Value>, Error> {
    let row = tx
        .query_opt(
            "SELECT verified_phone FROM app_accounts WHERE auth_user_id = $1 FOR UPDATE",
            &[&target],
        )
        .await?;
    let mut result = None;
    if generated {
        let phone = row
            .as_ref()
            .and_then(|row| row.get::<_, Option<&str>>(0))
            .filter(|phone| !phone.is_empty())
            .ok_or(Error::Invalid)?;
        result = Some(
            json!({"loginIdentifier": phone, "loginMethod": "phone", "temporaryPassword": password}),
        );
    }
    let hash = hash(password).await?;
    let changed = tx
        .execute(
            r#"UPDATE neon_auth.account SET password = $2, "updatedAt" = now()
           WHERE "userId"::text = $1 AND "providerId" = 'credential'"#,
            &[&target, &hash],
        )
        .await?;
    if changed != 1 {
        return Err(Error::Invalid);
    }
    revoke_access(tx, target, true).await?;
    auth_invite_link::revoke(tx, target).await?;
    Ok(result)
}

async fn delete_account(tx: &Transaction<'_>, target: &str) -> Result<(), Error> {
    lock_id(tx, target).await?;
    // Block new foreign-key references while clearing existing OAuth state.
    if tx
        .query_opt(
            r#"SELECT id FROM neon_auth."user" WHERE id::text = $1 FOR UPDATE"#,
            &[&target],
        )
        .await?
        .is_none()
    {
        return Ok(());
    }
    revoke_access(tx, target, true).await?;
    auth_invite_link::revoke(tx, target).await?;
    tx.execute(
        r#"DELETE FROM neon_auth."oauthAccessToken" WHERE "userId"::text = $1 OR "refreshId" IN (
           SELECT id FROM neon_auth."oauthRefreshToken" WHERE "userId"::text = $1
        )"#,
        &[&target],
    )
    .await?;
    tx.execute(
        r#"DELETE FROM neon_auth."oauthRefreshToken" WHERE "userId"::text = $1"#,
        &[&target],
    )
    .await?;
    tx.execute(
        r#"DELETE FROM neon_auth."oauthConsent" WHERE "userId"::text = $1"#,
        &[&target],
    )
    .await?;
    tx.execute(
        r#"UPDATE neon_auth."oauthClient" SET "userId" = NULL WHERE "userId"::text = $1"#,
        &[&target],
    )
    .await?;
    tx.execute(
        r#"DELETE FROM neon_auth."user" WHERE id::text = $1"#,
        &[&target],
    )
    .await?;
    tx.query_one("SELECT ashbal_replace_roster_identity($1)", &[&target])
        .await?;
    Ok(())
}

pub(crate) async fn apply(
    tx: &Transaction<'_>,
    path: &str,
    subject: &str,
    body: Value,
    delivery: InvitationDelivery<'_>,
) -> Result<Value, Error> {
    match path {
        FAMILY if matches!(delivery, InvitationDelivery::Browser(_)) => {
            return crate::guardian::manage(tx, body).await;
        }
        INVITE => return invite(tx, subject, input(body)?, delivery).await,
        REISSUE => {
            if !matches!(delivery, InvitationDelivery::Browser(_)) {
                return Err(Error::Forbidden);
            }
            return reissue(tx, subject, input(body)?).await;
        }
        INVITE_MESSAGE => {
            let InvitationDelivery::Browser(secret) = delivery else {
                return Err(Error::NotFound);
            };
            return reveal(tx, subject, input(body)?, secret).await;
        }
        VERIFY_PHONE => verify_phone(tx, subject, input(body)?).await?,
        GRANT => grant(tx, subject, body).await?,
        DISABLE => {
            let data: AccountInput = input(body)?;
            let target = other_account(&data.auth_user_id, subject, 256)?;
            lock_id(tx, target).await?;
            tx.execute(
                "UPDATE app_accounts SET active = false WHERE auth_user_id = $1",
                &[&target],
            )
            .await?;
            revoke_access(tx, target, false).await?;
            auth_invite_link::revoke(tx, target).await?;
        }
        DELETE => {
            let data: AccountInput = input(body)?;
            let target = other_account(&data.auth_user_id, subject, 256)?;
            delete_account(tx, target).await?;
        }
        GENERATED_RESET => {
            if !matches!(delivery, InvitationDelivery::Browser(_)) {
                return Err(Error::Forbidden);
            }
            let data: AccountInput = input(body)?;
            let target = other_account(&data.auth_user_id, subject, 256)?;
            let password = temporary_password()?;
            return reset(tx, target, &password, true)
                .await?
                .ok_or(Error::Invalid);
        }
        RESET => {
            let data: PasswordInput = input(body)?;
            if data.password != data.password_confirmation
                || !(8..=128).contains(&data.password.encode_utf16().count())
            {
                return Err(Error::Invalid);
            }
            let target = other_account(&data.auth_user_id, subject, 256)?;
            reset(tx, target, &data.password, false).await?;
        }
        _ => return Err(Error::NotFound),
    }
    admin_board(tx, matches!(delivery, InvitationDelivery::Browser(_)))
        .await
        .map_err(Error::Other)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reveals_existing_node_receipts_for_the_creating_admin_only() {
        let secret = "fixture-only-secret";
        let subject = "e0cf5e35-39e8-4929-9408-fb5bc9688b70";
        let request = "60cf5e35-39e8-4929-9408-fb5bc9688b71";
        // Synthetic receipt generated by Node's AES-256-GCM implementation.
        let stored = concat!(
            "AAECAwQFBgcICQoLKjfl6uRiT8uyV9O-r5gqtfGl3CFAxcwxY38OiTYGNX8lIC2ecLm17VpB041-C_5NmI4BXM_UXh_DIZWJ",
            "kBbTYpft9KPM3VTYWJ7AVCm0hxEdNTzjTlQqVmI3lDL7MloiuIyZHNQgtR6iT9P4uFZ9Dv2wTnsyoRLH8WzGCw5mDqHq7tX",
            "yq1J1AgAE8DFBgtd91zzEPRzCoGReW8XShfYS"
        );
        let decoded = open(secret, subject, request, stored).unwrap();
        assert_eq!(
            decoded,
            json!({"invitations":[{
                "firstName": "Synthetic",
                "lastName": "Teacher",
                "role": "teacher",
                "phone": "+12025550109",
                "temporaryPassword": "fixture-password"
            }]})
        );
        assert!(open(secret, request, subject, stored).is_err());
        let current = json!({"invitations":[{
            "firstName": "Synthetic", "lastName": "Teacher", "role": "teacher",
            "phone": "+12025550109", "code": "SyntheticInviteABCDEFGHIJKLMNOPQ"
        }]});
        let invitations = input::<Invitations>(current.clone()).unwrap();
        let encoded = seal(secret, subject, request, &invitations).unwrap();
        assert_eq!(open(secret, subject, request, &encoded).unwrap(), current);
    }

    #[test]
    fn grant_expiry_is_required_and_nullable_for_teachers_and_students() {
        let missing = json!({"role":"teacher", "authUserId":"target", "name":"Synthetic"});
        let mut with_expiry = missing.clone();
        with_expiry["expiresAt"] = Value::Null;
        assert!(input::<GrantInput>(missing).is_err());
        assert!(matches!(
            input::<GrantInput>(with_expiry),
            Ok(GrantInput::Teacher {
                expires_at: Expiry::None,
                ..
            })
        ));
        assert!(
            input::<GrantInput>(json!({
                "role":"administrator", "authUserId":"target", "name":"Synthetic", "expiresAt":null
            }))
            .is_err()
        );
    }

    #[tokio::test]
    #[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
    async fn delete_account_revokes_login_and_keeps_the_student_roster() {
        use axum::{
            body::Body,
            http::{Request, StatusCode},
        };
        use tower::ServiceExt;

        let database_url = crate::test_support::database_url();
        let origin = "http://127.0.0.1:3000";
        let secret = "synthetic account-deletion signing secret";
        let api =
            crate::api::create(&database_url, origin, secret.into(), Some(secret.into())).unwrap();
        let db = api.pool().get().await.unwrap();
        let ids = db
            .query_one(
                "SELECT gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text",
                &[],
            )
            .await
            .unwrap();
        let admin: &str = ids.get(0);
        let target: &str = ids.get(1);
        let student: &str = ids.get(2);
        let replacement: &str = ids.get(3);
        let phone = "+12025550167";
        for id in [admin, target, replacement] {
            db.execute(r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, 'Synthetic identity', $1 || '@example.test')"#, &[&id]).await.unwrap();
            db.execute(r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt") VALUES ($1::text::uuid, $1, now() + interval '1 hour')"#, &[&id]).await.unwrap();
        }
        db.execute("INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid, $1, 'Synthetic admin', 'read_write')", &[&admin]).await.unwrap();
        db.execute("INSERT INTO students (id, name, whatsapp) VALUES ($1::text::uuid, 'Synthetic student', $2)", &[&student, &phone]).await.unwrap();
        db.execute("INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1, 'administrator', $1::text::uuid)", &[&admin]).await.unwrap();
        db.execute("INSERT INTO app_accounts (auth_user_id, role, student_id, verified_phone) VALUES ($1, 'student', $2::text::uuid, $3)", &[&target, &student, &phone]).await.unwrap();
        let note = json!({"kind":"note", "studentId":student, "date":"2026-11-28", "tags":["review"], "text":"Synthetic history"});
        db.execute("INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload) VALUES (gen_random_uuid(), $1::text::uuid, $2::text::uuid, $1, now(), $3)", &[&admin, &student, &note]).await.unwrap();
        db.execute(
            r#"INSERT INTO neon_auth."oauthClient" ("clientId", "redirectUris") VALUES ($1, '[]')"#,
            &[&target],
        )
        .await
        .unwrap();
        db.execute(r#"INSERT INTO neon_auth."oauthRefreshToken" (token, "clientId", "userId", "expiresAt", "createdAt", scopes) VALUES ($1, $1, $1::text::uuid, now() + interval '1 hour', now(), '[]')"#, &[&target]).await.unwrap();
        db.execute(r#"INSERT INTO neon_auth."oauthAccessToken" (token, "clientId", "refreshId", "expiresAt", "createdAt", scopes) SELECT $1, $1, id, now() + interval '1 hour', now(), '[]' FROM neon_auth."oauthRefreshToken" WHERE token = $1"#, &[&target]).await.unwrap();

        let router = api.router();
        let call = |path: &str, actor: &str, body: Value| {
            let cookie = crate::auth_get_session::signed_cookie(
                "session_token",
                actor,
                secret,
                false,
                false,
            );
            router.clone().oneshot(
                Request::post(path)
                    .header("origin", origin)
                    .header("x-user-id", actor)
                    .header("cookie", cookie.split(';').next().unwrap())
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
        };
        let telegram = || {
            router.clone().oneshot(
                Request::post("/api/telegram/student")
                    .header("authorization", format!("Bearer {secret}"))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({"action": "login-phone", "phone": phone}).to_string(),
                    ))
                    .unwrap(),
            )
        };
        let payload = json!({"authUserId": target});
        assert_eq!(telegram().await.unwrap().status(), StatusCode::OK);
        assert_eq!(
            call(DELETE, target, payload.clone())
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            call(DELETE, admin, json!({"authUserId": admin}))
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        for _ in 0..2 {
            let response = call(DELETE, admin, payload.clone()).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let board: Value = serde_json::from_slice(
                &axum::body::to_bytes(response.into_body(), usize::MAX)
                    .await
                    .unwrap(),
            )
            .unwrap();
            assert!(
                !board["accounts"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|account| account["authUserId"] == target)
            );
            assert!(
                board["students"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|entry| entry["studentId"] == student)
            );
        }
        assert_eq!(
            call(DELETE, target, payload).await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(telegram().await.unwrap().status(), StatusCode::FORBIDDEN);
        let stored: Value = db
            .query_one(
                "SELECT payload FROM events WHERE student_id = $1::text::uuid",
                &[&student],
            )
            .await
            .unwrap()
            .get(0);
        assert_eq!(stored, note);
        let new_grant = json!({"authUserId": replacement, "role": "student", "studentId": student, "expiresAt": null});
        assert_eq!(
            call(GRANT, admin, new_grant).await.unwrap().status(),
            StatusCode::OK
        );
        assert_eq!(telegram().await.unwrap().status(), StatusCode::OK);
        db.execute(
            "DELETE FROM events WHERE student_id = $1::text::uuid",
            &[&student],
        )
        .await
        .unwrap();
        assert_eq!(
            db.execute(
                r#"DELETE FROM neon_auth."oauthClient" WHERE "clientId" = $1"#,
                &[&target]
            )
            .await
            .unwrap(),
            1
        );
        db.execute(
            "DELETE FROM app_accounts WHERE auth_user_id IN ($1, $2, $3)",
            &[&admin, &target, &replacement],
        )
        .await
        .unwrap();
        db.execute(
            r#"DELETE FROM neon_auth."user" WHERE id IN ($1::text::uuid, $2::text::uuid)"#,
            &[&admin, &replacement],
        )
        .await
        .unwrap();
        db.execute("DELETE FROM teachers WHERE id = $1::text::uuid", &[&admin])
            .await
            .unwrap();
        db.execute(
            "DELETE FROM students WHERE id = $1::text::uuid",
            &[&student],
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    #[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
    async fn mcp_invite_creates_an_encrypted_one_use_browser_receipt() {
        let database_url = crate::test_support::database_url();
        let (mut db, connection) = tokio_postgres::connect(&database_url, tokio_postgres::NoTls)
            .await
            .unwrap();
        tokio::spawn(async move { connection.await.unwrap() });
        let tx = db.transaction().await.unwrap();
        let row = tx
            .query_one(
                "SELECT gen_random_uuid()::text, gen_random_uuid()::text",
                &[],
            )
            .await
            .unwrap();
        let subject: &str = row.get(0);
        let request: &str = row.get(1);
        let mut random = [0; 4];
        SystemRandom::new().fill(&mut random).unwrap();
        let phone = format!("+199{:09}", u32::from_be_bytes(random) % 1_000_000_000);
        let secret = "fixture-only-secret";
        lock_auth(&tx, INVITE).await.unwrap();
        let link = apply(
            &tx,
            INVITE,
            subject,
            json!({
                "requestId": request,
                "people": [{
                    "firstName": "Synthetic", "lastName": "Student", "role": "student",
                    "phone": phone, "phoneConfirmed": true
                }]
            }),
            InvitationDelivery::Mcp(secret),
        )
        .await
        .unwrap();
        let record = tx
            .query_one(
                r#"SELECT c.password, v.value
               FROM app_accounts a
               JOIN neon_auth.account c ON c."userId"::text = a.auth_user_id
               JOIN neon_auth.verification v ON v.identifier = $2 AND v."expiresAt" > now()
               WHERE a.invitation_request_id = $1::text::uuid AND NOT a.invitation_requires_setup"#,
                &[&request, &receipt_id(subject, request)],
            )
            .await
            .unwrap();
        let cipher: &str = record.get(1);
        assert_eq!(link, json!({"requestId": request}));
        assert!(!cipher.contains(&phone));
        assert!(matches!(
            apply(
                &tx,
                INVITE_MESSAGE,
                request,
                link.clone(),
                InvitationDelivery::Browser(secret),
            )
            .await,
            Err(Error::NotFound)
        ));
        let message = apply(
            &tx,
            INVITE_MESSAGE,
            subject,
            link.clone(),
            InvitationDelivery::Browser(secret),
        )
        .await
        .unwrap();
        assert_eq!(message["invitations"][0]["phone"], phone);
        let code = message["invitations"][0]["code"].as_str().unwrap();
        assert!(auth_invite_link::valid(code));
        assert!(!cipher.contains(code));
        assert!(record.get::<_, Option<&str>>(0).is_none());
        assert!(
            tx.query_opt(
                "SELECT 1 FROM neon_auth.verification WHERE identifier = $1",
                &[&auth_invite_link::identifier(code)]
            )
            .await
            .unwrap()
            .is_some()
        );
        assert!(matches!(
            apply(
                &tx,
                INVITE_MESSAGE,
                subject,
                link,
                InvitationDelivery::Browser(secret),
            )
            .await,
            Err(Error::NotFound)
        ));
        tx.rollback().await.unwrap();
    }
}
