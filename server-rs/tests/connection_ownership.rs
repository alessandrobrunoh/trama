//! The parts of `connection-ownership.e2e-spec.ts` that cross a crate boundary: what the
//! workspace snapshot carries of personal and workspace connections. The rest of that suite is
//! in `crates/integrations/tests/connections.rs`.
#![allow(clippy::large_futures)]

mod common;

use axum::http::StatusCode;
use serde_json::{Value, json};

use common::World;

fn ids(list: &Value) -> Vec<String> {
    list.as_array().unwrap().iter().map(|c| c["id"].as_str().unwrap().to_owned()).collect()
}

#[tokio::test]
async fn the_snapshot_and_the_workspace_list_never_carry_a_personal_connection() {
    let Some(w) = World::new().await else { return };
    let owner = w.signup("Olivia").await;
    let (slug, _) = w.workspace(&owner, "Own Co").await;
    let member = w.signup("Mia").await;
    w.add_member(&owner, &slug, &member, "member").await;
    let base = format!("/api/w/{slug}");

    let created = w
        .post(&member, "/api/me/connections", &json!({ "provider": "github", "token": "tok_mia" }))
        .await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.message());
    let id = created.body["connection"]["id"].as_str().unwrap().to_owned();

    // the workspace's own list and snapshot do not carry it, nor can an admin reach it there
    assert_eq!(w.get(&owner, &format!("{base}/integrations")).await.body, json!([]));
    for res in [
        w.get(&owner, &format!("{base}/integrations/{id}")).await,
        w.patch(&owner, &format!("{base}/integrations/{id}"), &json!({ "label": "x" })).await,
        w.post_empty(&owner, &format!("{base}/integrations/{id}/revoke")).await,
    ] {
        assert_eq!(res.status, StatusCode::NOT_FOUND);
    }
    let snapshot = w.get(&owner, &format!("{base}/snapshot")).await;
    assert_eq!(snapshot.status, StatusCode::OK, "{}", snapshot.message());
    assert_eq!(snapshot.body["integrations"], json!([]));
    // the member cannot manage integrations, so the snapshot gives them none either
    let theirs = w.get(&member, &format!("{base}/snapshot")).await;
    assert_eq!(theirs.body["integrations"], json!([]));

    // still intact for its owner
    let own = w.get(&member, &format!("/api/me/connections/{id}")).await;
    assert_eq!(own.status, StatusCode::OK);
    assert_eq!(own.body["status"], "connected");
    assert_eq!(own.body["label"], "GitHub · mia");
    w.drop().await;
}

#[tokio::test]
async fn a_revoked_workspace_connection_shows_in_the_snapshot() {
    let Some(w) = World::new().await else { return };
    let owner = w.signup("Olivia").await;
    let (slug, _) = w.workspace(&owner, "Own Co").await;
    let base = format!("/api/w/{slug}");

    let acme = w
        .post(
            &owner,
            &format!("{base}/integrations"),
            &json!({ "provider": "github", "token": "tok_acme", "label": "GitHub · Acme" }),
        )
        .await
        .body["connection"]
        .clone();
    let id = acme["id"].as_str().unwrap().to_owned();
    // a personal connection of the same person stays out of it
    w.post(&owner, "/api/me/connections", &json!({ "provider": "github", "token": "tok_acme" }))
        .await;

    let snapshot = w.get(&owner, &format!("{base}/snapshot")).await.body["integrations"].clone();
    assert_eq!(ids(&snapshot), [id.as_str()]);
    assert_eq!(snapshot[0]["status"], "connected");

    let revoked = w.post_empty(&owner, &format!("{base}/integrations/{id}/revoke")).await;
    assert_eq!(revoked.status, StatusCode::OK, "{}", revoked.message());
    assert_eq!(revoked.body["status"], "revoked");
    let snapshot = w.get(&owner, &format!("{base}/snapshot")).await.body["integrations"].clone();
    let found = snapshot.as_array().unwrap().iter().find(|c| c["id"] == id.as_str()).unwrap();
    assert_eq!(found["status"], "revoked");
    assert_eq!(w.delete(&owner, &format!("{base}/integrations/{id}")).await.status, 204);
    w.drop().await;
}
