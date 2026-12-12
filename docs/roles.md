# Application roles

Open your invitation link to sign in on this browser. Once you create a password in Profile settings, you can also sign in with your verified phone number and password. Syrian mobile numbers can start with `09` or `+9639`. Better Auth establishes identity, and `app_accounts` grants a server-owned role. Each request checks the account's active state and expiry.

### Switch between signed-in accounts

Open **Profile → Sign in to another account** and enter that account's phone number and password. Cancel returns to the current workspace. Opening a new invitation in the same browser also adds that account and opens its workspace.

Open **Profile** again and select a saved name to switch back. Each name includes the sign-in phone number. **Current account** marks the identity in use. This browser can keep up to five signed-in accounts. Switching opens the selected account's default workspace and updates other open app tabs. **Sign out** removes the current account. Other valid accounts remain available on the sign-in screen.

### Invite a user

Open **Settings → Accounts → Create accounts**. Enter the recipient's name and phone number and choose their role. Teacher is preselected. Ask the recipient directly whether the number is theirs, then select **Confirm phone number after asking directly** and **Create account**. Each invitation uses one verified sign-in number. The form accepts Syrian mobile numbers beginning with `09` and international numbers with `+` or `00`.

For a new or reissued teacher invitation, choose an open course under **Default course** before copying the message. Opening that link signs the teacher in and sets the course as their personal default in that browser. They can change it from the course menu. Leave the picker unchanged to keep their usual default. If the course has closed or is unavailable when they sign in, their usual default still applies. This choice leaves access, enrollment and the global default unchanged.

Use **Copy message** and send it privately to the recipient. The message contains an invitation and a one-time sign-in link. If the browser blocks clipboard access, copy the selected message manually. Leaving the screen clears the message. If the creation response is lost, **Retry safely** uses the same request. If the account was already created, find it under Accounts and choose **Create a new invitation link** under **Manage**. This invalidates earlier links, clears the account's password and signs out its existing sessions.

Opening the link signs the recipient directly into their workspace. The link expires after that sign-in or after seven days unused. To sign in on another device or return after signing out, open **Profile settings** in the signed-in browser and create a password. Profile settings also lets recipients edit their personal phone number. A student invitation creates a fresh, unassigned roster record. To link the account to an existing student, select the correct roster record under **Accounts → Manage**.

| Role          | Access                                                                                                                                                                     |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Administrator | Full notebook; approve, disable and assign roles; manage students and assignments; reset another credential user's password.                                               |
| Teacher       | View all student profiles in the browser. Record attendance, notes, memorization, points and assessments for eligible active students and edit their basic profile fields. |
| Student       | Own effective attendance dates and statuses only; no notes, raw events, peers or staff details.                                                                            |

Teachers start with **My students**. Use **Student scope** to choose **All active students**, or choose **Inactive students** in **Students** for historical profiles. In Students and Attendance, name search also finds students in other groups within the selected course. Telegram and external authorizations retain their own scopes.

Settings is an explicit destination. The Administrator starts on the notebook dashboard. Choosing Teacher grants the role's standard access, including for accounts with a legacy access mode. A Student account links to one roster student. The server denies administrative endpoints to Teachers and Students and notebook/event endpoints to Students. The acting Administrator cannot change, disable, reset or delete their own account through the browser. Use the private CLI for bootstrap and recovery.

Open **Settings → Accounts → Manage** to update an account. The save icon saves the account's role, name or linked student, and optional access expiry. The sign-in phone is read-only here. Use the private CLI to verify or change a sign-in phone.

Use **Disable access** to suspend access while keeping the account available for later approval. Use the **Delete account** trash icon and confirm to remove the sign-in identity and revoke its sessions and connected access. Roster profiles, attendance and notes are retained. A deleted Student account loses roster-phone sign-in as well. An administrator can explicitly link a new account to that student later.

To reset another account's password, verify its sign-in phone and select **Reset password** under **Manage**. The server generates a replacement and signs the recipient out of existing sessions. **Copy message** includes the sign-in link, verified phone number and replacement password. Send the message privately. Closing the box clears the displayed password. The password works until it is changed or reset again. Recipients with a pending temporary-password invitation from an earlier release can still finish its setup.

Access changes trigger revalidation on connected clients. Disconnected devices enforce the last known expiry and reconcile access when they reconnect. The administrator directory is limited to 1,000 accounts. See [Railway setup](railway-setup.md) for provisioning and [architecture](architecture.md) for event semantics.

The Settings action opens account roles and roster management at `view=settings`. Older `view=administration` links remain compatible. Its text label appears on desktop, with the accessible gear retained on phones. Settings and Add student retain the notebook navigation, so Dashboard, Attendance and Courses remain directly reachable. One Settings navigation row links **Accounts**, **Students** and **History & corrections** and underlines the current section. Each destination supports browser Back and reload. Accounts lists other identities as compact rows. Open **Manage** to edit a role, access or password. The directory omits the acting Administrator and shows **No other accounts.** when there are no other identities. Server-side self-protection still applies.

Administrators open **History & corrections** from **Profile → Settings**. The course picker includes closed courses and **Previous / no course** for unscoped records. Search can find inactive students' historical records. Opening a course name and choosing **History** opens the same screen scoped to that course. Saved `tab=history` URLs open the new screen for Administrators. Teachers keep the attendance history on student profiles, and Students keep their own attendance portal.

Decision-author links open Settings with the selected `account` query value. Other accounts open their existing management controls. The acting administrator's own account shows their current profile name and email in a read-only view. Direct reload retains the selected destination, and an unknown account shows an unavailable message. The ordinary Accounts directory continues to omit the acting administrator.

Dashboard **Add student** opens a separate student destination that never renders account management, including after saving or canceling. Entry and reload without an explicit Settings link open the notebook dashboard.

The Administrator student table is hidden while the new-student form is open. Saving or canceling a standalone registration shows the table again. The table has separate **First name**, **Last name**, **Level**, **Active** and **Actions** columns. First and last names are saved independently; a last name may be blank. The combined name remains available to the notebook and existing history through the same student ID. Legacy full names are shown intact in First name with Last name blank until explicitly edited; no automatic name splitting occurs. Level displays the existing roster group value. On phones and compact screens, each record uses separate labelled fields in a vertical layout with Edit directly available and no horizontal scrolling.

My attendance opens with the latest recorded dates first. When today has no mark, the portal says so. The student portal keeps the student's name and explicitly labelled roster level in separate fields. That roster level does not describe every course. Account-link selectors contain names only. Student snapshot history likewise separates name, level and active state while preserving the underlying event and its raw record details.
