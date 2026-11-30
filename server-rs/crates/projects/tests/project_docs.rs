//! The project doc routes against a real database and the real access guard.

mod common;

use axum::http::StatusCode;
use sea_orm::{ColumnTrait, EntityTrait, PaginatorTrait, QueryFilter, QueryOrder};
use serde_json::{Value, json};
use trama_contracts::activity::{LiveEventEntity, LiveEventType};
use trama_contracts::projects::PROJECT_DOC_TITLE_TAKEN;
use trama_entities::{domain_events, project_doc_revisions};

use common::{Req, Res, World, agent_token, member, narrowed, person, sql, user, workspace};

const PJ: &str = "/api/w/acme/projects";

/// A workspace `acme` with an owner and two projects, `alpha` and `beta`.
struct Fx {
    w: World,
    owner: String,
    alpha: String,
    beta: String,
}

async fn fx() -> Option<Fx> {
    let w = World::new().await?;
    workspace(w.db(), "acme").await;
    let owner = person(w.db(), "ws_acme", "owner", "owner").await;
    let mut fx = Fx { w, owner, alpha: String::new(), beta: String::new() };
    fx.alpha = fx.project("Alpha").await;
    fx.beta = fx.project("Beta").await;
    Some(fx)
}

impl Fx {
    async fn send(
        &self,
        cookie: &str,
        req: fn(&str) -> Req,
        path: &str,
        body: Option<Value>,
    ) -> Res {
        let req = req(path).session(cookie);
        self.w
            .send(match body {
                Some(body) => req.json(body),
                None => req,
            })
            .await
    }
    async fn get(&self, cookie: &str, path: &str) -> Res {
        self.send(cookie, Req::get, path, None).await
    }
    async fn post(&self, cookie: &str, path: &str, body: Value) -> Res {
        self.send(cookie, Req::post, path, Some(body)).await
    }
    async fn patch(&self, cookie: &str, path: &str, body: Value) -> Res {
        self.send(cookie, Req::patch, path, Some(body)).await
    }
    async fn delete(&self, cookie: &str, path: &str) -> Res {
        self.send(cookie, Req::delete, path, None).await
    }

    async fn project(&self, name: &str) -> String {
        let res = self.post(&self.owner, PJ, json!({ "name": name })).await;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.message());
        res.body["id"].as_str().unwrap().to_owned()
    }

    /// A doc created by `cookie` in `project`; panics unless it is created.
    async fn created(&self, cookie: &str, project: &str, body: Value) -> Value {
        let res = self.post(cookie, &docs(project), body).await;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.message());
        res.body
    }

    async fn revisions_stored(&self, doc: &Value) -> u64 {
        project_doc_revisions::Entity::find()
            .filter(project_doc_revisions::Column::DocId.eq(doc["id"].as_str().unwrap()))
            .count(self.w.db())
            .await
            .unwrap()
    }

    async fn events(&self, kind: &str) -> Vec<domain_events::Model> {
        domain_events::Entity::find()
            .filter(domain_events::Column::Type.eq(kind))
            .order_by_asc(domain_events::Column::At)
            .all(self.w.db())
            .await
            .unwrap()
    }
}

fn docs(project: &str) -> String {
    format!("{PJ}/{project}/docs")
}

fn doc(project: &str, doc: &Value) -> String {
    format!("{PJ}/{project}/docs/{}", doc["id"].as_str().unwrap())
}

const BODY: &str =
    "# Records model\n\n## Decision\n\nA record is **frozen** when its thread closes.\n\nMore.";

#[tokio::test]
async fn a_member_creates_lists_and_reads_docs() {
    let Some(f) = fx().await else { return };
    let maya = person(f.w.db(), "ws_acme", "maya", "member").await;
    let mut live = f.w.events.subscribe();

    assert_eq!(f.get(&maya, &docs(&f.alpha)).await.body, json!([]));
    let created = f
        .created(
            &maya,
            &f.alpha,
            json!({
                "title": "  Records model ",
                "body": BODY,
                "sourceUrl": "https://delta.app/t/immutable",
                "sourceLabel": "Immutable records",
                "sourceTurns": 36,
                "note": "First write-up",
            }),
        )
        .await;
    assert!(created["id"].as_str().unwrap().starts_with("pd_"));
    assert_eq!(created["title"], "Records model");
    assert_eq!(created["projectId"], f.alpha);
    assert_eq!(created["revision"], 1);
    assert_eq!(created["excerpt"], "A record is frozen when its thread closes.");
    assert_eq!(created["words"], 12);
    assert_eq!(created["sourceTurns"], 36);
    assert_eq!(created["createdBy"], json!({ "type": "user", "id": "maya" }));
    assert_eq!(created["updatedBy"], created["createdBy"]);
    assert!(created.get("sourceThread").is_none(), "{created}");
    assert_eq!(f.revisions_stored(&created).await, 1);

    // the list has no bodies, the doc has its body
    let listed = f.get(&maya, &docs(&f.alpha)).await.body;
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert!(listed[0].get("body").is_none());
    let one = f.get(&maya, &doc(&f.alpha, &created)).await;
    assert_eq!(one.status, StatusCode::OK);
    assert_eq!(one.body["body"], BODY);
    // another project has its own list, and does not serve this doc
    assert_eq!(f.get(&f.owner, &docs(&f.beta)).await.body, json!([]));
    assert_eq!(f.get(&f.owner, &doc(&f.beta, &created)).await.status, StatusCode::NOT_FOUND);

    let events = f.events("project.doc_published").await;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].subject, json!({ "type": "project", "id": f.alpha }));
    assert_eq!(events[0].data["docId"], created["id"]);
    assert_eq!(events[0].data["created"], true);
    let mut seen = Vec::new();
    while let Ok(published) = live.try_recv() {
        seen.push((published.event.kind, published.event.entity));
    }
    assert!(seen.contains(&(LiveEventType::Created, LiveEventEntity::ProjectDoc)), "{seen:?}");
    f.w.drop().await;
}

