# Share pending notebook changes on a hotspot

## Start a session

1. Start the hotspot with mobile data on. Connect the other phones to it. Open the deployed HTTPS app on each phone.
2. Open the notebook normally on an administrator or teacher device. Allow the roster to load. Open each already paired station with its scanning window enabled. Start the camera as usual.
3. Authorized staff and stations find one another automatically, including staff using different accounts. No settings or pairing screen is required. Wait for the host's network icon to show all the other devices. With one host and three stations, the count is **3**.
4. You can now turn off mobile data. Keep the hotspot running, the phones connected to Wi-Fi and the pages open. If a browser restarts or loses its link, restore mobile data briefly on the hotspot. Wait for the count to recover before switching it off again. Restore internet access on all devices to send the day's work to the server.

Staff devices share provisional edits in the background even when mobile data is on. Nearby devices can see pending changes and scan totals before the cloud replies. Each device starts its own cloud upload immediately. The app combines overlapping update notifications to avoid extra downloads. It still checks permissions and fetches confirmed records from the server.

The attendance screen shows pending peer marks and station scan totals separately from saved attendance. Open the network icon beside the account menu to see the details or leave a session. The station shows a count while scanning. Stop the camera to reach the station’s network icon.

The first staff device online hosts the group. For grade sharing, open an administrator’s notebook first. For automatic discovery the server needs to see a common network address. Some mobile providers, VPNs and proxies hide this. If the count does not appear, use the code exchange below. Devices must still be able to reach each other directly on the hotspot.

## How devices recognize each other

Each browser generates an Ed25519 key pair automatically and stores the private key as a non-extractable browser key. While online the server checks the current account or station access and signs a certificate for that public key and its permissions. Other devices use their cached copy of the server’s public key to verify it. Each side must also sign the current connection exchange. Copying an old certificate or QR reply is insufficient.

The certificate identifies an authorized device and role. It does not disclose a person's account name. Browser profiles on the same phone can have different keys. Signing out, clearing site data or changing the grant can require new online authorization. Sharing the hotspot password alone gives no access to the notebook.

## Starting without mobile data

A device that is already connected can keep working when the internet drops. A browser starting completely offline needs a way to exchange connection information. Open the app online first to cache the notebook and authorize the browser. Staff keys survive reloads and days without internet. Staff with a time-limited grant stop at its expiry. Other staff have no separate offline countdown. Students remain limited by their login and grant. Mounted stations run through the assigned Damascus day unless the activating login or grant expires sooner.

Staff browsers exchange a signed list of current permissions whenever one receives an update. They disconnect removed members and drop their pending previews. A fully disconnected group cannot learn about a revocation until someone receives a newer list. Removal applies to an account and its permissions across browsers. There is no separate lost-device block list. Sign out on shared devices.

If automatic discovery is unavailable, choose **Local network → Host network** on the staff phone. On the other phone choose **Join network**. Select **Add device** on the host. Scan the host code on the joining phone, then scan its reply on the host. Pairing text works in either direction. Keep these codes private. Repeat for up to twelve participants. Students only join through this manual flow.

Close the panel to work normally. The host relays permitted updates, so stations do not need to reach each other directly. Closing the host page ends its links. If another staff device hosts, it can relay still-valid copies it holds. While fully offline, pair again after a reload or lost connection. Leaving or ending the network stops automatic connection for that page visit.

| Participant                 | What travels locally                                                                                                                                                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Teachers and administrators | Pending attendance, notes and tags, changed student information and contact fields. These devices can retain and relay signed previews for the lifetime of the authorization.                                            |
| Administrators              | Pending grades and grade remarks also travel between administrators. Use an administrator as the host for grades.                                                                                                        |
| Mounted stations            | A session-specific fingerprint of each queued card and a sequence number go to the host. Stations receive unique and repeat scan totals for their course and date. The reusable card stays in the normal delivery queue. |
| Students                    | A signal to refresh their own authorized view when online. No staff records, peer edits or station totals.                                                                                                               |

Peer marks appear separately on attendance rows. Conflicting edits stay visible for review. A preview is provisional. It never changes a saved total, authorizes a scan, replaces a draft or settles a conflict. The host counts scans for this session, including queued scans on joining. A retry of the same sequence counts once. These numbers include unverified cards and reset when hosting ends.

## Reconnect and resolve problems

When the offline roster is unavailable, discovery requests the catalog so a large notebook can load its history separately. After the notebook loads, the server can send only the new events when the browser already has the same roster and earlier history. This also works when a local connection is unavailable. The first download and changes to the roster can still require the complete view. Discovery adds mobile traffic while online. See the [hotspot benchmark](../scripts/performance/README.md#hotspot-bandwidth) for how to measure both effects.

Bring **each original device** online so its existing queue can submit its own work. Keep it open until the queue drains and resolve any items that need review. A signed withdrawal removes a preview when the owner leaves the pending queue. If the owner was disconnected, reconnect the peers to exchange withdrawals. Staff previews can persist across days. Reconnect stations before the day's window closes and check any late scans for review. Confirm the saved result in the refreshed notebook. A relay cannot upload on behalf of a lost device.

Normal attendance, station delivery and cloud synchronization work independently of the local network. If pairing fails, keep using them. Check the expiration time, active course window, camera permission and hotspot settings. Keep the host awake and the browser in the foreground. Some phones isolate clients, mask local addresses or suspend background tabs. A deployment or browser test cannot establish whether a particular Android hotspot permits all four phones to connect.

Only operations supported by the existing offline notebook have peer previews. Account permissions, roster administration, enrollment, QR credentials, photos and other server-only changes still use the server. Devices do not download another user's full notebook.
