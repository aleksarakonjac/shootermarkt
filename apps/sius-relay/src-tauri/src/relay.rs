// Thin, dumb relay: read SiusRank's ODF server (read-only TCP) and its internal MQTT broker (subscribe-only),
// keep the newest ranking per unit and the newest live view per shooter, POST them raw (gzip) to
// shootermarkt.com. All parsing happens server-side, so a parser fix after the first real dump is a website
// deploy, never a reinstall on the operator's laptop.
//
// SiusRank is the official results provider: the relay never writes to it, never publishes on its broker,
// never touches its files. Each source runs in its own thread; one failing never stops the other.
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_PENDING: usize = 8 * 1024 * 1024; // drop the buffer if a document never closes
const MAX_DUMP: u64 = 500 * 1024 * 1024;
const BACKOFF: [u64; 4] = [1, 2, 5, 10];
const PUSH_EVERY: Duration = Duration::from_secs(3);
const RESEND_ALL: Duration = Duration::from_secs(30); // heartbeat + heals any lost request
// Full results go to the database; shots reach viewers sooner through live_pusher, so this stays rare (free tier).
const LANES_EVERY: Duration = Duration::from_secs(30);
const ODF_EVERY: Duration = Duration::from_secs(10); // official lists, or ODF as the only source (no MQTT)
const FINAL_EVERY: Duration = Duration::from_secs(5); // finals come only from ODF and people watch them shot by shot
const LIVE_IDLE_MS: u64 = 10_000; // nobody is watching; the server answers with the pace it wants (liveMs)
const LIVE_SHOTS: usize = 3;
const MQTT_TOPIC: &str = "siusrank/exerciseviewdata/#"; // per-lane live view, every shooter, every shot
const MQTT_MAX_PACKET: usize = 4 * 1024 * 1024;
const LANE_TTL: u64 = 6 * 3600; // a shooter's view is kept (and resent) for the rest of the session, then dropped
const LANES_FULL_EVERY: Duration = Duration::from_secs(600); // every lane with every shot; in between only what changed
const RECENT_SHOTS: usize = 20; // shots sent with a changed lane (the site keeps the earlier ones)
const MAX_LANES: usize = 1000; // server limit per request
// SiusData's monitor port (AuxMonPort in siusdata.ini): every shot of every lane, whatever SiusRank has active.
// Listen-only: the relay never sends a byte, so SiusData cannot be changed through it.
const SD_TYPES: [&str; 5] = ["_NAME", "_SHOT", "_GRPH", "_SUBT", "_PRCH"]; // the rest (totals, states) is not used
const SD_LANE_LINES: usize = 400; // per lane, oldest dropped (60 shots + sighters + markers fit)
const SD_MAX_LANES: usize = 200;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub server: String,
    pub token: String,
    pub host: String,
    pub port: u16,
    pub mqtt_port: u16, // SiusRank's internal broker; 0 = off
    pub siusdata: bool, // second source: SiusData's monitor port, for phases SiusRank does not have active
    pub siusdata_port: u16,
    pub competition_id: Option<i64>,
    pub competition_name: Option<String>,
    pub dump: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            server: "https://shootermarkt.com".into(),
            token: String::new(),
            host: "127.0.0.1".into(),
            port: 4100,
            mqtt_port: 1883,
            siusdata: false,
            siusdata_port: 4000,
            competition_id: None,
            competition_name: None,
            dump: false,
        }
    }
}

#[derive(Default)]
pub struct Shared {
    pub settings: Settings,
    settings_path: PathBuf,
    pub dump_path: PathBuf,
    sd_dump_path: PathBuf,
    conn_gen: u64, // bumped when host/port change → reader reconnects
    sd_gen: u64,   // same for the SiusData listener (switch, port)
    sius_connected: bool,
    sius_error: Option<String>,
    last_msg_at: Option<u64>,
    messages: u64,
    latest: HashMap<String, (i64, String)>, // unitCode -> (version, raw xml)
    dirty: HashSet<String>,
    force_full: bool,
    push_ok_at: Option<u64>,
    push_error: Option<String>,
    server: Value, // last server reply: units + issues
    mqtt_connected: bool,
    mqtt_error: Option<String>,
    mqtt_msg_at: Option<u64>,
    lanes: HashMap<String, Lane>, // "ExerciseId|bib" -> newest exerciseviewdata
    lanes_dirty: HashSet<String>,
    live_dirty: HashSet<String>, // same, for live_pusher
    live_ms: u64,
    sd_connected: bool,
    sd_error: Option<String>,
    sd_msg_at: Option<u64>,
    sd_shots: u64,
    sd_lanes: HashMap<String, SdLane>, // lane number -> its lines since the shooter on it changed
    sd_dirty: HashSet<String>,
}

#[derive(Default)]
struct SdLane {
    name: String, // last _NAME line (sent first): a different one = new shooter on the lane
    lines: std::collections::VecDeque<String>,
}

struct Lane {
    at: u64,
    view: Value,
    shots: BTreeMap<u64, Value>, // SiusRank sends only the current series; earlier ones are collected here
}

impl Lane {
    /// Lane JSON for the site, with the last `limit` shots.
    fn message(&self, limit: usize) -> String {
        let mut view = self.view.clone();
        let skip = self.shots.len().saturating_sub(limit);
        view["RelayShots"] = self.shots.values().skip(skip).cloned().collect();
        view.to_string()
    }
}

pub type State = Arc<Mutex<Shared>>;

