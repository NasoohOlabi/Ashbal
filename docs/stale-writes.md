# Rejecting stale edits

The database decides whether an edit still applies inside its write transaction. Changing a device clock cannot make an older attendance, grade or profile edit win. Keep client timestamps and operation IDs intact on retry because they are part of existing receipt fingerprints.

## Attendance and corrections

Send the observed effective mark ID as `expectedEventId` to `/api/attendance/sync`. Use null for an unmarked date and `expectedRevision: "unknown"` if the device has no baseline. A different saved value at a different revision causes a conflict, including when a client supplies `editTime`. The client keeps the rejected edit and its successors for review. A retry of a stored event is checked against its original identity first.

A correction names its original event. Older untimed raw appends retain explicit append semantics. A timestamped raw attendance append may introduce a mark but cannot replace an existing session history. Use sync for replacements. Projection still follows database sequence. Desktop check-ins retain their separate session date, clock sanity and undo checks.

## Grades and profiles

Under a row lock, compare each changed field with its original and desired values. A divergent edit returns the current values for review. Independent fields can merge. A saved operation's receipt wins over any later field change on exact retry. After review, submitting a fresh change uses the current values and a fresh ID.

## Direct administration

The administrator notebook returns a string `revision` on saved courses and enrollments. The administrator board includes it on students. Treat this value as opaque. An existing row without a recorded transaction starts at zero. Browser edits pass the observed value in `X-Edit-Base`. MCP calls can supply `edit.base`. Bulk assignments supply comma-separated revisions in the same order as the IDs. Assignments and material receipts return the saved revision. If another edit is waiting on the same screen, it can use that acknowledgement while the readback is still in flight. The server compares all revisions in a repeatable-read transaction. A mismatch or concurrent update returns HTTP 409. Refresh before editing again.

Creating a record, a provisional enrollment and older callers may have no revision. Without a base, direct writes retain their endpoint-specific checks and can apply in commit order. The server validates the original edit ID and time format without using client time as priority. Migration 045 retains explicit timestamp checks for legacy SQL writers. Server writes record a transaction revision even if the previous clock was ahead. QR-only updates preserve the student revision.

The database suites exercise both delivery orders, a fast clock, a stale administrative base and receipt replay. The synthetic browser suite exercises pending edits and recovery. Local tests do not establish live provider behavior.
