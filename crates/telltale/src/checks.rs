//! Pre-save checks (REQ: API-002, T9.12): a draft upstream asked a probe, a draft list
//! downloaded and parsed, from this node, before either is saved. Nothing is kept.

use std::time::{Duration, Instant};

use telltale_api::model::{CheckMirror, CheckResult};
use telltale_api::problem::{Code, Problem};
use telltale_config::{Config, FilterList, Upstream};

/// The probe's time limit.
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

/// The body as `T`, with `name` filled in when it's missing (the path names saved entries).
fn draft<T: serde::de::DeserializeOwned>(
    mut body: serde_json::Value,
    what: &str,
) -> Result<T, Problem> {
    if let Some(o) = body.as_object_mut() {
        o.entry("name")
            .or_insert_with(|| serde_json::json!("check"));
    }
    serde_json::from_value(body).map_err(|e| {
        Problem::new(Code::InvalidConfig, format!("the {what}: {e}"))
            .hint(format!("Send the same fields as when saving the {what}."))
    })
}

fn ms(d: Duration) -> u64 {
    u64::try_from(d.as_millis()).unwrap_or(u64::MAX)
}

/// REQ: API-002 (ADR-180) — whether `error` is about a TLS file `u` names (the router's messages
/// start with the file's path).
fn names_a_tls_file(u: &Upstream, error: &str) -> bool {
    [&u.tls_ca, &u.tls_client_cert, &u.tls_client_key]
        .into_iter()
        .flatten()
        .any(|p| error.contains(p.as_str()))
}

/// What a caller below admin is told when a TLS file can't be used: the same whatever is, or
/// isn't, at the path.
const TLS_FILE_ERROR: &str = "a TLS file it names (`tls_ca`, `tls_client_cert` or `tls_client_key`) couldn't be used; an administrator sees why, and the node's log says";

/// A configuration with only `u`, in the default group.
fn single(cfg: &Config, u: &Upstream) -> Result<Config, Problem> {
    let mut c = cfg.clone();
    c.route.clear();
    c.upstream = vec![u.clone()];
    c.upstream_group = vec![draft(
        serde_json::json!({ "name": "default", "members": [u.name.as_str()] }),
        "upstream group",
    )?];
    Ok(c)
}

/// REQ: API-002, FLT-004 (ADR-261) — the reasons the router gives for `written`, the definition as
/// the caller wrote it (with `(hidden)` where a stored value was put back into the one that was
/// built), so that a reason quotes only what the caller wrote: the address whole, with `(hidden)`
/// where a stored value went and not the stored value. When the definition as written builds (what
/// is wrong lies in the stored values), the reason is one sentence that quotes nothing.
fn errors_as_written(cfg: &Config, written: serde_json::Value, name: &str) -> Vec<String> {
    let said = vec![format!(
        "upstream `{name}`: the address can't be built with its stored values"
    )];
    let Ok(u) = draft::<Upstream>(written, "upstream") else {
        return said;
    };
    match single(cfg, &u) {
        Ok(c) => telltale_upstream::Router::from_config(&c)
            .err()
            .unwrap_or(said),
        Err(_) => said,
    }
}

