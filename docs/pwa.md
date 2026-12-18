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

The notebook keeps the same pages when the connection drops. An **Offline** status shows when Ashbal is using saved records. **Try again** checks the connection immediately. When Ashbal reconnects, it refreshes data in the current page and syncs saved changes. **Profile → My changes** shows unsynced attendance, notes, and student profile edits and lets you resolve conflicts. The sign-in screen offers **Open offline notebook** when a saved notebook is available.

Production/verification builds generate a versioned `sw.js` from the exact built static assets. Development does not register a worker. It precaches the public HTML shell, compiled code, styles, local fonts, images and manifest. Open the notebook online to save your active roster on that device. Saved students, attendance, notes, and summaries are available offline. You can record attendance in an open course, add notes, and edit names, phone numbers, locations and birth years for assigned students. Administrators can review cached courses. Students can reopen their own saved attendance. Account changes, course closure, course group data, assignments, corrections, Points and memorization require a connection. Offline saves stay on the device until the same account can sync them. Previously queued grade edits can still be reconciled from the recovery notice.

The worker precaches the manifest icons, public static assets and the canonical HTML for the notebook. Legacy icon aliases can still be opened from their public URLs. Opening the public homepage or an invitation link requires a connection. Notebook navigation with recognized view parameters and attendance-station navigation use the network first, then fall back to the cached shell on network failure, after one second, or when the server returns HTTP 5xx. The URL keeps its view and filter selections. Sign-in parameters and capability queries require a network request. Each worker keeps its precached HTML and assets together for offline use.

The callout posters remain available on a homepage that is already open when the connection drops. Their animated images load when a visitor presses Play. The card returns to its still image if the animation cannot load.

The Rust web server revalidates the HTML shell, service worker and other unversioned files. Vite's content-hashed assets use a one-year immutable cache so browsers can reuse identical files across visits and worker upgrades. The Docker build precompresses eligible JavaScript and stylesheets. The server negotiates Brotli, gzip or the original bytes based on the request.

The sign-in form appears after the session check. The growing bookmark appears during session and account loading. A failed session check, or one still pending after ten seconds, offers **Try again** without clearing typed input. Retry cancels the previous session fetch through the SDK. Private notebook content uses server approval. Prepared attendance uses a limited account-scoped local roster, separate from the authenticated notebook and its session.

Ashbal checks for updates when you return to a tab, regain connectivity, or keep the site visible and online for an hour. In the signed-in workspace and on the signed-in homepage, a socket reconnect after deployment also checks for updates. The worker downloads the public assets in the background. Once activated, a replacement worker compares the open document’s build ID with its own. Only a different build enables a refresh on the next safe section switch. Installation, reconnecting and returning to a browser tab never interrupt the current screen.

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

`e2e/pwa.spec.ts` serves the actual built artifact below `/notebook/` on an isolated local HTTP listener. It verifies the manifest, icon dimensions, worker scope, offline and stalled-network notebook navigation, the homepage connection requirement, excluded private requests, install controls and draft preservation through worker upgrades. The suite runs desktop and touch-emulated cases. Synthetic screenshots are retained under `.artifacts/pwa/`.

The automated suite simulates browser responses to both install APIs and checks installed-app lookup on a fresh browser link, including fallback after an empty or rejected lookup. It exercises the real manifest, service worker, cache and offline requests. Native installation and OS launcher behavior require verification in a browser with an installer.

`e2e/deployment-sync.spec.ts` uses a local Socket.IO server and two asset revisions to check that a signed-in tab keeps its scroll position after reconnect and the next navigation runs the new assets. It also checks same-version reconnects and anonymous visits. The [deployment benchmark](../scripts/performance/README.md#signed-in-homepage-deployment-navigation) compares navigation latency and idle traffic across builds.

## Appearance

The default appearance is light with Arabic language. Choose **Device**, **Light** or **Dark**, and change language, from the home footer or sign-in header; use the profile menu in the signed-in notebook. Device follows the operating system, including changes while the app is open, and is stored as `system`. Explicit choices are saved on this browser and synchronized across tabs. When browser storage is unavailable, the choice still works for the current page session. The same-origin startup script restores the palette before application rendering and is included in the public offline cache. Arabic labels and native form controls follow the selected appearance.

The installed app uses olive for the light title bar and charcoal for the dark title bar. The manifest provides the startup colors. An existing installation picks up the updated appearance on an online refresh.
