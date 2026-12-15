use deadpool_postgres::Manager;
use tokio_postgres::NoTls;

use super::*;

// 08:00 Damascus time leaves sixteen hours before the next local midnight.
const MORNING: &str = "2026-12-15 05:00:00+00";
const DATE: &str = "2026-12-15";
const MIDNIGHT: &str = "2026-12-15T21:00:00.000Z";
const AUTH_EXPIRY: &str = "2026-12-15T06:00:00.000Z";
const GRANT_EXPIRY: &str = "2026-12-15T07:00:00.000Z";

fn test_pool() -> Option<Pool> {
    let url = std::env::var("TEST_RAILWAY_DATABASE_URL").ok()?;
    let config = url
        .parse()
        .expect("invalid disposable test database configuration");
    Some(Pool::builder(Manager::new(config, NoTls)).build().unwrap())
}

fn at(sql: &str, instant: &str) -> String {
    sql.replace("clock_timestamp()", &format!("TIMESTAMPTZ '{instant}'"))
}

async fn login(tx: &Transaction<'_>) -> (String, String) {
    let owner = tx
        .query_one(
            r#"INSERT INTO neon_auth."user" (id, name, email)
               SELECT id, 'Station test owner', id::text || '@example.test'
               FROM (SELECT gen_random_uuid() id) fixture RETURNING id::text"#,
            &[],
        )
        .await
        .unwrap()
        .get::<_, String>(0);
    let auth_id = tx
        .query_one(
            r#"INSERT INTO neon_auth.session (id, "userId", token, "expiresAt")
               VALUES (gen_random_uuid(), $1::text::uuid, $1, 'infinity')
               RETURNING id::text"#,
            &[&owner],
        )
        .await
        .unwrap()
        .get(0);
    (owner, auth_id)
}

async fn course(tx: &Transaction<'_>, id: &str) {
    tx.execute(
        "INSERT INTO courses (id, name) VALUES ($1::text::uuid, 'Station window test')",
        &[&id],
    )
    .await
    .unwrap();
}

async fn create(
    tx: &Transaction<'_>,
    owner: &str,
    auth_id: &str,
    date: &str,
    mode: &str,
    grant: Option<&str>,
) -> Option<String> {
    let absent: Option<&str> = None;
    tx.query_opt(
        &at(INSERT_SESSION, MORNING),
        &[
            &owner, &auth_id, &owner, &date, &mode, &absent, &grant, &absent,
        ],
    )
    .await
    .unwrap()
    .map(|row| row.get(0))
}

async fn activate(
    tx: &Transaction<'_>,
    id: &str,
    auth_id: &str,
    date: &str,
    grant: Option<&str>,
    now: &str,
) -> u64 {
    tx.execute(&at(ENABLE_STATION, now), &[&id, &auth_id, &date, &grant])
        .await
        .unwrap()
}

async fn window(tx: &Transaction<'_>, id: &str, now: &str) -> Row {
    let sql = format!(
        "SELECT {STATION_PROJECTION}, {SESSION_PROJECTION}, ({ACTIVE_WINDOW} AND {PARENT_ALIVE}) AS active_window
         FROM qr_scan_sessions q JOIN courses c ON c.id=q.course_id WHERE q.id=$1::text::uuid"
    );
    tx.query_one(&at(&sql, now), &[&id]).await.unwrap()
}

fn assert_window(row: Row, expiry: &str, active: bool) {
    assert_eq!(row.get::<_, &str>("expiry"), expiry);
    assert_eq!(enabled(&row), active);
}

