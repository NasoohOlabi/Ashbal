use crate::access::Grant;
use crate::ledger::{
    InvalidData, PACKED_LEDGER_PAYLOAD, VISIBLE_LEDGER_EVENT, decode_event, iso_datetime, js_trim,
    valid_uuid, write_notebook_event,
};
use futures_util::TryStreamExt;
use serde_json::{Value, json};
use std::io::{BufWriter, Write};
use tokio_postgres::{Row, Transaction};

type Error = Box<dyn std::error::Error + Send + Sync>;

pub(crate) fn student_display_name(name: String, qualifier: Option<String>) -> String {
    match qualifier {
        Some(qualifier) => format!("{name} ({qualifier})"),
        None => name,
    }
}

pub(crate) async fn attendance_profile(
    tx: &Transaction<'_>,
    grant: &Grant,
    student_id: &str,
) -> Result<Option<Value>, tokio_postgres::Error> {
    Ok(tx
        .query_opt(
            "SELECT jsonb_build_object('whatsapp',s.whatsapp,'fatherName',s.father_name,
                     'birthYear',s.birth_year,'group',g.name,'teacherName',t.name)
               FROM students s LEFT JOIN groups g ON g.id=s.group_id
               LEFT JOIN teachers t ON t.id=s.teacher_id
              WHERE s.id=$1::text::uuid AND s.active AND s.deleted_at IS NULL
                AND ($2 OR s.teacher_id=$3::text::uuid)",
            &[&student_id, &grant.all_students(), &grant.id()],
        )
        .await?
        .as_ref()
        .map(object))
}

const STUDENT_NAME_QUALIFIER: &str = "public.ashbal_student_name_qualifier(s.id, s.name, s.first_name, s.last_name, s.father_name, s.birth_year)";
const DUPLICATE_STUDENT_NAMES: &str = "LEFT JOIN (
    SELECT id FROM (
        SELECT id, count(*) OVER (PARTITION BY public.ashbal_student_name_key(name, first_name, last_name)) AS name_count
        FROM students
    ) names WHERE name_count > 1
) duplicates ON duplicates.id=s.id";
const NOTEBOOK_DELETED_FIELD: &str =
    "CASE WHEN s.deleted_at IS NOT NULL THEN '{\"deleted\":true}'::jsonb ELSE '{}'::jsonb END";
const CONTACT_FIELDS: &str = " || jsonb_strip_nulls(jsonb_build_object(
    'personalPhone',s.personal_phone,'fatherPhone',s.father_phone,'motherPhone',s.mother_phone,
    'otherPhone',s.other_phone,'otherPhoneLabel',s.other_phone_label))";

fn student_name_projection(all_students: bool) -> (String, &'static str) {
    // The existing qualifier decides which peers count. The prefilter only
    // skips singletons, and includes peers outside the displayed roster.
    let (qualifier, join) = if all_students {
        (
            format!("CASE WHEN duplicates.id IS NOT NULL THEN {STUDENT_NAME_QUALIFIER} END"),
            DUPLICATE_STUDENT_NAMES,
        )
    } else {
        (STUDENT_NAME_QUALIFIER.to_owned(), "")
    };
    (
        format!("jsonb_strip_nulls(jsonb_build_object('nameQualifier', {qualifier}))"),
        join,
    )
}

pub(crate) struct NotebookSlice {
    pub(crate) events: Vec<Value>,
    pub(crate) focus: Value,
}

fn object(row: &Row) -> Value {
    row.get(0)
}

pub(crate) async fn notebook(
    tx: &Transaction<'_>,
    grant: &Grant,
    gzip: bool,
    slice: Option<NotebookSlice>,
) -> Result<Vec<u8>, Error> {
    if gzip {
        let encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::new(7));
        let mut out = BufWriter::with_capacity(64 * 1024, encoder);
        encode_snapshot(tx, grant, slice, &mut out).await?;
        Ok(out.into_inner()?.finish()?)
    } else {
        let mut out = Vec::new();
        encode_snapshot(tx, grant, slice, &mut out).await?;
        Ok(out)
    }
}

