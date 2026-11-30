//! The `inbound review requests` case of `external-identities.e2e-spec.ts`: a signed GitHub
//! `pull_request` webhook reaches the person behind the requested login, through the webhook
//! route, the artifact linker, the external identity resolver and the notification inbox. The
//! endpoint and resolver cases of that suite are in
//! `crates/external-identities/tests/external_identities.rs`.
#![allow(clippy::large_futures, clippy::too_many_lines)]

mod common;

use axum::http::StatusCode;
use serde_json::{Value, json};

use common::{Person, Stack, World, eventually, gh_pull_request};

async fn review_asked(w: &Stack, who: &Person, base: &str) -> Vec<Value> {
    let res = w.get(who, &format!("{base}/notifications")).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.message());
    res.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| n["kind"] == "review_requested")
        .cloned()
        .collect()
}

#[tokio::test]
async fn review_requests_tell_the_person_behind_the_requested_login_whichever_of_their_logins_it_is()
 {
    let Some(w) = World::new().await else { return };
    let owner = w.signup("Olivia").await;
    let reviewer = w.signup("Rae").await;
    let assignee = w.signup("Alex").await;
    let (slug, _) = w.workspace(&owner, "Review Co").await;
    let base = format!("/api/w/{slug}");
    w.add_member(&owner, &slug, &reviewer, "member").await;
    w.add_member(&owner, &slug, &assignee, "member").await;

    // Rae reviews from two accounts, typed in by hand
    let (rae_work, rae_home) = ("rae-work", "rae-home");
    for login in [rae_work, rae_home] {
        let res = w
            .post(
                &reviewer,
                "/api/me/external-identities",
                &json!({ "provider": "github", "login": login }),
            )
            .await;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.message());
    }
    // Olivia's is proven by a connection, which records its login as an identity
    let olivia = "olivia-gh";
    let res = w
        .post(
            &owner,
            "/api/me/connections",
            &json!({ "provider": "github", "token": format!("tok_{olivia}") }),
        )
        .await;
    assert_eq!(res.status, StatusCode::CREATED, "{}", res.message());

    let connection = w
        .post(
            &owner,
            &format!("{base}/integrations"),
            &json!({ "provider": "github", "token": "tok_workspace-bot" }),
        )
        .await;
    assert_eq!(connection.status, StatusCode::CREATED, "{}", connection.message());
    let connection_id = connection.body["connection"]["id"].as_str().unwrap().to_owned();
    let secret = connection.body["webhook"]["secret"].as_str().unwrap().to_owned();
    let send = |payload: Value| {
        let (w, connection_id, secret) = (&w, &connection_id, &secret);
        async move {
            let res = w.github(connection_id, secret, "pull_request", &payload).await;
            assert_eq!(res.status, StatusCode::OK, "{}", res.text());
        }
    };

    let first = w
        .post(
            &owner,
            &format!("{base}/tasks"),
            &json!({ "title": "Rotate tokens", "kind": "feature", "assigneeId": assignee.id }),
        )
        .await;
    assert_eq!(first.status, StatusCode::CREATED, "{}", first.message());
    let first_key = first.body["key"].as_str().unwrap().to_owned();
    let mut payload = gh_pull_request(
        &json!({
            "number": 301,
            "title": format!("{first_key}: rotate"),
            "body": "",
            "requested_reviewers": [{ "login": rae_home }],
        }),
        "review_requested",
    );
    payload["requested_reviewer"] = json!({ "login": rae_home.to_uppercase() });
    payload["sender"] = json!({ "login": olivia });
    send(payload).await;

    let got = eventually(
        "the review request",
        || review_asked(&w, &reviewer, &base),
        |items| !items.is_empty(),
    )
    .await;
    assert_eq!(got[0]["link"], format!("tasks/{first_key}"));
    // not the assignee: the asked person
    assert!(review_asked(&w, &assignee, &base).await.is_empty());
    // nor the person who caused it
    assert!(review_asked(&w, &owner, &base).await.is_empty());

    // the sender has a verified login: the artifact is credited to them, not to "system"
    let artifacts = w.get(&owner, &format!("{base}/tasks/{first_key}/artifacts")).await;
    assert_eq!(artifacts.status, StatusCode::OK, "{}", artifacts.message());
    let artifacts = artifacts.body.as_array().unwrap().clone();
    assert_eq!(artifacts.len(), 1);
    assert_eq!(artifacts[0]["authorRef"], json!({ "type": "user", "id": owner.id }));

    // a login typed by hand is not proof enough to credit someone for what happened in GitHub
    let second = w
        .post(&owner, &format!("{base}/tasks"), &json!({ "title": "Audit log", "kind": "feature" }))
        .await;
    assert_eq!(second.status, StatusCode::CREATED, "{}", second.message());
    let second_key = second.body["key"].as_str().unwrap().to_owned();
    let mut payload = gh_pull_request(
        &json!({
            "number": 302,
            "title": format!("{second_key}: audit"),
            "body": "",
            "requested_reviewers": [{ "login": rae_work }],
        }),
        "review_requested",
    );
    payload["requested_reviewer"] = json!({ "login": rae_work });
    payload["sender"] = json!({ "login": rae_home });
    send(payload).await;
    eventually(
        "the second review request",
        || review_asked(&w, &reviewer, &base),
        |items| items.len() > 1,
    )
    .await;
    let audit = w.get(&owner, &format!("{base}/tasks/{second_key}/artifacts")).await;
    assert_eq!(audit.body[0]["authorRef"], json!({ "type": "system" }));
    w.drop().await;
}
