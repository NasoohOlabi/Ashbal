use crate::access::Grant;
use crate::api::notebook_delta::{self, BaseMode, EVENTS_DOMAIN, EventsHasher, NotebookBase};
use crate::ledger::{
    InvalidData, PACKED_LEDGER_PAYLOAD, VISIBLE_LEDGER_EVENT, decode_event, iso_datetime, js_trim,
    valid_uuid, write_notebook_event,
};
use futures_util::TryStreamExt;
use sanad_core::delta::DEFAULT_DELTA_LIMIT as MAX_DELTA_RAW_BYTES;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::{BufWriter, Write};
use tokio_postgres::{
    Row, Transaction,
    types::{ToSql, Type},
};

// Snapshot queries take either no parameters or a teacher ID cast from text to UUID.
// Supplying its type lets Postgres parse and execute each stream in one trip.
type SnapshotParam<'a> = (&'a (dyn ToSql + Sync), Type);

type Error = Box<dyn std::error::Error + Send + Sync>;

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
    SELECT DISTINCT id FROM (
        SELECT id, count(*) OVER (PARTITION BY key) AS name_count
        FROM (
            SELECT id, name_key AS key FROM students WHERE name_key IS NOT NULL AND deleted_at IS NULL
            UNION
            SELECT id, split_name_key FROM students WHERE split_name_key IS NOT NULL AND deleted_at IS NULL
        ) keys
    ) names WHERE name_count > 1
) duplicates ON duplicates.id=s.id";
const NOTEBOOK_DELETED_FIELD: &str =
    "CASE WHEN s.deleted_at IS NOT NULL THEN '{\"deleted\":true}'::jsonb ELSE '{}'::jsonb END";
const CONTACT_FIELDS: &str = " || jsonb_strip_nulls(jsonb_build_object(
    'personalPhone',s.personal_phone,'fatherPhone',s.father_phone,'motherPhone',s.mother_phone,
    'otherPhone',s.other_phone,'otherPhoneLabel',s.other_phone_label,'unspecifiedPhone',s.unspecified_phone))";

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
    pub(crate) focus: NotebookFocus,
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum NotebookFocus {
    Session {
        present_counts_by_student_id: BTreeMap<String, usize>,
        recorded_enrollment_ids: Vec<String>,
    },
    Summary {
        summary: crate::notebook_summary::Summary,
    },
    Register {
        summary: crate::notebook_summary::Summary,
    },
    Student {
        session_dates: BTreeMap<String, Vec<String>>,
    },
    Catalog,
    History {
        next_before: Option<String>,
        reversed_ids: Vec<String>,
    },
}

pub(crate) struct NotebookBody {
    pub(crate) bytes: Vec<u8>,
    pub(crate) base: String,
    pub(crate) delta: bool,
    pub(crate) gzip: bool,
}

fn object(row: &Row) -> Value {
    row.get(0)
}

#[cfg(test)]
pub(crate) async fn notebook(
    tx: &Transaction<'_>,
    grant: &Grant,
    gzip: bool,
    slice: Option<NotebookSlice>,
) -> Result<Vec<u8>, Error> {
    Ok(notebook_with_base(tx, "", grant, gzip, slice, None)
        .await?
        .bytes)
}

