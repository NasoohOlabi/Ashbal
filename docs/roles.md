# Application roles

Open your invitation link to sign in on this browser. Once you create a password in Profile settings, you can also sign in with your verified phone number and password. Syrian mobile numbers can start with `09` or `+9639`. Better Auth establishes identity, and `app_accounts` grants a server-owned role. Each request checks the account's active state and expiry.

### Switch between signed-in accounts

Open **Profile → Switch → Sign in to another account** and enter that account's phone number and password. Cancel returns to the current workspace. Opening a new invitation in the same browser also adds that account and opens its workspace.

Open **Profile → Switch** again and select a saved name to switch back. Each name includes the sign-in phone number. A checkmark indicates the current account. This browser can keep up to five signed-in accounts. Switching opens the selected account's default workspace and updates other open app tabs. **Sign out** removes the current account. Other valid accounts remain available on the sign-in screen.

### Guardian access for siblings

When two or more active students share a primary number, an administrator can open **Settings → Students → Edit → Account access → Guardian access → Review students**. Save any phone edits first. The list uses each student's primary number and normalizes local and international formats. Other family contact fields do not count. A number already used for sign-in on another account is unavailable.

Confirm the number directly with the guardian and verify their relationship to each child. Select at least two eligible students, check the confirmation and choose **Create guardian invitation**. Deliver the one-time link privately. The guardian can set a password in Profile settings to sign in again using that number. Keep student invitations separate.

**My children** shows each linked child's assigned group and today's recorded attendance by course. Open a card for history and use the name selector to switch children. With one visible child, history opens directly. A guardian needs a connection. **Contact admin** opens a private conversation for that child only. A replacement invitation starts fresh conversations. Guardian access excludes staff tools, the messaging directory, homework, points and student record changes. Single-student logins can open **Messages → Contact admin**.

A new matching student needs explicit approval. Review the list again and create a replacement invitation for the complete selection. This signs the guardian out and resets their password. **Revoke guardian access** ends access for the entire family. Suspended or expired student accounts disappear from the view. Changing a student's normalized number, removing them from the active roster or deleting them removes the approval and closes family access if fewer than two approved links remain.

### Manage roster accounts

Each student and teacher has an account. New profiles start with their corresponding Student or Teacher role. Creating the profile creates the account even with no phone or password. Existing profiles keep their identities. Open a person in **Settings → Students** or **Settings → Teachers** to manage **Account access**. Choose any role and select **Save role**. A role change keeps the same sign-in identity and profile history. If the role needs a profile the person doesn't have, Ashbal creates one. Access expiry and account suspension can be set independently of the role.

Choose **Create a new invitation link** from **Account access** and copy the message for private delivery. A new link invalidates earlier links, clears the account's password and signs out its existing sessions. The recipient can open the link once within seven days. The account can receive an invitation without a phone number. For students, select the primary number on the student record. For teachers, use **Phone**. Saving a different primary number changes sign-in on the same account. Removing the primary selects a remaining number. Removing all numbers clears phone sign-in. A shared or invalid number cannot be assigned automatically. Secondary numbers do not enable sign-in. Administrators keep their separately confirmed number.

For a new or reissued teacher invitation, choose an open course under **Default course** before copying the message. Opening that link signs the teacher in and sets the course as their personal default in that browser. They can change it from the course menu. Leave the picker unchanged to keep their usual default. If the course has closed or is unavailable when they sign in, their usual default still applies. This choice leaves access, enrollment and the global default unchanged.

For someone who has no roster record yet, open **Settings → Teachers → Create accounts**. Enter the name and phone number, choose the role, confirm the number directly with the recipient and create the account. A Student invitation here creates a new, unassigned roster profile. If the creation response is lost, **Retry safely** uses the same request. Opening the link signs the recipient into their workspace. In **Profile settings**, they can create a password and edit their personal contact number.

