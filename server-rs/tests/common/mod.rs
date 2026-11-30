//! The whole API as `trama_api::run` assembles it (every router, the guard, the notification,
//! outgoing webhook and two-way listeners, the live event relay) over a throwaway database, with
//! the outside world replaced: one fake HTTP client for the git providers and webhook receivers,
//! one fake Web Push service.
//!
//! These are the NestJS e2e suites that inject mocks into the in-process app (`HttpClient`,
//! `webpush.sendNotification`) and so cannot run black-box against the Rust server.

#![allow(dead_code, missing_docs)]

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use async_trait::async_trait;
use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Method, Request, StatusCode};
use http_body_util::BodyExt;
use ring::hmac;
use sea_orm_migration::MigratorTrait;
use serde_json::{Value, json};
use tokio::task::JoinHandle;
use tower::ServiceExt;
use trama_core::ids::uid;
use trama_core::testkit::TestDb;
use trama_core::{AppState, Config};
use trama_events::Events;
use trama_integrations::http::{Http, HttpClient, HttpFailure, HttpRequest, HttpResponse};
use trama_notifications::PushService;
use trama_notifications::push::{PushError, PushRequest, SendFuture, WebPushTransport};
use trama_outgoing_webhooks::Dispatcher;
use trama_routing::outbound::Outbound;

/// A key pair from `webpush.generateVAPIDKeys()`.
pub const VAPID_PUBLIC: &str =
    "BODXrduVbuNQrOUZnGQKeSq5sPxxQOtPmx1HX6J03ehUsEywbhn8bBWqABFvJhVD-C4bWM6Bg3Z0lpyXwtN6_dk";
pub const VAPID_PRIVATE: &str = "NHeMxO592vKDztwSEkdk_APEXUt6aq56IbJqsdZzR2s";

// ───────────────────────────── the outside world ─────────────────────────────

/// The path of `url` without its query.
pub fn url_path(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let path = rest.find('/').map_or("/", |i| &rest[i..]);
    path.split('?').next().unwrap_or("/").to_owned()
}

fn url_host(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    rest.split('/').next().unwrap_or_default().to_owned()
}

#[derive(Default)]
struct RemoteState {
    calls: Mutex<Vec<HttpRequest>>,
    fail_issue_writes: AtomicBool,
    flaky: AtomicU32,
}

/// Every outgoing request of the server lands here.
///
/// - `hooks.example.com` is a webhook receiver that answers per path: `/ok`, `/fail` (500),
///   `/gone` (410), `/flaky` (503, then 200), `/down` (connection refused), `/slow` (timeout);
/// - anything else is a GitHub that knows `GET /user` (the login is in the token: `tok_<login>`,
///   anything else is refused), lists three repositories, and records the issue writes two-way
///   rules make (`PATCH /repos/{owner}/{repo}/issues/{n}`, which can be made to fail).
#[derive(Clone, Default)]
pub struct Remote {
    inner: Arc<RemoteState>,
}

impl Remote {
    /// Every request sent so far, oldest first.
    pub fn calls(&self) -> Vec<HttpRequest> {
        self.inner.calls.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// The requests sent to the receiver path `path`.
    pub fn to(&self, path: &str) -> Vec<HttpRequest> {
        self.calls()
            .into_iter()
            .filter(|c| url_host(&c.url) == "hooks.example.com" && url_path(&c.url) == path)
            .collect()
    }

    /// The issue writes sent to GitHub.
    pub fn issue_writes(&self) -> Vec<HttpRequest> {
        self.calls().into_iter().filter(|c| c.method == Method::PATCH).collect()
    }

    pub fn forget(&self) {
        self.inner.calls.lock().unwrap_or_else(PoisonError::into_inner).clear();
    }

    pub fn fail_issue_writes(&self, fail: bool) {
        self.inner.fail_issue_writes.store(fail, Ordering::SeqCst);
    }
}

#[allow(clippy::unnecessary_wraps)] // the answers of `HttpClient::request`
fn reply(status: u16, json: Value) -> Result<HttpResponse, HttpFailure> {
    Ok(HttpResponse { status, headers: BTreeMap::new(), json })
}

#[async_trait]
impl HttpClient for Remote {
    async fn request(&self, req: HttpRequest) -> Result<HttpResponse, HttpFailure> {
        self.inner.calls.lock().unwrap_or_else(PoisonError::into_inner).push(req.clone());
        let path = url_path(&req.url);
        if url_host(&req.url) == "hooks.example.com" {
            return match path.as_str() {
                "/down" => Err(HttpFailure("error sending request: connect ECONNREFUSED".into())),
                "/slow" => Err(HttpFailure("Timed out after 5000 ms".into())),
                "/fail" => reply(500, Value::Null),
                "/gone" => reply(410, Value::Null),
                "/flaky" => {
                    let seen = self.inner.flaky.fetch_add(1, Ordering::SeqCst);
                    reply(if seen == 0 { 503 } else { 200 }, Value::Null)
                }
                _ => reply(200, Value::Null),
            };
        }
        let auth = req
            .headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("authorization"))
            .map(|(_, v)| v.trim_start_matches("Bearer ").to_owned())
            .unwrap_or_default();
        match path.as_str() {
            "/user" => auth.strip_prefix("tok_").map_or_else(
                || reply(401, json!({ "message": "Bad credentials" })),
                |login| reply(200, json!({ "login": login })),
            ),
            "/user/repos" => reply(
                200,
                Value::Array(
                    ["acme/web", "acme/shop", "acme/checkout"]
                        .iter()
                        .map(|full_name| {
                            json!({
                                "full_name": full_name,
                                "html_url": format!("https://github.com/{full_name}"),
                                "default_branch": "main",
                                "private": false,
                            })
                        })
                        .collect(),
                ),
            ),
            p if req.method == Method::PATCH && p.contains("/issues/") => {
                if self.inner.fail_issue_writes.load(Ordering::SeqCst) {
                    reply(500, json!({ "message": "boom" }))
                } else {
                    reply(200, json!({}))
                }
            }
            _ => reply(404, json!({ "message": "Not Found" })),
        }
    }
}

