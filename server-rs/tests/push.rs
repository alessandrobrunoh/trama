//! `push.e2e-spec.ts` through the whole stack: a task assigned through the real route reaches the
//! assignee's devices through the notification listener and a fake push service. The routes and
//! the delivery rules are covered with recorded events in `crates/notifications/tests/push.rs`.
#![allow(clippy::large_futures)]

mod common;

use std::time::Duration;

use axum::http::StatusCode;
use serde_json::{Value, json};

use common::{FakePush, Person, Res, VAPID_PUBLIC, World, eventually};

/// Public push services: IP literals need no name lookup.
const PHONE: &str = "https://8.8.8.8/dev-phone";

fn sub(endpoint: &str) -> Value {
    json!({ "endpoint": endpoint, "keys": { "p256dh": "BPlaceholderKeyForTests", "auth": "authsecret" } })
}

struct Fx {
    w: World,
    owner: Person,
    dev: Person,
    slug: String,
}

async fn fx() -> Option<Fx> {
    let w = World::new().await?;
    let owner = w.signup("Pia Owner").await;
    let (slug, _) = w.workspace(&owner, "Push Co").await;
    let dev = w.signup("Dev Dario").await;
    w.add_member(&owner, &slug, &dev, "member").await;
    Some(Fx { w, owner, dev, slug })
}

impl Fx {
    /// Creates a task assigned to the developer; returns its key.
    async fn assign(&self, title: &str) -> String {
        let res = self
            .w
            .post(
                &self.owner,
                &format!("/api/w/{}/tasks", self.slug),
                &json!({ "title": title, "kind": "bug", "assigneeId": self.dev.id }),
            )
            .await;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.message());
        res.body["key"].as_str().unwrap().to_owned()
    }

    /// Waits until the developer's inbox holds `count` items, so the listener has handled the
    /// event and everything it was going to push has been pushed.
    async fn inbox_has(&self, count: usize) {
        let uri = format!("/api/w/{}/notifications", self.slug);
        eventually(
            "the inbox",
            || async { self.w.get(&self.dev, &uri).await.body["items"].as_array().unwrap().len() },
            |n| *n >= count,
        )
        .await;
        tokio::time::sleep(Duration::from_millis(300)).await;
    }

    /// The developer registers a device.
    async fn put(&self, body: &Value) -> Res {
        self.w.put(&self.dev, "/api/me/push/subscription", body).await
    }

    fn push(&self) -> &FakePush {
        &self.w.push
    }
}

#[tokio::test]
async fn exposes_the_public_key_registers_a_device_idempotently_and_forgets_it() {
    let Some(f) = fx().await else { return };
    let status = f.w.get(&f.dev, "/api/me/push").await;
    assert_eq!(status.status, StatusCode::OK);
    assert_eq!(status.body["enabled"], true);
    assert_eq!(status.body["publicKey"], VAPID_PUBLIC);

    assert_eq!(f.put(&sub("http://insecure.example/x")).await.status, StatusCode::BAD_REQUEST);
    let half = json!({ "endpoint": "https://push.example/a", "keys": { "p256dh": "x" } });
    assert_eq!(f.put(&half).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(f.put(&sub(PHONE)).await.status, StatusCode::OK);
    assert_eq!(f.put(&sub(PHONE)).await.status, StatusCode::OK);
    for _ in 0..2 {
        let res =
            f.w.delete_json(&f.dev, "/api/me/push/subscription", &json!({ "endpoint": PHONE }))
                .await;
        assert_eq!(res.status, StatusCode::NO_CONTENT);
    }
    f.w.drop().await;
}

#[tokio::test]
async fn sends_a_system_notification_to_the_assignees_devices_when_push_is_on() {
    let Some(f) = fx().await else { return };
    let res = f.put(&sub(PHONE)).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.message());

    let key = f.assign("Pager duty").await;
    let calls =
        eventually("the push", || async { f.push().calls() }, |calls| !calls.is_empty()).await;
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].endpoint, PHONE);
    let payload: Value = serde_json::from_str(&calls[0].payload).unwrap();
    let notification = &payload["notification"];
    assert_eq!(notification["title"], format!("Pia Owner assigned you {key}: Pager duty"));
    assert_eq!(
        notification["data"]["onActionClick"]["default"],
        json!({ "operation": "navigateLastFocusedOrOpen", "url": format!("/{}/tasks/{key}", f.slug) })
    );
    f.w.drop().await;
}

#[tokio::test]
async fn respects_the_per_kind_push_switch_and_drops_dead_subscriptions() {
    let Some(f) = fx().await else { return };
    f.put(&sub(PHONE)).await;
    let settings = |push: bool| json!({ "settings": { "assigned": { "push": push } } });

    let res = f.w.patch(&f.dev, "/api/me/notification-settings", &settings(false)).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.message());
    f.assign("Quiet one").await;
    f.inbox_has(1).await;
    assert!(f.push().calls().is_empty());

    let res = f.w.patch(&f.dev, "/api/me/notification-settings", &settings(true)).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.message());
    f.push().fail_with(Some(410));
    f.assign("Dead device").await;
    eventually("the attempt", || async { f.push().calls() }, |calls| !calls.is_empty()).await;
    // the 410 removes the subscription
    f.inbox_has(2).await;
    f.push().reset();
    f.assign("After the 410").await;
    f.inbox_has(3).await;
    assert!(f.push().calls().is_empty());
    f.w.drop().await;
}
