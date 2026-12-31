# Student Profile course navigation

Sign in as a synthetic student enrolled in a default course with points enabled and another course with points disabled. Select the disabled course in My attendance. Open Profile settings from the navigation, return to My attendance, open Messages, then open Profile settings from the account menu. My homework and My points stay hidden and the three destinations keep their positions on the phone. Browser Back and Forward restore the active destination. Reload Profile and return to My attendance. The disabled course stays selected even though the Messages URL carries no course.

Switch to the enabled course, open Messages and Profile settings, open My homework, then return through Messages to My points. All five tabs retain their positions. The active course's breakdown opens. Switch back to the disabled course and check that both optional tabs disappear again. With no scoped attendance replica, Profile hides both tabs until an eligible course resolves. A remembered enrolled course can supply the selection for a direct, course-free Profile link. An explicit missing or unenrolled course cannot enable the tab. Cached access uses the current account's saved courses.

Run `bun run verify:offline e2e/role-replica.spec.ts -g "warm attendance"` to check both tabs after an offline restart on Attendance, Messages and Profile. Confirm neither tab appears while a different student's enrollment is pending or after their disabled course loads.

Run the English and Arabic journey on desktop, phone portrait, and Android landscape, with full-viewport captures from each:

```powershell
./.agents/skills/verify-halaqa/drive.ps1 -Label student-profile-course-navigation -Spec e2e/course-points-visibility.spec.ts,e2e/mobile-landscape.spec.ts,e2e/role-replica.spec.ts -Grep 'student Points navigation|course Points visibility|warm attendance is scoped'
```
