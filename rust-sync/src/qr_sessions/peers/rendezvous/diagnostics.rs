use std::{
    collections::BTreeMap,
    fmt,
    io::{self, Write},
    sync::{
        LazyLock, Mutex,
        mpsc::{SyncSender, sync_channel},
    },
    thread,
    time::{Duration, Instant},
};

use axum::http::{HeaderMap, HeaderValue};
use serde::{Deserialize, Deserializer, Serialize, de};

const HEADER: &str = "x-ashbal-metrics";
const MAX_HEADER_BYTES: usize = 1024;
const LOG_EVENT: &str = "peer_metrics_v1";
const LOG_WINDOW: Duration = Duration::from_secs(60);
const LOG_LIMIT: u32 = 60;
const LOG_QUEUE_CAPACITY: usize = 16;

#[derive(Deserialize, Serialize, Ord, PartialOrd, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Counter {
    OfferReplaced,
    IceConnected,
    Polls,
    Attempts,
    Verified,
    SetupMs,
    Dropped,
    Timeout,
    NoCandidate,
    HostFiltered,
    MdnsOnly,
    Ipv4,
    Ipv6,
    RemoteMdnsOnly,
    IceFailed,
    IceInterrupted,
    IceRecovered,
    IceProbed,
    IceNoPair,
    IceNoReply,
    IceInbound,
    IceReplied,
    IceDisconnected,
    ChannelFailed,
    SignalFailed,
    ProofFailed,
    DiscoveryFailed,
    Opened,
    TxBytes,
    RxBytes,
    Updates,
    NotebookFull,
    NotebookDelta,
    NotebookUnchanged,
    NotebookBytes,
    BaselineBytes,
    DeltaBytes,
    NotebookMs,
    CloudWrites,
    CloudMs,
    PingCount,
    PingMs,
    Offers,
    Answers,
    Expired,
    LinkSeconds,
    FirstHosts,
    FirstHostMs,
    FirstAttempts,
    FirstAttemptMs,
    FirstLinks,
    FirstLinkMs,
    NoHostPolls,
    WaitingOfferPolls,
    CooldownPolls,
    BusyPolls,
    AnswersReceived,
    AnswerWaitMs,
    FailedBeforeAnswer,
    FailedAfterAnswer,
    FailedSetupMs,
    CapturesWaiting,
    CapturesReady,
    ScansAccepted,
    TotalsAccepted,
}

#[derive(Serialize)]
#[serde(transparent)]
struct Counters(BTreeMap<Counter, u32>);

impl<'de> Deserialize<'de> for Counters {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct CounterObject;

        impl<'de> de::Visitor<'de> for CounterObject {
            type Value = Counters;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("an object of peer counters")
            }

            fn visit_map<M: de::MapAccess<'de>>(self, mut map: M) -> Result<Counters, M::Error> {
                let mut counters = BTreeMap::new();
                while let Some((counter, value)) = map.next_entry()? {
                    if counters.insert(counter, value).is_some() {
                        return Err(de::Error::custom("duplicate peer counter"));
                    }
                }
                Ok(Counters(counters))
            }
        }

        deserializer.deserialize_map(CounterObject)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Role {
    Staff,
    Station,
}

#[derive(Serialize)]
struct Event {
    event: &'static str,
    role: Role,
    #[serde(rename = "networkGroup")]
    network_group: bool,
    coordinator: bool,
    #[serde(flatten)]
    counters: Counters,
}

struct Budget {
    start: Instant,
    used: u32,
}

impl Budget {
    fn take(&mut self, now: Instant) -> bool {
        if now.duration_since(self.start) >= LOG_WINDOW {
            self.start = now;
            self.used = 0;
        }
        if self.used == LOG_LIMIT {
            return false;
        }
        self.used += 1;
        true
    }
}

struct Logger {
    sender: SyncSender<Event>,
    budget: Mutex<Budget>,
}

// Stdout can block. Bound pending work and keep writes off the request path.
static LOGGER: LazyLock<Option<Logger>> = LazyLock::new(|| {
    let (sender, receiver) = sync_channel::<Event>(LOG_QUEUE_CAPACITY);
    thread::Builder::new()
        .name("peer-metrics".into())
        .spawn(move || {
            for event in receiver {
                if let Ok(mut line) = serde_json::to_string(&event) {
                    line.push('\n');
                    let _ = io::stdout().lock().write_all(line.as_bytes());
                }
            }
        })
        .ok()?;
    Some(Logger {
        sender,
        budget: Mutex::new(Budget {
            start: Instant::now(),
            used: 0,
        }),
    })
});

pub(super) fn header(headers: &HeaderMap) -> Option<HeaderValue> {
    let values = headers.get_all(HEADER);
    let mut values = values.iter();
    let value = values.next()?;
    if value.len() > MAX_HEADER_BYTES || values.next().is_some() {
        return None;
    }
    Some(value.clone())
}