pub fn lock(s: &State) -> MutexGuard<'_, Shared> {
    s.lock().unwrap_or_else(|e| e.into_inner()) // a panicked thread must not take the app down
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn init(config_dir: PathBuf, data_dir: PathBuf) -> State {
    let settings_path = config_dir.join("settings.json");
    let settings = fs::read_to_string(&settings_path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    let state: State = Arc::new(Mutex::new(Shared { settings, settings_path, dump_path: data_dir.join("odf_dump.bin"), sd_dump_path: data_dir.join("siusdata_dump.txt"), ..Default::default() }));
    let (r, p) = (state.clone(), state.clone());
    thread::spawn(move || reader(r));
    let m = state.clone();
    thread::spawn(move || pusher(p));
    let l = state.clone();
    thread::spawn(move || live_pusher(l));
    thread::spawn(move || mqtt_reader(m));
    let d = state.clone();
    thread::spawn(move || sd_reader(d));
    state
}

impl Shared {
    pub fn save(&mut self) -> Result<(), String> {
        if let Some(dir) = self.settings_path.parent() {
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let json = serde_json::to_string_pretty(&self.settings).map_err(|e| e.to_string())?;
        fs::write(&self.settings_path, json).map_err(|e| e.to_string())
    }

    /// Forgets everything received so far (results of another competition); SiusRank sends whatever is open again.
    pub fn forget_results(&mut self) {
        self.latest.clear();
        self.dirty.clear();
        self.lanes.clear();
        self.lanes_dirty.clear();
        self.live_dirty.clear();
        self.sd_lanes.clear();
        self.sd_dirty.clear();
    }

    pub fn update_settings(&mut self, next: Settings) -> Result<(), String> {
        if next.host != self.settings.host || next.port != self.settings.port || next.mqtt_port != self.settings.mqtt_port {
            self.conn_gen += 1;
        }
        // its own counter: switching SiusData on/off never reconnects SiusRank
        if next.host != self.settings.host || next.siusdata != self.settings.siusdata || next.siusdata_port != self.settings.siusdata_port {
            self.sd_gen += 1;
        }
        if next.competition_id != self.settings.competition_id {
            self.server = Value::Null;
            self.push_error = None;
            self.force_full = true;
        }
        self.settings = next;
        self.save()
    }

    pub fn status(&self) -> Value {
        let s = &self.settings;
        serde_json::json!({
            "settings": { "server": s.server, "hasToken": !s.token.is_empty(), "host": s.host, "port": s.port, "mqttPort": s.mqtt_port,
                          "siusdata": s.siusdata, "siusdataPort": s.siusdata_port,
                          "competitionId": s.competition_id, "competitionName": s.competition_name, "dump": s.dump },
            "dumpPath": self.dump_path.to_string_lossy(),
            "siusConnected": self.sius_connected,
            "siusError": self.sius_error,
            "lastMsgAt": self.last_msg_at,
            "messages": self.messages,
            "units": self.latest.len(),
            "pending": self.dirty.len(),
            "mqttConnected": self.mqtt_connected,
            "mqttError": self.mqtt_error,
            "mqttMsgAt": self.mqtt_msg_at,
            "shooters": self.lanes.len(),
            "sdConnected": self.sd_connected,
            "sdError": self.sd_error,
            "sdMsgAt": self.sd_msg_at,
            "sdShots": self.sd_shots,
            "sdLanes": self.sd_lanes.len(),
            "pushOkAt": self.push_ok_at,
            "pushError": self.push_error,
            "server": self.server,
            "now": now(),
        })
    }
}

// ── SiusRank ODF reader ─────────────────────────────────────────────────────

fn find(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if from >= hay.len() {
        return None;
    }
    hay[from..].windows(needle.len()).position(|w| w == needle).map(|i| i + from)
}

/// Attribute value from an XML start tag (`Name="value"`).
fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let key = format!(" {name}=\"");
    let start = tag.find(&key)? + key.len();
    let len = tag[start..].find('"')?;
    Some(&tag[start..start + len])
}

/// Key of the ranking a document carries, or None for documents the site does not use.
/// SiusRank (verified on real exports) sends DT_RT_CUMULATIVE_RESULT with a constant DocumentCode
/// ("SHW???999"), so the unit is identified by its ExtendedHeader: event, phase, shooter group and relay.
/// Team rankings are large (every shot of every member): only those of mixed team events are used.
fn unit_key(xml: &str) -> Option<String> {
    let head = &xml[..xml.find('>').unwrap_or(xml.len())];
    if attr(head, "DocumentType") != Some("DT_RT_CUMULATIVE_RESULT") {
        return None;
    }
    let eh_start = xml.find("<ExtendedHeader")?;
    let eh = &xml[eh_start..eh_start + xml[eh_start..].find('>')?];
    if attr(eh, "ProductType") == Some("TeamResults") && !attr(eh, "EventUnitName").unwrap_or("").to_uppercase().contains("MIXED") {
        return None;
    }
    // SH_RELAY of the document sits in UnitInfos, before the first shooter (athletes carry their own SH_RELAY).
    let infos = &xml[..xml.find("<CumulativeResult").unwrap_or(xml.len())];
    let relay = infos.find("Code=\"SH_RELAY\"").and_then(|i| attr(&infos[i - 1..], "Value")).unwrap_or("0");
    let a = |n| attr(eh, n).unwrap_or("");
    Some(format!(
        "{}|{}|{}|{}|{}|{}",
        a("EventCode"), a("ActivePhase"), a("CurrentShooterGroup"), a("ProductType"), a("RelayIndex"), relay
    ))
}

/// Is this ranking (key from unit_key: event|phase|…) a final?
fn is_final(code: &str) -> bool {
    code.split('|').nth(1).is_some_and(|phase| phase.to_uppercase().starts_with("FINAL"))
}

/// Cuts complete `<OdfBody …>…</OdfBody>` documents out of the byte stream, whatever framing
/// SiusRank wraps them in (length prefix, CRLF, keep-alives). Returns the messages, keeps the rest.
pub fn split_odf(buf: &mut Vec<u8>) -> Vec<String> {
    const OPEN: &[u8] = b"<OdfBody";
    const CLOSE: &[u8] = b"</OdfBody>";
    let mut out = Vec::new();
    let mut i = 0;
    loop {
        let Some(s) = find(buf, OPEN, i) else {
            // keep a partial "<OdfB" split across two reads, drop everything else
            let keep = (1..OPEN.len()).rev().find(|&n| buf.len() >= n && buf.ends_with(&OPEN[..n])).unwrap_or(0);
            let tail = buf.split_off(buf.len() - keep);
            *buf = tail;
            return out;
        };
        let Some(gt) = find(buf, b">", s) else { i = s; break };
        if buf[gt - 1] == b'/' {
            out.push(String::from_utf8_lossy(&buf[s..=gt]).into_owned()); // self-closing, no body
            i = gt + 1;
            continue;
        }
        let Some(e) = find(buf, CLOSE, gt) else { i = s; break };
        out.push(String::from_utf8_lossy(&buf[s..e + CLOSE.len()]).into_owned());
        i = e + CLOSE.len();
    }
    buf.drain(..i.min(buf.len()));
    out
}

fn reader(state: State) {
    let mut attempt = 0usize;
    loop {
        let (host, port, gen) = {
            let s = lock(&state);
            (s.settings.host.clone(), s.settings.port, s.conn_gen)
        };
        let addr = (host.as_str(), port).to_socket_addrs().ok().and_then(|mut a| a.next());
        match addr.ok_or("neispravna adresa".to_string()).and_then(|a| TcpStream::connect_timeout(&a, Duration::from_secs(3)).map_err(|e| e.to_string())) {
            Ok(sock) => {
                attempt = 0;
                {
                    let mut s = lock(&state);
                    s.sius_connected = true;
                    s.sius_error = None;
                    s.latest.clear(); // a restarted SiusRank may restart Version numbering
                    s.dirty.clear();
                }
                let err = read_stream(&state, sock, gen);
                let mut s = lock(&state);
                s.sius_connected = false;
                s.sius_error = err;
            }
            Err(e) => lock(&state).sius_error = Some(e),
        }
        let wait = BACKOFF[attempt.min(BACKOFF.len() - 1)];
        attempt += 1;
        for _ in 0..wait * 4 {
            if lock(&state).conn_gen != gen {
                break; // new host/port → retry now
            }
            thread::sleep(Duration::from_millis(250));
        }
    }
}

/// Reads until the connection drops (or host/port change). Returns the reason.
fn read_stream(state: &State, mut sock: TcpStream, gen: u64) -> Option<String> {
    let _ = sock.set_read_timeout(Some(Duration::from_secs(1)));
    let mut pending: Vec<u8> = Vec::new();
    let mut chunk = vec![0u8; 64 * 1024];
    loop {
        if lock(state).conn_gen != gen {
            return Some("promenjena adresa".into());
        }
        let n = match sock.read(&mut chunk) {
            Ok(0) => return Some("SiusRank je zatvorio vezu".into()),
            Ok(n) => n,
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => continue,
            Err(e) => return Some(e.to_string()),
        };
        let (dump, dump_path) = {
            let s = lock(state);
            (s.settings.dump, s.dump_path.clone())
        };
        if dump {
            append_dump(&dump_path, &chunk[..n]);
        }
        pending.extend_from_slice(&chunk[..n]);
        let msgs = split_odf(&mut pending);
        if pending.len() > MAX_PENDING {
            pending.clear();
        }
        if msgs.is_empty() {
            continue;
        }
        let mut s = lock(state);
        s.last_msg_at = Some(now());
        for xml in msgs {
            s.messages += 1;
            let head_end = xml.find('>').unwrap_or(xml.len());
            let head = &xml[..head_end];
            let Some(code) = unit_key(&xml) else { continue };
            let version = attr(head, "Version").and_then(|v| v.parse().ok()).unwrap_or(0i64);
            if s.latest.get(&code).is_some_and(|(v, _)| *v > version) {
                continue; // stale / out of order
            }
            s.latest.insert(code.clone(), (version, xml));
            s.dirty.insert(code);
        }
    }
}

fn append_dump(path: &PathBuf, bytes: &[u8]) {
    if fs::metadata(path).map(|m| m.len()).unwrap_or(0) > MAX_DUMP {
        return;
    }
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = f.write_all(bytes);
    }
}