/// REQ: API-002 (T9.12) — builds the upstream as the router would (bootstrap, proxy, TLS,
/// stamps), and asks it what health checks ask (`. NS`, or a stub zone's SOA). `by_admin`: the
/// caller is an administrator (who alone is told what went wrong reading a TLS file). `written`:
/// the body as the caller wrote it, when stored values were put back into `body` (it holds
/// `(hidden)` where they went): a definition that does not build is told as it was written.
pub(crate) async fn upstream(
    cfg: &Config,
    body: serde_json::Value,
    written: Option<serde_json::Value>,
    by_admin: bool,
) -> Result<CheckResult, Problem> {
    let u: Upstream = draft(body, "upstream")?;
    // REQ: UPS-011, API-002 (ADR-180) — refused before anything is built: a check starts no
    // program and connects to no local socket, for anyone.
    if let Some(field) = crate::managed::plugin_field(u.url.as_str(), !u.args.is_empty()) {
        return Err(crate::api_backend::plugin_refused(field));
    }
    let c = single(cfg, &u)?;
    let router = match telltale_upstream::Router::from_config(&c) {
        Ok(r) => r,
        Err(errors) => {
            // REQ: API-002, FLT-004 (ADR-261) — what the router says of a definition that had
            // stored values put into it is said of the one the caller wrote. With `None` (nothing
            // was put back, or only values that are part of the marker's own text) nothing is
            // quoted that the caller did not write.
            let errors = match written {
                Some(w) => errors_as_written(cfg, w, u.name.as_str()),
                None => errors,
            };
            let error = errors.join("; ");
            // REQ: API-002 (ADR-180) — what went wrong reading a TLS file (a line of it, whether
            // it is there) is an administrator's to see; the node's log has it.
            let error = if !by_admin && names_a_tls_file(&u, &error) {
                tracing::info!(upstream = %u.name, %error, "pre-save check: a TLS file couldn't be used");
                format!("upstream `{}`: {TLS_FILE_ERROR}", u.name)
            } else {
                error
            };
            return Ok(CheckResult {
                error: Some(error),
                detail: "not built".to_owned(),
                ..CheckResult::default()
            });
        }
    };
    let Some(up) = router.upstreams().first().cloned() else {
        return Ok(CheckResult {
            error: Some("not built".to_owned()),
            ..CheckResult::default()
        });
    };
    // REQ: UPS-006, DNS-022 — a stub upstream is judged as the background check judges it: up
    // when one of its servers answers the zone's SOA (a refusal counts, a SERVFAIL doesn't),
    // not by the rcode of a resolved answer.
    let started = Instant::now();
    let stub = tokio::time::timeout(PROBE_TIMEOUT, up.stub_liveness())
        .await
        .unwrap_or(Some(false));
    if let Some(alive) = stub {
        return Ok(CheckResult {
            ok: alive,
            error: (!alive).then(|| {
                "no server of the stub zone answered (a SERVFAIL doesn't count)".to_owned()
            }),
            detail: if alive {
                "a server of the stub zone answered".to_owned()
            } else {
                "no answer".to_owned()
            },
            elapsed_ms: ms(started.elapsed()),
            ..CheckResult::default()
        });
    }
    // Any other upstream: the question health checks ask (the root's NS records).
    let probe = up.health_question();
    let started = Instant::now();
    let r = up.exchange(&probe, PROBE_TIMEOUT).await;
    let elapsed_ms = ms(started.elapsed());
    Ok(match r {
        Ok(resp) => {
            let s = telltale_proto::summarize(&resp).ok();
            let rcode = s
                .as_ref()
                .map_or(telltale_proto::rcode::SERVFAIL, |s| s.rcode);
            let answers = s.as_ref().map_or(0, |s| s.answers);
            let ok = rcode == telltale_proto::rcode::NOERROR;
            let name = crate::api_backend::rcode_name(u8::try_from(rcode).unwrap_or(2));
            CheckResult {
                ok,
                error: (!ok).then(|| format!("answered {name}")),
                detail: format!("answered {name}, {answers} records"),
                elapsed_ms,
                ..CheckResult::default()
            }
        }
        Err(e) => CheckResult {
            error: Some(e.to_string()),
            detail: "no answer".to_owned(),
            elapsed_ms,
            ..CheckResult::default()
        },
    })
}

/// REQ: API-002 (T9.12) — downloads `url` (with `[filter]`'s limits) or takes `rules`, and
/// parses them as the compiler would.
pub(crate) async fn list(
    cfg: &Config,
    body: serde_json::Value,
    try_mirrors: bool,
) -> Result<CheckResult, Problem> {
    // Boxed: a download's future is large.
    Box::pin(list_with(cfg, body, try_mirrors, &[], MIRRORS_BUDGET)).await
}

/// How long the mirrors of one draft list are tried, all together.
const MIRRORS_BUDGET: Duration = Duration::from_secs(30);