#[tokio::test]
async fn titles_are_unique_in_a_project_ignoring_case() {
    let Some(f) = fx().await else { return };
    let first =
        f.created(&f.owner, &f.alpha, json!({ "title": "Architecture", "body": "A" })).await;
    let res =
        f.post(&f.owner, &docs(&f.alpha), json!({ "title": "architecture", "body": "B" })).await;
    assert_eq!(res.status, StatusCode::CONFLICT);
    assert_eq!(res.body["code"], PROJECT_DOC_TITLE_TAKEN);
    assert_eq!(res.body["docId"], first["id"]);
    // another project may use it
    f.created(&f.owner, &f.beta, json!({ "title": "Architecture", "body": "A" })).await;
    // renaming onto a taken title is refused too
    let other = f.created(&f.owner, &f.alpha, json!({ "title": "Brief", "body": "B" })).await;
    let res = f.patch(&f.owner, &doc(&f.alpha, &other), json!({ "title": "ARCHITECTURE" })).await;
    assert_eq!(res.status, StatusCode::CONFLICT);
    // a blank title or body is a 400
    let res = f.post(&f.owner, &docs(&f.alpha), json!({ "title": "  ", "body": "B" })).await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    let res = f.post(&f.owner, &docs(&f.alpha), json!({ "title": "X", "body": "\n" })).await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    f.w.drop().await;
}

#[tokio::test]
async fn editing_the_text_publishes_a_revision_and_the_source_changes_in_place() {
    let Some(f) = fx().await else { return };
    let created = f
        .created(
            &f.owner,
            &f.alpha,
            json!({ "title": "Brief", "body": "v1", "sourceUrl": "https://delta.app/t/1", "sourceTurns": 3 }),
        )
        .await;
    let url = doc(&f.alpha, &created);

    // nothing changes: same revision, no new row
    let same = f.patch(&f.owner, &url, json!({ "body": "v1" })).await;
    assert_eq!((same.status, same.body["revision"].clone()), (StatusCode::OK, json!(1)));

    // the text: revision 2 with its note
    let revised = f.patch(&f.owner, &url, json!({ "body": "v2", "note": "Rewrote" })).await;
    assert_eq!(revised.body["revision"], 2, "{}", revised.message());
    assert_eq!(revised.body["body"], "v2");

    // the source alone: same revision
    let moved = f.patch(&f.owner, &url, json!({ "sourceTurns": 9 })).await;
    assert_eq!(moved.body["revision"], 2);
    assert_eq!(moved.body["sourceTurns"], 9);
    // a new URL drops the turns of the old one; clearing the URL clears the label too
    let other = f.patch(&f.owner, &url, json!({ "sourceUrl": "https://delta.app/t/2" })).await;
    assert_eq!(other.body["sourceUrl"], "https://delta.app/t/2");
    assert!(other.body.get("sourceTurns").is_none(), "{}", other.body);
    let cleared =
        f.patch(&f.owner, &url, json!({ "sourceUrl": null, "sourceLabel": "kept?" })).await;
    assert!(cleared.body.get("sourceUrl").is_none() && cleared.body.get("sourceLabel").is_none());

    let revisions = f.get(&f.owner, &format!("{url}/revisions")).await.body;
    let numbers: Vec<_> =
        revisions.as_array().unwrap().iter().map(|r| r["revision"].clone()).collect();
    assert_eq!(numbers, [json!(2), json!(1)]);
    assert_eq!(revisions[0]["note"], "Rewrote");
    assert_eq!(revisions[1]["body"], "v1");
    assert_eq!(revisions[1]["sourceTurns"], 3);
    assert_eq!(f.events("project.doc_published").await.len(), 2);
    f.w.drop().await;
}