// ── SiusRank MQTT broker (subscribe-only) ───────────────────────────────────
// Minimal MQTT 3.1.1 client: CONNECT, one SUBSCRIBE at QoS 0, PINGREQ. It never sends PUBLISH, so it cannot
// change anything in SiusRank; its own client id never collides with SiusRank's clients (a duplicate id would
// kick the other client off the broker).

fn mqtt_str(out: &mut Vec<u8>, s: &str) {
    out.extend_from_slice(&(s.len() as u16).to_be_bytes());
    out.extend_from_slice(s.as_bytes());
}

fn mqtt_packet(kind: u8, body: &[u8]) -> Vec<u8> {
    let mut out = vec![kind];
    let mut len = body.len();
    loop {
        let mut b = (len % 128) as u8;
        len /= 128;
        if len > 0 {
            b |= 0x80;
        }
        out.push(b);
        if len == 0 {
            break;
        }
    }
    out.extend_from_slice(body);
    out
}

/// One complete packet (first byte, body) from the front of the buffer, or None if it has not fully arrived.
fn mqtt_take(buf: &mut Vec<u8>) -> Result<Option<(u8, Vec<u8>)>, String> {
    let (mut len, mut mult, mut i) = (0usize, 1usize, 1usize);
    loop {
        let Some(&b) = buf.get(i) else { return Ok(None) };
        len += (b & 0x7f) as usize * mult;
        i += 1;
        if b & 0x80 == 0 {
            break;
        }
        mult *= 128;
        if i > 4 {
            return Err("neispravan MQTT paket".into());
        }
    }
    if len > MQTT_MAX_PACKET {
        return Err("prevelik MQTT paket".into());
    }
    if buf.len() < i + len {
        return Ok(None);
    }
    let kind = buf[0];
    let body = buf[i..i + len].to_vec();
    buf.drain(..i + len);
    Ok(Some((kind, body)))
}

