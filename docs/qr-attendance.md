# QR attendance

Administrators open **Settings → Manage QR Codes** to download one PDF containing all selected cards. For this export, active students have at least one current **Present** day in a course, including legacy Early and Late marks that count as Present. The all-courses option counts each student once. Choose **Students in a course**, select the course, and leave **Course students** on **Active students** to use that course’s attendance. **All enrolled students** uses current enrollments. The group option uses the current roster group. All exports require an enabled roster record.

The default fits 18 white Economy cards (60 × 40 mm) on one A4 sheet. Sizes include Wallet (85.6 × 53.98 mm), Metric business card (85 × 55 mm), US business card (3.5 × 2 in), Compact (76 × 48 mm), and Large (100 × 65 mm). Choose white, black and white, a preset color, or a custom background. The QR square is up to half the card width and up to 80% of its height. It stays black on white with four clear modules on each edge. [ISO ID card standard](https://www.iso.org/standard/70483.html), [metric print dimensions](https://www.instantprint.co.uk/printspiration/Print-Design-Tips/business-card-guide), [US print dimensions](https://www.moo.com/ca/business-cards/standard-size), [QR code margin](https://www.qrcode.com/en/howto/code.html/index.html)

Choose A4, A3, or Letter for laid-out sheets. Cards share a cut edge when bleed is off. **Show cut marks and lines** draws guides between neighboring cards and marks the matching cuts on the sheet perimeter. **Print shop options** lets you add 2, 3, or 4 mm of bleed on each side, which extends the background past each finished edge. Choose **One card per page** when the print shop wants to arrange the cards itself. Ask the shop what bleed, marks, and file color profile it needs. The app produces an RGB PDF. Ask for a single proof on matte cardstock at actual size (100%), then scan its QR before printing the full run. [Adobe print production](https://helpx.adobe.com/illustrator/desktop/save-and-export/export-files-to-different-formats/pdf-marks-bleeds-and-color-output-options.html), [actual size printing](https://helpx.adobe.com/sg/acrobat/desktop/print-documents/set-up-and-print-pdfs/page-size.html)

To display an individual card, open the student's profile and select the QR icon. When students share a first and last name in the roster, their cards show the recorded father's name, with the roster's birth-year fallback. Reprinting or reopening a card uses the same code.

In **Attendance**, select an open course and the session date, then select the **QR** sub-tab. The course and date share a toolbar with the camera controls. Handheld scanning starts with the rear camera by default. Flipping or stopping the camera keeps the attendance session open. Use the power icon to end it. Attendance totals are available on the **Course summary** sub-tab. A successful scan marks an unmarked student Present. It preserves existing Present, Absent and Excused marks. Eligibility and automatic enrollment follow the usual course rules.

For self-checkout, use today's Damascus session date and choose **Set up self-checkout**. Open `/attendance-station` on the same origin in a signed-out browser profile. Enter the setup code and start the camera. Students show their card and wait for the confirmation. Mounted results omit student names. Use **End station** in the staff scanner to revoke the station. Access also expires with the originating session or grant, after four hours, or at Damascus midnight, whichever comes first.

On devices and browsers that support web vibration, the handheld scanner and self-checkout station give a short pulse when a scan records a new Present mark. Every scan still shows its result on screen.

## Local development

Use `scripts/start-dev.ps1` to start the local Compose stack. Open `http://127.0.0.1:5173/?page=app` with the local administrator described by the script, then create a synthetic course and student or use the sample roster already seeded for QR testing. Use an incognito window for the mounted route at `http://127.0.0.1:5173/attendance-station`. Camera access is available to the browser on loopback. A separate phone requires a reachable HTTPS origin.

## Storage and rollout

Apply migrations 033 and 034 before exposing QR routes. A code is issued on the student's first export. Codes and rotation retry fields are private student columns. Attendance remains in the existing ledger. The station credentials are scoped to one course and date and stored as hashes. The camera decoder processes images on the device.

Selective backup format 18 includes issued QR codes and rotation fields. Retain private full database archives and end restored stations before serving traffic. An existing imported-roster group and course conflict blocked a selective restore rehearsal with all migrations enabled. Resolve and verify that recovery path before production rollout.