pub(super) fn report(role: Role, header: HeaderValue, network_group: bool, coordinator: bool) {
    let Ok(counters) = serde_json::from_slice(header.as_bytes()) else {
        return;
    };
    let Some(logger) = LOGGER.as_ref() else {
        return;
    };
    let Ok(mut budget) = logger.budget.try_lock() else {
        return;
    };
    if budget.take(Instant::now()) {
        let _ = logger.sender.try_send(Event {
            event: LOG_EVENT,
            role,
            network_group,
            coordinator,
            counters,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_one_header_up_to_the_byte_limit() {
        let mut headers = HeaderMap::new();
        assert!(header(&headers).is_none());
        let mut value = vec![b' '; MAX_HEADER_BYTES];
        value[..2].copy_from_slice(b"{}");
        headers.append(HEADER, HeaderValue::from_bytes(&value).unwrap());
        assert_eq!(header(&headers).unwrap().as_bytes(), value);

        headers.append(HEADER, HeaderValue::from_static("{}"));
        assert!(header(&headers).is_none());

        value.push(b' ');
        headers.insert(HEADER, HeaderValue::from_bytes(&value).unwrap());
        assert!(header(&headers).is_none());
    }

    #[test]
    fn accepts_all_contract_keys_and_unsigned_integer_boundaries() {
        let input = br#"{
            "attempts":0,"verified":1,"setupMs":2,"dropped":3,"timeout":4,
            "noCandidate":5,"mdnsOnly":6,"ipv4":7,"ipv6":8,"remoteMdnsOnly":9,
            "iceFailed":10,"iceDisconnected":11,"channelFailed":12,"signalFailed":13,
            "iceInterrupted":1,"iceRecovered":2,
            "iceProbed":3,"iceInbound":4,"iceReplied":5,
            "firstHosts":1,"firstHostMs":1,"firstAttempts":1,
            "firstAttemptMs":1,"firstLinks":1,"firstLinkMs":1,
            "noHostPolls":1,"waitingOfferPolls":1,"cooldownPolls":1,
            "busyPolls":1,"answersReceived":1,"answerWaitMs":1,
            "failedBeforeAnswer":1,"failedAfterAnswer":1,"failedSetupMs":1,
            "capturesWaiting":1,"capturesReady":1,"scansAccepted":1,
            "totalsAccepted":1,
            "hostFiltered":1,"iceNoPair":2,"iceNoReply":3,
            "proofFailed":14,"discoveryFailed":15,"opened":16,"txBytes":17,"rxBytes":18,
            "updates":19,"notebookFull":20,"notebookDelta":21,"notebookUnchanged":22,
            "notebookBytes":23,"baselineBytes":24,"deltaBytes":25,"notebookMs":26,
            "cloudWrites":27,"cloudMs":28,"pingCount":29,"pingMs":30,"offers":31,
            "polls":10,"iceConnected":3,"offerReplaced":1,"answers":32,"expired":33,"linkSeconds":4294967295
        }"#;
        let counters = serde_json::from_slice::<Counters>(input).unwrap();
        assert_eq!(
            serde_json::to_value(counters).unwrap(),
            serde_json::from_slice::<serde_json::Value>(input).unwrap()
        );
        assert!(serde_json::from_str::<Counters>("{}").unwrap().0.is_empty());
    }

    #[test]
    fn rejects_everything_outside_the_counter_object_contract() {
        for input in [
            "",
            "[]",
            "null",
            "{}, {}",
            r#"{"attempts":1,"attempts":1}"#,
            r#"{"attempts":1,"\u0061ttempts":2}"#,
            r#"{"role":"staff"}"#,
            r#"{"unknown":1}"#,
            r#"{"Attempts":1}"#,
            r#"{"attempts":-1}"#,
            r#"{"attempts":4294967296}"#,
            r#"{"attempts":1.0}"#,
            r#"{"attempts":1e0}"#,
            r#"{"attempts":"1"}"#,
            r#"{"attempts":null}"#,
            r#"{"attempts":true}"#,
            r#"{"attempts":[1]}"#,
            r#"{"attempts":{"verified":1}}"#,
        ] {
            assert!(serde_json::from_str::<Counters>(input).is_err(), "{input}");
        }
    }

    #[test]
    fn emits_only_server_categories_event_name_and_counters() {
        for (role, expected) in [(Role::Staff, "staff"), (Role::Station, "station")] {
            let event = Event {
                event: LOG_EVENT,
                role,
                network_group: true,
                coordinator: false,
                counters: serde_json::from_str(r#"{ "\u0074xBytes": 10 }"#).unwrap(),
            };
            let line = serde_json::to_string(&event).unwrap();
            assert_eq!(
                line,
                format!(
                    r#"{{"event":"peer_metrics_v1","role":"{expected}","networkGroup":true,"coordinator":false,"txBytes":10}}"#
                )
            );
        }
    }

    #[test]
    fn caps_logs_until_the_budget_window_elapses() {
        let start = Instant::now();
        let mut budget = Budget { start, used: 0 };
        for _ in 0..LOG_LIMIT {
            assert!(budget.take(start));
        }
        assert!(!budget.take(start + LOG_WINDOW - Duration::from_millis(1)));
        assert!(budget.take(start + LOG_WINDOW));
        assert_eq!(budget.used, 1);
    }
}