#[tokio::test]
async fn session_insert_keeps_mounted_stations_until_midnight_or_earlier_expiry() {
    let Some(pool) = test_pool() else {
        return;
    };
    let mut db = pool.get().await.unwrap();
    let tx = db.transaction().await.unwrap();
    let (owner, auth_id) = login(&tx).await;
    course(&tx, &owner).await;

    let mounted = create(&tx, &owner, &auth_id, DATE, "mounted", None)
        .await
        .unwrap();
    let row = window(&tx, &mounted, MORNING).await;
    assert_eq!(
        row.get::<_, &str>("pair_expiry"),
        "2026-12-15T05:03:00.000Z"
    );
    assert_window(row, MIDNIGHT, true);

    let yesterday = "2026-12-14";
    assert!(
        create(&tx, &owner, &auth_id, yesterday, "mounted", None)
            .await
            .is_none()
    );
    let handheld = create(&tx, &owner, &auth_id, yesterday, "handheld", None)
        .await
        .unwrap();
    let row = window(&tx, &handheld, MORNING).await;
    assert!(row.get::<_, Option<&str>>("pair_expiry").is_none());
    assert_window(row, "2026-12-15T09:00:00.000Z", true);

    let grant_limited = create(&tx, &owner, &auth_id, DATE, "mounted", Some(GRANT_EXPIRY))
        .await
        .unwrap();
    assert_window(
        window(&tx, &grant_limited, MORNING).await,
        GRANT_EXPIRY,
        true,
    );
    assert_window(
        window(&tx, &grant_limited, GRANT_EXPIRY).await,
        GRANT_EXPIRY,
        false,
    );

    tx.execute(
        r#"UPDATE neon_auth.session SET "expiresAt"=$2::text::timestamptz WHERE id=$1::text::uuid"#,
        &[&auth_id, &AUTH_EXPIRY],
    )
    .await
    .unwrap();
    let auth_limited = create(&tx, &owner, &auth_id, DATE, "mounted", Some(GRANT_EXPIRY))
        .await
        .unwrap();
    assert_window(window(&tx, &auth_limited, MORNING).await, AUTH_EXPIRY, true);
    assert_window(window(&tx, &mounted, AUTH_EXPIRY).await, MIDNIGHT, false);

    tx.rollback().await.unwrap();
}

#[tokio::test]
async fn station_activation_requires_owner_and_current_open_day() {
    let Some(pool) = test_pool() else {
        return;
    };
    let mut db = pool.get().await.unwrap();
    let tx = db.transaction().await.unwrap();
    let (owner, auth_id) = login(&tx).await;
    let (_, other_auth_id) = login(&tx).await;
    course(&tx, &owner).await;
    let id = create(&tx, &owner, &auth_id, DATE, "mounted", Some(GRANT_EXPIRY))
        .await
        .unwrap();

    assert_eq!(activate(&tx, &id, &auth_id, DATE, None, MORNING).await, 1);
    assert_window(window(&tx, &id, MORNING).await, GRANT_EXPIRY, true);
    assert_window(window(&tx, &id, GRANT_EXPIRY).await, GRANT_EXPIRY, false);

    tx.execute(
        "UPDATE qr_scan_sessions SET enabled=false WHERE id=$1::text::uuid",
        &[&id],
    )
    .await
    .unwrap();
    assert_window(window(&tx, &id, MORNING).await, GRANT_EXPIRY, false);
    assert_eq!(
        activate(&tx, &id, &other_auth_id, DATE, None, MORNING).await,
        0
    );
    assert_eq!(activate(&tx, &id, &auth_id, DATE, None, MIDNIGHT).await, 0);
    assert_eq!(activate(&tx, &id, &auth_id, DATE, None, MORNING).await, 1);
    assert_window(window(&tx, &id, MORNING).await, MIDNIGHT, true);
    assert_window(window(&tx, &id, MIDNIGHT).await, MIDNIGHT, false);

    assert_eq!(
        activate(&tx, &id, &auth_id, DATE, Some(GRANT_EXPIRY), MORNING).await,
        1
    );
    assert_window(window(&tx, &id, GRANT_EXPIRY).await, GRANT_EXPIRY, false);
    assert_eq!(
        activate(&tx, &id, &auth_id, DATE, None, GRANT_EXPIRY).await,
        1
    );
    assert_window(window(&tx, &id, GRANT_EXPIRY).await, MIDNIGHT, true);

    tx.execute(
        "UPDATE courses SET open=false WHERE id=$1::text::uuid",
        &[&owner],
    )
    .await
    .unwrap();
    assert_eq!(
        activate(&tx, &id, &auth_id, DATE, None, GRANT_EXPIRY).await,
        0
    );
    assert_window(window(&tx, &id, GRANT_EXPIRY).await, MIDNIGHT, false);

    tx.rollback().await.unwrap();
}

