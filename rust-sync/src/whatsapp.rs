use crate::{ledger::valid_uuid, writes::Error};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::Transaction;

#[cfg(test)]
#[tokio::test]
async fn whatsapp_switch_isolates_sessions() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(connection);
    let tx = client.transaction().await.unwrap();
    tx.batch_execute("CREATE TEMP TABLE whatsapp_bridge (LIKE public.whatsapp_bridge INCLUDING ALL); INSERT INTO whatsapp_bridge(singleton) VALUES(true)").await.unwrap();
    let command = |action: &str, generation: i32| json!({"action":action,"courseId":"11111111-1111-4111-8111-111111111111","generation":generation});
    let pairing = apply(&tx, "operator", command("pair", 0)).await.unwrap();
    assert_eq!(pairing["generation"], 1);
    tx.execute(
        "UPDATE whatsapp_bridge SET qr='secret',snapshot='{}',mapping='{\"g\":\"all\"}'",
        &[],
    )
    .await
    .unwrap();
    assert!(apply(&tx, "other", command("status", 1)).await.unwrap()["qr"].is_null());
    assert!(matches!(
        apply(&tx, "other", command("disconnect", 1)).await,
        Err(Error::Forbidden)
    ));
    let cleared = apply(&tx, "operator", command("disconnect", 1))
        .await
        .unwrap();
    assert!(cleared["snapshot"].is_null() && cleared["qr"].is_null());
    assert_eq!(cleared["mapping"]["g"], "all");
    assert!(matches!(
        apply(&tx, "operator", command("pair", 1)).await,
        Err(Error::Conflict)
    ));
    assert_eq!(
        apply(&tx, "operator", command("pair", 2)).await.unwrap()["generation"],
        3
    );
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Command {
    course_id: String,
    action: String,
    group: Option<String>,
    roster: Option<String>,
    generation: Option<i32>,
}

pub(crate) async fn apply(
    tx: &Transaction<'_>,
    subject: &str,
    input: Value,
) -> Result<Value, Error> {
    let Command {
        course_id,
        action,
        group,
        roster,
        generation,
    } = serde_json::from_value(input).map_err(|_| Error::Invalid)?;
    if !valid_uuid(&course_id) {
        return Err(Error::Invalid);
    }
    let row=tx.query_one("SELECT course_id::text,operator_id,generation,phase,command,snapshot,requested_at < now()-interval '5 minutes', coalesce(refreshed_at > now()-interval '12 hours',false) FROM whatsapp_bridge WHERE singleton FOR UPDATE",&[]).await?;
    let bound = row.get::<_, Option<String>>(0);
    if bound.as_ref().is_some_and(|id| id != &course_id) {
        return Ok(json!({"phase":"other"}));
    }
    let owner = row.get::<_, Option<String>>(1);
    let phase = row.get::<_, String>(3);
    let busy = row.get::<_, Option<String>>(4).is_some()
        && !row.get::<_, Option<bool>>(6).unwrap_or(false);
    if action != "status" {
        if generation != Some(row.get(2)) {
            return Err(Error::Conflict);
        }
        if owner.as_deref().is_some_and(|id| id != subject) {
            return Err(Error::Forbidden);
        }
        match action.as_str() {
            "disconnect" => {
                tx.execute("UPDATE whatsapp_bridge SET generation=generation+1,phase='off',command=NULL,qr=NULL,snapshot=NULL,refreshed_at=NULL,operator_id=NULL WHERE singleton",&[]).await?;
            }
            "pair" if phase == "off" && !busy => {
                tx.execute("UPDATE whatsapp_bridge SET generation=generation+1,course_id=$1::text::uuid,operator_id=$2,phase='pending',command='pair',requested_at=now() WHERE singleton",&[&course_id,&subject]).await?;
            }
            "sync" if !busy && (phase == "ready" || phase == "error") && !row.get::<_, bool>(7) => {
                tx.execute("UPDATE whatsapp_bridge SET command='sync',requested_at=now(),phase='pending' WHERE singleton",&[]).await?;
            }
            "map" | "invite" if !busy && (phase == "ready" || phase == "error") => {
                let id = group.ok_or(Error::Invalid)?;
                let snapshot = row.get::<_, Option<Value>>(5).ok_or(Error::Invalid)?;
                let entry = snapshot["groups"]
                    .as_array()
                    .and_then(|groups| groups.iter().find(|g| g["id"] == id))
                    .ok_or(Error::Invalid)?;
                if action == "invite" {
                    if entry["code"].is_string() || !row.get::<_, bool>(7) {
                        return Err(Error::Conflict);
                    }
                    tx.execute("UPDATE whatsapp_bridge SET command=$1,requested_at=now(),phase='pending' WHERE singleton",&[&format!("invite:{id}")]).await?;
                } else {
                    let value = roster.ok_or(Error::Invalid)?;
                    if value != "all" && !valid_uuid(&value) {
                        return Err(Error::Invalid);
                    }
                    tx.execute("UPDATE whatsapp_bridge SET mapping=mapping || jsonb_build_object($1::text,$2::text) WHERE singleton",&[&id,&value]).await?;
                }
            }
            _ => return Err(Error::Conflict),
        }
    }
    Ok(tx.query_one("SELECT jsonb_build_object('phase',CASE WHEN phase='pending' AND requested_at < now()-interval '5 minutes' THEN 'expired' ELSE phase END,'generation',generation,'owner',operator_id IS NULL OR operator_id=$1,'qr',CASE WHEN operator_id=$1 AND requested_at>now()-interval '3 minutes' THEN qr END,'snapshot',snapshot,'mapping',mapping,'updated',refreshed_at,'fresh',coalesce(refreshed_at>now()-interval '12 hours',false)) FROM whatsapp_bridge WHERE singleton",&[&subject]).await?.get(0))
}