/// PUBLISH body → (topic, payload); gzip payloads (SiusRank compresses everything) are unpacked.
fn mqtt_publish(flags: u8, body: &[u8]) -> Option<(String, Vec<u8>)> {
    let tlen = u16::from_be_bytes([*body.first()?, *body.get(1)?]) as usize;
    let topic = String::from_utf8_lossy(body.get(2..2 + tlen)?).into_owned();
    let start = 2 + tlen + if (flags >> 1) & 3 > 0 { 2 } else { 0 }; // packet id only for QoS > 0
    let payload = body.get(start..)?;
    if payload.starts_with(&[0x1f, 0x8b]) {
        let mut out = Vec::new();
        GzDecoder::new(payload).take(MQTT_MAX_PACKET as u64 * 8).read_to_end(&mut out).ok()?;
        return Some((topic, out));
    }
    Some((topic, payload.to_vec()))
}

/// Competition shots in one lane view, by shot number, reduced to what the site needs. Sighters never count.
fn lane_shots(v: &Value) -> Vec<(u64, Value)> {
    if v["IsSighting"].as_bool() == Some(true) {
        return Vec::new();
    }
    let group = v["ShotsInGroup"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    group
        .iter()
        .chain(std::iter::once(&v["SelectedShot"]))
        .filter_map(|s| {
            let n = s["ShotNumber"].as_u64().filter(|n| (1..=200).contains(n))?;
            let keep = ["ShotNumber", "Scores", "XCoordinateInM", "YCoordinateInM", "TimeStamp", "InnerTen"];
            Some((n, keep.iter().map(|k| (k.to_string(), s[*k].clone())).collect::<serde_json::Map<_, _>>().into()))
        })
        .collect()
}

/// Key of a live lane view: one per shooter per phase, so every relay of the day stays (lanes get reused).
fn lane_key(v: &Value) -> Option<String> {
    let bib = v["User"]["MemberId"].as_str()?.trim();
    if bib.is_empty() {
        return None;
    }
    Some(format!("{}|{}", v["ExerciseId"].as_str().unwrap_or(""), bib))
}

fn mqtt_reader(state: State) {
    let mut attempt = 0usize;
    loop {
        let (host, port, gen) = {
            let s = lock(&state);
            (s.settings.host.clone(), s.settings.mqtt_port, s.conn_gen)
        };
        if port == 0 {
            {
                let mut s = lock(&state);
                s.mqtt_connected = false;
                s.mqtt_error = Some("isključeno".into());
            }
            thread::sleep(Duration::from_secs(1));
            continue;
        }
        let addr = (host.as_str(), port).to_socket_addrs().ok().and_then(|mut a| a.next());
        let err = match addr.ok_or("neispravna adresa".to_string()).and_then(|a| TcpStream::connect_timeout(&a, Duration::from_secs(3)).map_err(|e| e.to_string())) {
            Ok(sock) => mqtt_session(&state, sock, gen, &mut attempt),
            Err(e) => e,
        };
        {
            let mut s = lock(&state);
            s.mqtt_connected = false;
            s.mqtt_error = Some(err);
        }
        let wait = BACKOFF[attempt.min(BACKOFF.len() - 1)];
        attempt += 1;
        for _ in 0..wait * 4 {
            if lock(&state).conn_gen != gen {
                break;
            }
            thread::sleep(Duration::from_millis(250));
        }
    }
}

/// Subscribes and reads until the broker drops us (or host/port change). Returns the reason.
fn mqtt_session(state: &State, mut sock: TcpStream, gen: u64, attempt: &mut usize) -> String {
    let _ = sock.set_read_timeout(Some(Duration::from_secs(1)));
    let id = format!("shootermarkt-relay-{}-{}", std::process::id(), now());
    let mut connect = Vec::new();
    mqtt_str(&mut connect, "MQTT");
    connect.extend_from_slice(&[4, 0x02, 0, 30]); // 3.1.1, clean session, keep-alive 30 s
    mqtt_str(&mut connect, &id);
    let mut sub = vec![0, 1];
    mqtt_str(&mut sub, MQTT_TOPIC);
    sub.push(0); // QoS 0
    if let Err(e) = sock.write_all(&mqtt_packet(0x10, &connect)).and_then(|_| sock.write_all(&mqtt_packet(0x82, &sub))) {
        return e.to_string();
    }
    let mut buf = Vec::new();
    let mut chunk = vec![0u8; 64 * 1024];
    let mut last_ping = Instant::now();
    loop {
        if lock(state).conn_gen != gen {
            return "promenjena adresa".into();
        }
        if last_ping.elapsed() >= Duration::from_secs(20) {
            if let Err(e) = sock.write_all(&[0xc0, 0]) {
                return e.to_string();
            }
            last_ping = Instant::now();
        }
        match sock.read(&mut chunk) {
            Ok(0) => return "SiusRank MQTT je zatvorio vezu".into(),
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => continue,
            Err(e) => return e.to_string(),
        }
        loop {
            let (kind, body) = match mqtt_take(&mut buf) {
                Ok(Some(p)) => p,
                Ok(None) => break,
                Err(e) => return e,
            };
            match kind >> 4 {
                2 if body.get(1) != Some(&0) => return format!("broker odbio vezu (kod {:?})", body.get(1)),
                9 => {
                    *attempt = 0;
                    let mut s = lock(state);
                    s.mqtt_connected = true;
                    s.mqtt_error = None;
                }
                3 => {
                    let Some((_, payload)) = mqtt_publish(kind & 0x0f, &body) else { continue };
                    let Ok(mut view) = serde_json::from_slice::<Value>(&payload) else { continue };
                    let Some(key) = lane_key(&view) else { continue };
                    let shots = lane_shots(&view);
                    view["TargetsViewData"] = Value::Null; // the same shots again
                    let t = now();
                    let mut s = lock(state);
                    s.mqtt_msg_at = Some(t);
                    if s.lanes.get(&key).map(|l| &l.view) != Some(&view) {
                        let mut all = s.lanes.remove(&key).map(|l| l.shots).unwrap_or_default();
                        all.extend(shots);
                        s.lanes.insert(key.clone(), Lane { at: t, view, shots: all });
                        s.live_dirty.insert(key.clone());
                        s.lanes_dirty.insert(key);
                    }
                    if s.lanes.len() > MAX_LANES / 2 {
                        s.lanes.retain(|_, l| t - l.at < LANE_TTL);
                    }
                }
                _ => {} // CONNACK ok, SUBACK, PINGRESP
            }
        }
    }
}

// ── SiusData monitor port (listen-only) ─────────────────────────────────────
// SiusData pushes `_TYPE;laneIdx;lane;…` text lines to every client; a new client first gets the whole history.
// A slow reader could hold SiusData up, so the socket is always drained at once into a capped buffer.

/// Adds one line to its lane. Returns true when the site has something new for that lane.
fn sd_line(lanes: &mut HashMap<String, SdLane>, line: &str) -> Option<String> {
    let mut f = line.split(';');
    let kind = f.next()?;
    if !SD_TYPES.contains(&kind) {
        return None;
    }
    let lane = f.nth(1)?.trim();
    if lane.is_empty() || lane.len() > 8 || (!lanes.contains_key(lane) && lanes.len() >= SD_MAX_LANES) {
        return None;
    }
    let l = lanes.entry(lane.to_string()).or_default();
    if kind == "_NAME" {
        if l.name == line {
            return None; // same shooter announced again
        }
        l.name = line.to_string();
        l.lines.clear();
        return Some(lane.to_string());
    }
    l.lines.push_back(line.to_string());
    if l.lines.len() > SD_LANE_LINES {
        l.lines.pop_front();
    }
    Some(lane.to_string())
}

fn sd_reader(state: State) {
    let mut attempt = 0usize;
    loop {
        let (on, host, port, gen) = {
            let s = lock(&state);
            (s.settings.siusdata, s.settings.host.clone(), s.settings.siusdata_port, s.sd_gen)
        };
        if !on || port == 0 {
            {
                let mut s = lock(&state);
                s.sd_connected = false;
                s.sd_error = Some("isključeno".into());
                s.sd_lanes.clear();
                s.sd_dirty.clear();
            }
            attempt = 0;
            thread::sleep(Duration::from_millis(500));
            continue;
        }
        let addr = (host.as_str(), port).to_socket_addrs().ok().and_then(|mut a| a.next());
        let err = match addr.ok_or("neispravna adresa".to_string()).and_then(|a| TcpStream::connect_timeout(&a, Duration::from_secs(3)).map_err(|e| e.to_string())) {
            Ok(sock) => {
                attempt = 0;
                {
                    let mut s = lock(&state);
                    s.sd_connected = true;
                    s.sd_error = None;
                    s.sd_lanes.clear(); // SiusData sends the whole history again
                }
                sd_stream(&state, sock, gen)
            }
            Err(e) => e,
        };
        {
            let mut s = lock(&state);
            s.sd_connected = false;
            s.sd_error = Some(err);
        }
        let wait = BACKOFF[attempt.min(BACKOFF.len() - 1)];
        attempt += 1;
        for _ in 0..wait * 4 {
            if lock(&state).sd_gen != gen {
                break;
            }
            thread::sleep(Duration::from_millis(250));
        }
    }
}

/// Reads until SiusData drops us or the switch goes off (the socket closes at once). Returns the reason.
fn sd_stream(state: &State, mut sock: TcpStream, gen: u64) -> String {
    let _ = sock.set_read_timeout(Some(Duration::from_millis(500)));
    let mut pending: Vec<u8> = Vec::new();
    let mut chunk = vec![0u8; 64 * 1024];
    loop {
        if lock(state).sd_gen != gen {
            let _ = sock.shutdown(std::net::Shutdown::Both);
            return "isključeno".into();
        }
        let n = match sock.read(&mut chunk) {
            Ok(0) => return "SiusData je zatvorio vezu".into(),
            Ok(n) => n,
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => continue,
            Err(e) => return e.to_string(),
        };
        pending.extend_from_slice(&chunk[..n]);
        let Some(end) = pending.iter().rposition(|&b| b == b'\n') else {
            if pending.len() > MAX_PENDING {
                pending.clear();
            }
            continue;
        };
        let text = String::from_utf8_lossy(&pending[..=end]).into_owned();
        pending.drain(..=end);
        let mut s = lock(state);
        if s.settings.dump {
            append_dump(&s.sd_dump_path, text.as_bytes());
        }
        s.sd_msg_at = Some(now());
        for line in text.split('\n').map(|l| l.trim_end_matches('\r')).filter(|l| !l.is_empty()) {
            if line.starts_with("_SHOT;") {
                s.sd_shots += 1;
            }
            if let Some(lane) = sd_line(&mut s.sd_lanes, line) {
                s.sd_dirty.insert(lane);
            }
        }
    }
}

// ── push to shootermarkt.com ────────────────────────────────────────────────

pub fn client() -> reqwest::blocking::Client {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(60)) // server processes results before it answers
        .connect_timeout(Duration::from_secs(10))
        .build()
        .expect("http client")
}

