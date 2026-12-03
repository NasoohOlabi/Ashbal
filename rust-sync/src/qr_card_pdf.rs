use std::{env, fs, io, net::Ipv4Addr, path::PathBuf, process::Stdio, time::Duration};

use axum::{
    Router,
    body::Bytes,
    extract::DefaultBodyLimit,
    http::{StatusCode, header},
    routing::get,
};
use base64::{
    Engine as _,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use ring::rand::{SecureRandom, SystemRandom};
use serde_json::{Value, json};
use tokio::{
    net::TcpListener,
    process::Command,
    sync::{Semaphore, mpsc},
    time::timeout,
};

use crate::writes::Error;

static RENDERER: Semaphore = Semaphore::const_new(1);

struct WorkDir(PathBuf);

impl WorkDir {
    fn new(nonce: &str) -> io::Result<Self> {
        let path = env::temp_dir().join(format!("ashbal-qr-{nonce}"));
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut fs::DirBuilder::new(), 0o700).create(&path)?;
        #[cfg(not(unix))]
        fs::create_dir(&path)?;
        Ok(Self(path))
    }
}

impl Drop for WorkDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(crate) async fn render(cards: &Value, ar: bool) -> Result<Vec<u8>, Error> {
    timeout(Duration::from_secs(45), render_pdf(cards, ar))
        .await
        .map_err(|_| Error::Other(io::Error::other("QR card PDF render timed out").into()))?
        .map_err(|error| Error::Other(error.into()))
}

async fn render_pdf(cards: &Value, ar: bool) -> io::Result<Vec<u8>> {
    // Bound the browser memory cost when exports overlap.
    let _permit = RENDERER.acquire().await.map_err(io::Error::other)?;
    let script_path =
        env::var_os("ASHBAL_QR_PDF_RENDERER").unwrap_or_else(|| "/app/qr-card-pdf.js".into());
    let chromium =
        env::var_os("ASHBAL_QR_PDF_CHROMIUM").unwrap_or_else(|| "/usr/bin/chromium".into());
    let script = STANDARD.encode(fs::read(script_path)?);
    let payload = json!({ "ar": ar, "cards": cards })
        .to_string()
        .replace('<', "\\u003c");
    let html = Bytes::from(format!(
        "<!doctype html><meta charset=utf-8>\
         <body><script id=payload type=application/json>{payload}</script>\
         <script type=module src=\"data:text/javascript;base64,{script}\"></script></body>"
    ));
    let mut random = [0; 16];
    SystemRandom::new()
        .fill(&mut random)
        .map_err(|_| io::Error::other("Secure random generator unavailable"))?;
    let nonce = URL_SAFE_NO_PAD.encode(random);
    let work = WorkDir::new(&nonce)?;
    let path = format!("/{nonce}");
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let render_url = format!("http://{}{path}", listener.local_addr()?);
    let (respond, mut pdf) = mpsc::channel(1);
    let router = Router::new()
        .route(
            &path,
            get(move || {
                let html = html.clone();
                async move {
                    ([
                        (header::CONTENT_TYPE, "text/html; charset=utf-8"),
                        (header::CACHE_CONTROL, "no-store"),
                        (header::CONTENT_SECURITY_POLICY, "default-src 'none'; script-src data:; img-src data:; font-src data:; connect-src 'self'; frame-ancestors 'none'"),
                    ], html)
                }
            })
            .post(move |bytes: Bytes| async move {
                if bytes.starts_with(b"%PDF-") && respond.try_send(bytes).is_ok() {
                    StatusCode::ACCEPTED
                } else {
                    StatusCode::BAD_REQUEST
                }
            }),
        )
        .layer(DefaultBodyLimit::max(32 * 1024 * 1024));
    let mut profile = std::ffi::OsString::from("--user-data-dir=");
    profile.push(work.0.join("profile"));
    let mut command = Command::new(chromium);
    command
        .env_clear()
        .env("HOME", &work.0)
        .env("PATH", "/usr/bin:/bin")
        .env("TMPDIR", &work.0)
        .env("TEMP", &work.0)
        .env("TMP", &work.0)
        .arg(profile)
        .args([
            "--headless",
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--disable-extensions",
            "--disk-cache-size=1",
            "--media-cache-size=1",
            "--disable-background-networking",
            "--disable-component-update",
            "--disable-crash-reporter",
            "--disable-sync",
            "--no-default-browser-check",
            "--no-first-run",
            "--no-proxy-server",
        ])
        .arg(render_url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    if let Some(system_root) = env::var_os("SystemRoot") {
        command.env("SystemRoot", system_root);
    }
    let mut child = command.spawn()?;
    tokio::select! {
        result = pdf.recv() => {
            let _ = child.kill().await;
            result.map(|bytes| bytes.to_vec()).ok_or_else(|| io::Error::other("QR card renderer produced no PDF"))
        }
        result = child.wait() => Err(io::Error::other(format!("QR card renderer exited: {}", result?))),
        result = axum::serve(listener, router) => {
            result?;
            Err(io::Error::other("QR card renderer listener stopped"))
        }
    }
}