pub(crate) async fn notebook_with_base(
    tx: &Transaction<'_>,
    subject: &str,
    grant: &Grant,
    gzip: bool,
    slice: Option<NotebookSlice>,
    requested_base: Option<&NotebookBase>,
) -> Result<NotebookBody, Error> {
    let teacher_json = serde_json::to_vec(&grant.view())?;
    let teacher_id = grant.id();
    let params: &[SnapshotParam<'_>] = if grant.all_students() {
        &[]
    } else {
        &[(&teacher_id, Type::TEXT)]
    };
    let [
        (_, _, students_sql),
        (_, _, events_sql),
        (_, _, enrollments_sql),
        (_, _, courses_sql),
    ] = snapshot_queries(grant, true, SnapshotMode::Streaming);
    let students_json = collect_json_items(tx, &students_sql, params, Shape::Student).await?;
    let enrollments_json =
        collect_json_items(tx, &enrollments_sql, params, Shape::Enrollment).await?;
    let courses_json = collect_json_items(tx, &courses_sql, params, Shape::Course).await?;
    let scope_flags = [
        u8::from(grant.is_admin()),
        u8::from(grant.all_students()),
        u8::from(grant.has_browser_scope()),
    ];
    let meta_digest = notebook_delta::hash_metadata(
        subject,
        scope_flags,
        &teacher_json,
        &students_json,
        &enrollments_json,
        &courses_json,
    );
    let current_mode = if slice.is_some() {
        BaseMode::Focus
    } else {
        BaseMode::Full
    };
    let matching_meta =
        requested_base.filter(|base| base.mode == current_mode && base.meta_digest == meta_digest);
    if let Some(slice) = slice {
        return encode_focus_response(
            meta_digest,
            &teacher_json,
            &students_json,
            &enrollments_json,
            &courses_json,
            &slice,
            matching_meta,
            gzip,
            MAX_DELTA_RAW_BYTES,
        );
    }
    if let Some(base) = matching_meta {
        let mut hasher = EventsHasher::new(EVENTS_DOMAIN);
        let mut prefix_matched = if base.event_count == 0 {
            hasher.matches_prefix(&base.events_digest)
        } else {
            false
        };
        if base.event_count > 0 || prefix_matched {
            let mut event_buf = Vec::with_capacity(512);
            let mut delta_events = Vec::new();
            let mut appended = 0usize;
            let mut prefix_failed = false;
            let mut delta_overflow = false;
            {
                let rows = tx
                    .query_typed_raw(&events_sql, params.iter().cloned())
                    .await?;
                futures_util::pin_mut!(rows);
                while let Some(row) = rows.try_next().await? {
                    event_buf.clear();
                    write_notebook_event(&mut event_buf, &row)?;
                    let index = hasher.count();
                    hasher.push(&event_buf);
                    if index < base.event_count {
                        if index + 1 == base.event_count {
                            prefix_matched = hasher.matches_prefix(&base.events_digest);
                            if !prefix_matched {
                                prefix_failed = true;
                                break;
                            }
                        }
                    } else if !push_delta_event(
                        &mut delta_events,
                        &event_buf,
                        &mut appended,
                        MAX_DELTA_RAW_BYTES,
                    ) {
                        delta_overflow = true;
                        break;
                    }
                }
            }
            if prefix_matched && !prefix_failed && !delta_overflow {
                let (event_count, events_digest) = hasher.finish();
                let new_base = NotebookBase {
                    mode: BaseMode::Full,
                    meta_digest,
                    event_count,
                    events_digest,
                }
                .format();
                let raw = format_append_delta(base.event_count, &delta_events)?;
                let (bytes, compressed) = maybe_gzip(raw, gzip)?;
                return Ok(NotebookBody {
                    bytes,
                    base: new_base,
                    delta: true,
                    gzip: compressed,
                });
            }
        }
    }
    let (bytes, (event_count, events_digest)) = if gzip {
        let encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::new(7));
        let mut out = BufWriter::with_capacity(64 * 1024, encoder);
        let hashed = encode_full_from_meta(
            tx,
            &events_sql,
            params,
            &teacher_json,
            &students_json,
            &enrollments_json,
            &courses_json,
            &mut out,
        )
        .await?;
        (out.into_inner()?.finish()?, hashed)
    } else {
        let mut out = Vec::new();
        let hashed = encode_full_from_meta(
            tx,
            &events_sql,
            params,
            &teacher_json,
            &students_json,
            &enrollments_json,
            &courses_json,
            &mut out,
        )
        .await?;
        (out, hashed)
    };
    let new_base = NotebookBase {
        mode: BaseMode::Full,
        meta_digest,
        event_count,
        events_digest,
    }
    .format();
    Ok(NotebookBody {
        bytes,
        base: new_base,
        delta: false,
        gzip,
    })
}

pub(crate) async fn snapshot(
    tx: &Transaction<'_>,
    grant: &Grant,
    include_inactive: bool,
) -> Result<Value, Error> {
    snapshot_with_locks(tx, grant, include_inactive, true).await
}

