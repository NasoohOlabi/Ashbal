# Installing Ashbal

Use **Install Ashbal / تثبيت أشبال** at the top of the homepage or notebook. A click calls `navigator.install()` where supported, including Chrome 158 on desktop. Other compatible browsers use their deferred installation prompt when available. The browser asks for your confirmation. If the browser offers neither path, the button shows installation instructions. On iPhone/iPad, open the site in Safari and use **Share → Add to Home Screen**.

The install control is hidden in standalone mode, after an `appinstalled` event, and when the browser confirms that Ashbal is already installed in the current profile. A link you open in a regular tab stays there. Chrome and Edge support this lookup on desktop from version 140, and Chrome supports it on Android from version 84. Browsers that cannot confirm an existing install fall back to the install control and help. [Browser support and matching rules](https://developer.chrome.com/docs/capabilities/get-installed-related-apps#check-if-your-progressive-web-app-is-already-installed-in-scope)

You can retry a canceled Web Install API request. A deferred prompt event can be used once, and the instructions remain available after dismissal. Feedback and instructions follow the selected language.

## App identity and hosting

The manifest uses **أشبال** with 192px and 512px calligraphy icons and a separate maskable icon. Regenerate them with `node scripts/render-pwa-icons.mjs` after installing the repository's Playwright Chromium. The manifest's own ID, start URL and scope are relative. The related app entry uses Railway's absolute app ID because desktop Chromium requires it for installed-app lookup. Update the related app ID if the production origin changes. The installed app opens `?page=app`, where the normal account and teacher-approval rules apply.

HTTPS is required outside localhost. The native prompt is not available in every browser; see [MDN's install-prompt guidance](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/How_to/Trigger_install_prompt) and [installability requirements](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable).

## Offline and updates

The notebook keeps the same pages when the connection drops. An **Offline** status shows when Ashbal is using saved records. **Try again** checks the connection immediately. When Ashbal reconnects, it refreshes data in the current page and syncs saved changes. **Profile → My changes** shows unsynced attendance, notes, and student profile edits and lets you resolve conflicts. The sign-in screen offers **Open offline notebook** when a saved notebook is available.

Production/verification builds generate a versioned `sw.js` from the exact built static assets. Development does not register a worker. It precaches the public HTML shell, compiled code, styles, local fonts, images and manifest. Allowlisted homepage and notebook navigation tries the network first and falls back to the public shell when the network is slow or offline. Open the notebook online to save your active roster on that device. Saved students, attendance, notes, and summaries are available offline. You can record attendance in an open course, add notes, and edit names, phone numbers, locations and birth years for assigned students. Administrators can review cached courses and save grades and course performance notes offline. Students can reopen their own saved attendance. Account changes, course closure, assignments and corrections require a connection. Offline saves stay on the device until the same account can sync them.

The worker precaches the manifest icons. Legacy icon aliases can still be opened from their public URLs. The worker does not cache Auth/API responses, cross-origin traffic, non-GET requests, authorization-bearing requests, query URLs or notebook data. Allowlisted clean navigation uses the network first, falling back to the canonical cached HTML after one second or when offline. Each worker keeps its precached HTML and assets together for offline use. It never saves the incoming navigation URL or capability query into the cache.

The homepage callout posters are available offline. Their animated images load when a visitor presses Play. The card returns to its still image if the animation cannot load.

The Rust web server revalidates the HTML shell, service worker and other unversioned files. Vite's content-hashed assets use a one-year immutable cache so browsers can reuse identical files across visits and worker upgrades. The Docker build precompresses eligible JavaScript and stylesheets. The server negotiates Brotli, gzip or the original bytes based on the request.

The sign-in form appears after the session check. The growing bookmark appears during session and account loading. A failed session check, or one still pending after ten seconds, offers **Try again** without clearing typed input. Retry cancels the previous session fetch through the SDK. Private notebook content uses server approval. Prepared attendance uses a limited account-scoped local roster, separate from the authenticated notebook and its session.

Ashbal checks for updates when you return to a tab, regain connectivity, or keep the site visible and online for an hour. On the homepage, an approved signed-in account also connects to the workspace socket. When a deployment closes the old connection, the successful reconnect triggers an immediate worker check in the visible tab. Anonymous visitors use the browser checks. After a replacement worker finishes precaching and activates, the homepage shows a brief message in the current language and refreshes automatically. Sign-in and the notebook defer the refresh until you return to the homepage or reopen the app. This protects drafts and in-progress work in every open notebook tab. The first worker installation runs without a refresh. Tabs opened before socket checks shipped need to load the new page once to start using them. Cache cleanup keeps the previous scoped cache for assets needed by older open pages and removes earlier scoped caches. A tab kept open across multiple deployments may need a refresh to load an old lazy asset. See [service-worker lifecycle guidance](https://web.dev/articles/service-worker-lifecycle).

## Verification

`e2e/pwa.spec.ts` serves the actual built artifact below `/notebook/` on an isolated local HTTP listener. It verifies the manifest through Chromium, icon dimensions, worker scope, offline public shell, stalled-network clean navigation, excluded private/authenticated/query/POST requests, direct API invocation and retry after cancellation, deferred prompt single use, localized dismissal, iPad-style instructions, standalone hiding and automatic refresh during a real worker upgrade while another tab has an unsaved note. The suite runs desktop and touch-emulated cases. Synthetic screenshots are retained under `.artifacts/pwa/`.

The automated suite simulates browser responses to both install APIs and checks installed-app lookup on a fresh browser link, including fallback after an empty or rejected lookup. It exercises the real manifest, service worker, cache and offline requests. Native installation and OS launcher behavior require verification in a browser with an installer.

`e2e/deployment-sync.spec.ts` uses a local Socket.IO server and two asset revisions to verify a new asset executes on the signed-in homepage after reconnect. It also checks same-version reconnects and anonymous visits. The [deployment benchmark](../scripts/performance/README.md#signed-in-homepage-deployment-refresh) compares refresh latency and idle traffic across builds.

## Appearance

The default appearance is light with Arabic language. Choose **Device**, **Light** or **Dark**, and change language, from the home footer or sign-in header; use the profile menu in the signed-in notebook. Device follows the operating system, including changes while the app is open, and is stored as `system`. Explicit choices are saved on this browser and synchronized across tabs. When browser storage is unavailable, the choice still works for the current page session. The same-origin startup script restores the palette before application rendering and is included in the public offline cache. Arabic labels and native form controls follow the selected appearance.

The installed app uses olive for the light title bar and charcoal for the dark title bar. The manifest provides the startup colors. An existing installation picks up the updated appearance on an online refresh.