pub(crate) async fn snapshot(
    tx: &Transaction<'_>,
    grant: &Grant,
    include_inactive: bool,
) -> Result<Value, Error> {
    let mut snapshot = json!({"teacher":grant.view()});
    let teacher_id = grant.id();
    let params: &[&(dyn tokio_postgres::types::ToSql + Sync)] = if grant.all_students() {
        &[]
    } else {
        &[&teacher_id]
    };
    for (name, shape, sql) in snapshot_queries(grant, include_inactive, true) {
        let mut values = Vec::new();
        read_rows(tx, &sql, params, |row| {
            values.push(read_value(row, shape)?);
            Ok(())
        })
        .await?;
        snapshot[name] = Value::Array(values);
    }
    Ok(snapshot)
}

#[derive(Clone, Copy)]
enum Shape {
    Student,
    Event,
    Enrollment,
    Course,
}

async fn read_rows(
    tx: &Transaction<'_>,
    sql: &str,
    params: &[&(dyn tokio_postgres::types::ToSql + Sync)],
    mut read: impl FnMut(&Row) -> Result<(), Error> + Send,
) -> Result<(), Error> {
    let rows = tx.query_raw(sql, params.iter().copied()).await?;
    futures_util::pin_mut!(rows);
    while let Some(row) = rows.try_next().await? {
        read(&row)?;
    }
    Ok(())
}

fn read_value(row: &Row, shape: Shape) -> Result<Value, Error> {
    let mut value = if matches!(shape, Shape::Event) {
        decode_event(row)?
    } else {
        object(row)
    };
    match shape {
        Shape::Student => snapshot_shapes(std::slice::from_mut(&mut value), &mut [], &mut [])?,
        Shape::Course => snapshot_shapes(&mut [], std::slice::from_mut(&mut value), &mut [])?,
        Shape::Enrollment => snapshot_shapes(&mut [], &mut [], std::slice::from_mut(&mut value))?,
        Shape::Event => {}
    }
    Ok(value)
}

async fn encode_snapshot(
    tx: &Transaction<'_>,
    grant: &Grant,
    slice: Option<NotebookSlice>,
    out: &mut (impl Write + Send),
) -> Result<(), Error> {
    out.write_all(b"{\"teacher\":")?;
    serde_json::to_writer(&mut *out, &grant.view())?;
    let teacher_id = grant.id();
    let params: &[&(dyn tokio_postgres::types::ToSql + Sync)] = if grant.all_students() {
        &[]
    } else {
        &[&teacher_id]
    };
    for (name, shape, sql) in snapshot_queries(grant, true, false) {
        write!(out, ",\"{name}\":[")?;
        if let (Shape::Event, Some(slice)) = (shape, &slice) {
            for (index, event) in slice.events.iter().enumerate() {
                if index > 0 {
                    out.write_all(b",")?;
                }
                serde_json::to_writer(&mut *out, event)?;
            }
            out.write_all(b"]")?;
            continue;
        }
        let mut first = true;
        read_rows(tx, &sql, params, |row| {
            if !first {
                out.write_all(b",")?;
            }
            first = false;
            if matches!(shape, Shape::Event) {
                write_notebook_event(out, row)?;
            } else {
                serde_json::to_writer(&mut *out, &read_value(row, shape)?)?;
            }
            Ok(())
        })
        .await?;
        out.write_all(b"]")?;
    }
    if let Some(slice) = slice {
        out.write_all(b",\"focus\":")?;
        serde_json::to_writer(&mut *out, &slice.focus)?;
    }
    out.write_all(b"}")?;
    Ok(())
}

fn course_projection(columns: &str, flag: &str) -> String {
    format!(
        "jsonb_strip_nulls(jsonb_build_object({columns}, 'globalDefault', CASE WHEN {flag} THEN true END))"
    )
}