/// `webpush.sendNotification` replaced: records every request and answers as told.
#[derive(Clone, Default)]
pub struct FakePush {
    inner: Arc<Mutex<FakePushState>>,
}

#[derive(Default)]
struct FakePushState {
    calls: Vec<PushRequest>,
    fail_with: Option<PushError>,
}

impl FakePush {
    pub fn calls(&self) -> Vec<PushRequest> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner).calls.clone()
    }

    /// From now on answer with this status (a `WebPushError`), or success for `None`.
    pub fn fail_with(&self, status: Option<u16>) {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner).fail_with =
            status.map(|status| PushError { status: Some(status), message: "gone".into() });
    }

    pub fn reset(&self) {
        let mut state = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        state.calls.clear();
        state.fail_with = None;
    }
}

impl WebPushTransport for FakePush {
    fn send(&self, request: PushRequest) -> SendFuture<'_> {
        let mut state = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        state.calls.push(request);
        let result = state.fail_with.clone().map_or(Ok(()), Err);
        Box::pin(std::future::ready(result))
    }
}

// ───────────────────────────── the application ─────────────────────────────

/// One API instance: its own state, event bus (joined to the others through Postgres), listeners
/// and fake outside world, on a database it shares with other instances.
pub struct Stack {
    pub state: AppState,
    pub app: Router,
    pub events: Events,
    pub remote: Remote,
    pub push: FakePush,
    dispatcher: Dispatcher,
    outbound: Outbound,
    tasks: Vec<JoinHandle<()>>,
}

impl Stack {
    /// Starts an instance over `test`, which must be migrated.
    pub fn start(test: &TestDb) -> Self {
        let config = Config::from_vars(&[
            ("NODE_ENV", "test"),
            ("PUBLIC_URL", "https://trama.test"),
            ("VAPID_PUBLIC_KEY", VAPID_PUBLIC),
            ("VAPID_PRIVATE_KEY", VAPID_PRIVATE),
            ("VAPID_SUBJECT", "mailto:test@example.com"),
            ("TRAMA_WEBHOOK_RETRY_MS", "10"),
        ]);
        let events = Events::start(test.db.clone(), test.url());
        let remote = Remote::default();
        let push = FakePush::default();
        let state = trama_common::with_platform_services(AppState::new(test.db.clone(), config))
            .expect("platform services")
            .with_extension(events.clone())
            .with_extension(Http::new(remote.clone()));
        let state = state.clone().with_extension(
            PushService::from_config(&state.config).with_transport(Arc::new(push.clone())),
        );
        let mut tasks = vec![trama_notifications::spawn(&state)];
        let state = trama_outgoing_webhooks::with_services(state);
        tasks.push(trama_outgoing_webhooks::spawn(&state));
        let outbound = Outbound::new();
        tasks.push(outbound.spawn(&state));
        let dispatcher = Dispatcher::of(&state);
        let app = trama_api::app(state.clone());
        Self { state, app, events, remote, push, dispatcher, outbound, tasks }
    }

    /// Waits for every recorded event to be delivered to the outgoing webhooks.
    pub async fn webhooks_idle(&self) {
        self.dispatcher.idle().await;
    }

    /// Waits for every queued two-way write to be sent.
    pub async fn two_way_idle(&self) {
        self.outbound.idle().await;
    }

