# Automatic attendance sharing experiment

Use Attendance and your existing paired stations as usual. There is no P2P setup, switch, pairing code or camera request. Open the staff notebook and the enabled stations while online. The server introduces eligible devices automatically. Keep the pages open on the same local network. Browsers and operating systems control their own network permissions.

A verified WebRTC connection can show pending attendance marks on other staff screens and local unique and repeat scan counts. Local counts cover what the current host received, including unverified cards. They can reset when the host changes. A pending mark can remain until its author reconnects to withdraw it. Only server receipts, saved attendance and the normal review queue establish the result. Students do not participate.

Every originating device keeps its own durable queue and starts the usual server upload immediately. No peer can submit, confirm, clear or edit a queued record for another device. If P2P fails, continue scanning or marking as usual. If internet access also fails, reconnect **each original device** to deliver its queue. Existing local links can continue while offline. Establishing new links needs the server.

## Diagnosing a session

Use the relevant time window and the web service. From the linked Railway project in PowerShell, run

```powershell
railway logs --service ashbal --environment production --since 1h --lines 5000 --filter "@event:peer_metrics_v1" --json | bun scripts/peer-metrics.ts
```

The summary separates staff and station endpoints. Check the station row first. If a deployment changed during the session, repeat the command with each earlier deployment ID immediately after `railway logs`.

### Where did the time go?

1. On a station, compare `meanFirstHostMs`, `meanFirstAttemptMs` and `meanFirstLinkMs`. Each clock starts when the tab takes ownership of discovery, including idle time before another device arrives. Each milestone counts once per discovery run and only when reached. Check the sample counts (`firstHosts`, `firstAttempts`, `firstLinks`) before comparing averages. `meanSetupMs` covers only the successful attempt.
2. `noHostPolls` counts station responses without a host while disconnected. `waitingOfferPolls` counts responses with a host but no usable offer or active attempt. On the host, `busyPolls` means another eligible peer was waiting while an attempt was active. `cooldownPolls` means all remaining peers were waiting for retry. Poll intervals vary, so these counts cannot establish elapsed time.
3. `meanTimeToAnswerMs` covers the host's attempt start through receipt of a matching answer. `failedBeforeAnswer` and `failedAfterAnswer` count attempts abandoned for retry, including replaced offers. The boundary is a matching answer at the host or a successful answer submission at the joining device. `meanFailedSetupMs` measures time spent in those attempts. Check the ICE counters below before attributing failures to connectivity.
4. `capturesWaiting` and `capturesReady` count new station queue entries without and with a matching scan listener. The listener starts after receiving the host's scan key material. `captureReadyPercent` measures coverage at capture time. Replaying a backlog does not add captures. Look for `scansAccepted` on staff and `totalsAccepted` on receiving devices to confirm actual sharing. These are messages, not unique students or server receipts.

Older clients omit these measurements. Report times are batch arrival times. No extra requests are made.

### Discovery and transport

- `polls` counts successful discovery responses. Polls without attempts can mean no other eligible device was found. A common public address does not prove that Wi-Fi clients can reach each other.
- `networkReports` counts reports grouped by network. On Railway, discovery uses one valid `X-Real-IP`. If that header is absent, a single valid `X-Forwarded-For` address also works. A missing or ambiguous address limits discovery to the same account (`sameAccountOnlyReports`). The address is only a discovery hint. Live access checks and device verification still apply.
- `attempts`, `offers`, `answers` and `offerReplaced` describe setup. `noCandidate` means there was no usable local address. Its subset `hostFiltered` means the browser supplied host candidates but none passed the local UDP checks. `mdnsOnly` means only local names were available.
- After ten seconds of slow setup, `iceNoPair` means the browser's statistics contained no candidate pair. `iceProbed`, `iceInbound` and `iceReplied` count checks sent, checks received and replies seen, once per setup. `iceNoReply` means every pair that sent checks explicitly reported zero replies and no other pair reported a reply. Missing reply statistics are inconclusive. If both sides report this repeatedly, check whether the phones can communicate directly on the same Wi-Fi or hotspot and whether client isolation is enabled.
- `iceConnected` indicates transport connectivity. `opened` counts data channels. **`verified` counts links that proved their identity.** `updates` counts accepted peer messages such as pending edits, withdrawals, scan fingerprints and totals. One scan can cause updates on several devices. `cloudWrites` counts successful upload requests independently.
- `iceInterrupted`, `iceRecovered`, `iceFailed`, `iceDisconnected`, `timeout`, `proofFailed` and `dropped` help distinguish setup failures from later disconnects. They cannot establish a handset setting or router policy.

Counters include both endpoints and repeat connections. They cannot identify phones, individual sessions or students. The first outcome can report promptly. Later batches are at least 30 seconds apart. Counters stay in memory while offline and can be lost when a page closes, a report fails or the server reaches its log budget. Missing logs alone are inconclusive. Notebook byte estimates compare response bodies where sizes are available. They do not measure bandwidth saved by WebRTC.

## Operations

The experiment is enabled by default. To stop it, set `ASHBAL_P2P_EXPERIMENT=0` on the Railway web service and redeploy. The server omits the capability header and removes the four peer routes. Updated online clients stop on loss of the capability or a peer 404. Disconnected clients can keep an established link until they reconnect, close the page or lose their grant. No data migration is required. Discovery rooms live in one server process. Multiple replicas or a deployment handover can split discovery temporarily.