fn snapshot_queries(
    grant: &Grant,
    include_inactive: bool,
    lock: bool,
) -> [(&'static str, Shape, String); 4] {
    let admin = grant.is_admin();
    let scope = if grant.all_students() {
        if include_inactive { "true" } else { "s.active" }
    } else {
        "s.teacher_id = $1::text::uuid AND s.active"
    };
    let (name_fields, name_join) = student_name_projection(grant.all_students() && !lock);
    let father_name_field = if grant.has_browser_scope() {
        " || jsonb_strip_nulls(jsonb_build_object('fatherName',s.father_name))"
    } else {
        ""
    };
    let contact_fields = if grant.has_browser_scope() {
        CONTACT_FIELDS
    } else {
        ""
    };
    let students = format!(
        "SELECT jsonb_build_object('kind','student','studentId',s.id::text,'name',s.name,'group',s.group_name,'groupName',COALESCE((SELECT g.name FROM groups g WHERE g.id=s.group_id),''),'active',s.active,'teacherId',s.teacher_id::text,'firstName',COALESCE(s.first_name,s.name),'lastName',COALESCE(s.last_name,''),'whatsapp',s.whatsapp,'location',s.location,'birthYear',s.birth_year) || {name_fields} || {NOTEBOOK_DELETED_FIELD}{father_name_field}{contact_fields} FROM students s {name_join} WHERE {scope} ORDER BY s.name,s.id{}",
        if lock { " FOR SHARE" } else { "" }
    );
    // The full response serializes the packed event directly from its ledger columns.
    let payload = if lock {
        "wartaq_event_payload(e.payload, e.payload_packed, e.student_id, e.enrollment_id) AS payload"
    } else {
        PACKED_LEDGER_PAYLOAD
    };
    let events = format!(
        "SELECT e.id::text AS id, e.actor::text AS actor, to_char(e.client_time AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS client_time, to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS received_at, {payload} FROM events e JOIN students s ON s.id=e.student_id WHERE {scope} AND {VISIBLE_LEDGER_EVENT} ORDER BY e.sequence"
    );
    let revision = if admin {
        "jsonb_build_object('revision',COALESCE(ce.edit_xid,0)::text)"
    } else {
        "'{}'::jsonb"
    };
    let enrollments = format!(
        "WITH saved AS (SELECT jsonb_build_object('id',ce.id::text,'courseId',ce.course_id::text,'studentId',ce.student_id::text,'groupId',ce.group_id::text,'groupName',(SELECT name FROM groups WHERE id=ce.group_id),'level',ce.level,'practical',{},'theory',{},'notes',{},'active',ce.active,'handbookReceived',ce.handbook_received,'folderReceivedOn',ce.folder_received_on::text,'quranJuzReceivedOn',ce.quran_juz_received_on::text,'teacherId',ce.teacher_id::text,'teacherName',(SELECT name FROM teachers WHERE id=ce.teacher_id),'gradeDecisions',{}) || {revision} AS object FROM course_enrollments ce JOIN students s ON s.id=ce.student_id WHERE {scope}{}), entries AS (SELECT object FROM saved UNION ALL SELECT jsonb_build_object('id',ashbal_provisional_enrollment(c.id,s.id)::text,'courseId',c.id::text,'studentId',s.id::text,'groupId',NULL,'groupName',NULL,'level','','practical',NULL,'theory',NULL,'notes','','active',true,'handbookReceived',false,'folderReceivedOn',NULL,'quranJuzReceivedOn',NULL,'teacherId',NULL,'teacherName',NULL,'gradeDecisions','[]'::jsonb,'provisional',true) FROM students s CROSS JOIN courses c WHERE {scope} AND s.active AND c.open AND NOT c.requires_enrollment AND NOT EXISTS (SELECT 1 FROM course_enrollments existing WHERE existing.student_id=s.id AND existing.course_id=c.id)) SELECT object FROM entries ORDER BY object->>'id'",
        if admin {
            "ce.practical::float8"
        } else {
            "NULL::float8"
        },
        if admin {
            "ce.theory::float8"
        } else {
            "NULL::float8"
        },
        if admin { "ce.notes" } else { "''::text" },
        if admin {
            "ce.grade_decisions"
        } else {
            "'[]'::jsonb"
        },
        if lock {
            " ORDER BY ce.id FOR SHARE OF ce"
        } else {
            ""
        }
    );
    let admin_course = course_projection(
        "'id',id::text,'revision',COALESCE(edit_xid,0)::text,'name',name,'open',open,'requiresEnrollment',requires_enrollment,'pointsEnabled',points_enabled,'attendanceMinimum',attendance_minimum::float8,'practicalMinimum',practical_minimum::float8,'theoryMinimum',theory_minimum::float8",
        "global_default",
    );
    let staff_course = course_projection(
        "'id',c.id::text,'name',c.name,'open',c.open,'requiresEnrollment',c.requires_enrollment,'pointsEnabled',c.points_enabled,'attendanceMinimum',70,'practicalMinimum',80,'theoryMinimum',80",
        "c.global_default AND c.open",
    );
    let course_sql = if admin {
        format!(
            "SELECT {admin_course} FROM courses ORDER BY btrim(name) COLLATE \"en-US-x-icu\", id FOR SHARE"
        )
    } else if grant.all_students() {
        format!(
            "SELECT {staff_course} FROM courses c ORDER BY btrim(c.name) COLLATE \"en-US-x-icu\", c.id FOR SHARE OF c"
        )
    } else {
        format!(
            "SELECT {staff_course} FROM courses c WHERE EXISTS (SELECT 1 FROM students s WHERE s.teacher_id=$1::text::uuid AND s.active AND (EXISTS (SELECT 1 FROM course_enrollments ce WHERE ce.course_id=c.id AND ce.student_id=s.id) OR (c.open AND NOT c.requires_enrollment AND NOT EXISTS (SELECT 1 FROM course_enrollments ce WHERE ce.course_id=c.id AND ce.student_id=s.id)))) ORDER BY btrim(c.name) COLLATE \"en-US-x-icu\", c.id FOR SHARE OF c"
        )
    };
    let course_sql = if lock {
        course_sql
    } else {
        course_sql
            .replace(" FOR SHARE OF c", "")
            .replace(" FOR SHARE", "")
    };
    [
        ("students", Shape::Student, students),
        ("events", Shape::Event, events),
        ("enrollments", Shape::Enrollment, enrollments),
        ("courses", Shape::Course, course_sql),
    ]
}

pub(crate) async fn admin_board(
    tx: &Transaction<'_>,
    include_contacts: bool,
) -> Result<Value, Error> {
    // The workbook seeder reserves this teacher row for events with no recorded instructor.
    let workbook_import_author = "f496b5a5-6fd8-4c21-8c1b-7301e27b6f79";
    let mut accounts = tx.query(
        r#"SELECT jsonb_build_object('authUserId',u.id::text,'profileName',u.name,
                'name',COALESCE(CASE WHEN a.role='student' THEN s.name ELSE t.name END,u.name,''),
                'verifiedPhone',a.verified_phone,'rosterProvisioned',COALESCE(a.roster_provisioned,false),
                'invited',a.invitation_request_id IS NOT NULL OR a.invitation_username IS NOT NULL,
                'role',a.role,'active',COALESCE(a.active,false),
                'accessActive',COALESCE(a.active AND (a.expires_at IS NULL OR a.expires_at>now())
                  AND CASE WHEN a.role='student' THEN (s.active AND s.deleted_at IS NULL)
                           ELSE (t.active AND t.archived_at IS NULL AND (t.expires_at IS NULL OR t.expires_at>now())) END,false),
                'expiresAt',to_char(a.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                'teacherId',a.teacher_id::text,'studentId',a.student_id::text)
           FROM neon_auth."user" u LEFT JOIN app_accounts a ON a.auth_user_id=u.id::text
           LEFT JOIN teachers t ON t.id=a.teacher_id LEFT JOIN students s ON s.id=a.student_id ORDER BY u.id"#,
        &[],
    ).await?.iter().map(object).collect::<Vec<_>>();
    let mut teachers = tx.query(
        "SELECT jsonb_build_object('teacherId',t.id::text,'name',t.name,
                'active',COALESCE((t.active AND a.role='teacher' AND a.active
                    AND (t.expires_at IS NULL OR t.expires_at>now()) AND (a.expires_at IS NULL OR a.expires_at>now())),false))
           FROM teachers t LEFT JOIN app_accounts a ON a.teacher_id=t.id
           WHERE t.archived_at IS NULL AND (a.role='teacher' OR EXISTS (SELECT 1 FROM students s WHERE s.teacher_id=t.id))
           ORDER BY t.name,t.id", &[],
    ).await?.iter().map(object).collect::<Vec<_>>();
    let teacher_directory = tx
        .query(
            r#"SELECT jsonb_build_object(
                'teacherId',t.id::text,'name',t.name,'phone',t.phone,'email',t.email,'notes',t.notes,
                'authUserId',u.id::text,'role',a.role,'rosterProvisioned',COALESCE(a.roster_provisioned,false),
                'groups',COALESCE((SELECT jsonb_agg(g.name ORDER BY g.name,g.id)
                    FROM groups g WHERE g.teacher_id=t.id),'[]'::jsonb),
                'rosterOnly',(a.auth_user_id IS NULL AND (t.auth_user_id LIKE 'ashbal:workbook-seed:%'
                    OR t.auth_user_id LIKE 'ashbal:roster-teacher:%')),
                'approvedAccess',COALESCE((t.active AND a.role='teacher' AND a.active
                    AND (t.expires_at IS NULL OR t.expires_at>now())
                    AND (a.expires_at IS NULL OR a.expires_at>now())),false))
             FROM teachers t LEFT JOIN app_accounts a ON a.teacher_id=t.id
             LEFT JOIN neon_auth."user" u ON u.id::text=a.auth_user_id
             WHERE (t.auth_user_id LIKE 'ashbal:workbook-seed:%' OR t.auth_user_id LIKE 'ashbal:roster-teacher:%' OR a.auth_user_id IS NOT NULL)
                AND t.archived_at IS NULL
                AND t.id <> $1::text::uuid
             ORDER BY t.name,t.id"#,
            &[&workbook_import_author],
        )
        .await?
        .iter()
        .map(object)
        .collect::<Vec<_>>();
    let (name_fields, name_join) = student_name_projection(true);
    let contact_fields = if include_contacts { CONTACT_FIELDS } else { "" };
    let mut students = tx.query(&format!("SELECT jsonb_build_object('studentId',s.id::text,
        'authUserId',u.id::text,'role',a.role,'rosterProvisioned',COALESCE(a.roster_provisioned,false),
        'revision',COALESCE(s.edit_xid,0)::text,'name',s.name,'firstName',COALESCE(s.first_name,s.name),
        'lastName',COALESCE(s.last_name,''),'group',s.group_name,
        'groupName',COALESCE((SELECT g.name FROM groups g WHERE g.id=s.group_id),''),
        'active',s.active,'teacherId',s.teacher_id::text,'whatsapp',s.whatsapp,'location',s.location,'birthYear',s.birth_year)
        || {name_fields} || jsonb_strip_nulls(jsonb_build_object('fatherName',s.father_name)){contact_fields}
        FROM students s LEFT JOIN app_accounts a ON a.student_id=s.id
        LEFT JOIN neon_auth.\"user\" u ON u.id::text=a.auth_user_id {name_join}
        WHERE s.deleted_at IS NULL ORDER BY s.name,s.id"), &[]).await?.iter().map(object).collect::<Vec<_>>();
    admin_shapes(&mut accounts, &mut teachers, &mut students)?;
    Ok(json!({
        "accounts": accounts,
        "teachers": teachers,
        "teacherDirectory": teacher_directory,
        "students": students,
    }))
}