    /// Waits until the two-way listener has taken every event recorded so far in the workspace
    /// at `base` (`/api/w/<slug>`) off the bus, and sent what it queued.
    pub async fn settle_two_way(&self, who: &Person, base: &str) {
        let latest = self.get(who, &format!("{base}/events")).await;
        assert_eq!(latest.status, StatusCode::OK, "{}", latest.message());
        if let Some(id) = latest.body[0]["id"].as_str() {
            self.outbound.caught_up(id).await;
        }
        self.outbound.idle().await;
    }

    /// Stops the listeners and the relay.
    pub async fn stop(self) {
        for task in &self.tasks {
            task.abort();
        }
        self.events.shutdown().await;
    }

    pub async fn send(&self, req: Req) -> Res {
        let res = self.app.clone().oneshot(req.build()).await.unwrap();
        let (parts, body) = res.into_parts();
        let bytes = body.collect().await.unwrap().to_bytes();
        let json = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        Res { status: parts.status, headers: parts.headers, body: json, raw: bytes.to_vec() }
    }

    /// A new person, signed up through the real route.
    pub async fn signup(&self, name: &str) -> Person {
        let email = format!("{}@test.dev", uid("u"));
        let res = self
            .send(
                Req::post("/api/auth/signup")
                    .header("x-requested-with", "test")
                    .json(&json!({ "name": name, "email": email, "password": "password123" })),
            )
            .await;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.message());
        let cookie = res
            .headers
            .get_all("set-cookie")
            .iter()
            .filter_map(|c| c.to_str().ok())
            .map(|c| c.split(';').next().unwrap_or_default().to_owned())
            .collect::<Vec<_>>()
            .join("; ");
        Person { id: res.body["user"]["id"].as_str().unwrap().to_owned(), email, cookie }
    }

    /// A workspace `owner` creates through the real route; returns `(slug, id)`.
    pub async fn workspace(&self, owner: &Person, name: &str) -> (String, String) {
        let res = self.post(owner, "/api/workspaces", &json!({ "name": name })).await;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.message());
        (res.body["slug"].as_str().unwrap().to_owned(), res.body["id"].as_str().unwrap().to_owned())
    }

    /// Adds `person` to the workspace `slug` with `role`, as `owner`.
    pub async fn add_member(&self, owner: &Person, slug: &str, person: &Person, role: &str) {
        let res = self
            .post(
                owner,
                &format!("/api/w/{slug}/members"),
                &json!({ "email": person.email, "role": role }),
            )
            .await;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.message());
    }

    pub async fn get(&self, who: &Person, uri: &str) -> Res {
        self.send(Req::get(uri).session(who)).await
    }

    pub async fn post(&self, who: &Person, uri: &str, body: &Value) -> Res {
        self.send(Req::post(uri).session(who).json(body)).await
    }

    /// A `POST` without a body.
    pub async fn post_empty(&self, who: &Person, uri: &str) -> Res {
        self.send(Req::post(uri).session(who)).await
    }

    pub async fn patch(&self, who: &Person, uri: &str, body: &Value) -> Res {
        self.send(Req::patch(uri).session(who).json(body)).await
    }

    pub async fn put(&self, who: &Person, uri: &str, body: &Value) -> Res {
        self.send(Req::new(Method::PUT, uri).session(who).json(body)).await
    }

    pub async fn delete(&self, who: &Person, uri: &str) -> Res {
        self.send(Req::delete(uri).session(who)).await
    }

    pub async fn delete_json(&self, who: &Person, uri: &str, body: &Value) -> Res {
        self.send(Req::delete(uri).session(who).json(body)).await
    }

    /// What GitHub sends: signed with the connection's webhook secret.
    pub async fn github(
        &self,
        connection: &str,
        secret: &str,
        event: &str,
        payload: &Value,
    ) -> Res {
        let body = payload.to_string();
        let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
        let signature = format!("sha256={}", hex::encode(hmac::sign(&key, body.as_bytes())));
        self.send(
            Req::post(&format!("/api/webhooks/github/{connection}"))
                .header("content-type", "application/json")
                .header("x-github-event", event)
                .header("x-github-delivery", &uid("d"))
                .header("x-hub-signature-256", &signature)
                .raw(body),
        )
        .await
    }
}

// ───────────────────────────── provider payloads ─────────────────────────────

/// `{ full_name, html_url, default_branch }` of a GitHub repository.
pub fn repo_of(full_name: &str) -> Value {
    json!({
        "full_name": full_name,
        "html_url": format!("https://github.com/{full_name}"),
        "default_branch": "main",
    })
}

fn merge(target: &mut Value, over: &Value) {
    for (key, value) in over.as_object().expect("an object of overrides") {
        target[key] = value.clone();
    }
}