/// [`list`], with extra trusted roots for the download client and the mirrors' time (tests).
async fn list_with(
    cfg: &Config,
    body: serde_json::Value,
    try_mirrors: bool,
    roots: &[rustls::pki_types::CertificateDer<'static>],
    budget: Duration,
) -> Result<CheckResult, Problem> {
    let l: FilterList = draft(body, "list")?;
    refuse_bad_mirrors(&l)?;
    let started = Instant::now();
    let max = l.max_bytes.unwrap_or(cfg.filter.max_list_bytes).bytes();
    let timeout = Duration::from_secs(u64::from(cfg.filter.fetch_timeout_secs.max(1)));
    let opts = telltale_filter::parse::ListOptions {
        kind: l.kind,
        match_mode: l.match_mode,
    };
    let mut client = None;
    let got: Result<Vec<u8>, String> = if let Some(url) = &l.url {
        let client = client.insert(download_client(cfg, roots)?);
        download(client, url.as_str(), max, timeout).await
    } else if !l.rules.is_empty() {
        Ok(l.rules
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join("\n")
            .into_bytes())
    } else {
        return Err(Problem::new(
            Code::InvalidConfig,
            "the list has no `url` or `rules` to check",
        )
        .hint("A `path` list is checked when it's saved."));
    };
    let mut result = match got {
        Ok(data) => parsed(&data, opts, started),
        Err(e) => CheckResult {
            error: Some(e),
            detail: "not downloaded".to_owned(),
            elapsed_ms: ms(started.elapsed()),
            ..CheckResult::default()
        },
    };
    if let (true, Some(client), Some(mirrors)) = (try_mirrors, &client, l.mirrors.as_deref()) {
        let until = Instant::now() + budget;
        for (index, mirror) in mirrors.iter().enumerate() {
            let left = until.saturating_duration_since(Instant::now());
            // One at a time, and each body is dropped before the next: a list is tens of MB.
            let found = if left.is_zero() {
                Err("not tried: the time for the mirrors ran out".to_owned())
            } else {
                download(client, mirror.as_str(), max, left.min(timeout))
                    .await
                    .map(|data| telltale_filter::parse::parse_list(&data, opts, |_, _| {}).rules)
                    .map_err(without_addresses)
            };
            result.mirrors.push(CheckMirror {
                index: u32::try_from(index).unwrap_or(u32::MAX),
                host: telltale_filter::fetch::host_of(mirror.as_str()).to_owned(),
                ok: found.as_ref().is_ok_and(|rules| *rules > 0),
                rules: found.as_ref().ok().copied(),
                error: match found {
                    Ok(0) => Some("no rules found".to_owned()),
                    Ok(_) => None,
                    Err(e) => Some(e),
                },
            });
        }
    }
    Ok(result)
}

/// REQ: FLT-020, API-002 — a draft's own mirrors are held to what saving holds them to, before
/// anything is asked.
fn refuse_bad_mirrors(l: &FilterList) -> Result<(), Problem> {
    // No mirrors (`[]` too): nothing to ask, so nothing to refuse here.
    if l.mirrors.as_ref().is_none_or(Vec::is_empty) {
        return Ok(());
    }
    let found: Vec<String> = telltale_config::mirrors::mirror_errors(l)
        .into_iter()
        .chain(
            telltale_config::mirrors::mirror_problems(l)
                .into_iter()
                .map(|(i, why)| (Some(i), why.to_owned())),
        )
        .map(|(at, why)| match at {
            Some(i) => format!("mirrors[{i}]: {why}"),
            None => format!("mirrors: {why}"),
        })
        .collect();
    if found.is_empty() {
        Ok(())
    } else {
        Err(Problem::new(Code::InvalidConfig, found.join("; ")))
    }
}

/// REQ: OPS-004, FLT-004 (ADR-240) — the draft check uses the same outbound proxy as the fetcher,
/// so "Test it" sees what the schedule will; and the same refusal of link-local addresses.
fn download_client(
    cfg: &Config,
    roots: &[rustls::pki_types::CertificateDer<'static>],
) -> Result<telltale_filter::fetch::Client, Problem> {
    let proxy = cfg
        .outbound
        .proxy
        .as_ref()
        .map(|p| telltale_filter::fetch::Proxy::parse(p.as_str()))
        .transpose()
        .map_err(|e| Problem::internal(format!("[outbound] proxy: {e}")))?;
    Ok(telltale_filter::fetch::Client::new(
        std::sync::Arc::new(telltale_filter::fetch::SystemResolver),
        roots,
    )
    .map_err(|e| Problem::internal(format!("the download client: {e}")))?
    .allow_link_local(cfg.filter.allow_link_local_urls)
    .with_proxy(proxy))
}

/// One download of `url` without validators, or why not.
async fn download(
    client: &telltale_filter::fetch::Client,
    url: &str,
    max: u64,
    timeout: Duration,
) -> Result<Vec<u8>, String> {
    use telltale_filter::fetch::{Conditional, Response};
    let none = Conditional::default();
    match tokio::time::timeout(timeout, Box::pin(client.get(url, &none, max))).await {
        Ok(Ok(Response::Body { data, .. })) => Ok(data),
        Ok(Ok(Response::NotModified)) => Ok(Vec::new()),
        Ok(Err(e)) => Err(e.message),
        Err(_) => Err(format!(
            "timed out after {} s",
            timeout.as_millis().div_ceil(1000)
        )),
    }
}

/// An error of a mirror's download without any address's path: a redirect's can carry a whole one.
fn without_addresses(error: String) -> String {
    if error.contains("redirect") {
        "a redirect that can't be followed".to_owned()
    } else if error.contains("://") {
        "not downloaded".to_owned()
    } else {
        error
    }
}

/// What parsing the list's content found.
fn parsed(data: &[u8], opts: telltale_filter::parse::ListOptions, started: Instant) -> CheckResult {
    let stats = telltale_filter::parse::parse_list(data, opts, |_, _| {});
    let warnings = stats
        .samples
        .iter()
        .take(10)
        .map(|s| {
            format!(
                "line {}: {} ({})",
                s.line,
                s.text.chars().take(120).collect::<String>(),
                s.reason
            )
        })
        .collect();
    let ok = stats.rules > 0;
    CheckResult {
        ok,
        error: (!ok).then(|| {
            "no rules found: is it a block list (hosts, domains, or Adblock syntax)?".to_owned()
        }),
        detail: format!(
            "{} rules from {} lines ({} invalid, {} unsupported)",
            stats.rules, stats.lines, stats.invalid, stats.unsupported
        ),
        elapsed_ms: ms(started.elapsed()),
        rules: Some(stats.rules),
        warnings,
        mirrors: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    use super::*;

    fn cfg() -> Config {
        telltale_config::Loader::new()
            .toml_str("t.toml", "")
            .env(Vec::<(String, String)>::new())
            .load()
            .unwrap()
            .config
    }

    /// REQ: API-002 (T9.12) — an upstream that answers is ok; one that doesn't says why; a
    /// mistyped body is a 422.
    #[tokio::test]
    async fn api_002_check_upstream() {
        let s = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let addr = s.local_addr().unwrap();
        tokio::spawn(async move {
            let mut b = [0u8; 512];
            while let Ok((n, from)) = s.recv_from(&mut b).await {
                let q = telltale_proto::parse_query(&b[..n]).unwrap();
                let mut out = [0u8; 512];
                let len = telltale_proto::ResponseBuilder::new(
                    &q,
                    &mut out,
                    telltale_proto::rcode::NOERROR,
                )
                .unwrap()
                .finish(None)
                .unwrap();
                let _ = s.send_to(&out[..len], from).await;
            }
        });
        let r = upstream(
            &cfg(),
            serde_json::json!({ "url": format!("udp://{addr}") }),
            None,
            false,
        )
        .await
        .unwrap();
        assert!(r.ok, "{r:?}");
        assert_eq!(r.detail, "answered NOERROR, 0 records");
        // Nothing listens on port 9 of 127.0.0.2: a timeout or a refusal, not ok.
        let r = upstream(
            &cfg(),
            serde_json::json!({ "url": "tcp://127.0.0.1:9" }),
            None,
            false,
        )
        .await
        .unwrap();
        assert!(!r.ok && r.error.is_some(), "{r:?}");
        let r = upstream(
            &cfg(),
            serde_json::json!({ "url": "gopher://x" }),
            None,
            false,
        )
        .await
        .unwrap();
        assert!(!r.ok && r.detail == "not built", "{r:?}");
        assert!(
            r.error.as_deref().unwrap_or("").contains("gopher"),
            "a build error without a TLS file is shown to everyone: {r:?}"
        );
        assert!(
            upstream(&cfg(), serde_json::json!({ "url": 7 }), None, true)
                .await
                .is_err()
        );
        assert!(
            upstream(
                &cfg(),
                serde_json::json!({ "uri": "udp://1.1.1.1" }),
                None,
                true
            )
            .await
            .is_err()
        );
    }

    /// REQ: API-002 (T9.12) — inline rules parse; a list with nothing usable isn't ok and
    /// shows its lines; no source is a 422; an unreachable URL says why.
    #[tokio::test]
    async fn api_002_check_list() {
        let r = list(
            &cfg(),
            serde_json::json!({ "rules": ["ads.example", "||track.example^", "||odd.example^$frobnicate"] }),
            true,
        )
        .await
        .unwrap();
        assert!(r.ok, "{r:?}");
        assert_eq!(r.rules, Some(2));
        assert_eq!(r.warnings.len(), 1, "the unknown modifier: {r:?}");
        let r = list(&cfg(), serde_json::json!({ "rules": ["##.banner"] }), true)
            .await
            .unwrap();
        assert!(!r.ok && r.rules == Some(0));
        assert!(
            list(&cfg(), serde_json::json!({ "kind": "block" }), true)
                .await
                .is_err()
        );
        let r = list(
            &cfg(),
            serde_json::json!({ "url": "http://127.0.0.1:9/list.txt" }),
            true,
        )
        .await
        .unwrap();
        assert!(!r.ok && r.detail == "not downloaded", "{r:?}");
    }

    /// REQ: OPS-004, FLT-004 (ADR-240) — "Test it" for a URL list uses `[outbound] proxy`,
    /// the same egress as the schedule that will fetch it.
    #[tokio::test]
    async fn ops_004_check_list_uses_the_outbound_proxy() {
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            read_head(&mut s).await;
            s.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
            read_head(&mut s).await;
            let body = b"||ads.example.com^\n";
            let resp = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", body.len());
            s.write_all(resp.as_bytes()).await.unwrap();
            s.write_all(body).await.unwrap();
        });
        let mut c = cfg();
        c.outbound.proxy =
            Some(telltale_config::SafeString::new(format!("http://{addr}")).expect("test proxy"));
        let r = list(
            &c,
            serde_json::json!({ "url": "http://lists.example/ads.txt" }),
            true,
        )
        .await
        .unwrap();
        assert!(r.ok, "{r:?}");
        assert_eq!(r.rules, Some(1), "{r:?}");
        server.await.unwrap();
    }

    /// The request head (up to the blank line) of one connection.
    async fn read_head(s: &mut tokio::net::TcpStream) -> String {
        use tokio::io::AsyncReadExt as _;
        let mut head = Vec::new();
        let mut b = [0u8; 1];
        while !head.ends_with(b"\r\n\r\n") {
            s.read_exact(&mut b).await.unwrap();
            head.push(b[0]);
        }
        String::from_utf8(head).unwrap()
    }

    /// A TLS list server on loopback for the mirrors of a draft: each request's path picks the
    /// answer. Returns the address, its certificate, the paths asked in order, and the most
    /// connections it had open at once.
    #[allow(clippy::type_complexity)]
    async fn mirror_server() -> (
        std::net::SocketAddr,
        rustls::pki_types::CertificateDer<'static>,
        Arc<Mutex<Vec<String>>>,
        Arc<AtomicUsize>,
    ) {
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
        let (tls, cert) = crate::test_proxy::tls_acceptor("127.0.0.1");
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let (open, most) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let (paths, high) = (Arc::clone(&seen), Arc::clone(&most));
        tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                let (tls, paths) = (tls.clone(), Arc::clone(&paths));
                let (open, high) = (Arc::clone(&open), Arc::clone(&high));
                tokio::spawn(async move {
                    high.fetch_max(open.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                    let Ok(mut s) = tls.accept(tcp).await else {
                        open.fetch_sub(1, Ordering::SeqCst);
                        return;
                    };
                    let mut head = Vec::new();
                    let mut b = [0u8; 512];
                    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                        match s.read(&mut b).await {
                            Ok(0) | Err(_) => break,
                            Ok(n) => head.extend_from_slice(&b[..n]),
                        }
                    }
                    let head = String::from_utf8_lossy(&head).into_owned();
                    let path = head.split(' ').nth(1).unwrap_or_default().to_owned();
                    paths.lock().unwrap().push(path.clone());
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    let ok = |body: &str| {
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        )
                    };
                    let reply = match path.as_str() {
                        "/secret-good/a.txt" => ok("||a.example^\n||b.example^\n"),
                        "/secret-page/a.txt" => ok("<!doctype html><title>sign in</title>\n"),
                        "/secret-moved/a.txt" => "HTTP/1.1 302 Found\r\nLocation: http://other.example/secret-token/a.txt\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_owned(),
                        "/secret-hang/a.txt" => {
                            tokio::time::sleep(Duration::from_secs(60)).await;
                            ok("||late.example^\n")
                        }
                        _ => "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_owned(),
                    };
                    open.fetch_sub(1, Ordering::SeqCst);
                    let _ = s.write_all(reply.as_bytes()).await;
                    let _ = s.shutdown().await;
                });
            }
        });
        (addr, cert, seen, most)
    }

    /// REQ: FLT-020, API-002 — "Test it" tries a draft's own mirrors one at a time and says of
    /// each, by place and host only, whether it works; `ok` is about `url` alone.
    #[tokio::test]
    async fn flt_020_check_list_tries_the_mirrors_one_at_a_time() {
        let (addr, cert, seen, most) = mirror_server().await;
        let at = |p: &str| format!("https://{addr}/{p}/a.txt");
        let body = serde_json::json!({
            "url": at("secret-good"),
            "mirrors": [at("secret-good2"), at("secret-page"), at("secret-moved"), at("secret-good")],
        });
        // `url` may not be repeated as a mirror.
        let body = {
            let mut b = body;
            b["url"] = serde_json::json!(at("secret-url-missing"));
            b
        };
        let r = list_with(&cfg(), body, true, &[cert], Duration::from_secs(20))
            .await
            .unwrap();
        assert!(!r.ok && r.detail == "not downloaded", "{r:?}");
        let host = addr.to_string();
        let got: Vec<_> = r
            .mirrors
            .iter()
            .map(|m| (m.index, m.host.as_str(), m.ok, m.rules))
            .collect();
        assert_eq!(
            got,
            vec![
                (0, host.as_str(), false, None),
                (1, host.as_str(), false, Some(0)),
                (2, host.as_str(), false, None),
                (3, host.as_str(), true, Some(2)),
            ],
            "{r:?}"
        );
        assert_eq!(r.mirrors[0].error.as_deref(), Some("HTTP 404 Not Found"));
        let said = serde_json::to_string(&r.mirrors).unwrap();
        assert!(!said.contains("secret"), "no path of any address: {said}");
        assert!(r.warnings.is_empty(), "{r:?}");
        assert_eq!(seen.lock().unwrap().len(), 5);
        assert_eq!(most.load(Ordering::SeqCst), 1, "one download at a time");

        // A `url` that works is ok whatever the mirrors give; with no try, none is asked.
        let (addr, cert, seen, _) = mirror_server().await;
        let at = |p: &str| format!("https://{addr}/{p}/a.txt");
        let body = serde_json::json!({ "url": at("secret-good"), "mirrors": [at("gone")] });
        let r = list_with(
            &cfg(),
            body.clone(),
            true,
            std::slice::from_ref(&cert),
            Duration::from_secs(20),
        )
        .await
        .unwrap();
        assert!(r.ok && r.rules == Some(2) && !r.mirrors[0].ok, "{r:?}");
        seen.lock().unwrap().clear();
        let r = list_with(&cfg(), body, false, &[cert], Duration::from_secs(20))
            .await
            .unwrap();
        assert!(r.ok && r.mirrors.is_empty(), "{r:?}");
        assert_eq!(*seen.lock().unwrap(), vec!["/secret-good/a.txt"]);
    }

    /// REQ: FLT-020, API-002 — the mirrors share one time limit: a silent one uses it up and the
    /// ones after it aren't asked.
    #[tokio::test]
    async fn flt_020_check_list_mirrors_share_one_time_limit() {
        let (addr, cert, seen, _) = mirror_server().await;
        let at = |p: &str| format!("https://{addr}/{p}/a.txt");
        let body = serde_json::json!({
            "url": at("secret-good"),
            "mirrors": [at("secret-hang"), at("secret-good2")],
        });
        let started = Instant::now();
        let r = list_with(&cfg(), body, true, &[cert], Duration::from_millis(800))
            .await
            .unwrap();
        assert!(started.elapsed() < Duration::from_secs(20), "{r:?}");
        assert!(r.ok, "{r:?}");
        let got: Vec<_> = r.mirrors.iter().map(|m| (m.ok, m.error.clone())).collect();
        assert!(
            got.len() == 2
                && !got[0].0
                && got[0].1.as_deref().is_some_and(|e| e.contains("timed out")),
            "{got:?}"
        );
        assert!(
            !got[1].0
                && got[1]
                    .1
                    .as_deref()
                    .is_some_and(|e| e.starts_with("not tried")),
            "{got:?}"
        );
        assert!(!seen.lock().unwrap().iter().any(|p| p.contains("good2")));
    }

    /// REQ: FLT-020, API-002 — more than 4 mirrors, or one the configuration refuses, is a 422
    /// before any request, without the address's text.
    #[tokio::test]
    async fn flt_020_check_list_refuses_bad_mirrors_before_any_request() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let url = format!("http://{addr}/list.txt");
        let ok = |n: u8| format!("https://{addr}/secret-{n}");
        for mirrors in [
            vec![ok(1), ok(2), ok(3), ok(4), ok(5)],
            vec![format!("http://{addr}/secret-plain")],
            vec![format!("https://user:secret@{addr}/a")],
            vec![format!("https://{addr}/a?token=secret")],
            vec![ok(1), ok(1)],
            vec![url.clone()],
            vec!["https://:443/secret".to_owned()],
        ] {
            let body = serde_json::json!({ "url": url, "mirrors": mirrors });
            let e = tokio::time::timeout(Duration::from_secs(5), list(&cfg(), body, true))
                .await
                .expect("refused before any download")
                .expect_err(&format!("{mirrors:?}"));
            assert_eq!(e.status, 422, "{e:?}");
            assert!(!format!("{e:?}").contains("secret"), "{e:?}");
        }
        // Mirrors of rules are refused too.
        let body = serde_json::json!({ "rules": ["a.example"], "mirrors": [ok(1)] });
        assert!(list(&cfg(), body, true).await.is_err());
        let asked = tokio::time::timeout(Duration::from_millis(200), listener.accept()).await;
        assert!(asked.is_err(), "nothing was asked");
    }

    /// REQ: FLT-020, API-002 — a very long `mirrors` is refused by its length, at once, whether or
    /// not the caller's mirrors would be asked.
    #[tokio::test]
    async fn flt_020_check_list_refuses_a_huge_mirror_list_at_once() {
        let mut mirrors: Vec<String> = (0..20_000)
            .map(|i| format!("https://a.example/{i}"))
            .collect();
        mirrors.push("http://a.example/plain".into());
        for try_mirrors in [true, false] {
            let body =
                serde_json::json!({ "url": "http://127.0.0.1:9/list.txt", "mirrors": mirrors });
            let started = std::time::Instant::now();
            let e = list(&cfg(), body, try_mirrors).await.expect_err("refused");
            assert_eq!(e.status, 422);
            let said = format!("{e:?}");
            assert!(said.contains("mirrors: at most 4 mirrors"), "{said:.300}");
            assert!(!said.contains("mirrors["), "no address was looked at");
            assert!(started.elapsed() < Duration::from_secs(10));
        }
    }

    /// REQ: FLT-020, API-002 — a mirror is asked under the same guard as the list itself: a
    /// link-local or cloud-metadata address is refused.
    #[tokio::test]
    async fn flt_020_check_list_mirrors_keep_the_link_local_guard() {
        let r = list(
            &cfg(),
            serde_json::json!({
                "url": "http://127.0.0.1:9/list.txt",
                "mirrors": ["https://169.254.169.254/latest/meta-data"],
            }),
            true,
        )
        .await
        .unwrap();
        let m = &r.mirrors[0];
        assert!(
            !m.ok && m.error.as_deref().is_some_and(|e| e.contains("link-local")),
            "{r:?}"
        );
    }
}
