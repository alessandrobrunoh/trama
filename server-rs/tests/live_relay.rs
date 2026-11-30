//! `live-relay.e2e-spec.ts` through the whole stack: two API instances on one database, work
//! done through the real routes of one reaches the live streams of the other through Postgres
//! `LISTEN` / `NOTIFY`, and still reaches its own streams exactly once. The relay itself is
//! covered in `crates/events/tests/relay.rs`.
#![allow(clippy::large_futures)]

mod common;

use std::time::Duration;

use sea_orm_migration::MigratorTrait;
use serde_json::json;
use trama_contracts::activity::{LiveEventEntity, LiveEventType};
use trama_core::testkit::TestDb;
use trama_events::PublishedEvent;

use common::{Stack, eventually};

async fn two_instances() -> Option<(TestDb, Stack, Stack)> {
    let test = TestDb::create().await?;
    trama_migration::Migrator::up(&test.db, None).await.unwrap();
    let a = Stack::start(&test);
    let b = Stack::start(&test);
    eventually(
        "both listeners",
        || async { a.events.is_listening() && b.events.is_listening() },
        |up| *up,
    )
    .await;
    Some((test, a, b))
}

fn issue_events(events: &[PublishedEvent], workspace_id: &str) -> Vec<(LiveEventType, String)> {
    events
        .iter()
        .filter(|e| e.workspace_id == workspace_id && e.event.entity == LiveEventEntity::Issue)
        .map(|e| (e.event.kind, e.event.id.clone()))
        .collect()
}

#[tokio::test]
async fn live_events_of_a_task_created_on_one_instance_reach_the_streams_of_another() {
    let Some((test, a, b)) = two_instances().await else { return };
    let dev = a.signup("Relay Dev").await;
    let (slug, workspace_id) = a.workspace(&dev, "Relay Co").await;

    // Instance B has its own bus; it only hears about instance A's work through the database.
    let mut heard = b.events.subscribe();
    let created = a
        .post(&dev, &format!("/api/w/{slug}/tasks"), &json!({ "title": "Relay 0", "kind": "bug" }))
        .await;
    assert_eq!(created.status, 201, "{}", created.message());
    let id = created.body["id"].as_str().unwrap().to_owned();
    assert!(id.starts_with("in_"));

    let got = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let event = heard.recv().await.unwrap();
            if event.workspace_id == workspace_id
                && event.event.entity == LiveEventEntity::Issue
                && event.event.kind == LiveEventType::Created
            {
                return event;
            }
        }
    })
    .await
    .expect("the event of instance A on instance B");
    assert_eq!(got.event.id, id);

    a.stop().await;
    b.stop().await;
    test.drop().await;
}

#[tokio::test]
async fn live_events_of_a_task_still_reach_its_own_instance_exactly_once() {
    let Some((test, a, b)) = two_instances().await else { return };
    let dev = a.signup("Echo Dev").await;
    let (slug, workspace_id) = a.workspace(&dev, "Echo Co").await;
    let mut own = a.events.subscribe();

    let created = a
        .post(&dev, &format!("/api/w/{slug}/tasks"), &json!({ "title": "Once", "kind": "bug" }))
        .await;
    assert_eq!(created.status, 201, "{}", created.message());
    let id = created.body["id"].as_str().unwrap().to_owned();
    // the relay has had time to echo it back through Postgres
    tokio::time::sleep(Duration::from_millis(800)).await;

    let mut seen = Vec::new();
    while let Ok(event) = own.try_recv() {
        seen.push(event);
    }
    let created_here: Vec<_> = issue_events(&seen, &workspace_id)
        .into_iter()
        .filter(|(kind, event_id)| *kind == LiveEventType::Created && *event_id == id)
        .collect();
    assert_eq!(created_here.len(), 1, "{created_here:?}");

    a.stop().await;
    b.stop().await;
    test.drop().await;
}
