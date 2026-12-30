use super::*;
#[cfg(test)]
mod tests;
use crate::public_attendance::effective_attendance_ctes;
use ring::digest::{SHA256, digest};

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
struct Command {
    action: String,
    course: String,
    student: String,
    day: String,
    topic: String,
    field: String,
    phone: String,
    revision: String,
    previous: String,
    id: String,
    purposes: Vec<String>,
    language: String,
    source: String,
    group: String,
    generation: i32,
}

pub(super) async fn handle(
    State(app): State<AppState>,
    request: Request,
) -> Result<Json<Value>, Problem> {
    let auth = Auth::from_headers(&app, request.headers(), true)?;
    if request.uri().query().is_some()
        || single_header(request.headers(), header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_none_or(|s| s.split(';').next() != Some("application/json"))
    {
        return Err(Problem::Invalid);
    }
    let bytes = timeout(
        Duration::from_secs(5),
        to_bytes(request.into_body(), BODY_LIMIT),
    )
    .await
    .map_err(|_| Problem::RequestTimeout)?
    .map_err(|_| Problem::TooLarge)?;
    let cmd: Command = serde_json::from_slice(&bytes).map_err(|_| Problem::Invalid)?;
    if !cmd.day.is_empty() && !ledger::date(&cmd.day) {
        return Err(Problem::Invalid);
    }
    let mut client = app.pool.get().await?;
    let tx = client.transaction().await?;
    let subject = &auth.subject;
    if cmd.action != "list" {
        // Serialize conflicting permission changes and claims before re-reading the live scope.
        for key in ["auth-mutations", "ashbal:roster-sign-in"] {
            tx.query_one(
                "SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))",
                &[&key],
            )
            .await?;
        }
        for key in [
            format!("wa:op:{}", cmd.id),
            format!("wa:destination:{}", cmd.phone),
            format!("wa:student:{}", cmd.student),
        ] {
            tx.query_one(
                "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
                &[&key],
            )
            .await?;
        }
    }
    auth.check_session(&tx).await?;
    let actor=tx.query_opt("SELECT role,teacher_id::text FROM ashbal_direct_message_accounts() WHERE subject=$1::text::uuid AND setup_complete AND role IN ('administrator','teacher')",&[subject]).await?.ok_or(Problem::Forbidden)?;
    let admin = actor.get::<_, &str>(0) == "administrator";
    let teacher = actor.get::<_, String>(1);
    let courses:Value=tx.query_one("SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY name,id),'[]') FROM courses WHERE open",&[]).await?.get(0);
    let course = if cmd.course.is_empty() && cmd.action == "list" {
        courses[0]["id"].as_str().unwrap_or("")
    } else {
        &cmd.course
    };
    if !course.is_empty()
        && !courses
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["id"] == course)
    {
        return Err(Problem::Forbidden);
    }
    let scope = Scope {
        subject,
        course,
        admin,
        teacher: &teacher,
    };
    let result = if cmd.action == "list" {
        let mut data = scope.list(&tx, &cmd.day).await?;
        data["courses"] = courses;
        data["managed"] = json!(super::managed::available());
        data
    } else {
        scope
            .apply(&tx, &cmd, digest(&SHA256, &bytes).as_ref())
            .await?
    };
    tx.commit().await?;
    Ok(Json(result))
}

struct Scope<'a> {
    subject: &'a str,
    course: &'a str,
    admin: bool,
    teacher: &'a str,
}

