//! 桌面版的共享服务（局域网 / 外网 / 画面同步）。
//!
//! 网页版的共享由开发服务器提供（apps/web/share-plugin.ts），桌面版没有那个服务器，
//! 所以在这里内置一个：开启共享后监听 0.0.0.0，把打包在程序里的网页发给访客，
//! 并提供和网页版一样的接口：
//!
//! - GET  /__shibalens/share                  共享状态（访客看到的 isHost 永远是 false）
//! - GET  /__shibalens/presence?id=&name=     在线列表 + 画面同步（SSE 长连接）
//! - POST /__shibalens/presence/update        {"id","name","model"}
//! - POST /__shibalens/sync                   {"from","patch"} 访客的画面变化
//! - POST /__shibalens/presence/activity      {"id"} 有人在操作（头像亮起来）
//! - POST /__shibalens/auth                   {"code"} 访客输入 6 位访问密码，通过后发一个 Cookie
//! - GET  /__shibalens/shared/<id>/<文件名>   主机共享出来的模型文件
//! - 其他路径                                 打包在程序里的网页
//!
//! 主机（桌面窗口本身）不走 HTTP，用 Tauri 命令和事件（share-presence / share-sync / share-sync-state）。
//! 服务和 cloudflared 隧道都属于这个进程：关闭 ShibaLens，共享就结束了。
//!
//! 外网访问用 Cloudflare 的 cloudflared（Apache-2.0）。不打包进安装包（大多数人用不到，单个文件 20～55 MB）：
//! 第一次点「开启外网访问」时从 GitHub 官方发布页下载固定版本，校验 SHA256 后放到程序的数据目录；
//! 电脑上已经装了 cloudflared 的直接用。
//!
//! 访问密码默认开启：每次开启共享随机生成 6 位数字，停止共享后作废。没通过的访客拿不到在线列表、
//! 画面同步和共享的模型；同一个 IP 连续输错 5 次锁定 1 分钟。