fn invalid() -> Error {
    InvalidData.into()
}
fn string(value: &mut Value, key: &str, min: usize, max: usize, trim: bool) -> Result<(), Error> {
    let v = value.get_mut(key).ok_or_else(invalid)?;
    let s = v.as_str().ok_or_else(invalid)?;
    let s = if trim { js_trim(s) } else { s };
    if !(min..=max).contains(&s.encode_utf16().count()) {
        return Err(invalid());
    }
    *v = Value::String(s.to_owned());
    Ok(())
}
fn uuid(value: &Value, key: &str, nullable: bool) -> Result<(), Error> {
    let v = value.get(key).ok_or_else(invalid)?;
    if nullable && v.is_null() {
        return Ok(());
    }
    let s = v.as_str().ok_or_else(invalid)?;
    if !valid_uuid(s) {
        return Err(invalid());
    }
    Ok(())
}
fn boolean(value: &Value, key: &str) -> Result<(), Error> {
    if value.get(key).and_then(Value::as_bool).is_some() {
        Ok(())
    } else {
        Err(invalid())
    }
}
fn nullable_string(value: &mut Value, key: &str, max: usize, trim: bool) -> Result<(), Error> {
    if value.get(key).is_some_and(Value::is_null) {
        Ok(())
    } else {
        string(value, key, 0, max, trim)
    }
}
fn nullable_int(value: &Value, key: &str) -> Result<(), Error> {
    let v = value.get(key).ok_or_else(invalid)?;
    if v.is_null() || v.as_i64().is_some() {
        Ok(())
    } else {
        Err(invalid())
    }
}
fn percent(value: &Value, key: &str, nullable: bool) -> Result<(), Error> {
    let v = value.get(key).ok_or_else(invalid)?;
    if (nullable && v.is_null()) || v.as_f64().is_some_and(|n| (0.0..=100.0).contains(&n)) {
        Ok(())
    } else {
        Err(invalid())
    }
}
fn snapshot_shapes(
    students: &mut [Value],
    courses: &mut [Value],
    enrollments: &mut [Value],
) -> Result<(), Error> {
    for s in students {
        uuid(s, "studentId", false)?;
        uuid(s, "teacherId", true)?;
        string(s, "name", 1, 200, true)?;
        string(s, "group", 0, 100, true)?;
        boolean(s, "active")?;
        string(s, "firstName", 1, 200, true)?;
        string(s, "lastName", 0, 200, true)?;
        for key in ["fatherName", "nameQualifier"] {
            if s.get(key).is_some() {
                nullable_string(s, key, usize::MAX, false)?;
            }
        }
        nullable_string(s, "whatsapp", 40, true)?;
        nullable_string(s, "location", usize::MAX, false)?;
        nullable_int(s, "birthYear")?;
    }
    for c in courses {
        uuid(c, "id", false)?;
        string(c, "name", 1, 200, true)?;
        boolean(c, "open")?;
        boolean(c, "requiresEnrollment")?;
        boolean(c, "pointsEnabled")?;
        if c.get("globalDefault").is_some() {
            boolean(c, "globalDefault")?;
        }
        for k in ["attendanceMinimum", "practicalMinimum", "theoryMinimum"] {
            percent(c, k, false)?;
        }
    }
    for e in enrollments {
        for k in ["id", "courseId", "studentId"] {
            uuid(e, k, false)?;
        }
        uuid(e, "groupId", true)?;
        nullable_string(e, "groupName", usize::MAX, false)?;
        uuid(e, "teacherId", true)?;
        nullable_string(e, "teacherName", usize::MAX, false)?;
        string(e, "level", 0, 200, true)?;
        percent(e, "practical", true)?;
        percent(e, "theory", true)?;
        boolean(e, "active")?;
        boolean(e, "handbookReceived")?;
        nullable_string(e, "folderReceivedOn", 10, false)?;
        nullable_string(e, "quranJuzReceivedOn", 10, false)?;
        string(e, "notes", 0, usize::MAX, false)?;
        let decisions = e
            .get_mut("gradeDecisions")
            .and_then(Value::as_array_mut)
            .ok_or_else(invalid)?;
        for d in decisions {
            uuid(d, "requestId", false)?;
            string(d, "note", 1, 2000, true)?;
            string(d, "actor", 1, usize::MAX, false)?;
            if !matches!(
                d.get("result").and_then(Value::as_str),
                Some("pass" | "fail" | "calculated")
            ) || !d
                .get("at")
                .and_then(Value::as_str)
                .is_some_and(iso_datetime)
            {
                return Err(invalid());
            }
            if d.as_object().is_none_or(|o| {
                o.len() != 5
                    || o.keys().any(|k| {
                        !["requestId", "result", "note", "actor", "at"].contains(&k.as_str())
                    })
            }) {
                return Err(invalid());
            }
        }
    }
    Ok(())
}