#[tokio::test]
async fn push_creates_or_revises_by_title_and_accepts_the_project_tag() {
    let Some(f) = fx().await else { return };
    let key = f.get(&f.owner, &format!("{PJ}/{}", f.alpha)).await.body["key"]
        .as_str()
        .unwrap()
        .to_lowercase();
    let push = format!("{PJ}/{key}/docs/push");
    let agent = agent_token(f.w.db(), "ws_acme", "ag_delta").await;
    let send = |body: Value| f.w.send(Req::post(&push).bearer(&agent).json(body));

    let first = send(json!({ "title": "Records model", "body": "v1", "sourceTurns": 1, "sourceUrl": "https://delta.app/t/r" })).await;
    assert_eq!(first.status, StatusCode::OK, "{}", first.message());
    assert_eq!(
        (first.body["created"].clone(), first.body["revised"].clone()),
        (json!(true), json!(true))
    );
    assert_eq!(first.body["doc"]["createdBy"], json!({ "type": "agent", "id": "ag_delta" }));

    // the same text only refreshes the source; the source not sent is kept
    let again = send(json!({ "title": "records model", "body": "v1", "sourceTurns": 7 })).await;
    assert_eq!(
        (again.body["created"].clone(), again.body["revised"].clone()),
        (json!(false), json!(false))
    );
    assert_eq!(again.body["doc"]["sourceTurns"], 7);
    assert_eq!(again.body["doc"]["sourceUrl"], "https://delta.app/t/r");
    assert_eq!(again.body["doc"]["title"], "Records model");

    let revised = send(json!({ "title": "Records model", "body": "v2" })).await;
    assert_eq!(revised.body["revised"], true);
    assert_eq!(revised.body["doc"]["revision"], 2);
    // the source turns stay with the doc until the agent reports new ones
    assert_eq!(revised.body["doc"]["sourceTurns"], 7);
    f.w.drop().await;
}

#[tokio::test]
async fn guests_read_and_people_outside_the_project_see_nothing() {
    let Some(f) = fx().await else { return };
    let created = f.created(&f.owner, &f.alpha, json!({ "title": "Brief", "body": "B" })).await;

    user(f.w.db(), "gus").await;
    let access = json!({
        "projects": { "all": false, "projectIds": [f.alpha] },
        "includeUnassigned": false,
        "grants": ["projects:view", "issues:view", "issues:create"],
    });
    member(f.w.db(), "ws_acme", "gus", "guest", Some(access)).await;
    let gus = common::session(f.w.db(), "gus").await;
    assert_eq!(f.get(&gus, &docs(&f.alpha)).await.status, StatusCode::OK);
    assert_eq!(f.get(&gus, &doc(&f.alpha, &created)).await.status, StatusCode::OK);
    let res = f.post(&gus, &docs(&f.alpha), json!({ "title": "Mine", "body": "B" })).await;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
    let res = f.patch(&gus, &doc(&f.alpha, &created), json!({ "body": "C" })).await;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
    assert_eq!(f.delete(&gus, &doc(&f.alpha, &created)).await.status, StatusCode::FORBIDDEN);

    let nora = narrowed(f.w.db(), "ws_acme", "nora", &[&f.beta], false).await;
    assert_eq!(f.get(&nora, &docs(&f.alpha)).await.status, StatusCode::NOT_FOUND);
    assert_eq!(f.get(&nora, &doc(&f.alpha, &created)).await.status, StatusCode::NOT_FOUND);
    f.w.drop().await;
}

#[tokio::test]
async fn a_task_thread_with_the_same_url_reports_where_the_discussion_is() {
    let Some(f) = fx().await else { return };
    let url = "https://delta.app/t/records";
    let created = f
        .created(
            &f.owner,
            &f.alpha,
            json!({ "title": "Records", "body": "B", "sourceUrl": url, "sourceTurns": 36 }),
        )
        .await;
    sql(
        f.w.db(),
        &format!(
            r#"INSERT INTO issues (id, "workspaceId", key, number, kind, title) VALUES ('is_1', 'ws_acme', 'T-1', 1, 'task', 'T');
               INSERT INTO task_thread_records ("issueId", "workspaceId", "threadUrl", turns, "lastSyncBy")
               VALUES ('is_1', 'ws_acme', '{url}', 48, '{{"type":"agent","id":"a"}}')"#
        ),
    )
    .await;
    let listed = f.get(&f.owner, &docs(&f.alpha)).await.body;
    assert_eq!(listed[0]["sourceThread"]["turns"], 48);
    let one = f.get(&f.owner, &doc(&f.alpha, &created)).await.body;
    assert_eq!(one["sourceThread"]["turns"], 48);
    assert!(one["sourceThread"]["lastSyncAt"].as_str().unwrap().ends_with('Z'));
    f.w.drop().await;
}

#[tokio::test]
async fn deleting_a_doc_removes_its_revisions() {
    let Some(f) = fx().await else { return };
    let created = f.created(&f.owner, &f.alpha, json!({ "title": "Brief", "body": "B" })).await;
    f.patch(&f.owner, &doc(&f.alpha, &created), json!({ "body": "C" })).await;
    assert_eq!(f.delete(&f.owner, &doc(&f.alpha, &created)).await.status, StatusCode::NO_CONTENT);
    assert_eq!(f.get(&f.owner, &doc(&f.alpha, &created)).await.status, StatusCode::NOT_FOUND);
    assert_eq!(f.revisions_stored(&created).await, 0);
    let events = f.events("project.doc_deleted").await;
    assert_eq!(events[0].data, json!({ "docId": created["id"], "title": "Brief" }));
    f.w.drop().await;
}