use std::{
    collections::{hash_map::RandomState, HashMap, HashSet, VecDeque},
    path::{Path as FsPath, PathBuf},
    convert::Infallible,
    hash::{BuildHasher, Hasher},
    io::{BufRead, BufReader, Read},
    net::{IpAddr, SocketAddr},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{
    body::Bytes,
    extract::{ConnectInfo, Path, Query, State},
    http::{header, HeaderMap, StatusCode, Uri},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{get, post},
    Json, Router,
};
use futures_util::stream::{self, Stream, StreamExt};
use sha2::{Digest, Sha256};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{broadcast, oneshot};

/// 优先用固定端口（二维码、收藏的地址下次还能用），都被占用时让系统分配
const PREFERRED_PORTS: std::ops::RangeInclusive<u16> = 8765..=8775;
const MAX_SHARED_MODELS: usize = 4;
const COOKIE: &str = "shibalens_share";
const MAX_FAILURES: u32 = 5;
const LOCK_MS: u64 = 60_000;
/// 这么久还没连上 Cloudflare 就算失败（网络拦截时 cloudflared 会一直重试，不会自己退出）
const TUNNEL_TIMEOUT: Duration = Duration::from_secs(90);

#[derive(Clone)]
enum Push {
    Presence,
    Sync(Value),
    SyncState,
    /// 有人在操作：{"id": 访客 id}
    Activity(Value),
    /// 访问密码的要求变了：没通过的连接要断开
    Access,
    /// 共享关闭：结束所有长连接
    Close,
}

#[derive(Clone)]
struct Client {
    id: String,
    name: String,
    via: &'static str,
    ip: String,
    user_agent: String,
    connected_at: u64,
    model: Option<String>,
}

impl Client {
    /// 主机能看到全部细节
    fn full(&self) -> Value {
        json!({
            "id": self.id, "name": self.name, "via": self.via, "connectedAt": self.connected_at,
            "ip": self.ip, "userAgent": self.user_agent, "model": self.model,
        })
    }
    /// 访客之间只看到名字、头像和接入方式
    fn limited(&self) -> Value {
        json!({ "id": self.id, "name": self.name, "via": self.via, "connectedAt": self.connected_at })
    }
}

struct Tunnel {
    /// off / installing / starting / on / error / missing
    state: &'static str,
    url: Option<String>,
    error: Option<String>,
    child: Option<Child>,
    /// 自动安装 cloudflared 时的下载进度（字节）
    received: u64,
    total: u64,
    /// cloudflared 最近一条警告 / 错误（启动时显示在面板上，失败时帮助判断原因）
    detail: Option<String>,
    /// 每次启动 / 停止加一，旧进程的输出不再影响状态
    generation: u64,
}

struct SharedModel {
    files: HashMap<String, (Bytes, String)>,
}

struct Inner {
    /// 0 = 共享没开
    port: u16,
    shutdown: Option<oneshot::Sender<()>>,
    tunnel: Tunnel,
    shared: VecDeque<(String, SharedModel)>,
    clients: HashMap<u64, Client>,
    next_conn: u64,
    /// 主机本人（桌面窗口）
    host: Client,
    sync_enabled: bool,
    snapshot: Map<String, Value>,
    access_required: bool,
    code: String,
    /// 访问密码通过后发的令牌，停止共享时清空
    tokens: HashSet<String>,
    /// IP → (连续输错次数, 锁定到什么时候)
    failures: HashMap<String, (u32, u64)>,
}

pub struct Share {
    inner: Mutex<Inner>,
    tx: broadcast::Sender<Push>,
}

#[derive(Clone)]
struct Ctx {
    app: AppHandle,
    share: Arc<Share>,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn random_id() -> String {
    let mut out = String::new();
    for _ in 0..2 {
        let mut h = RandomState::new().build_hasher();
        h.write_u128(SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out
}

fn new_code() -> String {
    let mut h = RandomState::new().build_hasher();
    h.write_u128(SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
    format!("{:06}", h.finish() % 1_000_000)
}

/// 比较密码时不因为前几位对了就提前返回
fn same_code(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn cookie_token(headers: &HeaderMap) -> String {
    for value in headers.get_all(header::COOKIE) {
        for part in value.to_str().unwrap_or("").split(';') {
            if let Some((k, v)) = part.trim().split_once('=') {
                if k == COOKIE {
                    return v.to_string();
                }
            }
        }
    }
    String::new()
}

/// 访客的真实 IP：经隧道进来的看 Cloudflare 头，其余看连接地址
fn client_ip(headers: &HeaderMap, addr: &SocketAddr) -> String {
    headers
        .get("cf-connecting-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .unwrap_or_else(|| addr.ip().to_canonical().to_string())
}

fn truncate(s: &str, max: usize) -> String {
    s.trim().chars().take(max).collect()
}

fn is_virtual_nic(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [
        "tun",
        "tap",
        "utun",
        "wg",
        "wireguard",
        "tailscale",
        "zerotier",
        "clash",
        "singbox",
        "mihomo",
        "vethernet",
        "wsl",
        "hyper-v",
        "docker",
        "br-",
        "veth",
        "virbr",
        "vbox",
        "vmware",
        "vmnet",
        "npcap",
        "loopback",
        "hamachi",
        "radmin",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

fn lan_score(name: &str, v4: std::net::Ipv4Addr) -> u32 {
    let mut score = if is_virtual_nic(name) { 100 } else { 0 };
    let [a, b, _, _] = v4.octets();
    score += if a == 192 && b == 168 {
        0
    } else if a == 10 {
        1
    } else if a == 172 && (16..=31).contains(&b) {
        2
    } else if a == 100 && (64..=127).contains(&b) {
        80
    } else {
        10
    };
    score
}

/// 本机的局域网 IPv4 地址（真实局域网网卡优先，虚拟 / 代理网卡排后面）
fn lan_addresses() -> Vec<String> {
    let mut best: HashMap<String, u32> = HashMap::new();
    if let Ok(list) = local_ip_address::list_afinet_netifas() {
        for (name, ip) in list {
            if let IpAddr::V4(v4) = ip {
                if v4.is_loopback() || v4.is_link_local() || v4.is_unspecified() {
                    continue;
                }
                let s = v4.to_string();
                let score = lan_score(&name, v4);
                best.entry(s)
                    .and_modify(|prev| {
                        if score < *prev {
                            *prev = score;
                        }
                    })
                    .or_insert(score);
            }
        }
    }
    let mut pairs: Vec<(String, u32)> = best.into_iter().collect();
    pairs.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
    pairs.into_iter().map(|(ip, _)| ip).collect()
}

/// 文件名放进 URL 路径：保留字母数字和 -_.~，其余按 UTF-8 百分号编码
fn encode_path_segment(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// cloudflared 输出里的临时域名（https://xxx.trycloudflare.com）
fn find_tunnel_url(line: &str) -> Option<String> {
    let start = line.find("https://")?;
    let rest = &line[start..];
    let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '.' || c == ':' || c == '/')).unwrap_or(rest.len());
    let url = rest[..end].trim_end_matches('/');
    (url.ends_with(".trycloudflare.com") && !url.starts_with("https://api.")).then(|| url.to_string())
}

impl Share {
    pub fn new() -> Arc<Self> {
        let (tx, _) = broadcast::channel(256);
        Arc::new(Share {
            tx,
            inner: Mutex::new(Inner {
                port: 0,
                shutdown: None,
                tunnel: Tunnel { state: "off", url: None, error: None, child: None, received: 0, total: 0, detail: None, generation: 0 },
                shared: VecDeque::new(),
                clients: HashMap::new(),
                next_conn: 0,
                host: Client {
                    id: String::new(),
                    name: String::new(),
                    via: "host",
                    ip: "127.0.0.1".into(),
                    user_agent: "ShibaLens Desktop".into(),
                    connected_at: now_ms(),
                    model: None,
                },
                sync_enabled: false,
                snapshot: Map::new(),
                access_required: true,
                code: new_code(),
                tokens: HashSet::new(),
                failures: HashMap::new(),
            }),
        })
    }

    /// 在线列表：主机在最前，同一个访客开多个标签页只算一个
    fn presence(&self, full: bool) -> Value {
        let inner = self.inner.lock().unwrap();
        if inner.port == 0 {
            return json!([]);
        }
        let mut by_id: HashMap<&str, &Client> = HashMap::new();
        for c in inner.clients.values() {
            match by_id.get(c.id.as_str()) {
                Some(prev) if prev.connected_at <= c.connected_at => {}
                _ => {
                    by_id.insert(c.id.as_str(), c);
                }
            }
        }
        let mut list: Vec<&Client> = by_id.into_values().collect();
        list.sort_by_key(|c| c.connected_at);
        let host = (!inner.host.id.is_empty()).then_some(&inner.host);
        let all = host.into_iter().chain(list.into_iter().filter(|c| c.id != inner.host.id));
        Value::Array(all.map(|c| if full { c.full() } else { c.limited() }).collect())
    }

    fn notify_presence(&self, app: &AppHandle) {
        let _ = self.tx.send(Push::Presence);
        let _ = app.emit("share-presence", self.presence(true));
    }

    fn sync_state(&self) -> Value {
        let inner = self.inner.lock().unwrap();
        json!({ "enabled": inner.sync_enabled, "snapshot": Value::Object(inner.snapshot.clone()) })
    }

    /// 访客有没有通过访问密码
    fn token_ok(&self, token: &str) -> bool {
        let inner = self.inner.lock().unwrap();
        !inner.access_required || inner.tokens.contains(token)
    }

    fn authorized(&self, headers: &HeaderMap) -> bool {
        self.token_ok(&cookie_token(headers))
    }

    /// is_host：主机看得到密码；访客（guest_ok = 自己通过了没有）只知道要不要密码
    fn info(&self, is_host: bool) -> Value {
        self.info_for(is_host, false)
    }

    fn info_for(&self, is_host: bool, guest_ok: bool) -> Value {
        let inner = self.inner.lock().unwrap();
        let access = if is_host {
            json!({ "required": inner.access_required, "code": inner.code })
        } else {
            json!({ "required": inner.access_required, "ok": guest_ok })
        };
        let running = inner.port != 0;
        let lan: Vec<String> = if running { lan_addresses().iter().map(|ip| format!("http://{ip}:{}/", inner.port)).collect() } else { vec![] };
        json!({
            "mode": "desktop",
            "running": running,
            "port": inner.port,
            "lan": lan,
            "isHost": is_host,
            "tunnel": {
                "state": inner.tunnel.state, "url": inner.tunnel.url, "error": inner.tunnel.error,
                "received": inner.tunnel.received, "total": inner.tunnel.total, "detail": inner.tunnel.detail,
            },
            "sync": inner.sync_enabled,
            "access": access,
        })
    }

    /// 关掉 cloudflared（停止共享、程序退出时都会调用）
    pub fn stop_tunnel(&self) {
        let mut inner = self.inner.lock().unwrap();
        inner.tunnel.generation += 1;
        if let Some(mut child) = inner.tunnel.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        inner.tunnel.state = "off";
        inner.tunnel.url = None;
        inner.tunnel.error = None;
        inner.tunnel.received = 0;
        inner.tunnel.total = 0;
        inner.tunnel.detail = None;
    }

    /// 开启外网访问：先用下载过的 cloudflared，其次用电脑上装好的，都没有就自动安装
    fn start_tunnel(self: &Arc<Self>, bin_dir: Option<PathBuf>) {
        {
            let inner = self.inner.lock().unwrap();
            if inner.port == 0 || inner.tunnel.child.is_some() || inner.tunnel.state == "installing" {
                return;
            }
        }
        let installed = bin_dir.as_ref().map(|d| d.join(cloudflared::FILE_NAME)).filter(|p| p.is_file());
        if let Some(path) = installed {
            self.spawn_tunnel(path.as_os_str());
            return;
        }
        let system = if cfg!(windows) { "cloudflared.exe" } else { "cloudflared" };
        if self.spawn_tunnel(system.as_ref()) {
            return;
        }
        match (bin_dir, cloudflared::DOWNLOAD) {
            (Some(dir), Some(download)) => self.install_and_start(dir, download),
            _ => {
                // 没有现成安装包的平台（例如 ARM 的 Linux）：提示手动安装
                let mut inner = self.inner.lock().unwrap();
                inner.tunnel.state = "missing";
            }
        }
    }

    /// 启动 cloudflared；程序不存在时返回 false（状态不变，调用方决定要不要自动安装）
    fn spawn_tunnel(self: &Arc<Self>, program: &std::ffi::OsStr) -> bool {
        let mut inner = self.inner.lock().unwrap();
        if inner.port == 0 {
            return true;
        }
        inner.tunnel.generation += 1;
        let generation = inner.tunnel.generation;
        let mut cmd = Command::new(program);
        // 用 http2（TCP）连 Cloudflare：默认的 QUIC 走 UDP，在国内和很多公司网络里会被拦截或限速，
        // cloudflared 会一直重试、迟迟连不上
        cmd.args(["tunnel", "--no-autoupdate", "--protocol", "http2", "--url", &format!("http://127.0.0.1:{}", inner.port)])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // 从访达 / 程序坞启动时 PATH 很短，补上 Homebrew 的安装位置
        #[cfg(not(windows))]
        cmd.env("PATH", format!("{}:/usr/local/bin:/opt/homebrew/bin", std::env::var("PATH").unwrap_or_default()));
        // Windows 上不要弹出命令行窗口
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        match cmd.spawn() {
            Ok(mut child) => {
                let outputs: Vec<Box<dyn Read + Send>> = [
                    child.stdout.take().map(|o| Box::new(o) as Box<dyn Read + Send>),
                    child.stderr.take().map(|e| Box::new(e) as Box<dyn Read + Send>),
                ]
                .into_iter()
                .flatten()
                .collect();
                inner.tunnel = Tunnel { state: "starting", url: None, error: None, child: Some(child), received: 0, total: 0, detail: None, generation };
                drop(inner);
                for out in outputs {
                    self.watch_tunnel(generation, out);
                }
                self.tunnel_timeout(generation);
                true
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
            Err(e) => {
                inner.tunnel.state = "error";
                inner.tunnel.error = Some(e.to_string());
                true
            }
        }
    }

    /// 下载、校验、安装 cloudflared，装好后接着开启外网访问。期间关掉外网访问会取消安装。
    fn install_and_start(self: &Arc<Self>, dir: PathBuf, download: cloudflared::Download) {
        let generation = {
            let mut inner = self.inner.lock().unwrap();
            inner.tunnel.generation += 1;
            inner.tunnel.state = "installing";
            inner.tunnel.url = None;
            inner.tunnel.error = None;
            inner.tunnel.received = 0;
            inner.tunnel.total = download.size;
            inner.tunnel.generation
        };
        let share = self.clone();
        tauri::async_runtime::spawn(async move {
            let result = cloudflared::install(&dir, &download, |received, total| {
                let mut inner = share.inner.lock().unwrap();
                if inner.tunnel.generation != generation {
                    return false;
                }
                inner.tunnel.received = received;
                inner.tunnel.total = total;
                true
            })
            .await;
            let current = share.inner.lock().unwrap().tunnel.generation == generation;
            if !current {
                return; // 安装过程中关掉了外网访问
            }
            match result {
                Ok(path) => {
                    if !share.spawn_tunnel(path.as_os_str()) {
                        let mut inner = share.inner.lock().unwrap();
                        inner.tunnel.state = "error";
                        inner.tunnel.error = Some("cloudflared was installed but could not be started".into());
                    }
                }
                Err(e) => {
                    let mut inner = share.inner.lock().unwrap();
                    inner.tunnel.state = "error";
                    inner.tunnel.error = Some(e);
                }
            }
        });
    }

    /// 读 cloudflared 的输出：找到临时域名，等连接注册到 Cloudflare 后才算可以访问
    fn watch_tunnel(self: &Arc<Self>, generation: u64, out: Box<dyn Read + Send>) {
        let share = self.clone();
        std::thread::spawn(move || {
            // 按字节读行再宽松地转成文字：一行不是 UTF-8 也不会让读取中断（中断的话状态会一直卡在「正在开启」）
            let mut reader = BufReader::new(out);
            let mut buf = Vec::new();
            loop {
                buf.clear();
                match reader.read_until(b'\n', &mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
                let line = String::from_utf8_lossy(&buf);
                let line = line.trim();
                let mut inner = share.inner.lock().unwrap();
                if inner.tunnel.generation != generation {
                    return;
                }
                if inner.tunnel.url.is_none() {
                    inner.tunnel.url = find_tunnel_url(line);
                }
                let registered = line.contains("Registered tunnel connection") || (line.contains("Connection ") && line.contains(" registered"));
                if inner.tunnel.url.is_some() && registered {
                    inner.tunnel.state = "on";
                    inner.tunnel.detail = None;
                }
                if inner.tunnel.state == "starting" {
                    if let Some(detail) = log_problem(line) {
                        inner.tunnel.detail = Some(detail);
                    }
                }
            }
            // 输出结束：进程退出了
            let mut inner = share.inner.lock().unwrap();
            if inner.tunnel.generation != generation {
                return;
            }
            if let Some(status) = inner.tunnel.child.as_mut().and_then(|c| c.try_wait().ok().flatten()) {
                inner.tunnel.child = None;
                inner.tunnel.state = "error";
                inner.tunnel.error = Some(format!("cloudflared exited ({status})"));
            }
        });
    }

    /// 超时还没连上：结束 cloudflared，告诉用户可能是网络问题（带上最后一条错误）
    fn tunnel_timeout(self: &Arc<Self>, generation: u64) {
        let share = self.clone();
        std::thread::spawn(move || {
            std::thread::sleep(TUNNEL_TIMEOUT);
            let mut inner = share.inner.lock().unwrap();
            if inner.tunnel.generation != generation || inner.tunnel.state != "starting" {
                return;
            }
            inner.tunnel.generation += 1;
            if let Some(mut child) = inner.tunnel.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            inner.tunnel.state = "error";
            inner.tunnel.error = Some("timeout".into());
        });
    }
}

/// cloudflared 日志里的警告 / 错误（去掉时间和级别），其他行返回 None
fn log_problem(line: &str) -> Option<String> {
    let mut parts = line.splitn(3, ' ');
    let _time = parts.next()?;
    let level = parts.next()?;
    let message = parts.next()?.trim();
    (matches!(level, "ERR" | "WRN") && !message.is_empty()).then(|| message.chars().take(240).collect())
}

// ───────────────────────── HTTP ─────────────────────────

fn router(ctx: Ctx) -> Router {
    Router::new()
        .route("/__shibalens/share", get(http_info))
        .route("/__shibalens/presence", get(http_presence))
        .route("/__shibalens/presence/update", post(http_presence_update))
        .route("/__shibalens/presence/activity", post(http_activity))
        .route("/__shibalens/auth", post(http_auth))
        .route("/__shibalens/sync", post(http_sync))
        .route("/__shibalens/shared/{id}/{*name}", get(http_shared_file))
        .fallback(http_static)
        .with_state(ctx)
}

async fn http_info(State(ctx): State<Ctx>, headers: HeaderMap) -> Response {
    let ok = ctx.share.authorized(&headers);
    no_store(Json(ctx.share.info_for(false, ok)).into_response())
}

fn unauthorized() -> Response {
    (StatusCode::UNAUTHORIZED, Json(json!({ "error": "access code required" }))).into_response()
}

/// 访客输入访问密码：对了发 Cookie，错了计数，连续错 5 次锁 1 分钟
async fn http_auth(State(ctx): State<Ctx>, ConnectInfo(addr): ConnectInfo<SocketAddr>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let ip = client_ip(&headers, &addr);
    let now = now_ms();
    let code: String = body.get("code").and_then(Value::as_str).unwrap_or("").chars().filter(char::is_ascii_digit).collect();
    let mut inner = ctx.share.inner.lock().unwrap();
    let (count, until) = inner.failures.get(&ip).copied().unwrap_or((0, 0));
    if until > now {
        return (StatusCode::TOO_MANY_REQUESTS, Json(json!({ "error": "locked", "retryAfter": (until - now).div_ceil(1000) }))).into_response();
    }
    if inner.access_required && !same_code(&code, &inner.code) {
        // 上一次锁定已经过期：重新计数
        let count = if until > 0 { 1 } else { count + 1 };
        let locked = count >= MAX_FAILURES;
        inner.failures.insert(ip, (count, if locked { now + LOCK_MS } else { 0 }));
        return if locked {
            (StatusCode::TOO_MANY_REQUESTS, Json(json!({ "error": "locked", "retryAfter": LOCK_MS / 1000 }))).into_response()
        } else {
            (StatusCode::UNAUTHORIZED, Json(json!({ "error": "wrong", "remaining": MAX_FAILURES - count }))).into_response()
        };
    }
    inner.failures.remove(&ip);
    let token = random_id();
    inner.tokens.insert(token.clone());
    let cookie = format!("{COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400");
    no_store(([(header::SET_COOKIE, cookie)], Json(json!({ "ok": true }))).into_response())
}

async fn http_activity(State(ctx): State<Ctx>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if !ctx.share.authorized(&headers) {
        return unauthorized();
    }
    if let Some(id) = body.get("id").and_then(Value::as_str) {
        let msg = json!({ "id": truncate(id, 64) });
        let _ = ctx.share.tx.send(Push::Activity(msg.clone()));
        let _ = ctx.app.emit("share-activity", msg);
    }
    no_store(Json(json!({ "ok": true })).into_response())
}

fn no_store(mut res: Response) -> Response {
    res.headers_mut().insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store"));
    res
}

/// 连接断开时（浏览器关掉、共享停止）把访客从在线列表里去掉
struct ConnGuard {
    ctx: Ctx,
    conn: u64,
}

impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.ctx.share.inner.lock().unwrap().clients.remove(&self.conn);
        self.ctx.share.notify_presence(&self.ctx.app);
    }
}

fn sync_state_event(share: &Share) -> Event {
    Event::default().event("syncState").data(share.sync_state().to_string())
}

async fn http_presence(
    State(ctx): State<Ctx>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if !ctx.share.authorized(&headers) {
        return unauthorized();
    }
    presence_stream(ctx, addr, headers, query).into_response()
}

fn presence_stream(ctx: Ctx, addr: SocketAddr, headers: HeaderMap, query: HashMap<String, String>) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let token = cookie_token(&headers);
    let header_str = |name: &str| headers.get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
    let id = query.get("id").map(|s| truncate(s, 64)).filter(|s| !s.is_empty()).unwrap_or_else(random_id);
    let name = query.get("name").map(|s| truncate(s, 40)).filter(|s| !s.is_empty()).unwrap_or_else(|| "Guest".into());
    // 经 Cloudflare 隧道进来的带 cf-* 头
    let cf_ip = header_str("cf-connecting-ip");
    let via = if cf_ip.is_some() || headers.contains_key("cf-ray") { "public" } else { "lan" };
    let ip = cf_ip.unwrap_or_else(|| addr.ip().to_canonical().to_string());
    let user_agent = header_str("user-agent").map(|s| truncate(&s, 300)).unwrap_or_default();

    let rx = ctx.share.tx.subscribe();
    let conn = {
        let mut inner = ctx.share.inner.lock().unwrap();
        inner.next_conn += 1;
        let conn = inner.next_conn;
        inner.clients.insert(conn, Client { id, name, via, ip, user_agent, connected_at: now_ms(), model: None });
        conn
    };
    ctx.share.notify_presence(&ctx.app);

    let first = sync_state_event(&ctx.share).retry(Duration::from_secs(3));
    let guard = ConnGuard { ctx, conn };
    let events = stream::unfold((rx, guard, token, Some(first)), |(mut rx, guard, token, first)| async move {
        if let Some(ev) = first {
            return Some((Ok(ev), (rx, guard, token, None)));
        }
        loop {
            let ev = match rx.recv().await {
                Ok(Push::Presence) => Event::default().event("presence").data(guard.ctx.share.presence(false).to_string()),
                Ok(Push::Sync(msg)) => Event::default().event("sync").data(msg.to_string()),
                Ok(Push::SyncState) => sync_state_event(&guard.ctx.share),
                Ok(Push::Activity(msg)) => Event::default().event("activity").data(msg.to_string()),
                // 主机打开了访问密码 / 换了要求：没通过的访客断开，重连时会看到输入密码的界面
                Ok(Push::Access) if !guard.ctx.share.token_ok(&token) => return None,
                Ok(Push::Access) => continue,
                Ok(Push::Close) | Err(broadcast::error::RecvError::Closed) => return None,
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
            };
            return Some((Ok(ev), (rx, guard, token, None)));
        }
    });
    Sse::new(events).keep_alive(KeepAlive::new().interval(Duration::from_secs(20)))
}

async fn http_presence_update(State(ctx): State<Ctx>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if !ctx.share.authorized(&headers) {
        return unauthorized();
    }
    let Some(id) = body.get("id").and_then(Value::as_str) else {
        return (StatusCode::BAD_REQUEST, "bad request").into_response();
    };
    {
        let mut inner = ctx.share.inner.lock().unwrap();
        for c in inner.clients.values_mut().filter(|c| c.id == id) {
            if let Some(name) = body.get("name").and_then(Value::as_str).map(|s| truncate(s, 40)).filter(|s| !s.is_empty()) {
                c.name = name;
            }
            if let Some(model) = body.get("model") {
                c.model = model.as_str().map(|s| truncate(s, 120)).filter(|s| !s.is_empty());
            }
        }
    }
    ctx.share.notify_presence(&ctx.app);
    no_store(Json(json!({ "ok": true })).into_response())
}

/// 合并一条画面变化，转发给所有访客和主机
fn relay_sync(ctx_app: &AppHandle, share: &Share, from: String, mut patch: Map<String, Value>, from_host: bool) -> bool {
    {
        let mut inner = share.inner.lock().unwrap();
        if !inner.sync_enabled {
            return false;
        }
        // 模型只跟主机走
        if !from_host {
            patch.remove("model");
        }
        for (k, v) in &patch {
            inner.snapshot.insert(k.clone(), v.clone());
        }
    }
    let msg = json!({ "from": from, "patch": Value::Object(patch) });
    let _ = share.tx.send(Push::Sync(msg.clone()));
    if !from_host {
        let _ = ctx_app.emit("share-sync", msg);
    }
    true
}

async fn http_sync(State(ctx): State<Ctx>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if !ctx.share.authorized(&headers) {
        return unauthorized();
    }
    let from = body.get("from").and_then(Value::as_str).map(|s| truncate(s, 64)).unwrap_or_default();
    let Some(patch) = body.get("patch").and_then(Value::as_object).cloned() else {
        return (StatusCode::BAD_REQUEST, "bad request").into_response();
    };
    if relay_sync(&ctx.app, &ctx.share, from, patch, false) {
        no_store(Json(json!({ "ok": true })).into_response())
    } else {
        (StatusCode::CONFLICT, "sync off").into_response()
    }
}

async fn http_shared_file(State(ctx): State<Ctx>, headers: HeaderMap, Path((id, name)): Path<(String, String)>) -> Response {
    if !ctx.share.authorized(&headers) {
        return unauthorized();
    }
    let inner = ctx.share.inner.lock().unwrap();
    let file = inner.shared.iter().find(|(k, _)| *k == id).and_then(|(_, m)| m.files.get(&name));
    match file {
        Some((data, mime)) => no_store(([(header::CONTENT_TYPE, mime.clone())], data.clone()).into_response()),
        None => (StatusCode::NOT_FOUND, "not found").into_response(),
    }
}

/// 打包在程序里的网页；没有扩展名的路径都回到 index.html
async fn http_static(State(ctx): State<Ctx>, uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    let resolver = ctx.app.asset_resolver();
    let asset = resolver.get(path.to_string()).or_else(|| if path.contains('.') { None } else { resolver.get("index.html".into()) });
    match asset {
        Some(asset) => {
            let cache = if path.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
            // 识别不了的扩展名（例如示例模型 .skp）会被当成 HTML，改成二进制
            let is_html = path.ends_with(".html") || path.ends_with(".htm") || !path.contains('.');
            let mime = if asset.mime_type.starts_with("text/html") && !is_html { "application/octet-stream".to_string() } else { asset.mime_type.clone() };
            ([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, cache.to_string())], asset.bytes).into_response()
        }
        None => (StatusCode::NOT_FOUND, "not found").into_response(),
    }
}

async fn start(app: AppHandle, share: Arc<Share>) -> Result<(), String> {
    if share.inner.lock().unwrap().port != 0 {
        return Ok(());
    }
    let mut listener = None;
    for port in PREFERRED_PORTS {
        if let Ok(l) = tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
            listener = Some(l);
            break;
        }
    }
    let listener = match listener {
        Some(l) => l,
        None => tokio::net::TcpListener::bind(("0.0.0.0", 0)).await.map_err(|e| e.to_string())?,
    };
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
    {
        let mut inner = share.inner.lock().unwrap();
        inner.port = port;
        inner.shutdown = Some(shutdown_tx);
        // 每次开启共享都换一个新密码，上一次的令牌全部作废
        inner.code = new_code();
        inner.tokens.clear();
        inner.failures.clear();
    }
    let app_for_server = app.clone();
    let ctx = Ctx { app: app_for_server, share: share.clone() };
    tauri::async_runtime::spawn(async move {
        let service = router(ctx).into_make_service_with_connect_info::<SocketAddr>();
        let _ = axum::serve(listener, service)
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            })
            .await;
    });
    share.notify_presence(&app);
    Ok(())
}

fn stop(app: &AppHandle, share: &Share) {
    let shutdown = {
        let mut inner = share.inner.lock().unwrap();
        inner.port = 0;
        inner.sync_enabled = false;
        inner.snapshot.clear();
        inner.shared.clear();
        inner.tokens.clear();
        inner.shutdown.take()
    };
    share.stop_tunnel();
    // 先结束所有长连接，服务才能停下来
    let _ = share.tx.send(Push::Close);
    if let Some(tx) = shutdown {
        let _ = tx.send(());
    }
    let _ = app.emit("share-presence", json!([]));
    let _ = app.emit("share-sync-state", share.sync_state());
}

// ───────────────────────── Tauri 命令（主机用） ─────────────────────────

type ShareState<'a> = tauri::State<'a, Arc<Share>>;

#[tauri::command]
pub fn share_info(share: ShareState<'_>) -> Value {
    share.info(true)
}

#[tauri::command]
pub async fn share_start(app: AppHandle, share: ShareState<'_>) -> Result<Value, String> {
    start(app, share.inner().clone()).await?;
    Ok(share.info(true))
}

#[tauri::command]
pub fn share_stop(app: AppHandle, share: ShareState<'_>) -> Value {
    stop(&app, &share);
    share.info(true)
}

#[tauri::command]
pub fn share_tunnel(app: AppHandle, share: ShareState<'_>, on: bool) -> Value {
    if on {
        // 自动安装的 cloudflared 放在程序的数据目录里（卸载 ShibaLens 时一起清理）
        share.start_tunnel(app.path().app_data_dir().ok().map(|d| d.join("bin")));
    } else {
        share.stop_tunnel();
    }
    share.info(true)
}

/// 主机把当前模型交给共享服务：请求体是 [4 字节 JSON 头长度][JSON 头：文件名、大小、类型][文件内容依次拼接]
#[tauri::command]
pub fn share_model(share: ShareState<'_>, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("expected binary body".into());
    };
    if body.len() < 4 {
        return Err("bad upload".into());
    }
    let head_len = u32::from_le_bytes([body[0], body[1], body[2], body[3]]) as usize;
    let head: Value = serde_json::from_slice(body.get(4..4 + head_len).ok_or("bad upload")?).map_err(|e| e.to_string())?;
    let main = head.get("main").and_then(Value::as_str).ok_or("bad upload")?.to_string();
    let mut files = HashMap::new();
    let mut offset = 4 + head_len;
    for f in head.get("files").and_then(Value::as_array).ok_or("bad upload")? {
        let name = f.get("name").and_then(Value::as_str).ok_or("bad upload")?.to_string();
        let size = f.get("size").and_then(Value::as_u64).ok_or("bad upload")? as usize;
        let mime = f.get("type").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or("application/octet-stream").to_string();
        let data = body.get(offset..offset + size).ok_or("bad upload")?;
        files.insert(name, (Bytes::copy_from_slice(data), mime));
        offset += size;
    }
    let id = random_id();
    let path = format!("/__shibalens/shared/{id}/{}", encode_path_segment(&main));
    let mut inner = share.inner.lock().unwrap();
    inner.shared.push_back((id, SharedModel { files }));
    // 只保留最近几个，避免占用太多内存
    while inner.shared.len() > MAX_SHARED_MODELS {
        inner.shared.pop_front();
    }
    Ok(path)
}

/// 主机的身份（访客 id、名字），共享开着时出现在在线列表最前面
#[tauri::command]
pub fn share_hello(app: AppHandle, share: ShareState<'_>, id: String, name: String) {
    {
        let mut inner = share.inner.lock().unwrap();
        inner.host.id = truncate(&id, 64);
        inner.host.name = truncate(&name, 40);
    }
    share.notify_presence(&app);
    let _ = app.emit("share-sync-state", share.sync_state());
}

#[tauri::command]
pub fn share_presence(app: AppHandle, share: ShareState<'_>, name: Option<String>, model: Option<String>, set_model: bool) {
    {
        let mut inner = share.inner.lock().unwrap();
        if let Some(name) = name.map(|n| truncate(&n, 40)).filter(|n| !n.is_empty()) {
            inner.host.name = name;
        }
        if set_model {
            inner.host.model = model.map(|m| truncate(&m, 120)).filter(|m| !m.is_empty());
        }
    }
    share.notify_presence(&app);
}

/// 主机开关画面同步；开启时带上完整的画面状态
#[tauri::command]
pub fn share_sync_state(app: AppHandle, share: ShareState<'_>, enabled: bool, snapshot: Value) {
    {
        let mut inner = share.inner.lock().unwrap();
        inner.sync_enabled = enabled && inner.port != 0;
        inner.snapshot = if inner.sync_enabled { snapshot.as_object().cloned().unwrap_or_default() } else { Map::new() };
    }
    let _ = share.tx.send(Push::SyncState);
    let _ = app.emit("share-sync-state", share.sync_state());
}

#[tauri::command]
pub fn share_sync_send(app: AppHandle, share: ShareState<'_>, message: Value) {
    let from = message.get("from").and_then(Value::as_str).map(|s| truncate(s, 64)).unwrap_or_default();
    if let Some(patch) = message.get("patch").and_then(Value::as_object).cloned() {
        relay_sync(&app, &share, from, patch, true);
    }
}

/// 主机开关访问密码、换一个密码
#[tauri::command]
pub fn share_access(share: ShareState<'_>, required: Option<bool>, regenerate: bool) -> Value {
    {
        let mut inner = share.inner.lock().unwrap();
        if let Some(required) = required {
            inner.access_required = required;
        }
        if regenerate {
            inner.code = new_code();
        }
    }
    let _ = share.tx.send(Push::Access);
    share.info(true)
}

/// 主机在操作：访客那边主机的头像亮起来
#[tauri::command]
pub fn share_activity(share: ShareState<'_>, id: String) {
    let _ = share.tx.send(Push::Activity(json!({ "id": truncate(&id, 64) })));
}

// ───────────────────────── 自动安装 cloudflared ─────────────────────────

mod cloudflared {
    use super::*;

    /// 固定版本：升级时改这里的版本号、下面的文件大小和 SHA256（来自 GitHub 发布页的 digest），
    /// 网页版开发服务器（apps/web/share-plugin.ts）里也有一份同样的表
    macro_rules! version {
        () => {
            "2026.11.2"
        };
    }
    pub const VERSION: &str = version!();

    #[derive(Clone, Copy)]
    pub struct Download {
        pub asset: &'static str,
        pub sha256: &'static str,
        pub size: u64,
        /// macOS 的发布包是 .tgz，里面只有一个 cloudflared
        pub tgz: bool,
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    pub const DOWNLOAD: Option<Download> = Some(Download {
        asset: "cloudflared-darwin-arm64.tgz",
        sha256: "f6d58eeec91ad1ec5fd1f7e4a587303772929b2625be5d24068033851c36ff55",
        size: 19_889_939,
        tgz: true,
    });
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    pub const DOWNLOAD: Option<Download> = Some(Download {
        asset: "cloudflared-darwin-amd64.tgz",
        sha256: "6153d9ec629174882a3adbff2f7dc5a24b4f3bdd7ccc38eaa84fba26eb890311",
        size: 21_885_875,
        tgz: true,
    });
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    pub const DOWNLOAD: Option<Download> = Some(Download {
        asset: "cloudflared-windows-amd64.exe",
        sha256: "555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113",
        size: 55_470_800,
        tgz: false,
    });
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    pub const DOWNLOAD: Option<Download> = Some(Download {
        asset: "cloudflared-linux-amd64",
        sha256: "56f13335143ec0e22772963290683a84a04114a35ec64cbc794a4d39ff9bb8cf",
        size: 40_334_417,
        tgz: false,
    });
    #[cfg(not(any(
        all(target_os = "macos", any(target_arch = "aarch64", target_arch = "x86_64")),
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "x86_64"),
    )))]
    pub const DOWNLOAD: Option<Download> = None;

    /// 文件名带版本号，以后换版本不会和旧文件混在一起
    #[cfg(windows)]
    pub const FILE_NAME: &str = concat!("cloudflared-", version!(), ".exe");
    #[cfg(not(windows))]
    pub const FILE_NAME: &str = concat!("cloudflared-", version!());

    /// 下载并校验，装到 dir/FILE_NAME，返回路径。on_progress 返回 false 表示取消。
    pub async fn install(dir: &FsPath, d: &Download, on_progress: impl Fn(u64, u64) -> bool) -> Result<PathBuf, String> {
        // reqwest 用的是不带加密实现的 rustls（和在线更新插件一样），用之前装上 ring
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
        let url = format!("https://github.com/cloudflare/cloudflared/releases/download/{VERSION}/{}", d.asset);
        let client = reqwest::Client::builder()
            .user_agent(concat!("ShibaLens/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(20))
            .build()
            .map_err(|e| e.to_string())?;
        let res = client.get(&url).send().await.map_err(|e| format!("download failed: {e}"))?;
        let res = res.error_for_status().map_err(|e| format!("download failed: {e}"))?;
        let total = res.content_length().unwrap_or(d.size);
        let mut data = Vec::with_capacity(total as usize);
        let mut hasher = Sha256::new();
        let mut stream = res.bytes_stream();
        let mut last = 0u64;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| format!("download failed: {e}"))?;
            hasher.update(&chunk);
            data.extend_from_slice(&chunk);
            let received = data.len() as u64;
            if received - last >= 256 * 1024 || received == total {
                last = received;
                if !on_progress(received, total) {
                    return Err("cancelled".into());
                }
            }
        }
        let digest: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if digest != d.sha256 {
            return Err(format!("checksum mismatch ({digest})"));
        }
        let binary = if d.tgz { extract_tgz(&data)? } else { data };

        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let path = dir.join(FILE_NAME);
        // 先写临时文件再改名：下载到一半退出不会留下坏文件
        let tmp = dir.join(format!("{FILE_NAME}.part"));
        std::fs::write(&tmp, &binary).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
        }
        std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
        Ok(path)
    }

    #[cfg(target_os = "macos")]
    fn extract_tgz(data: &[u8]) -> Result<Vec<u8>, String> {
        let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(data));
        for entry in archive.entries().map_err(|e| e.to_string())? {
            let mut entry = entry.map_err(|e| e.to_string())?;
            let is_binary = entry.path().ok().and_then(|p| p.file_name().map(|n| n == "cloudflared")).unwrap_or(false);
            if is_binary {
                let mut out = Vec::new();
                entry.read_to_end(&mut out).map_err(|e| e.to_string())?;
                return Ok(out);
            }
        }
        Err("cloudflared not found in archive".into())
    }

    #[cfg(not(target_os = "macos"))]
    fn extract_tgz(_data: &[u8]) -> Result<Vec<u8>, String> {
        Err("unexpected archive".into())
    }
}
