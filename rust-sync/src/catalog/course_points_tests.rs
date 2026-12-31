use super::*;

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn course_points_visibility_survives_legacy_edits_and_reaches_staff_snapshots() {
    let url = crate::test_support::database_url();
    let (mut db, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let tx = db.transaction().await.unwrap();
    let ids = tx
        .query_one(
            "SELECT gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text",
            &[],
        )
        .await
        .unwrap();
    let admin: &str = ids.get(0);
    let teacher: &str = ids.get(1);
    let course: &str = ids.get(2);
    for (subject, role) in [(admin, "administrator"), (teacher, "teacher")] {
        tx.execute(
            "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid, $1, 'Staff', 'read_write')",
            &[&subject],
        )
        .await
        .unwrap();
        tx.execute(
            "INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1, $2, $1::text::uuid)",
            &[&subject, &role],
        )
        .await
        .unwrap();
    }
    let path = "/api/admin/courses";
    apply(&tx, path, admin, json!({"id": course, "name": "Course"}))
        .await
        .unwrap();
    let default: bool = tx
        .query_one(
            "SELECT points_enabled FROM courses WHERE id = $1::text::uuid",
            &[&course],
        )
        .await
        .unwrap()
        .get(0);
    assert!(default);
    for points_enabled in [false, true] {
        apply(
            &tx,
            path,
            admin,
            json!({"id": course, "name": "Course", "pointsEnabled": points_enabled, "visibleToParents": points_enabled}),
        )
        .await
        .unwrap();
        apply(
            &tx,
            path,
            admin,
            json!({"id": course, "name": "Renamed course"}),
        )
        .await
        .unwrap();
        assert!(matches!(
            apply(
                &tx,
                path,
                admin,
                json!({"id": course, "name": "Invalid update", "pointsEnabled": null}),
            )
            .await,
            Err(Error::Invalid)
        ));
        for subject in [admin, teacher] {
            let mut grant = crate::access::load(&tx, subject).await.unwrap().unwrap();
            grant.enable_browser_scope();
            let notebook = crate::staff_reads::notebook(&tx, &grant, false, None)
                .await
                .unwrap();
            let snapshot: Value = serde_json::from_slice(&notebook).unwrap();
            let saved = snapshot["courses"]
                .as_array()
                .unwrap()
                .iter()
                .find(|entry| entry["id"] == course)
                .unwrap();
            assert_eq!(saved["name"], "Renamed course");
            assert_eq!(saved["pointsEnabled"], points_enabled);
            if subject == admin {
                assert_eq!(saved["visibleToParents"], points_enabled);
            }
        }
    }
    tx.rollback().await.unwrap();
}