| Role          | Access                                                                                                                                                                     |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Administrator | Full notebook; approve, disable and assign roles; manage students and assignments; reset another credential user's password.                                               |
| Teacher       | View all student profiles in the browser. Record attendance, notes, memorization, points and assessments for eligible active students and edit their basic profile fields. |
| Student       | Own effective attendance dates and statuses only; no notes, raw events, peers or staff details.                                                                            |

Teachers start with **My students**. Use **Student scope** to choose **All active students**, or choose **Inactive students** in **Students** for historical profiles. In Students and Attendance, name search also finds students in other groups within the selected course. Telegram and external authorizations retain their own scopes.

Settings is an explicit destination. The Administrator starts on the notebook dashboard. Choosing Teacher grants the role's standard access, including for accounts with a legacy access mode. A Student account links to one roster student. The server denies administrative endpoints to Teachers and Students and notebook/event endpoints to Students. The acting Administrator cannot change, disable, reset or delete their own account through the browser. Use the private CLI for bootstrap and recovery.

Use **Disable access** to suspend an account and **Enable access** to restore it. Student access also depends on the roster profile being active. Archived teachers and deleted student profiles keep their history. Recover a deleted student through **Settings → Students → Deleted students**.

To reset another account's password, verify its sign-in phone and select **Reset password** under **Manage**. The server generates a replacement and signs the recipient out of existing sessions. **Copy message** includes the sign-in link, verified phone number and replacement password. Send the message privately. Closing the box clears the displayed password. The password works until it is changed or reset again. Recipients with a pending temporary-password invitation from an earlier release can still finish its setup.

Access changes trigger revalidation on connected clients. Disconnected devices enforce the last known expiry and reconcile access when they reconnect. See [Railway setup](railway-setup.md) for provisioning and [architecture](architecture.md) for event semantics.

Open **Settings** from the main navigation to search the administration directory, use creation shortcuts or manage the selected course. Choose **Manage groups** to open that course’s groups directly. Changing the course here does not change the saved default. The directory uses `view=settings&settingsSection=hub`. Bookmarks with just `view=settings`, older `view=administration` links and `settingsSection=accounts` still open **Students**.

Administrators open **History & corrections** from **Settings**. The course picker includes closed courses and **Previous / no course** for unscoped records. Search can find inactive students' historical records. Opening a course name and choosing **History** opens the same screen scoped to that course. Saved `tab=history` URLs open the new screen for Administrators. Teachers keep the attendance history on student profiles, and Students keep their own attendance portal.

Decision-author links open Settings with the selected `account` query value. They open the account's management controls or a read-only view for the acting administrator. Direct reload retains the selected destination, and an unknown account shows an unavailable message.

Dashboard **Add student** opens a separate student destination that never renders account management, including after saving or canceling. Entry and reload without an explicit Settings link open the notebook dashboard.

On **Home**, teachers can search the current student list or tap a name under **Students to follow up**. Choose **Add note**, **Award points** or **Record memorization** to save for the selected date without leaving Home. Notes belong to the student. Points and pages use the signed-in teacher and the selected open course, or no course credit when no course is selected. Points and pages require a connection. **View full profile** opens the existing student page. Back returns to the same search and course. Administrators still open the profile directly.

The Administrator student table is hidden while the new-student form is open. Saving or canceling a standalone registration shows the table again. The table has separate **First name**, **Last name**, **Level**, **Active** and **Actions** columns. First and last names are saved independently; a last name may be blank. The combined name remains available to the notebook and existing history through the same student ID. Legacy full names are shown intact in First name with Last name blank until explicitly edited; no automatic name splitting occurs. Level displays the existing roster group value. On phones and compact screens, each record uses separate labelled fields in a vertical layout with Edit directly available and no horizontal scrolling.

My attendance opens with the latest recorded dates first. When today has no mark, the portal says so. The student portal keeps the student's name and explicitly labelled roster level in separate fields. That roster level does not describe every course. Account-link selectors contain names only. Student snapshot history likewise separates name, level and active state while preserving the underlying event and its raw record details.
