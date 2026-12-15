use std::{
    collections::HashMap,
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

use super::{Role, browser_authorization, now_ms, station_authorization, validate_key};
use crate::{
    auth_browser::client_ip,
    qr_sessions::{
        QrState, Reply, browser, json_body_with_limit, respond, station, unavailable, validate_post,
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
    // The forwarding header is a discovery hint. Live access checks and browser
    // verification of the local connection and peer proof still apply.
    let ip = client_ip(headers)?;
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
    let input = request(req).await?;
    if input.pairing_id.is_some() || input.date.is_some() {
        return Err(StatusCode::BAD_REQUEST);
    }
    let auth = browser_authorization(state, &owner, &token).await?;
    if !matches!(auth.role, Role::Administrator | Role::Teacher) {
        return Err(StatusCode::FORBIDDEN);
    }
    poll(
        state,
        room.unwrap_or(RoomKey::Owner(owner)),
        Credential::Browser(auth.session_id),
        matches!(auth.role, Role::Administrator),
        auth.expires_at,
        input,
    )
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
    let input = request(req).await?;
    let (Some(pairing), Some(date)) = (input.pairing_id.as_deref(), input.date.as_deref()) else {
        return Err(StatusCode::BAD_REQUEST);
    };
    let auth = station_authorization(state, &digest, pairing, date).await?;
    poll(
        state,
        room.unwrap_or(RoomKey::Owner(auth.owner)),
        Credential::Station(digest),
        false,
        auth.expires_at,
        input,
    )
}

fn poll(
    state: &QrState,
    room: RoomKey,
    credential: Credential,
    administrator: bool,
    expires_at: i64,
    input: Poll,
) -> Reply {
    let mut rooms = state.rendezvous.lock().map_err(unavailable)?;
    let now = Instant::now();
    let remaining_ms = expires_at.saturating_sub(now_ms()?);
    if remaining_ms <= 0 {
        return Err(StatusCode::GONE);
    }
    let deadline = now + IDLE_TIMEOUT.min(Duration::from_millis(remaining_ms as u64));
    let reply = rooms.poll(
        now,
        room,
        Registration {
            credential,
            administrator,
            deadline,
        },
        input,
    )?;
    Ok((json!(reply), None))
}

// Binding a registered key to its credential keeps a paired station from
// replacing a browser or another station after learning its key.
#[derive(PartialEq, Eq)]
enum Credential {
    Browser(String),
    Station(String),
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
    fn poll(
        &mut self,
        now: Instant,
        room: RoomKey,
        registration: Registration,
        input: Poll,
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
        room.prune(now);
        room.poll(registration, input)
    }
}

impl Room {
    fn prune(&mut self, now: Instant) {
        let expired: Vec<_> = self
            .peers
            .extract_if(.., |peer| peer.registration.deadline <= now)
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
                    .find(|peer| matches!(peer.registration.credential, Credential::Browser(_)))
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
            let host_slot = matches!(registration.credential, Credential::Browser(_))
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
            Credential::Station(format!("station-{participant}"))
        } else {
            Credential::Browser(format!("browser-{participant}"))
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
                    credential: Credential::Browser("browser-1".into()),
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
                        credential: Credential::Browser("administrator-3".into()),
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
