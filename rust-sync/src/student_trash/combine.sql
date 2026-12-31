-- Leave incompatible pairs untouched so NO_HISTORY rejects the transaction.
WITH compatible AS (
    DELETE FROM course_enrollments d USING course_enrollments k
    WHERE d.student_id=$2::text::uuid AND k.student_id=$1::text::uuid
      AND d.course_id=k.course_id AND (NOT d.active OR k.active)
      AND (NULLIF(k.level, '') IS NULL OR NULLIF(d.level, '') IS NULL OR k.level=d.level)
      AND (k.practical IS NULL OR d.practical IS NULL OR k.practical=d.practical)
      AND (k.theory IS NULL OR d.theory IS NULL OR k.theory=d.theory)
      AND (NULLIF(k.notes, '') IS NULL OR NULLIF(d.notes, '') IS NULL OR k.notes=d.notes)
      AND (NULLIF(k.grade_decisions, '[]') IS NULL OR NULLIF(d.grade_decisions, '[]') IS NULL OR k.grade_decisions=d.grade_decisions)
      AND (k.teacher_id IS NULL OR d.teacher_id IS NULL OR k.teacher_id=d.teacher_id)
      AND (k.folder_received_on IS NULL OR d.folder_received_on IS NULL OR k.folder_received_on=d.folder_received_on)
      AND (k.quran_juz_received_on IS NULL OR d.quran_juz_received_on IS NULL OR k.quran_juz_received_on=d.quran_juz_received_on)
      AND (k.group_id IS NULL OR d.group_id IS NULL OR k.group_id=d.group_id)
    RETURNING d.*
)
UPDATE course_enrollments k SET
    level=COALESCE(NULLIF(k.level, ''), d.level),
    practical=COALESCE(k.practical, d.practical),
    theory=COALESCE(k.theory, d.theory),
    notes=COALESCE(NULLIF(k.notes, ''), d.notes),
    grade_decisions=COALESCE(NULLIF(k.grade_decisions, '[]'), d.grade_decisions),
    teacher_id=COALESCE(k.teacher_id, d.teacher_id),
    folder_received_on=COALESCE(k.folder_received_on, d.folder_received_on),
    quran_juz_received_on=COALESCE(k.quran_juz_received_on, d.quran_juz_received_on),
    group_id=COALESCE(k.group_id, d.group_id),
    handbook_received=k.handbook_received OR d.handbook_received
FROM compatible d WHERE k.student_id=$1::text::uuid AND k.course_id=d.course_id