fn paired_cookie_digest(cookie: Option<String>) -> String {
    let cookie = cookie.unwrap();
    assert!(cookie.contains("; Max-Age=2592000;"));
    let mut headers = HeaderMap::new();
    headers.insert(
        header::COOKIE,
        cookie.split(';').next().unwrap().parse().unwrap(),
    );
    station(&headers).unwrap()
}

#[tokio::test]
async fn both_station_pairing_methods_issue_a_durable_cookie() {
    let Some(pool) = test_pool() else {
        return;
    };
    let state = QrState {
        pool: pool.clone(),
        origin: "https://station.example.test".into(),
        secret: "synthetic-station-pairing-test-key".into(),
        rendezvous: Default::default(),
    };
    let mut db = pool.get().await.unwrap();
    let tx = db.transaction().await.unwrap();
    let (owner, auth_id) = login(&tx).await;
    course(&tx, &owner).await;
    tx.execute(
        "INSERT INTO teachers (id,auth_user_id,name,access_mode)
         VALUES ($1::text::uuid,$1,'Station test owner','read_write')",
        &[&owner],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO app_accounts (auth_user_id,role,teacher_id)
         VALUES ($1,'teacher',$1::text::uuid)",
        &[&owner],
    )
    .await
    .unwrap();
    let code = pairing_code().unwrap();
    let hash = oauth::hash(code.as_bytes());
    let id: String = tx
        .query_one(
            "INSERT INTO qr_scan_sessions
               (owner_id,auth_session_id,course_id,session_date,mode,expires_at,pair_hash,pair_expires_at)
             VALUES ($1,$2,$1::text::uuid,(clock_timestamp() AT TIME ZONE 'Asia/Damascus')::date,
               'mounted',clock_timestamp()+interval '1 hour',$3,clock_timestamp()+interval '3 minutes')
             RETURNING id::text",
            &[&owner, &auth_id, &hash],
        )
        .await
        .unwrap()
        .get(0);
    let row = session(&tx, "q.id=$1::text::uuid", &id, false)
        .await
        .unwrap();
    let link = issue_link(&state, &tx, &id, &row, false).await.unwrap();

    let (short_status, short_cookie) = redeem_pairing(&state, &tx, &code, None).await.unwrap();
    let short_digest = paired_cookie_digest(short_cookie);
    assert_eq!(short_status["pairingId"], pairing_id(&short_digest));
    let short_key = Credential::Station {
        digest: short_digest,
    };
    let (row, _, _) = authorize(&tx, &short_key, Access::Scan).await.unwrap();
    assert!(enabled(&row));
    assert_eq!(
        redeem_pairing(&state, &tx, &code, None).await,
        Err(StatusCode::GONE)
    );

    let (link_status, link_cookie) = redeem_pairing(&state, &tx, &link, None).await.unwrap();
    let link_digest = paired_cookie_digest(link_cookie);
    assert_eq!(link_status["pairingId"], pairing_id(&link_digest));
    assert_eq!(
        short_key.lookup(&tx, false).await.err(),
        Some(StatusCode::GONE)
    );
    assert_eq!(
        redeem_pairing(&state, &tx, &link, Some(&link_digest)).await,
        Ok((link_status, None))
    );

    tx.rollback().await.unwrap();
}
