# Updating installed Ashbal icons

Ashbal cannot force a Home Screen icon refresh. Reloading the page or activating a new service worker updates web content independently of the launcher.

- **Android Chrome WebAPK** can update in place. [Chrome checks the manifest](https://web.dev/articles/manifest-updates) on launch when due (normally after 24 hours). Open Ashbal online, close all its windows, then leave the device charging on Wi-Fi. Chrome schedules the package update, so there is no guaranteed deadline.
- **Android browser shortcuts** have no WebAPK update path. If the icon stays stale, remove the shortcut and add it again from the browser. [Google’s metadata update guide](https://web.dev/learn/pwa/update#updating_metadata) distinguishes these installs from WebAPKs.
- **iPhone and iPad** have no documented site-controlled refresh. For a stale icon, use Safari’s Add to Home Screen again. [WebKit prefers the HTML touch icon](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) over manifest icons when both exist.

For each affected app, keep its manifest URL, `id` and launch URL stable. Give changed icons new filenames (for example, `icon-192-v2.png`) and update the corresponding manifest entries, maskable artwork and `apple-touch-icon` link together. Fresh URLs avoid cached image reuse but cannot replace an installed icon on demand.

Before removing an installation, sync pending work, including [attendance station scans](pwa.md). A new installation may need sign-in or pairing again.