/// `ghPullRequest` of `server/src/webhooks/fixtures.ts`: a `pull_request` event of `acme/auth-service`.
pub fn gh_pull_request(over: &Value, action: &str) -> Value {
    let mut pull_request = json!({
        "number": 182,
        "title": "AUTH-42: Implement refresh token rotation",
        "body": "Rotates refresh tokens.\n\nCloses AUTH-42",
        "state": "open",
        "draft": false,
        "merged": false,
        "mergeable": null,
        "mergeable_state": "unknown",
        "html_url": "https://github.com/acme/auth-service/pull/182",
        "head": { "sha": "a".repeat(40), "ref": "auth-42/rotation" },
        "requested_reviewers": [],
        "requested_teams": [],
    });
    merge(&mut pull_request, over);
    json!({
        "action": action,
        "number": 182,
        "repository": repo_of("acme/auth-service"),
        "pull_request": pull_request,
    })
}

/// `ghIssue` of `server/src/webhooks/fixtures.ts`, in the repository `repo`.
pub fn gh_issue(repo: &str, over: &Value, action: &str) -> Value {
    let mut issue = json!({
        "number": 31,
        "title": "Login fails after password reset",
        "body": "Steps to reproduce…",
        "state": "open",
        "html_url": "https://github.com/acme/auth-service/issues/31",
        "labels": [{ "name": "bug" }],
        "milestone": null,
        "user": { "login": "octo" },
    });
    merge(&mut issue, over);
    json!({ "action": action, "repository": repo_of(repo), "issue": issue })
}

/// A database and one instance on it.
pub struct World {
    pub test: TestDb,
    pub stack: Stack,
}

impl std::ops::Deref for World {
    type Target = Stack;

    fn deref(&self) -> &Stack {
        &self.stack
    }
}

impl World {
    /// `None` without `TEST_DATABASE_URL`.
    pub async fn new() -> Option<Self> {
        let test = TestDb::create().await?;
        trama_migration::Migrator::up(&test.db, None).await.unwrap();
        let stack = Stack::start(&test);
        Some(Self { test, stack })
    }

    pub async fn drop(self) {
        self.stack.stop().await;
        self.test.drop().await;
    }
}

/// Polls `read` until `ok` accepts what it returned, or fails after about twenty seconds.
pub async fn eventually<T, F, Fut>(what: &str, mut read: F, ok: impl Fn(&T) -> bool) -> T
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = T>,
    T: std::fmt::Debug,
{
    let mut last = read().await;
    for _ in 0..400 {
        if ok(&last) {
            return last;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        last = read().await;
    }
    panic!("timed out waiting for {what}; last: {last:?}");
}

/// A person signed in with a session cookie.
#[derive(Clone)]
pub struct Person {
    pub id: String,
    pub email: String,
    cookie: String,
}

pub struct Res {
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub body: Value,
    pub raw: Vec<u8>,
}

impl Res {
    pub fn message(&self) -> String {
        match &self.body["message"] {
            Value::Array(list) => {
                list.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("; ")
            }
            other => other.as_str().unwrap_or_default().to_owned(),
        }
    }

    /// The whole body as text, to look for secrets in.
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.raw).into_owned()
    }
}

pub struct Req {
    method: Method,
    uri: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
}

impl Req {
    pub fn new(method: Method, uri: &str) -> Self {
        Self { method, uri: uri.to_owned(), headers: Vec::new(), body: None }
    }
    pub fn get(uri: &str) -> Self {
        Self::new(Method::GET, uri)
    }
    pub fn post(uri: &str) -> Self {
        Self::new(Method::POST, uri)
    }
    pub fn patch(uri: &str) -> Self {
        Self::new(Method::PATCH, uri)
    }
    pub fn delete(uri: &str) -> Self {
        Self::new(Method::DELETE, uri)
    }
    pub fn header(mut self, name: &str, value: &str) -> Self {
        self.headers.push((name.to_owned(), value.to_owned()));
        self
    }
    /// A browser session: the cookie and the client id header the web app sends.
    pub fn session(self, who: &Person) -> Self {
        let cookie = who.cookie.clone();
        self.header("cookie", &cookie).header("x-client-id", "test-client")
    }
    pub fn json(self, body: &Value) -> Self {
        self.raw(body.to_string()).header("content-type", "application/json")
    }
    /// The exact bytes to send.
    pub fn raw(mut self, body: String) -> Self {
        self.body = Some(body);
        self
    }
    fn build(self) -> Request<Body> {
        let mut req = Request::builder().method(self.method).uri(self.uri);
        for (name, value) in &self.headers {
            req = req.header(name, value);
        }
        match self.body {
            Some(body) => req.header("content-length", body.len()).body(Body::from(body)).unwrap(),
            None => req.body(Body::empty()).unwrap(),
        }
    }
}
