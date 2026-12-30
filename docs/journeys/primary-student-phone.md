# Primary student phone

Administrators and teachers can edit phone numbers from the student profile. Enter the first number, add a second, switch the primary and reopen the editor. Verify that only the primary is selected. On a compact profile, the number, location and birth year stay together when the contact has no label. Check both languages in [the editor journey](../../e2e/studentContactJourney.ts) and [the compact roster](../../e2e/table-pages.spec.ts).

In Messages → WhatsApp, open an absence follow-up with an unapproved primary and a permitted secondary. The primary should remain selected and sending should be unavailable. Select the permitted number, then disconnect. [The permission test](../../e2e/whatsapp.spec.ts) checks that the online controls disappear.

[The server comparison](../../tests/rust-backend-parity.test.ts) checks that an authenticated student cannot edit the profile. A teacher saving the first phone replaces the previous login identity and revokes its session. A valid replacement number can sign in to the same student account.
