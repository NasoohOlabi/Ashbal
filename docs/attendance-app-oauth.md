# Sign in with Ashbal from Masjid Attendance

The Masjid Attendance desktop app can identify an approved Ashbal account through OAuth 2.0 Authorization Code with S256 PKCE. Ashbal opens in the system browser and asks the user to approve sharing their account ID and display name. The client fetches those two fields from the identity endpoint after exchanging the code. [Masjid Attendance repository](https://github.com/NasoohOlabi/attendance-app)

| Setting                       | Value                                                      |
| ----------------------------- | ---------------------------------------------------------- |
| Production origin             | `https://youth.masjid-albouti.net`                         |
| Issuer (`iss`)                | `<origin>/api/auth`                                        |
| Client ID                     | `ashbal-attendance-app`                                    |
| Client authentication         | `none` (public native client)                              |
| Redirect URI                  | `http://127.0.0.1:<port>/oauth/ashbal/callback`            |
| Scope                         | `identity`                                                 |
| Resource                      | `<origin>/api/auth/oauth2/userinfo`                        |
| Authorization endpoint        | `<origin>/api/auth/oauth2/authorize`                       |
| Token endpoint                | `<origin>/api/auth/oauth2/token`                           |
| Authorization server metadata | `<origin>/.well-known/oauth-authorization-server/api/auth` |

Ashbal provisions the registered client using its existing OAuth tables. Use this ID directly. For local integration, replace the production origin with the origin configured for the Rust server via `BETTER_AUTH_URL`.

## Start the browser flow

1. In the Electron main process, start a temporary HTTP listener bound to `127.0.0.1` on port `0`. Read the assigned port and use it to build the redirect URI above. Accept callbacks only on the registered path. Keep the listener and transaction state alive until completion or timeout.
2. Generate a fresh cryptographically random `state` and PKCE verifier for this attempt. For example, use `randomBytes(32).toString('base64url')` separately for each. Calculate `code_challenge` with `createHash('sha256').update(verifier).digest('base64url')`. Keep `state`, verifier and redirect URI in the main process.
3. Open the authorization URL with Electron's `shell.openExternal`. Construct the query with `URLSearchParams` and the following fields.

```text
response_type=code
client_id=ashbal-attendance-app
redirect_uri=http://127.0.0.1:<port>/oauth/ashbal/callback
scope=identity
resource=https://youth.masjid-albouti.net/api/auth/oauth2/userinfo
state=<state>
code_challenge=<code_challenge>
code_challenge_method=S256
```

Ashbal uses the existing browser session or prompts for Ashbal phone and password. The user can choose another account in the browser. A one-time invitation link signs the user into the browser directly. Legacy invitations that use a temporary password still require account setup before approving sign-in. The app never handles the user's Ashbal password.

## Handle the callback and get the identity

1. On the loopback callback, require exactly one `state` matching the pending attempt and exactly one `iss` matching the configured issuer. Verify these before handling either `code` or `error`. Accept only one terminal callback. `error=access_denied` means the user declined or the Ashbal account cannot authorize. Show a completion message in the browser and close the listener when the attempt ends. Also close it on cancellation or timeout.
2. From the Electron main process, send a `POST` to the token endpoint with `Content-Type: application/x-www-form-urlencoded`. Use the exact redirect URI from the original request, including its port. `code` and `code_verifier` come from the callback and the pending attempt, respectively.

```text
grant_type=authorization_code
client_id=ashbal-attendance-app
code=<code>
redirect_uri=http://127.0.0.1:<port>/oauth/ashbal/callback
code_verifier=<verifier>
resource=https://youth.masjid-albouti.net/api/auth/oauth2/userinfo
```

3. Read `access_token` from the JSON response and send `GET` to the resource URL with `Authorization: Bearer <access_token>`. The code is single-use. If the exchange response is lost, start a fresh browser flow. A successful identity response contains these fields.

```json
{
  "sub": "3d86fce9-bd91-45ea-accc-50b21f178be0",
  "name": "Example account"
}
```

Use `(issuer, sub)` as the local account key and `name` for display. Confirm the identity response before establishing the local session. Keep the code, verifier and token out of logs and renderer storage. The token is valid for five minutes at the identity endpoint. Discard it after fetching the identity and start a new browser flow when the app needs a fresh sign-in. The identity endpoint checks the current Ashbal session and account access, so an expired token, sign-out or withdrawn account access can invalidate the lookup. Configure any local attendance-app permissions separately.

The native browser and loopback flow follows [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252.html).

## Open course synchronization

To synchronize courses and read aggregate attendance, request `identity attendance:courses` with the same resource and PKCE flow. This scope is available to approved staff with read access. Consent also covers retaining access while the browser session is active. Identity-only clients retain the original response and do not receive a refresh token.

The token response includes `expires_in` and a rotating `refresh_token`. Keep the refresh token encrypted in the main process. POST `grant_type=refresh_token`, `client_id=ashbal-attendance-app`, the current `refresh_token`, and the same `resource` to the token endpoint. Atomically replace the saved refresh token with the response. A replay revokes the token family; an ambiguous refresh response requires a new browser sign-in. Sign-out, session expiry, account withdrawal, loss of staff read access, or resource revocation prevents further refresh.

For the combined scope, userinfo adds `courses`, an array of `{id, name}` for currently open courses visible in the account's notebook. Fetch `GET /api/auth/oauth2/attendance-courses` with `Authorization: Bearer <access_token>` to refresh the same list. The response is `{ "courses": [...] }`; each request checks the token, session and current staff access. Do not cache the bearer beyond its expiry.

Send `GET /api/auth/oauth2/attendance-dashboard?courseId=<UUID>` with the same bearer for a selected open course's dashboard and reports. The `no-store` response is `{ "days": [{ "date": "2026-03-11", "count": 1 }] }`, with up to 14 recorded Damascus dates through today, oldest first. `count` is the effective Present total among active enrollments and students within the staff scope. Teachers see totals for their assigned students. A day with only Absent or Excused marks has count zero. Clears and reversals are applied before counting. Unknown, closed or inaccessible courses return `404`. Invalid IDs return `400` and missing or expired course grants return `401`.

For change hints, connect to the Socket.IO default namespace at `/socket.io/`, sending the same bearer in the `Authorization` HTTP header and `{ "token": "<access_token>" }` as Socket.IO auth. A rejected or expired token cannot connect. An established connection closes when its token expires. `workspace:changed` contains only an empty payload or the literal `ledger`. Refresh the courses and selected dashboard after a hint, connect, reconnect or window focus. Never put tokens in query parameters.

## Keep a desktop signed in

New approvals for exactly `identity attendance:courses attendance:checkins attendance:profiles` give each installation its own session. The session and rotating refresh grant have no idle or calendar expiry. The browser can sign out independently. The access token still expires after five minutes. Password resets, account-wide session removal, loss of required permissions and explicit revocation still prevent access. Older approvals and narrower scopes keep their original browser lifetime.

With each refresh token, generate and encrypt a new 32-byte random key encoded as unpadded base64url. Include it as `desktop_retry` in the refresh POST. If interrupted, repeat the same request with the saved pair. Ashbal returns the same still-current successor with a fresh access token after checking permissions again. A different key or reuse after further rotation revokes that installation. Replace both values atomically. Never log the pair.

On desktop sign-out, clear local credentials even if offline. When online, POST the client ID, `token_type_hint=refresh_token` and the refresh token as `token` to `/api/auth/oauth2/revoke`. This disconnects only that installation. A resource 401 can trigger one bearer renewal. Only a token response with `invalid_grant` calls for reconnecting.

## Save new desktop check-ins

Request `identity attendance:courses attendance:checkins` to enable attendance sync. The browser asks for consent to save new check-ins and undo desktop marks. Use the same userinfo resource and rotating refresh grant as course sync. Administrators with write access can record eligible students across the roster. Writable teachers can record eligible students assigned to them.

For a legacy desktop student without an Ashbal ID, send `POST /api/auth/oauth2/attendance-resolve` with a JSON body containing `courseId` and `name`. Use the combined identity, courses, check-ins and profiles grant. The full name must have at least two parts and at most 256 characters. The 2 KiB request limit applies. Keep names out of URLs and logs.

The no-store response contains `studentId` with a UUID only when the name matches exactly one student in the entire register after folding whitespace and that student is eligible for the course and caller. A null result requires a confirmed link. This lookup never adds students or changes attendance. Desktop clients should check local ambiguity first, preserve explicit links, and use the original capture time when submitting a recovered check-in.

Send an authenticated JSON `POST` to `/api/auth/oauth2/attendance-checkins` with `id`, `courseId`, `studentId`, `date` and `at`. Use UUIDs, a UTC ISO timestamp and its matching date in `Asia/Damascus`. For undo, add `undoOf` with the original check-in ID and supply a new operation ID. Replay the same payload and ID after an uncertain response. Submit a student's check-in and undo in order.

The course must be open and the student must be active and eligible for attendance. A successful response is `200 { "status": "synced" }` when the ledger changed or `200 { "status": "unchanged" }` when it stayed as it was. Ashbal preserves existing marks and newer corrections. Undo reverses only the current mark from the original desktop check-in saved by the same account. The desktop can recover today's unsent marks for an authorized course. Historical local-only attendance stays off the queue. An expired token returns `401`, insufficient permission returns `403`, a reused ID with different details returns `409` and an ineligible student or course returns `422`.

## Read a matched student's profile

Request `identity attendance:courses attendance:profiles` or `identity attendance:courses attendance:checkins attendance:profiles`. Browser consent names contact and basic profile access. This uses the renewable course grant. A combined grant also authorizes check-ins for writable staff.

Send `GET /api/auth/oauth2/attendance-profile?studentId=<UUID>` with the bearer token. The `no-store` response contains nullable `whatsapp`, `fatherName`, `birthYear`, `group` and `teacherName` values for an active student. `group` and `teacherName` come from the roster assignment. Administrators with read access can read across the active roster. Teachers can read their assigned active students. Both unknown and out-of-scope students return `404`. Invalid IDs return `400`, expired tokens return `401` and missing permissions return `403`.

## Search the course roster offline

With the combined identity, courses, check-ins and profiles grant, request `GET /api/auth/oauth2/attendance-roster?courseId=<UUID>`. The open course must be visible to the current account. The server checks current read and attendance permissions. Administrators receive active students and teachers receive their assigned active students. A read never enrolls a student or changes attendance.

The response contains `courseId` and `students`. Each student has an Ashbal `id`, `name`, optional `firstName`, `lastName` and `nameQualifier`, and an `enrolled` flag for the selected course. Use the same qualified attendance name and separate search sections as the course page. Keep distinct IDs even if the names match. Responses use `Cache-Control: no-store`. The desktop keeps its offline copy encrypted with the account, scoped by environment and course. Sign-out or grant withdrawal clears it.

## Search for or create a student

Authorize with `scope=identity attendance:students` and the same userinfo resource. An administrator with read and write access can use this scope. Fetch userinfo first and verify that `sub` matches the desktop account. The five-minute token has no refresh token. Discard it after the operation and use a new browser flow after a rejection or expiry.

Send `GET /api/auth/oauth2/attendance-students/search?query=<name>` with the bearer token. URL-encode the trimmed query, which must contain 2 to 120 UTF-16 code units. The `no-store` response is `{ "students": [{ "id": "<UUID>", "name": "<name>" }] }` and contains up to 20 ranked matches from the active Ashbal roster. Matches may include a `nameQualifier` to distinguish duplicate names. Show that qualifier in the picker and keep `name` as the roster name. Link the selected UUID in the desktop app. The search leaves student and course enrollment records untouched.

Send the bearer token to `/api/auth/oauth2/attendance-students`. A GET returns `{ "teachers": [{ "id": "<UUID>", "name": "<display name>" }] }` for teachers eligible for assignment.

For POST, send JSON with `studentId`, `firstName`, `lastName`, `fatherName`, `birthYear`, `whatsapp`, `location`, `teacherId` and `active`. First and last name are required and their combined display name is limited to 200 UTF-16 code units. Father’s name, birth year, WhatsApp, location and teacher ID may be null. Duplicate-name validation follows the website rules. The group is empty. Success returns HTTP 200 with `{ "studentId": "<UUID>", "name": "<display name>" }`.

Generate one UUID before submitting and retain it across retries. A replay with the same profile succeeds without changing the existing row. A replay with different details returns HTTP 409. Older clients can send `name` in place of separate names, with optional `fatherName` and `birthYear`. That request creates an active, unassigned student and retains the original name-only retry behavior.
