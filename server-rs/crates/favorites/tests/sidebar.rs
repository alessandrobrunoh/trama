//! The sidebar preference routes against a real database and the real access guard.

mod common;

use axum::http::StatusCode;
use serde_json::{Value, json};
use trama_contracts::activity::{LiveEventEntity, LiveEventType};

use common::{Req, Res, World, agent_token, person, workspace};

const SIDEBAR: &str = "/api/w/acme/sidebar";

struct Fx {
    w: World,
    owner: String,
}

async fn fx() -> Option<Fx> {
    let w = World::new().await?;
    workspace(w.db(), "acme").await;
    let owner = person(w.db(), "ws_acme", "owner", "owner").await;
    Some(Fx { w, owner })
}

impl Fx {
    async fn get(&self, cookie: &str) -> Value {
        let res = self.w.send(Req::get(SIDEBAR).session(cookie)).await;
        assert_eq!(res.status, StatusCode::OK, "{}", res.message());
        res.body
    }

    async fn put(&self, cookie: &str, body: Value) -> Res {
        self.w.send(Req::put(SIDEBAR).session(cookie).json(body)).await
    }
}

#[tokio::test]
async fn starts_empty_and_keeps_what_is_saved() {
    let Some(f) = fx().await else { return };
    assert_eq!(f.get(&f.owner).await, json!({ "hiddenProjectIds": [], "hiddenSections": [] }));

    let res = f
        .put(&f.owner, json!({ "hiddenProjectIds": ["pj_1", "pj_2"], "hiddenSections": ["views"] }))
        .await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.message());
    assert_eq!(res.body["hiddenProjectIds"], json!(["pj_1", "pj_2"]));
    assert_eq!(res.body["hiddenSections"], json!(["views"]));
    assert!(res.body["updatedAt"].is_string());

    let saved = f.get(&f.owner).await;
    assert_eq!(saved["hiddenProjectIds"], json!(["pj_1", "pj_2"]));
    assert_eq!(saved["hiddenSections"], json!(["views"]));
    f.w.drop().await;
}

#[tokio::test]
async fn a_field_left_out_keeps_its_list() {
    let Some(f) = fx().await else { return };
    f.put(&f.owner, json!({ "hiddenProjectIds": ["pj_1"], "hiddenSections": ["agent"] })).await;

    let res = f.put(&f.owner, json!({ "hiddenSections": [] })).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.message());
    assert_eq!(res.body["hiddenProjectIds"], json!(["pj_1"]));
    assert_eq!(res.body["hiddenSections"], json!([]));

    let res = f.put(&f.owner, json!({ "hiddenProjectIds": [] })).await;
    assert_eq!(res.body, f.get(&f.owner).await);
    assert_eq!(res.body["hiddenProjectIds"], json!([]));
    f.w.drop().await;
}

#[tokio::test]
async fn are_private_per_person_and_per_workspace() {
    let Some(f) = fx().await else { return };
    let db = f.w.db();
    let other = person(db, "ws_acme", "other", "viewer").await;
    workspace(db, "globex").await;
    common::member(db, "ws_globex", "owner", "owner", None).await;

    f.put(&f.owner, json!({ "hiddenProjectIds": ["pj_1"] })).await;
    // a viewer keeps their own sidebar too
    let res = f.put(&other, json!({ "hiddenSections": ["shared"] })).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.message());

    assert_eq!(f.get(&f.owner).await["hiddenProjectIds"], json!(["pj_1"]));
    assert_eq!(f.get(&f.owner).await["hiddenSections"], json!([]));
    assert_eq!(f.get(&other).await["hiddenProjectIds"], json!([]));
    let globex = f.w.send(Req::get("/api/w/globex/sidebar").session(&f.owner)).await;
    assert_eq!(globex.status, StatusCode::OK, "{}", globex.message());
    assert_eq!(globex.body["hiddenProjectIds"], json!([]));
    f.w.drop().await;
}

#[tokio::test]
async fn refuses_bad_input_and_agent_tokens() {
    let Some(f) = fx().await else { return };
    for body in [
        json!({ "hiddenProjectIds": "pj_1" }),
        json!({ "hiddenProjectIds": [42] }),
        json!({ "hiddenSections": ["banana"] }),
    ] {
        let res = f.put(&f.owner, body.clone()).await;
        assert_eq!(res.status, StatusCode::BAD_REQUEST, "{body}");
    }
    assert_eq!(f.get(&f.owner).await["hiddenSections"], json!([]));

    let secret = agent_token(f.w.db(), "ws_acme", "ag_1").await;
    let res = f.w.send(Req::get(SIDEBAR).bearer(&secret)).await;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
    let res =
        f.w.send(Req::put(SIDEBAR).bearer(&secret).json(json!({ "hiddenSections": [] }))).await;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
    f.w.drop().await;
}

#[tokio::test]
async fn tells_only_the_owner_about_a_change() {
    let Some(f) = fx().await else { return };
    let mut live = f.w.events.subscribe();
    f.put(&f.owner, json!({ "hiddenSections": ["timer"] })).await;
    f.put(&f.owner, json!({ "hiddenSections": ["bad"] })).await;

    let mut seen = Vec::new();
    while let Ok(published) = live.try_recv() {
        assert_eq!(published.workspace_id, "ws_acme");
        assert_eq!(published.user_id.as_deref(), Some("owner"));
        seen.push((published.event.kind, published.event.entity));
    }
    assert_eq!(seen, [(LiveEventType::Updated, LiveEventEntity::Sidebar)]);
    f.w.drop().await;
}
