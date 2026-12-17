<img src="public/apple-touch-icon-180x180.png" alt="Al-Bouti Mosque calligraphy" width="72" align="right">

# Ashbal

**Al-Bouti Mosque Youth Course · دورة الناشئة في جامع البوطي**

Ashbal is a nonprofit project that helps course staff take attendance, keep tagged notes, and follow up with students. The public site introduces the course. The private notebook works on phones and desktops in English and right-to-left Arabic, and students can check their own attendance.

[Visit the course site](https://youth.masjid-albouti.net/) · [Open the notebook](https://youth.masjid-albouti.net/?page=app) · [Open Telegram](https://t.me/alboutibot)

## Why Rust

Keeping recurring server costs as low as possible is a requirement for a nonprofit project. The backend needs to keep real-time connections open during class, refresh authorized views when records change, and handle bursts of Telegram activity. We considered a Next.js backend. We chose Rust to keep CPU and memory use low for those long-running workloads and give the project room to grow on a small hosting budget.

The Rust web service on Railway serves the built React and TypeScript app, the HTTP API, Socket.IO, and OAuth-protected MCP on one origin. A separate Rust worker handles Telegram updates, so the bot can run and restart independently of the website. PostgreSQL stores the shared course records and also supplies the notifications that drive live updates. [Runtime map](docs/rust-architecture-audit.md) · [Early local Rust and Bun comparison](docs/rust-backend-pilot.md#early-local-container-comparison)

## How the notebook works

- **Live updates send a signal.** When a write commits, PostgreSQL notifies the web service. Socket.IO broadcasts a short change signal. Student records travel through each client's authorized API view. The browser combines bursts of signals and checks for missed changes when it reconnects. [Sync design](docs/sync-design.md)
- **Attendance works through a dropped connection.** Once staff have opened the notebook online and prepared the device, the browser saves attendance and tagged notes to IndexedDB and syncs them on reconnect. Stable operation IDs make retries safe, and **My changes** shows pending edits and conflicts that need review. [Install and use offline](docs/pwa.md)
- **Corrections preserve the record.** Attendance and notes are stored as append-only events. An authorized correction appends a reversal that points to the original event. PostgreSQL assigns the sequence the notebook uses to reconstruct the effective record. [Event and sync architecture](docs/architecture.md)
- **Access follows the role.** Administrators manage the register, courses, and grades. Teachers work with their assigned students. Students see only their own attendance, and the server checks access on each protected request. [Roles and invitations](docs/roles.md)

## Batch operations with MCP

Administrators use MCP to make bulk changes and get quick feedback from the same client. For example, an administrator can find course attendees who still need printed QR cards, export those cards as one PDF, then flag the batch after printing and see how many records changed. Tool access follows the account role and granted OAuth scopes. [MCP setup and tools](docs/mcp.md)

## From class to follow-up

- **Attendance and QR stations.** Staff check Present, record exceptions as Excused from a student profile, add notes or review station scans. Unchecked enrolled students count as absent on recorded course dates. [QR attendance](docs/qr-attendance.md)
- **Follow-up and reporting.** The dashboard surfaces absences across the last six recorded sessions. Course tools keep enrollment, attendance, and practical and theory grades together for review and Excel export. [Courses and reports](docs/courses.md)
- **Telegram.** Students can check their attendance in chat, and authorized staff can record marks and look up course information. [Telegram guide](docs/telegram.md)

The [Masjid Attendance desktop app](docs/attendance-app-oauth.md) can also use an Ashbal account to request access to courses and receive change notifications.

## Run it locally

Start Docker Desktop, then run this in PowerShell with Bun 1.4.5 and Node.js 24 available.

```powershell
.\scripts\start-dev.ps1
```

Open [the local Ashbal site](http://127.0.0.1:5173). Compose starts Vite with hot reload, the Rust server, and a separate PostgreSQL database. The script migrates that database and creates a local administrator. Its sign-in credentials are in `.local/ashbal-dev-admin.json`.

Restart the web container after Rust changes. Stop the stack when finished to keep the local database and build caches between sessions.

```powershell
docker compose --env-file .local/ashbal-dev.env restart web
docker compose --env-file .local/ashbal-dev.env down
```

Run `bun run verify` for repository checks and `bun run verify:ui` for synthetic browser coverage. [Contributing](CONTRIBUTING.md) · [Browser verification](.agents/skills/verify-halaqa/SKILL.md) · [Local performance benchmark](scripts/performance/README.md)

**v0.1.0 in development.** Verified changes deploy from `main` to Railway. [Releases](docs/releases.md) · [Security](SECURITY.md)
