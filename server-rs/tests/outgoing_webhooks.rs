//! The cases of `outgoing-webhooks.e2e-spec.ts` whose events come from the real routes of other
//! modules (a task or a project created through the API), delivered through the whole stack to a
//! fake receiver. The webhook routes and the delivery task are covered case by case, with events
//! recorded directly, in `crates/outgoing-webhooks/tests/outgoing_webhooks.rs`.
#![allow(clippy::large_futures)]

mod common;

use axum::http::StatusCode;
use serde_json::{Value, json};
use trama_integrations::HttpRequest;
use trama_outgoing_webhooks::signature::verify_signature;

use common::{Person, World};

fn header(req: &HttpRequest, name: &str) -> String {
    req.headers
        .iter()
        .find(|(k, _)| k == name)
        .unwrap_or_else(|| panic!("no {name} header"))
        .1
        .clone()
}

fn body(req: &HttpRequest) -> Value {
    serde_json::from_str(req.raw_body.as_deref().unwrap()).unwrap()
}

fn events(calls: &[HttpRequest]) -> Vec<String> {
    calls.iter().map(|c| header(c, "X-Trama-Event")).collect()
}

struct Fx {
    w: World,
    owner: Person,
    base: String,
    hooks: String,
}

async fn fx() -> Option<Fx> {
    let w = World::new().await?;
    let owner = w.signup("Olivia").await;
    let (slug, _) = w.workspace(&owner, "Hook Co").await;
    let base = format!("/api/w/{slug}");
    let hooks = format!("{base}/outgoing-webhooks");
    Some(Fx { w, owner, base, hooks })
}

impl Fx {
    /// Creates a webhook for `https://hooks.example.com<path>`; returns its id and secret.
    async fn create(&self, path: &str, events: &[&str]) -> (String, String) {
        let res = self
            .w
            .post(
                &self.owner,
                &self.hooks,
                &json!({ "name": format!("hook {path}"), "url": format!("https://hooks.example.com{path}"), "events": events }),
            )
            .await;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.message());
        (
            res.body["webhook"]["id"].as_str().unwrap().to_owned(),
            res.body["secret"].as_str().unwrap().to_owned(),
        )
    }

    async fn task(&self, title: &str) -> Value {
        let res = self
            .w
            .post(
                &self.owner,
                &format!("{}/tasks", self.base),
                &json!({ "kind": "bug", "title": title }),
            )
            .await;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.message());
        res.body
    }

    async fn project(&self, name: &str) -> Value {
        let res = self
            .w
            .post(&self.owner, &format!("{}/projects", self.base), &json!({ "name": name }))
            .await;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.message());
        res.body
    }

    async fn log(&self, id: &str) -> Vec<Value> {
        let res = self.w.get(&self.owner, &format!("{}/{id}/deliveries", self.hooks)).await;
        assert_eq!(res.status, StatusCode::OK, "{}", res.message());
        res.body.as_array().unwrap().clone()
    }
}

#[tokio::test]
async fn a_task_created_through_the_api_is_delivered_signed_and_other_events_are_not_sent() {
    let Some(f) = fx().await else { return };
    let (id, secret) = f.create("/ok", &["issue.*"]).await;
    let issue = f.task("Login fails").await;
    f.project("Core").await; // project.created: not subscribed
    f.w.webhooks_idle().await;

    let calls = f.w.remote.to("/ok");
    assert_eq!(calls.len(), 1);
    let call = &calls[0];
    assert_eq!(call.method, axum::http::Method::POST);
    assert!(call.timeout.unwrap() <= std::time::Duration::from_secs(5));
    let payload = body(call);
    assert_eq!(payload["event"], "issue.created");
    assert_eq!(payload["subject"], json!({ "type": "issue", "id": issue["id"] }));
    assert_eq!(payload["actor"]["type"], "user");
    assert_eq!(payload["actor"]["id"], f.owner.id.as_str());
    let delivery_id = payload["id"].as_str().unwrap();
    assert!(delivery_id.starts_with("ev_"));
    assert_eq!(header(call, "X-Trama-Event"), "issue.created");
    assert_eq!(header(call, "X-Trama-Delivery"), delivery_id);
    // the pre-rename headers are still sent for existing receivers
    assert_eq!(header(call, "X-Nabla-Event"), "issue.created");
    assert_eq!(header(call, "X-Nabla-Signature"), header(call, "X-Trama-Signature"));
    let raw = call.raw_body.as_deref().unwrap();
    let signature = header(call, "X-Trama-Signature");
    assert!(verify_signature(&secret, raw, Some(&signature)));
    assert!(!verify_signature("whsec_wrong", raw, Some(&signature)));

    let log = f.log(&id).await;
    assert_eq!(log.len(), 1);
    assert_eq!(log[0]["event"], "issue.created");
    assert_eq!(
        (log[0]["status"].as_i64(), log[0]["ok"].as_bool(), log[0]["attempt"].as_i64()),
        (Some(200), Some(true), Some(1))
    );
    assert!(log[0]["durationMs"].is_number());
    let hook = f.w.get(&f.owner, &format!("{}/{id}", f.hooks)).await.body;
    assert_eq!(hook["lastStatus"], 200);
    assert!(hook["lastDeliveryAt"].as_str().is_some());
    f.w.drop().await;
}