fn admin_shapes(
    accounts: &mut [Value],
    teachers: &mut [Value],
    students: &mut [Value],
) -> Result<(), Error> {
    for a in accounts {
        string(a, "authUserId", 1, 256, false)?;
        string(a, "name", 0, usize::MAX, false)?;
        string(a, "profileName", 0, usize::MAX, false)?;
        nullable_string(a, "verifiedPhone", usize::MAX, false)?;
        boolean(a, "invited")?;
        boolean(a, "active")?;
        uuid(a, "teacherId", true)?;
        uuid(a, "studentId", true)?;
        if !a["role"].is_null()
            && !matches!(
                a["role"].as_str(),
                Some("administrator" | "teacher" | "student")
            )
        {
            return Err(invalid());
        }
        nullable_string(a, "expiresAt", usize::MAX, false)?;
    }
    for t in teachers {
        uuid(t, "teacherId", false)?;
        string(t, "name", 0, usize::MAX, false)?;
        boolean(t, "active")?;
    }
    for s in students {
        uuid(s, "studentId", false)?;
        uuid(s, "teacherId", true)?;
        for k in ["name", "firstName", "lastName", "group"] {
            string(s, k, 0, usize::MAX, false)?;
        }
        boolean(s, "active")?;
        for key in ["fatherName", "nameQualifier"] {
            if s.get(key).is_some() {
                nullable_string(s, key, usize::MAX, false)?;
            }
        }
        nullable_string(s, "whatsapp", usize::MAX, false)?;
        nullable_string(s, "location", usize::MAX, false)?;
        nullable_int(s, "birthYear")?;
    }
    Ok(())
}