impl Scope<'_> {
    async fn list(&self, tx: &Transaction<'_>, day: &str) -> Result<Value, Problem> {
        if self.course.is_empty() {
            return Ok(json!({"course":"","people":[],"activity":[],"absent":[]}));
        }
        let people:Value=tx.query_one(r#"
 WITH destinations AS MATERIALIZED (SELECT * FROM wa_destinations),
 shared AS (SELECT phone FROM destinations GROUP BY phone HAVING count(DISTINCT student)>1),
 contacts AS (SELECT d.student,jsonb_agg(jsonb_build_object(
 'field',d.field,'phone',d.phone,
 'relationship',CASE WHEN d.field <> 'primary' THEN d.field
   WHEN ashbal_phone_equal(d.phone,s.personal_phone) THEN 'personal'
   WHEN ashbal_phone_equal(d.phone,s.mother_phone) THEN 'mother'
   WHEN ashbal_phone_equal(d.phone,s.father_phone) THEN 'father'
   WHEN ashbal_phone_equal(d.phone,s.other_phone) THEN 'other' ELSE 'unspecified' END,
 'label',CASE WHEN (d.field='other' OR (d.field='primary' AND ashbal_phone_equal(d.phone,s.other_phone)
   AND NOT (ashbal_phone_equal(d.phone,s.personal_phone) OR ashbal_phone_equal(d.phone,s.mother_phone) OR ashbal_phone_equal(d.phone,s.father_phone))))
   THEN s.other_phone_label ELSE NULL END,
 'shared',h.phone IS NOT NULL,'blocked',b.phone IS NOT NULL,
 'revision',coalesce(p.revision::text,''),'purposes',coalesce(p.purposes,'{}'),
 'language',coalesce(p.language,'')) ORDER BY (d.field <> 'primary'), d.field) AS items
 FROM destinations d JOIN students s ON s.id=d.student LEFT JOIN wa_permission p USING(student,field,phone)
 LEFT JOIN wa_suppression b USING(phone) LEFT JOIN shared h USING(phone) GROUP BY d.student)
 SELECT coalesce(jsonb_agg(jsonb_build_object('studentId',s.id,'name',s.name,
 'roster',coalesce(r.name,s.group_name,''),'groupId',e.group_id,'groupName',coalesce(g.name,''),
 'contacts',coalesce(c.items,'[]')) ORDER BY s.name,s.id),'[]')
 FROM students s JOIN course_enrollments e ON s.id=e.student_id
 LEFT JOIN contacts c ON c.student=s.id LEFT JOIN groups g ON g.id=e.group_id LEFT JOIN groups r ON r.id=s.group_id
 WHERE e.course_id=$1::text::uuid AND e.active AND s.active AND s.deleted_at IS NULL
 AND ($2 OR s.teacher_id=$3::text::uuid)"#,&[&self.course,&self.admin,&self.teacher]).await?.get(0);
        let history:Value=tx.query_one(r#"
 SELECT coalesce(jsonb_agg(jsonb_build_object('student',a.student,'id',a.id,'topic',a.topic,
 'field',a.field,'action',a.action,'at',a.at,'due',a.due,'mine',a.actor=$4::text::uuid,
 'owner',coalesce(t.name,'')) ORDER BY a.seq DESC),'[]')
 FROM wa_activity a JOIN students s ON s.id=a.student JOIN course_enrollments e ON e.course_id=a.course AND e.student_id=s.id
 LEFT JOIN ashbal_direct_message_accounts() t ON t.subject=a.actor
 WHERE a.course=$1::text::uuid AND e.active AND s.active AND s.deleted_at IS NULL
 AND ($2 OR s.teacher_id=$3::text::uuid)
 AND (a.at>now()-interval '90 days' OR NOT EXISTS(SELECT 1 FROM wa_activity n WHERE n.course=a.course AND n.student=a.student AND n.topic=a.topic AND n.seq>a.seq))"#,
 &[&self.course,&self.admin,&self.teacher,&self.subject]).await?.get(0);
        let ctes = effective_attendance_ctes(
            "SELECT id FROM courses WHERE id=$1::text::uuid",
            "ce.active AND s.active AND s.deleted_at IS NULL AND ($2 OR s.teacher_id=$3::text::uuid) AND e.payload->>'date'=$4",
        );
        let absent:Vec<String>=tx.query_one(&format!("{ctes} SELECT ARRAY(SELECT ce.student_id::text FROM latest l JOIN course_enrollments ce ON ce.id=l.enrollment_id WHERE l.status='absent')"),&[&self.course,&self.admin,&self.teacher,&day]).await?.get(0);
        Ok(json!({"course":self.course,"people":people,"activity":history,"absent":absent}))
    }

    async fn apply(
        &self,
        tx: &Transaction<'_>,
        c: &Command,
        hash: &[u8],
    ) -> Result<Value, Problem> {
        let id = uuid(c.id.clone())?;
        let student = uuid(c.student.clone())?;
        let course = self.course;
        if course.is_empty() {
            return Err(Problem::Invalid);
        }
        let row=tx.query_opt("SELECT e.id::text FROM students s JOIN course_enrollments e ON s.id=e.student_id JOIN courses k ON k.id=e.course_id WHERE s.id=$1::text::uuid AND e.course_id=$2::text::uuid AND e.active AND s.active AND s.deleted_at IS NULL AND k.open AND ($3 OR s.teacher_id=$4::text::uuid) FOR SHARE OF s,e,k",&[&student,&course,&self.admin,&self.teacher]).await?.ok_or(Problem::Forbidden)?;
        let enrollment: String = row.get(0);
        if let Some(old)=tx.query_opt("SELECT fingerprint FROM wa_activity WHERE id=$1::text::uuid AND actor=$2::text::uuid",&[&id,&self.subject]).await?{
 if old.get::<_,Vec<u8>>(0)!=hash{return Err(Problem::Conflict)}
 return Ok(json!({"replayed":true}))
 }
        let topic = &c.topic;
        let purpose = if ledger::date(topic) {
            "absence"
        } else {
            topic.as_str()
        };
        let action = c.action.as_str();
        if (!self.admin && matches!(purpose, "invite" | "announcement"))
            || !matches!(
                c.field.as_str(),
                "" | "mother" | "father" | "primary" | "other" | "personal" | "unspecified"
            )
        {
            return Err(Problem::Forbidden);
        }
        if topic == "absence"
            || !matches!(
                purpose,
                "absence" | "general" | "announcement" | "invite" | "permission"
            )
        {
            return Err(Problem::Invalid);
        }
        let last=tx.query_opt("SELECT id::text,action,actor::text,field FROM wa_activity WHERE course=$1::text::uuid AND student=$2::text::uuid AND topic=$3 ORDER BY seq DESC LIMIT 1",&[&course,&student,&topic]).await?;
        let state = last.as_ref().map_or("", |r| r.get::<_, &str>(1));
        let mine = last
            .as_ref()
            .is_some_and(|r| r.get::<_, &str>(2) == self.subject);
        let pending = state == "handoff";
        let mut link = None;
        if purpose != "permission"
            && last.as_ref().map_or("", |r| r.get::<_, &str>(0)) != c.previous
        {
            return Err(Problem::Conflict);
        }
        let key: [&(dyn tokio_postgres::types::ToSql + Sync); 3] = [&student, &c.field, &c.phone];
        if matches!(action, "verify" | "stop" | "handoff" | "wrong") {
            let dest=tx.query_opt("SELECT coalesce(p.revision::text,''),coalesce(p.purposes,'{}'),b.phone IS NOT NULL FROM wa_destinations d LEFT JOIN wa_permission p USING(student,field,phone) LEFT JOIN wa_suppression b USING(phone) WHERE d.student=$1::text::uuid AND d.field=$2 AND d.phone=$3",&key).await?.ok_or(Problem::Conflict)?;
            if action != "stop" && dest.get::<_, &str>(0) != c.revision {
                return Err(Problem::Conflict);
            }
            match action {
                "verify" if self.admin && purpose == "permission" => {
                    if !matches!(c.source.as_str(), "phone" | "inPerson" | "written")
                        || !matches!(c.language.as_str(), "ar" | "en")
                        || c.purposes.is_empty()
                        || !c.purposes.iter().all(|s| {
                            matches!(
                                s.as_str(),
                                "absence" | "general" | "announcement" | "invite"
                            )
                        })
                    {
                        return Err(Problem::Invalid);
                    }
                    if dest.get::<_, bool>(2) && c.previous != "renew" {
                        return Err(Problem::Conflict);
                    }
                    tx.execute("DELETE FROM wa_suppression WHERE phone=$1", &[&c.phone])
                        .await?;
                    tx.execute("INSERT INTO wa_permission(student,field,phone,purposes,language,source,verifier) VALUES($1::text::uuid,$2,$3,$4,$5,$6,$7::text::uuid) ON CONFLICT(student,field) DO UPDATE SET phone=$3,purposes=$4,language=$5,source=$6,verifier=$7::text::uuid,verified_at=now(),revision=gen_random_uuid()",&[&student,&c.field,&c.phone,&c.purposes,&c.language,&c.source,&self.subject]).await?;
                }
                "stop" | "wrong" if purpose == "permission" => {
                    tx.execute("INSERT INTO wa_suppression(phone,actor) VALUES($1,$2::text::uuid) ON CONFLICT DO NOTHING",&[&c.phone,&self.subject]).await?;
                    tx.execute("DELETE FROM wa_permission WHERE phone=$1", &[&c.phone])
                        .await?;
                }
                "handoff" if !pending && purpose != "permission" => {
                    if dest.get::<_, bool>(2)
                        || !dest.get::<_, Vec<String>>(1).iter().any(|p| p == purpose)
                    {
                        return Err(Problem::Forbidden);
                    }
                    if matches!(state, "claim" | "later" | "waiting") && !mine {
                        return Err(Problem::Conflict);
                    }
                    if purpose == "absence" {
                        let ctes = effective_attendance_ctes(
                            "SELECT id FROM courses WHERE id=$1::text::uuid",
                            "e.enrollment_id=$2::text::uuid AND e.payload->>'date'=$3",
                        );
                        if tx
                            .query_opt(
                                &format!("{ctes} SELECT 1 FROM latest WHERE status='absent'"),
                                &[&course, &enrollment, &topic],
                            )
                            .await?
                            .is_none()
                        {
                            return Err(Problem::Conflict);
                        }
                    }
                    if purpose == "invite" {
                        if !self.admin {
                            return Err(Problem::Forbidden);
                        }
                        let invite=tx.query_opt(r#"SELECT g->>'code' FROM whatsapp_bridge w CROSS JOIN LATERAL jsonb_array_elements(w.snapshot->'groups') g
 JOIN course_enrollments e ON e.id=$1::text::uuid
 WHERE w.course_id=e.course_id AND w.generation=$2 AND w.phase='ready' AND w.refreshed_at>now()-interval '12 hours'
 AND g->>'id'=$3 AND (g->>'hidden')::int=0 AND g->>'code' IS NOT NULL
 AND (w.mapping->>$3='all' OR w.mapping->>$3=e.group_id::text OR g=w.snapshot->'groups'->0)
 AND NOT EXISTS(SELECT 1 FROM wa_destinations d WHERE d.student=e.student_id AND (g->'phones') ? d.phone) FOR SHARE OF w"#,&[&enrollment,&c.generation,&c.group]).await?.ok_or(Problem::Conflict)?;
                        link = Some(format!(
                            "https://chat.whatsapp.com/{}",
                            invite.get::<_, String>(0)
                        ));
                    }
                }
                _ => return Err(Problem::Forbidden),
            }
        } else {
            let allowed = match action {
                "sent" | "cancel" => {
                    pending
                        && mine
                        && last
                            .as_ref()
                            .is_some_and(|r| r.get::<_, &str>(3) == c.field)
                }
                "claim" => {
                    !pending
                        && (self.admin || mine || !matches!(state, "claim" | "later" | "waiting"))
                }
                "later" => mine,
                "reply" | "waiting" | "close" | "review" => {
                    !pending
                        && (self.admin || mine || !matches!(state, "claim" | "later" | "waiting"))
                }
                _ => false,
            };
            if !allowed || purpose == "permission" {
                return Err(Problem::Conflict);
            }
        }
        tx.execute("INSERT INTO wa_activity(id,course,student,topic,action,actor,field,due,fingerprint) VALUES($1::text::uuid,$2::text::uuid,$3::text::uuid,$4,$5,$6::text::uuid,$7,CASE WHEN $5='later' THEN (now() AT TIME ZONE 'Asia/Damascus')::date+1 END,$8)",&[&id,&course,&student,&topic,&action,&self.subject,&c.field,&hash]).await?;
        Ok(json!({"link":link}))
    }
}
