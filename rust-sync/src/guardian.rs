use crate::{auth_invite_link, writes::Error};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::Transaction;

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Action {
    Review,
    Invite {
        student_ids: Vec<String>,
        confirmed: bool,
        revision: Option<String>,
    },
    Revoke {
        revision: String,
    },
}

pub(crate) async fn manage(tx: &Transaction<'_>, mut body: Value) -> Result<Value, Error> {
    let phone = body
        .as_object_mut()
        .and_then(|v| v.remove("phone"))
        .ok_or(Error::Invalid)?;
    let phone = phone
        .as_str()
        .and_then(crate::auth_browser::phone)
        .ok_or(Error::Invalid)?;
    let action: Action = serde_json::from_value(body).map_err(|_| Error::Invalid)?;
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended('ashbal:roster-sign-in',0))",
        &[],
    )
    .await?;
    let existing = tx
        .query_opt(
            "SELECT user_id::text,revision::text,to_jsonb(student_ids)
         FROM guardian_access WHERE phone=$1 FOR UPDATE",
            &[&phone],
        )
        .await?;
    let version = existing.as_ref().map(|r| r.get::<_, &str>(1));
    let candidates: Vec<String> = tx.query(
        "SELECT s.id::text FROM students s JOIN app_accounts a ON a.student_id=s.id AND a.role='student'
         WHERE s.active AND s.deleted_at IS NULL AND a.active AND (a.expires_at IS NULL OR a.expires_at>now())
           AND ashbal_normalize_roster_phone(s.whatsapp)=$1
           AND NOT EXISTS (SELECT 1 FROM app_accounts WHERE verified_phone=$1)
         ORDER BY s.id FOR SHARE OF s,a",
         &[&phone],
    ).await?.into_iter().map(|r|r.get(0)).collect();
    let selected = match action {
        Action::Review => {
            return Ok(json!({"candidates": candidates, "revision":version,
            "linked":existing.as_ref().map(|r|r.get::<_,Value>(2)).unwrap_or(json!([]))}));
        }
        Action::Revoke { revision } if Some(revision.as_str()) == version => None,
        Action::Invite {
            mut student_ids,
            confirmed: true,
            revision,
        } if revision.as_deref() == version => {
            student_ids.sort();
            student_ids.dedup();
            if student_ids.len() < 2 || student_ids.iter().any(|id| !candidates.contains(id)) {
                return Err(Error::Conflict);
            }
            Some(student_ids)
        }
        _ => return Err(Error::Conflict),
    };
    let user: String = if let Some(row) = existing {
        let user: String = row.get(0);
        tx.query_one("SELECT ashbal_revoke_roster_phone_access($1)", &[&user])
            .await?;
        tx.execute(r#"UPDATE neon_auth.account SET password=NULL WHERE "userId"=$1::text::uuid AND "providerId"='credential'"#,&[&user]).await?;
        user
    } else {
        tx.query_one(
            "SELECT ashbal_create_roster_identity('ولي الأمر')::text",
            &[],
        )
        .await?
        .get(0)
    };
    let Some(ids) = selected else {
        tx.execute("UPDATE guardian_access SET phone=NULL,contact=NULL,student_ids='{}',revision=gen_random_uuid() WHERE user_id=$1::text::uuid",&[&user]).await?;
        return Ok(json!({"revoked":true}));
    };
    let rev: String = tx
        .query_one(
            "INSERT INTO guardian_access(user_id,phone,student_ids)
        VALUES($1::text::uuid,$2,$3::text[]::uuid[]) ON CONFLICT(user_id) DO UPDATE SET
        student_ids=excluded.student_ids,revision=gen_random_uuid() RETURNING revision::text",
            &[&user, &phone, &ids],
        )
        .await?
        .get(0);
    let code = auth_invite_link::issue(tx, &user).await?;
    Ok(json!({"code":code,"revision":rev}))
}

pub(crate) async fn active(
    tx: &Transaction<'_>,
    subject: &str,
) -> Result<bool, tokio_postgres::Error> {
    Ok(tx
        .query_opt(
            "SELECT 1 FROM guardian_students WHERE user_id::text=$1 LIMIT 1",
            &[&subject],
        )
        .await?
        .is_some())
}

// This identity has no roster grant. Only the browser's read-only family portal
// and credential settings can use it. Never accept a client-supplied child id.
pub(crate) async fn read(tx: &Transaction<'_>, subject: &str, me: bool) -> Result<Value, Error> {
    if me {
        let row=tx.query_opt(r#"SELECT u.name,g.phone,g.contact,c.password IS NOT NULL
            FROM guardian_access g JOIN neon_auth."user" u ON u.id=g.user_id
            JOIN neon_auth.account c ON c."userId"=u.id AND c."providerId"='credential' AND c."accountId"=$1
            WHERE g.user_id::text=$1 AND EXISTS(SELECT 1 FROM guardian_students WHERE user_id=g.user_id)"#,&[&subject]).await?.ok_or(Error::Forbidden)?;
        return Ok(
            json!({"account":{"role":"student","guardian":true,"id":subject,"name":row.get::<_,String>(0),
          "canRead":true,"canWrite":false,"expiresAt":null,"invitationProfile":{
          "verifiedPhone":row.get::<_,String>(1),"phone":row.get::<_,Option<String>>(2),
          "requiresSetup":false,"hasPassword":row.get::<_,bool>(3)}}}),
        );
    }
    let rows=tx.query("SELECT id::text,name,group_name FROM guardian_students WHERE user_id::text=$1 ORDER BY name,id",&[&subject]).await?;
    if rows.is_empty() {
        return Err(Error::Forbidden);
    }
    let hidden = tx
        .query(
            "SELECT id::text FROM courses WHERE NOT visible_to_parents",
            &[],
        )
        .await?
        .into_iter()
        .map(|row| row.get::<_, String>(0))
        .collect::<std::collections::HashSet<_>>();
    let mut children = Vec::new();
    for row in rows {
        let mut child =
            crate::api::project_attendance(tx, row.get(0), row.get(1), row.get(2)).await?;
        filter_courses(&mut child, &hidden);
        children.push(child);
    }
    Ok(json!({"children":children}))
}

fn filter_courses(child: &mut Value, hidden: &std::collections::HashSet<String>) {
    for (field, key) in [("courses", "id"), ("attendance", "courseId")] {
        if let Some(items) = child[field].as_array_mut() {
            items.retain(|entry| entry[key].as_str().is_none_or(|id| !hidden.contains(id)));
        }
    }
}

#[test]
fn parent_visibility_filters_courses_and_marks_by_id() {
    let mut child = json!({
        "courses":[{"id":"private","globalDefault":true},{"id":"public"}],
        "attendance":[{"courseId":"private","status":"present"},{"courseId":"private","status":"absent"},{"courseId":"public"},{"status":"excused"}]
    });
    filter_courses(&mut child, &["private".to_owned()].into());
    assert_eq!(child["courses"], json!([{"id":"public"}]));
    assert_eq!(
        child["attendance"],
        json!([{"courseId":"public"},{"status":"excused"}])
    );
}