pub(crate) async fn snapshot_with_locks(
    tx: &Transaction<'_>,
    grant: &Grant,
    include_inactive: bool,
    lock: bool,
) -> Result<Value, Error> {
    let mut snapshot = json!({"teacher":grant.view()});
    let teacher_id = grant.id();
    let params: &[SnapshotParam<'_>] = if grant.all_students() {
        &[]
    } else {
        &[(&teacher_id, Type::TEXT)]
    };
    let mode = if lock {
        SnapshotMode::Locked
    } else {
        SnapshotMode::Repeatable
    };
    for (name, shape, sql) in snapshot_queries(grant, include_inactive, mode) {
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
    params: &[SnapshotParam<'_>],
    mut read: impl FnMut(&Row) -> Result<(), Error> + Send,
) -> Result<(), Error> {
    let rows = tx.query_typed_raw(sql, params.iter().cloned()).await?;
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

async fn collect_json_items(
    tx: &Transaction<'_>,
    sql: &str,
    params: &[SnapshotParam<'_>],
    shape: Shape,
) -> Result<Vec<u8>, Error> {
    let mut out = Vec::new();
    let mut first = true;
    read_rows(tx, sql, params, |row| {
        if !first {
            out.push(b',');
        }
        first = false;
        serde_json::to_writer(&mut out, &read_value(row, shape)?)?;
        Ok(())
    })
    .await?;
    Ok(out)
}

fn push_delta_event(
    delta_events: &mut Vec<u8>,
    event_buf: &[u8],
    appended: &mut usize,
    limit: usize,
) -> bool {
    let added = usize::from(*appended > 0) + event_buf.len();
    if delta_events.len().saturating_add(added) > limit {
        return false;
    }
    if *appended > 0 {
        delta_events.push(b',');
    }
    delta_events.extend_from_slice(event_buf);
    *appended += 1;
    true
}

fn format_append_delta(base_count: usize, delta_events: &[u8]) -> Result<Vec<u8>, Error> {
    let mut raw = Vec::with_capacity(48 + delta_events.len());
    write!(
        raw,
        "{{\"delta\":\"append\",\"baseCount\":{base_count},\"events\":["
    )?;
    raw.extend_from_slice(delta_events);
    raw.extend_from_slice(b"]}");
    Ok(raw)
}

fn maybe_gzip(raw: Vec<u8>, gzip: bool) -> Result<(Vec<u8>, bool), Error> {
    if !gzip || raw.len() < 256 {
        return Ok((raw, false));
    }
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::new(7));
    encoder.write_all(&raw)?;
    let compressed = encoder.finish()?;
    if compressed.len() < raw.len() {
        Ok((compressed, true))
    } else {
        Ok((raw, false))
    }
}

fn write_full_focus(
    teacher_json: &[u8],
    students_json: &[u8],
    enrollments_json: &[u8],
    courses_json: &[u8],
    slice: &NotebookSlice,
    out: &mut impl Write,
) -> Result<(), Error> {
    out.write_all(b"{\"teacher\":")?;
    out.write_all(teacher_json)?;
    out.write_all(b",\"students\":[")?;
    out.write_all(students_json)?;
    out.write_all(b"],\"events\":[")?;
    for (index, event) in slice.events.iter().enumerate() {
        if index > 0 {
            out.write_all(b",")?;
        }
        serde_json::to_writer(&mut *out, event)?;
    }
    out.write_all(b"],\"enrollments\":[")?;
    out.write_all(enrollments_json)?;
    out.write_all(b"],\"courses\":[")?;
    out.write_all(courses_json)?;
    out.write_all(b"],\"focus\":")?;
    serde_json::to_writer(&mut *out, &slice.focus)?;
    out.write_all(b"}")?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn encode_focus_response(
    meta_digest: [u8; 32],
    teacher_json: &[u8],
    students_json: &[u8],
    enrollments_json: &[u8],
    courses_json: &[u8],
    slice: &NotebookSlice,
    matching_meta: Option<&NotebookBase>,
    gzip: bool,
    max_delta_bytes: usize,
) -> Result<NotebookBody, Error> {
    let mut hasher = EventsHasher::new(EVENTS_DOMAIN);
    let mut prefix_matched = matching_meta
        .filter(|base| base.event_count == 0)
        .is_some_and(|base| hasher.matches_prefix(&base.events_digest));
    let mut event_buf = Vec::with_capacity(512);
    let mut delta_events = Vec::new();
    let mut appended = 0usize;
    let mut delta_overflow = false;
    let mut total_events_bytes = 0usize;
    for (index, event) in slice.events.iter().enumerate() {
        event_buf.clear();
        serde_json::to_writer(&mut event_buf, event)?;
        hasher.push(&event_buf);
        total_events_bytes =
            total_events_bytes.saturating_add(usize::from(index > 0) + event_buf.len());
        if let Some(base) = matching_meta {
            if index + 1 == base.event_count {
                prefix_matched = hasher.matches_prefix(&base.events_digest);
            } else if index >= base.event_count
                && prefix_matched
                && !delta_overflow
                && !push_delta_event(
                    &mut delta_events,
                    &event_buf,
                    &mut appended,
                    max_delta_bytes,
                )
            {
                delta_overflow = true;
                delta_events.clear();
            }
        }
    }
    let (event_count, events_digest) = hasher.finish();
    let new_base = NotebookBase {
        mode: BaseMode::Focus,
        meta_digest,
        event_count,
        events_digest,
    }
    .format();
    if let Some(base) = matching_meta {
        let emit_append = prefix_matched && !delta_overflow;
        let emit_replace = !prefix_matched && total_events_bytes <= max_delta_bytes;
        if emit_append || emit_replace {
            let mut raw = Vec::new();
            if emit_append {
                write!(
                    raw,
                    "{{\"delta\":\"focus_append\",\"baseCount\":{},\"events\":[",
                    base.event_count
                )?;
                raw.extend_from_slice(&delta_events);
                raw.extend_from_slice(b"],\"focus\":");
            } else {
                raw.extend_from_slice(b"{\"delta\":\"focus_replace\",\"events\":");
                serde_json::to_writer(&mut raw, &slice.events)?;
                raw.extend_from_slice(b",\"focus\":");
            }
            serde_json::to_writer(&mut raw, &slice.focus)?;
            raw.push(b'}');
            let (bytes, compressed) = maybe_gzip(raw, gzip)?;
            return Ok(NotebookBody {
                bytes,
                base: new_base,
                delta: true,
                gzip: compressed,
            });
        }
    }
    let bytes = if gzip {
        let encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::new(7));
        let mut out = BufWriter::with_capacity(64 * 1024, encoder);
        write_full_focus(
            teacher_json,
            students_json,
            enrollments_json,
            courses_json,
            slice,
            &mut out,
        )?;
        out.into_inner()?.finish()?
    } else {
        let mut out = Vec::new();
        write_full_focus(
            teacher_json,
            students_json,
            enrollments_json,
            courses_json,
            slice,
            &mut out,
        )?;
        out
    };
    Ok(NotebookBody {
        bytes,
        base: new_base,
        delta: false,
        gzip,
    })
}

#[allow(clippy::too_many_arguments)]
async fn encode_full_from_meta(
    tx: &Transaction<'_>,
    events_sql: &str,
    params: &[SnapshotParam<'_>],
    teacher_json: &[u8],
    students_json: &[u8],
    enrollments_json: &[u8],
    courses_json: &[u8],
    out: &mut (impl Write + Send),
) -> Result<(usize, [u8; 32]), Error> {
    out.write_all(b"{\"teacher\":")?;
    out.write_all(teacher_json)?;
    out.write_all(b",\"students\":[")?;
    out.write_all(students_json)?;
    out.write_all(b"],\"events\":[")?;
    let mut hasher = EventsHasher::new(EVENTS_DOMAIN);
    let mut event_buf = Vec::with_capacity(512);
    let mut first = true;
    read_rows(tx, events_sql, params, |row| {
        event_buf.clear();
        write_notebook_event(&mut event_buf, row)?;
        hasher.push(&event_buf);
        if !first {
            out.write_all(b",")?;
        }
        first = false;
        out.write_all(&event_buf)?;
        Ok(())
    })
    .await?;
    out.write_all(b"],\"enrollments\":[")?;
    out.write_all(enrollments_json)?;
    out.write_all(b"],\"courses\":[")?;
    out.write_all(courses_json)?;
    out.write_all(b"]}")?;
    Ok(hasher.finish())
}

fn course_projection(columns: &str, flag: &str) -> String {
    format!(
        "jsonb_strip_nulls(jsonb_build_object({columns}, 'globalDefault', CASE WHEN {flag} THEN true END))"
    )
}

enum SnapshotMode {
    Streaming,
    Locked,
    Repeatable,
}

fn snapshot_queries(
    grant: &Grant,
    include_inactive: bool,
    mode: SnapshotMode,
) -> [(&'static str, Shape, String); 4] {
    let lock = matches!(mode, SnapshotMode::Locked);
    let streaming = matches!(mode, SnapshotMode::Streaming);
    let admin = grant.is_admin();
    let scope = if grant.all_students() {
        if include_inactive { "true" } else { "s.active" }
    } else {
        "s.teacher_id = $1::text::uuid AND s.active"
    };
    let (name_fields, name_join) = student_name_projection(grant.all_students() && streaming);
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
    let payload = if streaming {
        PACKED_LEDGER_PAYLOAD
    } else {
        "wartaq_event_payload(e.payload, e.payload_packed, e.student_id, e.enrollment_id) AS payload"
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
        "'id',id::text,'revision',COALESCE(edit_xid,0)::text,'name',name,'open',open,'requiresEnrollment',requires_enrollment,'pointsEnabled',points_enabled,'visibleToParents',visible_to_parents,'attendanceMinimum',attendance_minimum::float8,'practicalMinimum',practical_minimum::float8,'theoryMinimum',theory_minimum::float8",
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
           LEFT JOIN teachers t ON t.id=a.teacher_id LEFT JOIN students s ON s.id=a.student_id WHERE NOT EXISTS (SELECT 1 FROM guardian_access g WHERE g.user_id=u.id) ORDER BY u.id"#,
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
                'teacherId',t.id::text,'revision',t.xmin::text,'name',t.name,'phone',t.phone,'email',t.email,'notes',t.notes,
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

#[cfg(test)]
mod notebook_delta_tests {
    use super::*;
    use std::io::Read;

    #[tokio::test]
    #[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
    async fn full_ledger_delta_matches_fresh_read_and_rechecks_prior_state() {
        let url = crate::test_support::database_url();
        let (mut db, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
            .await
            .unwrap();
        tokio::spawn(async move { connection.await.unwrap() });
        let tx = db.transaction().await.unwrap();
        let ids = tx
            .query_one(
                "SELECT gen_random_uuid()::text, gen_random_uuid()::text",
                &[],
            )
            .await
            .unwrap();
        let subject: &str = ids.get(0);
        let student: &str = ids.get(1);
        tx.execute("INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid, $1, 'Staff', 'read_write')", &[&subject]).await.unwrap();
        tx.execute("INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1, 'teacher', $1::text::uuid)", &[&subject]).await.unwrap();
        tx.execute("INSERT INTO students (id, name, teacher_id) VALUES ($1::text::uuid, 'First', $2::text::uuid)", &[&student, &subject]).await.unwrap();
        // Use the assigned roster so deactivation removes both the student and their history.
        let grant = crate::access::load(&tx, subject).await.unwrap().unwrap();
        let read = |base| notebook_with_base(&tx, subject, &grant, false, None, base);
        let insert = "INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload)
            VALUES (gen_random_uuid(), $1::text::uuid, $2::text::uuid, 'Staff', now(), $3)";
        let note = json!({"kind":"note","studentId":student,"date":"2026-12-15","tags":["review"],"text":"First"});
        tx.execute(insert, &[&subject, &student, &note])
            .await
            .unwrap();
        let before = read(None).await.unwrap();
        let base = NotebookBase::parse(&before.base).unwrap();
        assert_eq!(base.event_count, 1);
        let mut next = note;
        next["text"] = json!("Second");
        tx.execute(insert, &[&subject, &student, &next])
            .await
            .unwrap();
        let delta = read(Some(&base)).await.unwrap();
        assert!(delta.delta);
        let update: Value = serde_json::from_slice(&delta.bytes).unwrap();
        assert_eq!(update["baseCount"], 1);
        let mut merged: Value = serde_json::from_slice(&before.bytes).unwrap();
        merged["events"]
            .as_array_mut()
            .unwrap()
            .extend_from_slice(update["events"].as_array().unwrap());
        let full = read(None).await.unwrap();
        assert_eq!(delta.base, full.base);
        assert_eq!(
            merged,
            serde_json::from_slice::<Value>(&full.bytes).unwrap()
        );
        let mut stale = base.clone();
        stale.events_digest[0] ^= 1;
        assert_eq!(read(Some(&stale)).await.unwrap().bytes, full.bytes);
        tx.execute(
            "UPDATE students SET active=false WHERE id=$1::text::uuid",
            &[&student],
        )
        .await
        .unwrap();
        let narrowed = read(Some(&base)).await.unwrap();
        assert!(!narrowed.delta);
        let visible: Value = serde_json::from_slice(&narrowed.bytes).unwrap();
        assert_eq!(visible["students"], json!([]));
        assert_eq!(visible["events"], json!([]));
        tx.rollback().await.unwrap();
    }

    #[test]
    fn focus_encoder_emits_full_append_and_replace_deltas_consistently() {
        let meta = notebook_delta::hash_metadata("u1", [1, 1, 1], b"{}", b"[]", b"[]", b"[]");
        let e1 = json!({"id": "1"});
        let e2 = json!({"id": "2"});
        let e3 = json!({"id": "3"});
        let slice1 = NotebookSlice {
            events: vec![e1.clone(), e2.clone()],
            focus: NotebookFocus::Catalog,
        };
        let full = encode_focus_response(
            meta,
            b"{}",
            b"",
            b"",
            b"",
            &slice1,
            None,
            false,
            MAX_DELTA_RAW_BYTES,
        )
        .unwrap();
        assert!(!full.delta);
        assert!(!full.gzip);
        let full_value: Value = serde_json::from_slice(&full.bytes).unwrap();
        assert_eq!(full_value["events"], json!([e1, e2]));
        let base1 = NotebookBase::parse(&full.base).unwrap();
        assert_eq!(base1.mode, BaseMode::Focus);
        assert_eq!(base1.event_count, 2);

        // Append one event onto matching prefix -> focus_append.
        let slice2 = NotebookSlice {
            events: vec![e1.clone(), e2.clone(), e3.clone()],
            focus: NotebookFocus::Catalog,
        };
        let appended = encode_focus_response(
            meta,
            b"{}",
            b"",
            b"",
            b"",
            &slice2,
            Some(&base1),
            false,
            MAX_DELTA_RAW_BYTES,
        )
        .unwrap();
        assert!(appended.delta);
        let appended_value: Value = serde_json::from_slice(&appended.bytes).unwrap();
        assert_eq!(
            appended_value,
            json!({"delta": "focus_append", "baseCount": 2, "events": [e3], "focus": {"kind": "catalog"}})
        );
        let base2 = NotebookBase::parse(&appended.base).unwrap();
        assert_eq!(base2.event_count, 3);

        // Mutated prefix with unchanged metadata -> focus_replace.
        let slice3 = NotebookSlice {
            events: vec![e1.clone(), e3.clone()],
            focus: NotebookFocus::Catalog,
        };
        let replaced = encode_focus_response(
            meta,
            b"{}",
            b"",
            b"",
            b"",
            &slice3,
            Some(&base2),
            false,
            MAX_DELTA_RAW_BYTES,
        )
        .unwrap();
        assert!(replaced.delta);
        let replaced_value: Value = serde_json::from_slice(&replaced.bytes).unwrap();
        assert_eq!(
            replaced_value,
            json!({"delta": "focus_replace", "events": [e1, e3], "focus": {"kind": "catalog"}})
        );

        // Exceeding raw byte bound falls back to a full response in both append and replace modes.
        let overflow_append =
            encode_focus_response(meta, b"{}", b"", b"", b"", &slice2, Some(&base1), false, 4)
                .unwrap();
        assert!(!overflow_append.delta);
        assert_eq!(
            serde_json::from_slice::<Value>(&overflow_append.bytes).unwrap()["events"],
            json!([e1, e2, e3])
        );
        let overflow_replace =
            encode_focus_response(meta, b"{}", b"", b"", b"", &slice3, Some(&base2), false, 4)
                .unwrap();
        assert!(!overflow_replace.delta);
        assert_eq!(
            serde_json::from_slice::<Value>(&overflow_replace.bytes).unwrap()["events"],
            json!([e1, e3])
        );

        let mut bounded = Vec::new();
        let mut count = 0;
        assert!(push_delta_event(
            &mut bounded,
            b"{\"id\":1}",
            &mut count,
            10
        ));
        assert!(!push_delta_event(
            &mut bounded,
            b"{\"id\":2}",
            &mut count,
            10
        ));
        assert_eq!(bounded, b"{\"id\":1}");
        assert_eq!(count, 1);
    }

    #[test]
    fn append_delta_and_maybe_gzip_preserve_valid_json() {
        let small = format_append_delta(0, b"").unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&small).unwrap(),
            json!({"delta": "append", "baseCount": 0, "events": []})
        );
        let (raw_bytes, compressed) = maybe_gzip(small.clone(), true).unwrap();
        assert!(!compressed);
        assert_eq!(raw_bytes, small);

        let repeated = format_append_delta(10, &b"{\"k\":\"v\"},".repeat(40)[..399]).unwrap();
        let (gz_bytes, compressed) = maybe_gzip(repeated.clone(), true).unwrap();
        assert!(compressed);
        assert!(gz_bytes.len() < repeated.len());
        let mut decoded = Vec::new();
        flate2::read::GzDecoder::new(&gz_bytes[..])
            .read_to_end(&mut decoded)
            .unwrap();
        assert_eq!(decoded, repeated);
    }
}