/// Server error message from a JSON `{error}` body, else the HTTP status.
pub fn error_of(res: reqwest::blocking::Response) -> String {
    let status = res.status();
    res.json::<Value>().ok().and_then(|v| v["error"].as_str().map(str::to_string)).unwrap_or_else(|| format!("HTTP {status}"))
}

fn pusher(state: State) {
    let http = client();
    let mut last_full: Option<Instant> = None;
    let mut last_lanes: Option<Instant> = None;
    let mut last_push: Option<Instant> = None;
    let mut last_lanes_full: Option<Instant> = None;
    loop {
        thread::sleep(PUSH_EVERY);
        let (url, token, id, full, lanes_full, codes, lane_keys, sd_keys, body) = {
            let mut s = lock(&state);
            let Some(id) = s.settings.competition_id else { continue };
            if s.settings.token.is_empty() {
                continue;
            }
            let full = s.force_full || last_full.map_or(true, |t| t.elapsed() >= RESEND_ALL);
            let codes: Vec<String> = if full { s.latest.keys().cloned().collect() } else { s.dirty.iter().filter(|c| s.latest.contains_key(*c)).cloned().collect() };
            let lanes_full = s.force_full || last_lanes_full.map_or(true, |t| t.elapsed() >= LANES_FULL_EVERY);
            let lanes_due = lanes_full || last_lanes.map_or(true, |t| t.elapsed() >= LANES_EVERY);
            let lane_keys: Vec<String> = match (lanes_full, lanes_due) {
                (true, _) => s.lanes.keys().cloned().collect(),
                (false, true) => s.lanes_dirty.iter().filter(|k| s.lanes.contains_key(*k)).cloned().collect(),
                _ => Vec::new(),
            };
            let sd_keys: Vec<String> = match (lanes_full, lanes_due) {
                (true, _) => s.sd_lanes.keys().cloned().collect(),
                (false, true) => s.sd_dirty.iter().filter(|k| s.sd_lanes.contains_key(*k)).cloned().collect(),
                _ => Vec::new(),
            };
            if codes.is_empty() && lane_keys.is_empty() && sd_keys.is_empty() && !full && !lanes_full {
                continue;
            }
            if !full && !lanes_due {
                // Only ODF is waiting. With MQTT running it can wait for the next lanes push, unless a list became official.
                let urgent = !s.mqtt_connected || codes.iter().any(|c| s.latest.get(c).is_some_and(|(_, x)| x.contains("OFFICIAL")));
                let is_final = codes.iter().any(|c| is_final(c));
                if !(urgent || is_final) || last_push.is_some_and(|t| t.elapsed() < if is_final { FINAL_EVERY } else { ODF_EVERY }) {
                    continue;
                }
            }
            last_push = Some(Instant::now());
            s.dirty.clear(); // re-added below on failure; new data meanwhile re-marks itself
            if lanes_due {
                s.lanes_dirty.clear();
                s.sd_dirty.clear();
                last_lanes = Some(Instant::now());
            }
            s.force_full = false;
            let messages: Vec<&String> = codes.iter().filter_map(|c| s.latest.get(c).map(|(_, x)| x)).collect();
            let limit = if lanes_full { usize::MAX } else { RECENT_SHOTS };
            let lanes: Vec<String> = lane_keys.iter().filter_map(|k| s.lanes.get(k).map(|l| l.message(limit))).take(MAX_LANES).collect();
            let sd: Vec<String> = if s.settings.siusdata {
                sd_keys.iter().filter_map(|k| s.sd_lanes.get(k).map(|l| std::iter::once(&l.name).chain(&l.lines).cloned().collect::<Vec<_>>().join("\n"))).take(MAX_LANES).collect()
            } else {
                Vec::new()
            };
            let body = serde_json::to_vec(&serde_json::json!({ "competitionId": id, "messages": messages, "lanes": lanes, "sdLanes": sd })).unwrap_or_default();
            (format!("{}/api/relay/ingest", s.settings.server.trim_end_matches('/')), s.settings.token.clone(), id, full, lanes_full, codes, lane_keys, sd_keys, body)
        };

        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        let gz = gz.write_all(&body).and_then(|_| gz.finish());
        let result = gz.map_err(|e| e.to_string()).and_then(|bytes| {
            http.post(&url)
                .bearer_auth(&token)
                .header("content-type", "application/json")
                .header("content-encoding", "gzip")
                .body(bytes)
                .send()
                .map_err(|e| e.to_string())
        });

        let mut s = lock(&state);
        if s.settings.competition_id != Some(id) {
            continue; // competition changed mid-request: that reply is stale
        }
        match result {
            Ok(res) if res.status().is_success() => {
                if full {
                    last_full = Some(Instant::now());
                }
                if lanes_full {
                    last_lanes_full = Some(Instant::now());
                }
                s.push_ok_at = Some(now());
                s.push_error = None;
                if let Ok(v) = res.json::<Value>() {
                    s.live_ms = v["liveMs"].as_u64().unwrap_or(LIVE_IDLE_MS);
                    s.server = v;
                }
            }
            Ok(res) => {
                s.dirty.extend(codes);
                s.lanes_dirty.extend(lane_keys);
                s.sd_dirty.extend(sd_keys);
                s.push_error = Some(error_of(res));
            }
            Err(e) => {
                s.dirty.extend(codes);
                s.lanes_dirty.extend(lane_keys);
                s.sd_dirty.extend(sd_keys);
                s.push_error = Some(format!("nema veze sa sajtom: {e}"));
            }
        }
    }
}

