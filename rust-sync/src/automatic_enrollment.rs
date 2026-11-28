use crate::writes::Error;
use tokio_postgres::Transaction;

// Call only after the caller has checked student access and validated the write.
pub(crate) async fn materialize(
    tx: &Transaction<'_>,
    student: &str,
    id: &str,
) -> Result<(), Error> {
    if tx.query_opt("SELECT e.id FROM course_enrollments e JOIN courses c ON c.id=e.course_id WHERE e.id=$1::text::uuid AND e.student_id=$2::text::uuid AND e.active AND c.open FOR SHARE OF e,c", &[&id, &student]).await?.is_some() {
        return Ok(());
    }
    let course = tx.query_opt("SELECT c.id::text FROM courses c JOIN students s ON s.id=$2::text::uuid WHERE c.open AND NOT c.requires_enrollment AND s.active AND ashbal_provisional_enrollment(c.id,s.id)=$1::text::uuid FOR SHARE OF c", &[&id, &student]).await?.ok_or(Error::Forbidden)?;
    let course: String = course.get(0);
    tx.execute("INSERT INTO course_enrollments(id,course_id,student_id,level,active,teacher_id) SELECT $1::text::uuid,$2::text::uuid,s.id,s.group_name,true,NULL FROM students s WHERE s.id=$3::text::uuid ON CONFLICT DO NOTHING", &[&id,&course,&student]).await?;
    if tx.query_opt("SELECT id FROM course_enrollments WHERE id=$1::text::uuid AND student_id=$2::text::uuid AND course_id=$3::text::uuid AND active FOR SHARE", &[&id,&student,&course]).await?.is_none() {
        return Err(Error::Conflict);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn materializes_once_and_respects_withdrawal_and_closed_courses() {
        let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
            return;
        };
        let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
            .await
            .unwrap();
        tokio::spawn(async move { connection.await.unwrap() });
        let tx = client.transaction().await.unwrap();
        let row = tx
            .query_one(
                "SELECT gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text",
                &[],
            )
            .await
            .unwrap();
        let course: &str = row.get(0);
        let student: &str = row.get(1);
        let other: &str = row.get(2);
        tx.execute("INSERT INTO courses(id,name,requires_enrollment) VALUES($1::text::uuid,'Automatic',false)", &[&course]).await.unwrap();
        tx.execute("INSERT INTO students(id,name,group_name) VALUES($1::text::uuid,'First','3'),($2::text::uuid,'Second','4')", &[&student,&other]).await.unwrap();
        let id: String = tx
            .query_one(
                "SELECT ashbal_provisional_enrollment($1::text::uuid,$2::text::uuid)::text",
                &[&course, &student],
            )
            .await
            .unwrap()
            .get(0);
        let other_id: String = tx
            .query_one(
                "SELECT ashbal_provisional_enrollment($1::text::uuid,$2::text::uuid)::text",
                &[&course, &other],
            )
            .await
            .unwrap()
            .get(0);
        materialize(&tx, student, &id).await.unwrap();
        materialize(&tx, student, &id).await.unwrap();
        let row = tx.query_one("SELECT count(*)::int,min(level) FROM course_enrollments WHERE course_id=$1::text::uuid AND student_id=$2::text::uuid", &[&course,&student]).await.unwrap();
        assert_eq!(row.get::<_, i32>(0), 1);
        assert_eq!(row.get::<_, String>(1), "3");
        tx.execute(
            "UPDATE course_enrollments SET active=false WHERE id=$1::text::uuid",
            &[&id],
        )
        .await
        .unwrap();
        assert!(matches!(
            materialize(&tx, student, &id).await,
            Err(Error::Conflict)
        ));
        tx.execute(
            "UPDATE courses SET open=false WHERE id=$1::text::uuid",
            &[&course],
        )
        .await
        .unwrap();
        assert!(matches!(
            materialize(&tx, other, &other_id).await,
            Err(Error::Forbidden)
        ));
        assert_eq!(
            tx.query_one(
                "SELECT count(*)::int FROM course_enrollments WHERE student_id=$1::text::uuid",
                &[&other]
            )
            .await
            .unwrap()
            .get::<_, i32>(0),
            0
        );
    }
}
