# Points

Open **Points** as staff on desktop and a 320px phone in English and Arabic. Verify all three tabs open saved records. Use Load more to show older records without removing the current rows. Open **Add pages** with the plus icon and search a synthetic student by name. Use Up and Down and then Enter or Tab to choose a result. Verify the group teacher appears automatically and can be overridden. Start with page 5. Click outside the fields and verify the draft is still there. Enter or Tab should fill and select 5 in the end field. Replace it with 6, advance to the date and then Save, and verify the saved inclusive range and instructor. Repeat with سورة الكهف and verify pages 293–304. Use Back and reload to check that the newly saved records are visible. Verify no horizontal overflow.

Check that the saved page list shows `5 → 6`, with single pages and gaps kept separate. Check adjacent records with a different student, date or teacher and confirm each appears on its own row.

Open an old Points link with `course=none`. Verify the header selects the first open course even if a closed course is listed first. Switch courses and check the records, pagination, tab changes, and reload. Choose All points to include uncredited records. With every course closed, verify the general list still opens. On Add pages, confirm Course credit defaults to the selected course for an eligible student and can be changed.

Use **Manual points** to record positive whole points with a reason. Simulate a lost response and retry with the same request ID. Open **سبر أوقاف** and save a record with a blank optional mark. Choose Course credit for an active enrollment in an open course. Verify the credit survives an exact retry and that the enrollment ID cannot refer to a different student. Check that a student account cannot open the staff routes and that the ordinary notebook still loads after these writes. `e2e/points.spec.ts` drives the synthetic browser paths.

Trigger the same validation warning twice in quick succession, then an uncertain save, successful retry, and list load error. Verify duplicate messages coalesce, at most three toasts are visible, and the list retry still works. Verify Settings shows the connection warning in a toast above mobile navigation.

Open **Settings → Courses** as an administrator. Verify the existing course detail links and course switcher still work. Points, Attendance, Settings, and course sections use the shared line style, including the active underline and 44px targets. The student portal retains its attendance navigation.