/// Fast path: shots fired since the last send go straight to the people watching, at the pace the server asks for.
/// Best effort and separate from pusher(): whatever is lost here still reaches the site with the next full push.
fn live_pusher(state: State) {
    let http = reqwest::blocking::Client::builder().timeout(Duration::from_secs(5)).build().expect("http client");
    let mut last = Instant::now();
    loop {
        thread::sleep(Duration::from_millis(200));
        let (url, token, body) = {
            let mut s = lock(&state);
            if last.elapsed() < Duration::from_millis(s.live_ms.clamp(1_000, 60_000)) || s.live_dirty.is_empty() {
                continue;
            }
            let Some(id) = s.settings.competition_id.filter(|_| !s.settings.token.is_empty()) else { continue };
            let keys = std::mem::take(&mut s.live_dirty);
            let lanes: Vec<String> = keys.iter().filter_map(|k| s.lanes.get(k).map(|l| l.message(LIVE_SHOTS))).take(MAX_LANES).collect();
            let body = serde_json::to_vec(&serde_json::json!({ "competitionId": id, "lanes": lanes })).unwrap_or_default();
            (format!("{}/api/relay/live", s.settings.server.trim_end_matches('/')), s.settings.token.clone(), body)
        };
        last = Instant::now();
        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        let Ok(bytes) = gz.write_all(&body).and_then(|_| gz.finish()) else { continue };
        let reply = http.post(&url).bearer_auth(&token).header("content-type", "application/json").header("content-encoding", "gzip").body(bytes).send();
        let ms = match reply {
            Ok(r) if r.status().is_success() => r.json::<Value>().ok().and_then(|v| v["liveMs"].as_u64()),
            _ => None, // older site, no network: slow down
        };
        lock(&state).live_ms = ms.unwrap_or(LIVE_IDLE_MS);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_any_framing_and_keeps_partial_tail() {
        let mut buf = b"\x00\x00\x01junk<OdfBody DocumentType=\"DT_RESULT\" DocumentCode=\"A\" Version=\"3\"><x/></OdfBody>\r\nKEEPALIVE<OdfBody DocumentType=\"DT_X\"/><OdfB".to_vec();
        let msgs = split_odf(&mut buf);
        assert_eq!(msgs.len(), 2);
        assert_eq!(attr(&msgs[0], "Version"), Some("3"));
        assert_eq!(buf, b"<OdfB");
        buf.extend_from_slice(b"ody DocumentCode=\"B\">");
        assert!(split_odf(&mut buf).is_empty()); // body not closed yet
        buf.extend_from_slice(b"</OdfBody>");
        let msgs = split_odf(&mut buf);
        assert_eq!(msgs.len(), 1);
        assert_eq!(attr(&msgs[0], "DocumentCode"), Some("B"));
        assert!(buf.is_empty());
    }

    #[test]
    fn mqtt_framing_publish_and_lane_key() {
        let json = r#"{"ExerciseId":"e1","User":{"MemberId":"1901"},"ShootTotal":["99.0"]}"#;
        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(json.as_bytes()).unwrap();
        let mut body = Vec::new();
        mqtt_str(&mut body, "siusrank/exerciseviewdata/lane_016");
        body.extend_from_slice(&gz.finish().unwrap());
        let mut big = vec![b'x'; 300]; // two-byte remaining length
        big.splice(0..0, [0u8, 1, b't']);
        let mut buf = [mqtt_packet(0x30, &body), mqtt_packet(0x30, &big), vec![0x30]].concat();

        let (kind, b) = mqtt_take(&mut buf).unwrap().unwrap();
        let (topic, payload) = mqtt_publish(kind & 0x0f, &b).unwrap();
        assert_eq!(topic, "siusrank/exerciseviewdata/lane_016");
        assert_eq!(lane_key(&serde_json::from_slice(&payload).unwrap()).as_deref(), Some("e1|1901"));
        let (_, b) = mqtt_take(&mut buf).unwrap().unwrap();
        assert_eq!(b.len(), 303);
        assert!(mqtt_take(&mut buf).unwrap().is_none()); // partial packet stays
        assert_eq!(buf, vec![0x30]);
        assert_eq!(lane_key(&serde_json::json!({"ExerciseId":"e1","User":{"MemberId":" "}})), None);
        assert!(mqtt_take(&mut vec![0x30, 0xff, 0xff, 0xff, 0xff, 0x01]).is_err());
    }

    #[test]
    fn lane_shots_collect_series_without_sighters() {
        let view = |from: u64, sighting: bool| {
            let shots: Vec<Value> = (from..from + 10).map(|n| serde_json::json!({"ShotNumber": n, "Scores": ["10.1"], "Id": "x"})).collect();
            serde_json::json!({"IsSighting": sighting, "ShotsInGroup": shots, "SelectedShot": null})
        };
        let mut lane = Lane { at: 0, view: view(11, false), shots: BTreeMap::new() };
        for v in [view(1, true), view(1, false), view(11, false), view(21, false)] {
            lane.shots.extend(lane_shots(&v));
        }
        assert!(lane_shots(&view(1, true)).is_empty());
        let sent = |limit| serde_json::from_str::<Value>(&lane.message(limit)).unwrap()["RelayShots"].as_array().unwrap().clone();
        assert_eq!((sent(usize::MAX).len(), sent(20).len()), (30, 20));
        assert_eq!(sent(20)[0]["ShotNumber"], 11);
        assert_eq!(sent(20)[0]["Id"], Value::Null);
    }

    #[test]
    fn siusdata_lanes_reset_on_new_shooter() {
        let mut lanes = HashMap::new();
        assert_eq!(sd_line(&mut lanes, "_TOTL;0;1;0;103;T;0").as_deref(), None);
        assert_eq!(sd_line(&mut lanes, "_NAME;0;1;0;101;A").as_deref(), Some("1"));
        assert_eq!(sd_line(&mut lanes, "_SHOT;0;1;0;60;2;t;3;1;0;10;100").as_deref(), Some("1"));
        assert_eq!(sd_line(&mut lanes, "_NAME;0;1;0;101;A"), None); // repeated: shots stay
        assert_eq!(lanes["1"].lines.len(), 1);
        sd_line(&mut lanes, "_NAME;0;1;0;102;B");
        assert_eq!((lanes["1"].lines.len(), lanes["1"].name.as_str()), (0, "_NAME;0;1;0;102;B"));
        for _ in 0..SD_LANE_LINES + 5 {
            sd_line(&mut lanes, "_SHOT;0;1;0;60;2;t;3;1;0;10;100");
        }
        assert_eq!(lanes["1"].lines.len(), SD_LANE_LINES);
        assert_eq!(sd_line(&mut lanes, "_SHOT;0;").as_deref(), None);
    }

    #[test]
    fn siusdata_listens_only_and_switch_closes_at_once() {
        use std::net::TcpListener;
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let state: State = Arc::new(Mutex::new(Shared::default()));
        {
            let mut s = lock(&state);
            s.settings.host = "127.0.0.1".into();
            s.settings.siusdata = true;
            s.settings.siusdata_port = port;
        }
        let r = state.clone();
        thread::spawn(move || sd_reader(r));
        let (mut sock, _) = server.accept().unwrap();
        // split mid-line, CRLF, an unused type
        sock.write_all(b"_NAME;0;3;0;101;A\r\n_TOTL;0;3;0;103;T;0\r\n_SHOT;0;3;0;60;5;t;3;1;0;9;99;0;1;0;0;900\r\n_SHO").unwrap();
        sock.write_all(b"T;0;3;0;60;6;t;3;1;0;9;97;0;2;0;0;900\r\n").unwrap();
        let wait = |f: &dyn Fn(&Shared) -> bool| {
            for _ in 0..40 {
                if f(&lock(&state)) {
                    return true;
                }
                thread::sleep(Duration::from_millis(50));
            }
            false
        };
        assert!(wait(&|s| s.sd_lanes.get("3").is_some_and(|l| l.lines.len() == 2)));
        {
            let s = lock(&state);
            assert_eq!((s.sd_shots, s.sd_lanes["3"].name.as_str(), s.sd_connected), (2, "_NAME;0;3;0;101;A", true));
            assert!(s.sd_dirty.contains("3"));
        }
        // switch off: the relay hangs up, never having sent anything
        {
            let mut s = lock(&state);
            let mut next = s.settings.clone();
            next.siusdata = false;
            s.sd_gen += 1;
            s.settings = next;
        }
        let _ = sock.set_read_timeout(Some(Duration::from_secs(3)));
        let mut buf = [0u8; 16];
        assert_eq!(sock.read(&mut buf).unwrap(), 0);
        assert!(wait(&|s| !s.sd_connected && s.sd_lanes.is_empty()));
    }

    #[test]
    fn keys_rankings_by_extended_header() {
        let doc = |pt: &str, group: &str, relay: &str| format!(
            "<OdfBody DocumentCode=\"SHW???999\" DocumentType=\"DT_RT_CUMULATIVE_RESULT\" Version=\"1\"><Competition>\
             <ExtendedHeader EventCode=\"ARW\" ActivePhase=\"Qualification\" CurrentShooterGroup=\"{group}\" ProductType=\"{pt}\" />\
             <UnitInfos><UnitInfo Type=\"UI_SH\" Code=\"SH_RELAY\" Value=\"{relay}\" /></UnitInfos>\
             <CumulativeResult Rank=\"1\"><ExtendedResult Code=\"SH_RELAY\" Value=\"3\" /></CumulativeResult></Competition></OdfBody>"
        );
        assert_eq!(unit_key(&doc("IndividualResults", "U18", "0")).as_deref(), Some("ARW|Qualification|U18|IndividualResults||0"));
        assert_ne!(unit_key(&doc("IndividualResults", "U18", "0")), unit_key(&doc("IndividualResults", "U16", "0")));
        assert_ne!(unit_key(&doc("IndividualResults", "U18", "0")), unit_key(&doc("IndividualResults", "U18", "1")));
        assert_eq!(unit_key(&doc("TeamResults", "Regulars", "0")), None);
        let mixed = doc("TeamResults", "Regulars", "0").replace("<ExtendedHeader ", "<ExtendedHeader EventUnitName=\"10m AIR RIFLE MIXED TEAM\" ");
        assert_eq!(unit_key(&mixed).as_deref(), Some("ARW|Qualification|Regulars|TeamResults||0"));
        assert!(is_final("APMT|Finals|Regulars|TeamResults||0") && !is_final("APMT|Qualification|Finals|x||0"));
        assert_eq!(unit_key("<OdfBody DocumentType=\"DT_START_LIST\"><ExtendedHeader EventCode=\"ARW\" /></OdfBody>"), None);
    }
}