#[tokio::test]
async fn star_receives_the_projects_events_disabled_receives_nothing_and_reenabling_resumes() {
    let Some(f) = fx().await else { return };
    let (id, _) = f.create("/ok", &["*"]).await;
    f.project("Core").await;
    f.w.webhooks_idle().await;
    assert_eq!(events(&f.w.remote.to("/ok")), ["project.created"]);

    let uri = format!("{}/{id}", f.hooks);
    assert_eq!(f.w.patch(&f.owner, &uri, &json!({ "enabled": false })).await.status, 200);
    let two = f.project("Two").await;
    f.w.webhooks_idle().await;
    assert_eq!(f.w.remote.to("/ok").len(), 1);

    let res =
        f.w.patch(&f.owner, &uri, &json!({ "enabled": true, "events": ["project.deleted"] })).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.message());
    let deleted =
        f.w.delete(&f.owner, &format!("{}/projects/{}", f.base, two["id"].as_str().unwrap())).await;
    assert_eq!(deleted.status, StatusCode::NO_CONTENT);
    f.w.webhooks_idle().await;
    assert_eq!(events(&f.w.remote.to("/ok")), ["project.created", "project.deleted"]);
    f.w.drop().await;
}

#[tokio::test]
async fn a_task_event_retries_once_on_5xx_network_errors_and_timeouts_never_on_4xx() {
    let Some(f) = fx().await else { return };
    let fail = f.create("/fail", &["issue.*"]).await.0;
    let flaky = f.create("/flaky", &["issue.*"]).await.0;
    let down = f.create("/down", &["issue.*"]).await.0;
    let slow = f.create("/slow", &["issue.*"]).await.0;
    let gone = f.create("/gone", &["issue.*"]).await.0;
    f.task("Retry me").await;
    f.w.webhooks_idle().await;

    assert_eq!(f.w.remote.to("/fail").len(), 2); // exactly one retry, no storm
    assert_eq!(f.w.remote.to("/flaky").len(), 2);
    assert_eq!(f.w.remote.to("/down").len(), 2);
    assert_eq!(f.w.remote.to("/slow").len(), 2);
    assert_eq!(f.w.remote.to("/gone").len(), 1);

    let shape = |log: &[Value]| -> Vec<(i64, i64, bool)> {
        log.iter()
            .map(|l| {
                (
                    l["attempt"].as_i64().unwrap(),
                    l["status"].as_i64().unwrap(),
                    l["ok"].as_bool().unwrap(),
                )
            })
            .collect()
    };
    let fail_log = f.log(&fail).await;
    assert_eq!(shape(&fail_log), [(2, 500, false), (1, 500, false)]);
    assert_eq!(fail_log[0]["error"], "HTTP 500");
    assert_eq!(shape(&f.log(&flaky).await), [(2, 200, true), (1, 503, false)]);
    let down_log = f.log(&down).await;
    assert_eq!(
        (down_log[0]["status"].as_i64(), down_log[0]["ok"].as_bool()),
        (Some(0), Some(false))
    );
    assert!(down_log[0]["error"].as_str().unwrap().contains("ECONNREFUSED"));
    assert!(f.log(&slow).await[0]["error"].as_str().unwrap().contains("Timed out"));
    assert_eq!(shape(&f.log(&gone).await), [(1, 410, false)]);
    let hook = f.w.get(&f.owner, &format!("{}/{fail}", f.hooks)).await.body;
    assert_eq!(hook["lastStatus"], 500);
    f.w.drop().await;
}

#[tokio::test]
async fn a_task_created_after_rotating_the_secret_is_signed_with_the_new_one() {
    let Some(f) = fx().await else { return };
    let (id, secret) = f.create("/ok", &["issue.*"]).await;
    let rotated = f.w.post_empty(&f.owner, &format!("{}/{id}/rotate-secret", f.hooks)).await;
    assert_eq!(rotated.status, StatusCode::OK, "{}", rotated.message());
    let rotated = rotated.body["secret"].as_str().unwrap().to_owned();
    assert!(rotated.starts_with("whsec_"));
    assert_ne!(rotated, secret);

    f.task("After rotation").await;
    f.w.webhooks_idle().await;
    let calls = f.w.remote.to("/ok");
    let call = calls.last().unwrap();
    let raw = call.raw_body.as_deref().unwrap();
    let signature = header(call, "X-Trama-Signature");
    assert!(verify_signature(&rotated, raw, Some(&signature)));
    assert!(!verify_signature(&secret, raw, Some(&signature)));
    f.w.drop().await;
}
