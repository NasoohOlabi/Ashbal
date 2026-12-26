mod diagnostics;

use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};

use axum::{
    extract::{Request, State},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use ring::hmac;
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{
    ACTIVE_STAFF, Role, STAFF_CAN_WRITE, STAFF_EXPIRY_MS, browser_authorization, now_ms,
    staff_member, station_authorization, validate_key,
};
use crate::{
    auth_browser::{client_ip, ip_group},
    qr_sessions::{
        ACTIVATOR, ACTIVE_WINDOW, QrState, Reply, browser, json_body_with_limit, respond, station,
        unavailable, validate_post,
    },
};

const PREFIX: &str = "ASHBAL-PEERS-1:";
const NETWORK_PURPOSE: &[u8] = b"ashbal:peer-rendezvous-network:v1\0";
const MAX_CODE_SIZE: usize = 1400;
const MAX_BODY_SIZE: usize = 4096;
const MAX_PARTICIPANTS: usize = 12;
const MAX_ROOMS: usize = 64;
const MAX_INBOX: usize = 16;
const IDLE_TIMEOUT: Duration = Duration::from_secs(65);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Poll {
    key: String,
    pairing_id: Option<String>,
    date: Option<String>,
    to: Option<String>,
    code: Option<String>,
}

async fn request(req: Request) -> Result<Poll, StatusCode> {
    let input: Poll = json_body_with_limit(req, MAX_BODY_SIZE).await?;
    validate_key(&input.key)?;
    match (input.to.as_deref(), input.code.as_deref()) {
        (None, None) => {}
        (Some(to), Some(code)) if code.len() <= MAX_CODE_SIZE && valid_code(code) => {
            validate_key(to)?;
            if to == input.key {
                return Err(StatusCode::BAD_REQUEST);
            }
        }
        _ => return Err(StatusCode::BAD_REQUEST),
    }
    Ok(input)
}

fn valid_code(code: &str) -> bool {
    code.strip_prefix(PREFIX)
        .is_some_and(|body| !body.is_empty())
        && code.bytes().all(|b| b.is_ascii_graphic() || b == b' ')
}

#[derive(PartialEq, Eq, Hash)]
enum RoomKey {
    Owner(String),
    Network([u8; 32]),
}

fn network_room(headers: &HeaderMap, origin: &str, secret: &str) -> Option<RoomKey> {
    // Railway supplies X-Real-IP. Use it only as a discovery hint, never for
    // access decisions. Ambiguous values keep the caller in its account room.
    let mut real = headers.get_all("x-real-ip").iter();
    let ip = match real.next() {
        Some(value) => {
            if real.next().is_some() {
                return None;
            }
            ip_group(value.to_str().ok()?.trim().parse().ok()?)
        }
        None => client_ip(headers)?,
    };
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    let mut context = hmac::Context::with_key(&key);
    context.update(NETWORK_PURPOSE);
    context.update(origin.as_bytes());
    context.update(b"\0");
    context.update(ip.as_bytes());
    let mut digest = [0; 32];
    digest.copy_from_slice(context.sign().as_ref());
    Some(RoomKey::Network(digest))
}

pub(in crate::qr_sessions) async fn browser_poll(
    State(state): State<QrState>,
    req: Request,
) -> Response {
    respond(poll_as_browser(&state, req).await)
}

async fn poll_as_browser(state: &QrState, req: Request) -> Reply {
    validate_post(state, &req)?;
    let (owner, token) = browser(state, req.headers())?;
    let room = network_room(req.headers(), &state.origin, &state.secret);
    let metrics = diagnostics::header(req.headers());
    let input = request(req).await?;
    if input.pairing_id.is_some() || input.date.is_some() {
        return Err(StatusCode::BAD_REQUEST);
    }
    let auth = browser_authorization(state, &owner, &token, false).await?;
    let Some(member) = auth.member else {
        return Err(StatusCode::FORBIDDEN);
    };
    poll(
        state,
        room.unwrap_or(RoomKey::Owner(owner)),
        Credential::Browser {
            session_id: auth.session_id,
            member,
        },
        matches!(auth.role, Role::Administrator),
        auth.live_expires_at,
        input,
        metrics,
    )
    .await
}

pub(in crate::qr_sessions) async fn station_poll(
    State(state): State<QrState>,
    req: Request,
) -> Response {
    respond(poll_as_station(&state, req).await)
}

async fn poll_as_station(state: &QrState, req: Request) -> Reply {
    validate_post(state, &req)?;
    let digest = station(req.headers())?;
    let room = network_room(req.headers(), &state.origin, &state.secret);
    let metrics = diagnostics::header(req.headers());
    let input = request(req).await?;
    let (Some(pairing), Some(date)) = (input.pairing_id.as_deref(), input.date.as_deref()) else {
        return Err(StatusCode::BAD_REQUEST);
    };
    let auth = station_authorization(state, &digest, pairing, date).await?;
    poll(
        state,
        room.unwrap_or(RoomKey::Owner(auth.owner)),
        Credential::Station {
            digest,
            course_id: auth.course_id,
            date: auth.date,
            activation_id: auth.activation_id,
        },
        false,
        auth.expires_at,
        input,
        metrics,
    )
    .await
}

async fn poll(
    state: &QrState,
    room: RoomKey,
    credential: Credential,
    administrator: bool,
    expires_at: i64,
    input: Poll,
    metrics: Option<axum::http::HeaderValue>,
) -> Reply {
    for _ in 0..3 {
        let mut checked = state
            .rendezvous
            .lock()
            .map_err(unavailable)?
            .credentials(&room, Instant::now());
        checked.insert(credential.clone());
        let live = live_credentials(state, &checked).await?;
        if !live.contains(&credential) {
            return Err(StatusCode::GONE);
        }

        let mut rooms = state.rendezvous.lock().map_err(unavailable)?;
        let now = Instant::now();
        // A concurrent poll can register a peer during the database read.
        // Retry before sharing any signals with or about an unchecked peer.
        if !rooms.credentials(&room, now).is_subset(&checked) {
            continue;
        }
        let remaining_ms = expires_at.saturating_sub(now_ms()?);
        if remaining_ms <= 0 {
            return Err(StatusCode::GONE);
        }
        let deadline = now + IDLE_TIMEOUT.min(Duration::from_millis(remaining_ms as u64));
        let reporting = metrics.map(|header| {
            let network_group = matches!(room, RoomKey::Network(_));
            let role = match credential {
                Credential::Browser { .. } => diagnostics::Role::Staff,
                Credential::Station { .. } => diagnostics::Role::Station,
            };
            (header, network_group, role, input.key.clone())
        });
        let reply = rooms.poll(
            now,
            room,
            Registration {
                credential,
                administrator,
                deadline,
            },
            input,
            |candidate| live.contains(candidate),
        )?;
        drop(rooms);
        if let Some((header, network_group, role, key)) = reporting {
            diagnostics::report(
                role,
                header,
                network_group,
                reply.host.as_ref() == Some(&key),
            );
        }
        return Ok((json!(reply), None));
    }
    Err(StatusCode::SERVICE_UNAVAILABLE)
}

// Binding a registered key to its credential keeps a paired station from
// replacing a browser or another station after learning its key.
#[derive(Clone, PartialEq, Eq, Hash)]
enum Credential {
    Browser {
        session_id: String,
        member: String,
    },
    Station {
        digest: String,
        course_id: String,
        date: String,
        activation_id: Option<String>,
    },
}

async fn live_credentials(
    state: &QrState,
    candidates: &HashSet<Credential>,
) -> Result<HashSet<Credential>, StatusCode> {
    let mut sessions = Vec::new();
    let mut stations = Vec::new();
    for candidate in candidates {
        match candidate {
            Credential::Browser { session_id, .. } => sessions.push(session_id.as_str()),
            Credential::Station { digest, .. } => stations.push(digest.as_str()),
        }
    }

    // Both branches use only the credentials registered in this room.
    let sql = format!(
        r#"SELECT false, s.id::text, a.auth_user_id, t.id::text,
                  a.role='administrator', {STAFF_CAN_WRITE}, {STAFF_EXPIRY_MS}, NULL::text
           FROM neon_auth.session s JOIN app_accounts a ON a.auth_user_id=s."userId"::text
           JOIN teachers t ON t.id=a.teacher_id
           WHERE s.id=ANY(ARRAY(SELECT value::uuid FROM unnest($1::text[]) AS ids(value)))
             AND s."expiresAt">clock_timestamp() AND {ACTIVE_STAFF}
             AND COALESCE({STAFF_EXPIRY_MS}>$3, true)
           UNION ALL
           SELECT true, q.cookie_hash, q.course_id::text, q.session_date::text, NULL, NULL, NULL,
                  q.activation_id::text
           FROM qr_scan_sessions q JOIN courses c ON c.id=q.course_id
           JOIN neon_auth.session s ON s.id::text=q.auth_session_id AND s."userId"::text={ACTIVATOR}
           JOIN app_accounts a ON a.auth_user_id={ACTIVATOR} JOIN teachers t ON t.id=a.teacher_id
           WHERE q.cookie_hash=ANY($2::text[]) AND q.mode='mounted' AND q.enabled AND {ACTIVE_WINDOW}
             AND s."expiresAt">clock_timestamp() AND a.role='administrator'
             AND {ACTIVE_STAFF} AND {STAFF_CAN_WRITE}
             AND COALESCE({STAFF_EXPIRY_MS}>$3, true)"#,
    );
    let db = state.pool.get().await.map_err(unavailable)?;
    let rows = db
        .query(&sql, &[&sessions, &stations, &now_ms()?])
        .await
        .map_err(unavailable)?;
    Ok(rows
        .iter()
        .map(|row| {
            if row.get(0) {
                Credential::Station {
                    digest: row.get(1),
                    course_id: row.get(2),
                    date: row.get(3),
                    activation_id: row.get(7),
                }
            } else {
                Credential::Browser {
                    session_id: row.get(1),
                    member: staff_member(
                        &state.secret,
                        row.get(2),
                        row.get(3),
                        row.get(4),
                        row.get(5),
                        row.get(6),
                    ),
                }
            }
        })
        .collect())
}

struct Registration {
    credential: Credential,
    administrator: bool,
    deadline: Instant,
}

#[derive(Serialize)]
struct Signal {
    from: String,
    code: String,
}

#[derive(Serialize)]
struct PollReply {
    host: Option<String>,
    peers: Vec<String>,
    inbox: Vec<Signal>,
}

struct Peer {
    key: String,
    registration: Registration,
    inbox: Vec<Signal>,
}

#[derive(Default)]
struct Room {
    // Keep the elected browser until it expires, even when an administrator joins.
    host: Option<String>,
    peers: Vec<Peer>,
}

#[derive(Default)]
pub(in crate::qr_sessions) struct Rooms(HashMap<RoomKey, Room>);

impl Rooms {
    fn credentials(&self, key: &RoomKey, now: Instant) -> HashSet<Credential> {
        self.0
            .get(key)
            .into_iter()
            .flat_map(|room| &room.peers)
            .filter(|peer| peer.registration.deadline > now)
            .map(|peer| peer.registration.credential.clone())
            .collect()
    }

    fn poll(
        &mut self,
        now: Instant,
        room: RoomKey,
        registration: Registration,
        input: Poll,
        live: impl Fn(&Credential) -> bool,
    ) -> Result<PollReply, StatusCode> {
        self.0.retain(|_, room| {
            room.peers
                .iter()
                .any(|peer| peer.registration.deadline > now)
        });
        if !self.0.contains_key(&room) {
            if input.to.is_some() {
                return Err(StatusCode::CONFLICT);
            }
            if self.0.len() >= MAX_ROOMS {
                return Err(StatusCode::TOO_MANY_REQUESTS);
            }
        }
        let room = self.0.entry(room).or_default();
        room.prune(now, live);
        room.poll(registration, input)
    }
}

impl Room {
    fn prune(&mut self, now: Instant, live: impl Fn(&Credential) -> bool) {
        let expired: Vec<_> = self
            .peers
            .extract_if(.., |peer| {
                peer.registration.deadline <= now || !live(&peer.registration.credential)
            })
            .map(|peer| peer.key)
            .collect();
        if !expired.is_empty() {
            if self
                .host
                .as_ref()
                .is_some_and(|host| expired.contains(host))
            {
                self.host = None;
            }
            for peer in &mut self.peers {
                peer.inbox.retain(|signal| !expired.contains(&signal.from));
            }
        }
    }

    fn preferred_host(&self) -> Option<&str> {
        self.peers
            .iter()
            .find(|peer| peer.registration.administrator)
            .or_else(|| {
                self.peers
                    .iter()
                    .find(|peer| matches!(peer.registration.credential, Credential::Browser { .. }))
            })
            .map(|peer| peer.key.as_str())
    }

    fn poll(&mut self, registration: Registration, input: Poll) -> Result<PollReply, StatusCode> {
        let Poll { key, to, code, .. } = input;
        let index = self.peers.iter().position(|peer| peer.key == key);
        if let Some(index) = index {
            if self.peers[index].registration.credential != registration.credential {
                return Err(StatusCode::CONFLICT);
            }
        } else {
            let host_slot = matches!(registration.credential, Credential::Browser { .. })
                || self.preferred_host().is_some();
            if self.peers.len() >= MAX_PARTICIPANTS + usize::from(host_slot) {
                return Err(StatusCode::TOO_MANY_REQUESTS);
            }
        }

        if let Some((to, code)) = to.zip(code) {
            let host = self.host.as_deref().or_else(|| self.preferred_host());
            if host != Some(key.as_str()) && host != Some(to.as_str()) {
                return Err(StatusCode::CONFLICT);
            }
            let target = self
                .peers
                .iter_mut()
                .find(|peer| peer.key == to)
                .ok_or(StatusCode::CONFLICT)?;
            if target.inbox.len() >= MAX_INBOX {
                return Err(StatusCode::TOO_MANY_REQUESTS);
            }
            target.inbox.push(Signal {
                from: key.clone(),
                code,
            });
        }

        let index = match index {
            Some(index) => {
                self.peers[index].registration = registration;
                index
            }
            None => {
                self.peers.push(Peer {
                    key,
                    registration,
                    inbox: Vec::new(),
                });
                self.peers.len() - 1
            }
        };
        let inbox = std::mem::take(&mut self.peers[index].inbox);
        if self.host.is_none() {
            self.host = self.preferred_host().map(str::to_owned);
        }
        let peers = if self.host.as_ref() == Some(&self.peers[index].key) {
            self.peers
                .iter()
                .enumerate()
                .filter(|(other, _)| *other != index)
                .map(|(_, peer)| peer.key.clone())
                .collect()
        } else {
            Vec::new()
        };
        Ok(PollReply {
            host: self.host.clone(),
            peers,
            inbox,
        })
    }
}

#[cfg(test)]
mod tests {
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};

    use super::*;

    fn key(value: u8) -> String {
        URL_SAFE_NO_PAD.encode([value; 32])
    }

    fn browser_credential(session_id: String) -> Credential {
        Credential::Browser {
            session_id,
            member: "member".into(),
        }
    }

    #[test]
    fn railway_address_drives_discovery_without_changing_auth_ip() {
        let room = |real: &[&str], forwarded: Option<&str>| {
            let mut headers = HeaderMap::new();
            for value in real {
                headers.append("x-real-ip", value.parse().unwrap());
            }
            if let Some(value) = forwarded {
                headers.insert("x-forwarded-for", value.parse().unwrap());
            } else {
                assert!(client_ip(&headers).is_none());
            }
            network_room(
                &headers,
                "https://peers.example.test",
                "synthetic-site-secret",
            )
        };
        let expected = room(&[], Some("192.0.2.1")).unwrap();
        assert!(room(&["192.0.2.1"], None).as_ref() == Some(&expected));
        assert!(room(&["::ffff:192.0.2.1"], Some("192.0.2.2")).as_ref() == Some(&expected));
        assert!(room(&["192.0.2.2"], Some("192.0.2.1")).as_ref() != Some(&expected));
        let v6 = room(&["2001:db8:0:1::1"], None).unwrap();
        assert!(room(&["2001:db8:0:1::2"], None).as_ref() == Some(&v6));
        for values in [
            [""].as_slice(),
            &["invalid"],
            &["192.0.2.1, 192.0.2.2"],
            &["192.0.2.1", "192.0.2.1"],
        ] {
            assert!(room(values, Some("192.0.2.1")).is_none());
        }
    }

    #[test]
    fn groups_single_hop_addresses_by_site_and_address_family() {
        let room = |values: &[&str], origin: &str| {
            let mut headers = HeaderMap::new();
            for value in values {
                headers.append("x-forwarded-for", value.parse().unwrap());
            }
            network_room(&headers, origin, "synthetic-site-secret")
        };
        let site = "https://peers.example.test";
        let ipv4 = room(&["192.0.2.1"], site).unwrap();
        assert!(Some(&ipv4) == room(&["::ffff:192.0.2.1"], site).as_ref());
        assert!(Some(&ipv4) != room(&["192.0.2.2"], site).as_ref());
        assert!(Some(&ipv4) != room(&["192.0.2.1"], "https://other.example.test").as_ref());

        let ipv6 = room(&["2001:db8:0:1::1"], site).unwrap();
        assert!(Some(&ipv6) == room(&["2001:db8:0:1::2"], site).as_ref());
        assert!(Some(&ipv6) != room(&["2001:db8:0:2::1"], site).as_ref());

        for values in [
            [].as_slice(),
            &["invalid"],
            &["192.0.2.1, 192.0.2.2"],
            &["192.0.2.1", "192.0.2.1"],
        ] {
            assert!(room(values, site).is_none());
        }
    }

    fn poll(
        rooms: &mut Rooms,
        now: Instant,
        owner: &str,
        participant: u8,
        station: bool,
        target: Option<u8>,
    ) -> Result<PollReply, StatusCode> {
        let credential = if station {
            Credential::Station {
                digest: format!("station-{participant}"),
                course_id: "course".into(),
                date: "2026-12-15".into(),
                activation_id: None,
            }
        } else {
            browser_credential(format!("browser-{participant}"))
        };
        rooms.poll(
            now,
            RoomKey::Owner(owner.into()),
            Registration {
                credential,
                administrator: false,
                deadline: now + IDLE_TIMEOUT,
            },
            Poll {
                key: key(participant),
                pairing_id: None,
                date: None,
                to: target.map(key),
                code: target.map(|_| format!("{PREFIX}[\"test\"]")),
            },
            |_| true,
        )
    }

    #[test]
    fn elects_the_oldest_active_browser_and_discards_expired_signals() {
        let mut rooms = Rooms::default();
        let start = Instant::now();
        let owner = "owner";
        let waiting = poll(&mut rooms, start, owner, 2, true, None).unwrap();
        assert_eq!(waiting.host, None);
        assert!(waiting.peers.is_empty());

        let host = poll(&mut rooms, start, owner, 1, false, Some(2));
        assert_eq!(host.err(), Some(StatusCode::CONFLICT));
        let host = poll(&mut rooms, start, owner, 1, false, None).unwrap();
        assert_eq!(host.host, Some(key(1)));
        assert_eq!(host.peers, [key(2)]);
        let offer = poll(&mut rooms, start, owner, 1, false, Some(2)).unwrap();
        assert!(offer.inbox.is_empty());

        let later = start + Duration::from_secs(10);
        let station = poll(&mut rooms, later, owner, 2, true, Some(1)).unwrap();
        assert_eq!(station.host, Some(key(1)));
        assert!(station.peers.is_empty());
        assert_eq!(station.inbox.len(), 1);
        assert_eq!(station.inbox[0].from, key(1));
        assert!(
            poll(&mut rooms, later, owner, 2, true, None)
                .unwrap()
                .inbox
                .is_empty()
        );

        let host = poll(&mut rooms, later, owner, 1, false, Some(2)).unwrap();
        assert_eq!(host.inbox.len(), 1);
        assert_eq!(host.inbox[0].from, key(2));
        let later = later + Duration::from_secs(1);
        let second = poll(&mut rooms, later, owner, 3, false, None).unwrap();
        assert_eq!(second.host, Some(key(1)));
        assert!(second.peers.is_empty());
        assert_eq!(
            poll(&mut rooms, later, owner, 3, false, Some(2)).err(),
            Some(StatusCode::CONFLICT)
        );
        assert_eq!(
            poll(&mut rooms, later, owner, 1, true, None).err(),
            Some(StatusCode::CONFLICT)
        );

        let later = later + Duration::from_secs(1);
        poll(&mut rooms, later, owner, 4, true, None).unwrap();
        // The host's authorization can expire before its idle deadline.
        let expired = later + Duration::from_secs(30);
        rooms
            .poll(
                later,
                RoomKey::Owner(owner.into()),
                Registration {
                    credential: browser_credential("browser-1".into()),
                    administrator: false,
                    deadline: expired,
                },
                Poll {
                    key: key(1),
                    pairing_id: None,
                    date: None,
                    to: Some(key(4)),
                    code: Some(format!("{PREFIX}[\"test\"]")),
                },
                |_| true,
            )
            .unwrap();
        let second = poll(&mut rooms, expired, owner, 3, false, None).unwrap();
        assert_eq!(second.host, Some(key(3)));
        assert_eq!(second.peers, [key(2), key(4)]);
        let station = poll(&mut rooms, expired, owner, 4, true, None).unwrap();
        assert_eq!(station.host, Some(key(3)));
        assert!(station.inbox.is_empty());

        let second = poll(&mut rooms, expired, owner, 1, false, None).unwrap();
        assert_eq!(second.host, Some(key(3)));
        assert!(second.inbox.is_empty());
    }

    #[test]
    fn prefers_an_administrator_after_the_incumbent_expires() {
        let mut rooms = Rooms::default();
        let start = Instant::now();
        let owner = "owner";
        assert_eq!(
            poll(&mut rooms, start, owner, 1, false, None).unwrap().host,
            Some(key(1))
        );
        let later = start + Duration::from_secs(10);
        poll(&mut rooms, later, owner, 2, false, None).unwrap();
        let admin_poll = |rooms: &mut Rooms, now| {
            rooms
                .poll(
                    now,
                    RoomKey::Owner(owner.into()),
                    Registration {
                        credential: browser_credential("administrator-3".into()),
                        administrator: true,
                        deadline: now + IDLE_TIMEOUT,
                    },
                    Poll {
                        key: key(3),
                        pairing_id: None,
                        date: None,
                        to: None,
                        code: None,
                    },
                    |_| true,
                )
                .unwrap()
        };
        let administrator = admin_poll(&mut rooms, later);
        assert_eq!(administrator.host, Some(key(1)));
        assert_eq!(
            poll(&mut rooms, later, owner, 1, false, Some(3))
                .unwrap()
                .peers,
            [key(2), key(3)]
        );

        let before_expiry = later + IDLE_TIMEOUT - Duration::from_secs(1);
        poll(&mut rooms, before_expiry, owner, 2, false, None).unwrap();
        poll(&mut rooms, before_expiry, owner, 4, true, None).unwrap();
        assert_eq!(admin_poll(&mut rooms, before_expiry).host, Some(key(1)));
        let expiry = later + IDLE_TIMEOUT;
        assert_eq!(
            poll(&mut rooms, expiry, owner, 2, false, None)
                .unwrap()
                .host,
            Some(key(3))
        );
        let replacement = admin_poll(&mut rooms, expiry);
        assert_eq!(replacement.host, Some(key(3)));
        assert_eq!(replacement.peers, [key(2), key(4)]);
        assert!(replacement.inbox.is_empty());
    }

    #[test]
    fn bounds_participants_inboxes_and_rooms() {
        let mut rooms = Rooms::default();
        let now = Instant::now();
        let owner = "owner";
        for id in 1..=12 {
            assert!(
                poll(&mut rooms, now, owner, id, true, None)
                    .unwrap()
                    .host
                    .is_none()
            );
        }
        assert_eq!(
            poll(&mut rooms, now, owner, 13, true, None).err(),
            Some(StatusCode::TOO_MANY_REQUESTS)
        );
        let host = poll(&mut rooms, now, owner, 13, false, None).unwrap();
        assert_eq!(host.peers.len(), 12);
        assert_eq!(
            poll(&mut rooms, now, owner, 14, false, None).err(),
            Some(StatusCode::TOO_MANY_REQUESTS)
        );
        for _ in 0..MAX_INBOX {
            poll(&mut rooms, now, owner, 1, true, Some(13)).unwrap();
        }
        assert_eq!(
            poll(&mut rooms, now, owner, 1, true, Some(13)).err(),
            Some(StatusCode::TOO_MANY_REQUESTS)
        );
        assert_eq!(
            poll(&mut rooms, now, owner, 13, false, None)
                .unwrap()
                .inbox
                .len(),
            MAX_INBOX
        );
        poll(&mut rooms, now, owner, 1, true, Some(13)).unwrap();

        for id in 1..MAX_ROOMS {
            let other = format!("other-{id}");
            let reply = poll(&mut rooms, now, &other, 13, false, None).unwrap();
            assert!(reply.peers.is_empty());
            assert!(reply.inbox.is_empty());
            assert_eq!(
                poll(&mut rooms, now, &other, 13, false, Some(1)).err(),
                Some(StatusCode::CONFLICT)
            );
        }
        assert_eq!(
            poll(&mut rooms, now, "overflow", 13, false, None).err(),
            Some(StatusCode::TOO_MANY_REQUESTS)
        );
        assert!(poll(&mut rooms, now + IDLE_TIMEOUT, "overflow", 13, false, None).is_ok());
        assert_eq!(rooms.0.len(), 1);
    }
}
