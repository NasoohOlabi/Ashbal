# Installing the course app

Use **Install Al-Bouti Mosque Youth Course / تثبيت دورة الناشئة** at the top of the homepage or notebook. A click calls `navigator.install()` where supported, including Chrome 158 on desktop. Other compatible browsers use their deferred installation prompt when available. The browser asks for your confirmation. If the browser offers neither path, the button shows installation instructions. On iPhone/iPad, open the site in Safari and use **Share → Add to Home Screen**.

The install control is hidden in standalone mode, after an `appinstalled` event, and when the browser confirms that the course app is already installed in the current profile. A link you open in a regular tab stays there. Chrome and Edge support this lookup on desktop from version 140, and Chrome supports it on Android from version 84. Browsers that cannot confirm an existing install fall back to the install control and help. [Browser support and matching rules](https://developer.chrome.com/docs/capabilities/get-installed-related-apps#check-if-your-progressive-web-app-is-already-installed-in-scope)

You can retry a canceled Web Install API request. A deferred prompt event can be used once, and the instructions remain available after dismissal. Feedback and instructions follow the selected language.

## App identity and hosting

The manifest uses **دورة الناشئة في جامع البوطي**, with **دورة الناشئة** as the short name. It includes 192px and 512px calligraphy icons and a separate maskable icon. Regenerate them with `node scripts/render-pwa-icons.mjs` after installing the repository's Playwright Chromium. The manifest's own ID, start URL and scope are relative. The related app entry uses Railway's absolute app ID because desktop Chromium requires it for installed-app lookup. Update the related app ID if the production origin changes. The installed app opens `?page=app`, where the normal account and teacher-approval rules apply.

HTTPS is required outside localhost. The native prompt is not available in every browser; see [MDN's install-prompt guidance](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/How_to/Trigger_install_prompt) and [installability requirements](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable).

## Attendance station setup

Pair the device and choose **Install station / تثبيت المحطة**. Tap the new home-screen icon to open the scanner directly at `/attendance-station`. On iPhone or iPad, open the paired station in Safari and choose **Share → Add to Home Screen**, then turn on **Open as Web App** if shown. iOS and iPadOS 17.2 and later copy the pairing cookie when adding the icon. If pairing is requested, ask an administrator to help reconnect the device. Installation controls are hidden in standalone mode. [WebKit’s cookie behavior](https://webkit.org/blog/14787/webkit-features-in-safari-17-2/)

The station uses its own manifest and app identity. Its start URL contains no pairing credentials. Let any scans waiting on the original device finish sending before switching to the installed app, as a browser can give the installed app separate storage.

## Offline and updates

When a saved account opens the app, the workspace starts restoring records as soon as its JavaScript and styles are ready. If a first download of those files is interrupted, the same address reopens on reconnect or manual retry. This reload is limited to startup before a workspace form can mount. An interrupted records request keeps the workspace mounted.

If the initial document and shared code open but the homepage download stops, **Go to app** opens the notebook directly. A paired attendance station can retry its download before the scanner mounts. A first pairing link has already had its fragment removed. Reopen the original link after reconnecting to finish pairing. The app never writes the setup code back into the address.

On a large notebook, the app saves each opened view while preparing a complete copy in the background. Until preparation finishes, including when Data Saver is enabled, reopen the same course and date, roster, student, summary or history page. The four latest downloads of each kind are available on that device. For a page that has no saved records, the app offers saved sessions and keeps the main navigation available. It checks again automatically when the connection returns. If the device has never verified the account, it must connect before opening private pages.

Points keeps previously opened records, entry choices and course totals available while refreshing. When a connection stalls or drops, a saved entry appears in the pending list for its course and category. You can reopen it after closing the tab. The device needs a connection to deliver entries and refresh a tally.

The notebook keeps the same pages when the connection drops. An **Offline** status shows when Ashbal is using saved records. **Try again** checks the connection immediately. When Ashbal reconnects, it refreshes data in the current page and syncs saved changes. **Profile → My changes** shows unsynced attendance, notes, roster and course edits, memorization, corrections and staff display name changes. It also shows changes that need review. A failed storage write leaves the form open so you can retry.

Production/verification builds generate a versioned `sw.js` from the exact built static assets. Development does not register a worker. It precaches the public HTML shell, compiled code, styles, local fonts, images and manifest. Students can reopen only their own saved attendance. Private records stay separate from the public cache.

On a page without a controlling worker, the app gives the first screen a chance to paint before starting the public download. Attendance and My attendance wait for initial records or recovery. Registration starts after 16 seconds from app startup if the screen stalls or the browser pauses animation frames. A controlled page registers immediately for updates. The first screen can be usable while installation is still in progress. Stay connected until the worker has installed and the records you need have been saved.

Open the notebook and the records you need while online. With a valid grant and the relevant permissions, staff can record attendance, add notes, correct confirmed events, edit assigned student details, record memorization and change their own display name offline. Administrators can also manage [prepared courses](courses.md#working-with-a-prepared-course-offline), including closure, reopening, groups, assignments, membership and material receipts, and save teacher and student records. Each save stays on the device until the same account can sync it. Account access, profile photos, global defaults, permanent roster transfers and changing or removing an existing memorization credit require a connection. Previously queued grade edits can still be reconciled from the recovery notice.

The worker precaches the manifest icons, public static assets and the canonical HTML for the notebook. Legacy icon aliases can still be opened from their public URLs. Opening the public homepage or an invitation link requires a connection. When the browser reports it is offline, notebook links with recognized view parameters and the attendance station open directly from the installed files. When the browser reports it is online, the worker checks the network first and falls back on network failure, after one second, or when the server returns HTTP 5xx. The URL keeps its view and filter selections. Sign-in parameters and capability queries require a network request. Each worker keeps its precached HTML and assets together for offline use.

A browser can discard Cache Storage while leaving the service worker and the notebook intact. After a successful install download, the worker also saves the public files for that build in a separate IndexedDB database scoped to the installation path. It copies only files in the build manifest, without fetching them again. A new copy replaces the old one in a single transaction. A missing file can be read from this copy only for the matching build. A blocked or unavailable file database leaves the normal cache usable. Neither copy contains account data, API responses or queued changes. Losing both copies or clearing site data still requires a connection.

The callout posters remain available on a homepage that is already open when the connection drops. Their animated images load when a visitor presses Play. The card returns to its still image if the animation cannot load.

The Rust web server revalidates the HTML shell, service worker and other unversioned files. Vite's content-hashed assets use a one-year immutable cache so browsers can reuse identical files across visits and worker upgrades. The Docker build precompresses eligible JavaScript and stylesheets. The server negotiates Brotli, gzip or the original bytes based on the request.

A valid saved grant opens its workspace while the session check runs. Without one, the growing bookmark appears during session and account loading. A failed session check, or one still pending after ten seconds, offers **Try again**. A reconnect keeps typed sign-in fields in place. The app never submits a password automatically. A confirmed loss of access closes the private workspace.

Ashbal checks for updates when you return to a tab, regain connectivity, or keep the site visible and online for an hour. In the signed-in workspace and on the signed-in homepage, a socket reconnect after deployment also checks for updates. Switching staff sections also checks in the background at most once per minute, even if the socket stays connected. Navigation continues immediately. The worker downloads the public assets in the background. Once activated, a replacement worker compares the open document’s build ID with its own. Only a different build enables a refresh on the next safe section switch. Installation, reconnecting and returning to a browser tab never interrupt the current screen.

An already open version from before this change needs one ordinary reload or a fresh launch to gain this behavior. Cache cleanup keeps the previous scoped cache for assets needed by older open pages and removes earlier scoped caches. A tab kept open across multiple deployments may need a refresh to load an old lazy asset. See [service-worker lifecycle guidance](https://web.dev/articles/service-worker-lifecycle).

### Major repaint criteria

For each transition, ask **would the user expect a different screen, and could Ashbal open it on a fresh build without losing work or context?** A major repaint is a user-directed change of screen, including a return after completing a task. A URL change or React render alone is insufficient.

- **Candidate.** Attendance → Settings opens a new destination. Add student → Save → Attendance qualifies once the save succeeds and the form closes. Check that the destination can restore the correct course, date, filters, language, Back behavior, return position and any save confirmation without repeating the write.
- **Stay on the current build.** Searching, filtering, marking attendance in place and saving while a form stays open continue the same task. Returning to a browser tab or reconnecting can prepare an update in the background.
- **Defer if unsafe.** Protect drafts, pending or failed saves, active scans and offline work. If the build is still downloading or the destination depends on state held only in memory, follow normal navigation immediately. Reassess on the next eligible transition.

The staff main navigation can apply an update when leaving Dashboard, Attendance, Students, the Points list, the Messages inbox or the Settings hub for a different section. It opens the destination URL directly, preserving the normal Back entry. Other transitions stay in the current document. Keep these decisions in shared navigation and PWA code. Use the [two-revision deployment fixture](../e2e/deploymentFixture.ts) to verify each new transition.

Ordinary trips through Messages, Points and the Settings hub keep the signed-in staff notebook and its current data scope mounted. Returning to the same scope reuses the loaded records while background synchronization continues. With a partial notebook, a new scope such as Students may require a read. The navigation remains available during that read and the previous section’s records stay hidden. Messages and assistant conversations still require live access and stay outside the offline cache. The signed-in workspace reuses the visible inbox title and room list for 15 seconds. Returns within the next 45 seconds show that preview while refreshing. Older previews are ignored. Offline and account changes clear the preview. An inbox visit remembers the previous course without adding it to the Messages URL. Disabled Points controls cannot initiate a repaint.

If downloading the public assets fails while online, the worker retries the complete batch once after one second. A second failure leaves the existing worker in control. A later update check can try again.

## Verification

`e2e/pwa.spec.ts` serves the actual built artifact below `/notebook/` on an isolated local HTTP listener. One case drops the actual connections while the browser still reports online, closes two tabs, and checks that one attendance mark reaches the synthetic server exactly once. It verifies the manifest, icon dimensions, worker scope, offline and stalled-network notebook navigation, the homepage connection requirement, excluded private requests, install controls and draft preservation through worker upgrades. The suite runs desktop and touch-emulated cases. Synthetic screenshots are retained under `.artifacts/pwa/`.

The automated suite simulates browser responses to both install APIs and checks installed-app lookup on a fresh browser link, including fallback after an empty or rejected lookup. It exercises the real manifest, service worker, cache and offline requests. Native installation and OS launcher behavior require verification in a browser with an installer.

`e2e/deployment-sync.spec.ts` uses a local Socket.IO server and two asset revisions to check that a signed-in tab keeps its scroll position after reconnect and the next navigation runs the new assets. It also checks same-version reconnects and anonymous visits. The [deployment benchmark](../scripts/performance/README.md#signed-in-homepage-deployment-navigation) compares navigation latency and idle traffic across builds.

## Appearance

The default appearance is light with Arabic language. Choose **Device**, **Light** or **Dark**, and change language, from the home footer or sign-in header; use the profile menu in the signed-in notebook. Device follows the operating system, including changes while the app is open, and is stored as `system`. Explicit choices are saved on this browser and synchronized across tabs. When browser storage is unavailable, the choice still works for the current page session. The same-origin startup script restores the palette before application rendering and is included in the public offline cache. Arabic labels and native form controls follow the selected appearance.

The [site palette](masjid-customization.md) selects the installed title bar and splash colors. Al-Bouti uses olive and charcoal. Sayyid Al Kawnain uses tile blue and dark navy. The manifest provides the startup colors. An existing installation picks up the updated appearance on an online refresh.
