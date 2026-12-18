# Automatic attendance sharing experiment

Use Attendance and your existing paired stations as usual. There is no P2P setup, switch, pairing code or camera request. Open the staff notebook and the enabled stations while online. The server introduces eligible devices automatically. Keep the pages open on the same local network. Browsers and operating systems control their own network permissions.

A verified WebRTC connection can show pending attendance marks on other staff screens and local unique and repeat scan counts. Local counts cover what the current host received, including unverified cards. They can reset when the host changes. A pending mark can remain until its author reconnects to withdraw it. Only server receipts, saved attendance and the normal review queue establish the result. Students do not participate.

Every originating device keeps its own durable queue and starts the usual server upload immediately. No peer can submit, confirm, clear or edit a queued record for another device. If P2P fails, continue scanning or marking as usual. If internet access also fails, reconnect **each original device** to deliver its queue. Existing local links can continue while offline. Establishing new links needs the server.

## Diagnosing a session

Use the relevant time window and the web service. From the linked Railway project in PowerShell, run

```powershell
railway logs --service ashbal --environment production --since 1h --lines 5000 --json | bun scripts/peer-metrics.ts
```

The summary separates staff and station endpoints. Check the station row first.

- `polls` counts successful discovery responses. Polls without attempts can mean no other eligible device was found. A common public address does not prove that Wi-Fi clients can reach each other.
- `attempts`, `offers`, `answers` and `offerReplaced` describe setup. `noCandidate` and `mdnsOnly` describe address availability. A slow setup can record `iceProbed`, `iceInbound` and `iceReplied` when the browser supplies candidate-pair statistics.
- `iceConnected` indicates transport connectivity. `opened` counts data channels. **`verified` counts links that proved their identity.** `updates` counts accepted peer messages such as pending edits, withdrawals, scan fingerprints and totals. One scan can cause updates on several devices. `cloudWrites` counts successful upload requests independently.
- `iceInterrupted`, `iceRecovered`, `iceFailed`, `iceDisconnected`, `timeout`, `proofFailed` and `dropped` help distinguish setup failures from later disconnects. They cannot establish a handset setting or router policy.

Counters include both endpoints and repeat connections. They cannot identify phones, individual sessions or students. The first outcome can report promptly. Later batches are at least 30 seconds apart. Counters stay in memory while offline and can be lost when a page closes, a report fails or the server reaches its log budget. Missing logs alone are inconclusive. Notebook byte estimates compare response bodies where sizes are available. They do not measure bandwidth saved by WebRTC.

## Operations

The experiment is enabled by default. To stop it, set `ASHBAL_P2P_EXPERIMENT=0` on the Railway web service and redeploy. The server omits the capability header and removes the four peer routes. Updated online clients stop on loss of the capability or a peer 404. Disconnected clients can keep an established link until they reconnect, close the page or lose their grant. No data migration is required. Discovery rooms live in one server process. Multiple replicas or a deployment handover can split discovery temporarily.
