# QR attendance

Administrators open **Settings → Manage QR Codes** to export cards for all active students or for a specific course or roster group. Course exports use active enrollments. The default Economy layout fits 18 cards (60 × 40 mm) on one A4 sheet with cut marks and an unprinted background. Wallet (85.6 × 54 mm), Compact (76 × 48 mm), and Large (100 × 65 mm) are also available. Choose A4, Letter, or one exact-size card per page. Print at actual size (100%) and cut along the marks. To display an individual card, open the student's profile and select the QR icon. Reprinting or reopening a card uses the same code.

In **Attendance**, select an open course and the session date, then select the **QR** sub-tab. Choose Rear or Front before or during handheld scanning. A filled button with a checkmark shows the selected camera. Changing cameras keeps the current attendance session open. A successful scan marks an unmarked student Present. It preserves existing Present, Absent and Excused marks. Eligibility and automatic enrollment follow the usual course rules.

For self-checkout, use today's Damascus session date and choose **Set up self-checkout**. Open `/attendance-station` on the same origin in a signed-out browser profile. Enter the setup code and start the camera. Students show their card and wait for the confirmation. Mounted results omit student names. Use **End station** in the staff scanner to revoke the station. Access also expires with the originating session or grant, after four hours, or at Damascus midnight, whichever comes first.

## Local development

Use `scripts/start-dev.ps1` to start the local Compose stack. Open `http://127.0.0.1:5173/?page=app` with the local administrator described by the script, then create a synthetic course and student or use the sample roster already seeded for QR testing. Use an incognito window for the mounted route at `http://127.0.0.1:5173/attendance-station`. Camera access is available to the browser on loopback. A separate phone requires a reachable HTTPS origin.

## Storage and rollout

Apply migrations 033 and 034 before exposing QR routes. A code is issued on the student's first export. Codes and rotation retry fields are private student columns. Attendance remains in the existing ledger. The station credentials are scoped to one course and date and stored as hashes. The camera decoder processes images on the device.

Selective backup format 18 includes issued QR codes and rotation fields. Retain private full database archives and end restored stations before serving traffic. An existing imported-roster group and course conflict blocked a selective restore rehearsal with all migrations enabled. Resolve and verify that recovery path before production rollout.
