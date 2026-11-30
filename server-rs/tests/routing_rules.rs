//! `routing-rules.e2e-spec.ts`, case by case, through the whole stack: the routing rule routes,
//! signed GitHub webhooks delivered to the real webhook endpoint, the tasks and artifacts they
//! place, and the two-way writes to a fake GitHub. The suite builds one application and a fresh
//! workspace per case; so does each group here (one database per group, one workspace per case).
#![allow(clippy::large_futures, clippy::too_many_lines)]

mod common;

use axum::http::StatusCode;
use serde_json::{Value, json};

use common::{Person, Res, World, gh_issue, gh_pull_request, repo_of};

/// `toMatchObject`: every key of `expected` is in `actual` with a matching value (objects
/// recursively, everything else exactly).
fn assert_subset(actual: &Value, expected: &Value, path: &str) {
    if let (Value::Object(a), Value::Object(e)) = (actual, expected) {
        for (key, value) in e {
            assert_subset(a.get(key).unwrap_or(&Value::Null), value, &format!("{path}.{key}"));
        }
    } else {
        assert_eq!(actual, expected, "{path}");
    }
}

/// The body of `res`, which must have answered `status`.
fn expect(res: &Res, status: u16) -> Value {
    assert_eq!(res.status.as_u16(), status, "{}: {}", res.message(), res.text());
    res.body.clone()
}

/// A workspace with an owner, a member, a viewer, two projects and the owner's connection.
struct Fx<'a> {
    w: &'a World,
    owner: Person,
    member: Person,
    viewer: Person,
    base: String,
    web: Value,
    shop: Value,
    conn: String,
    hook: String,
}

impl<'a> Fx<'a> {
    async fn new(w: &'a World) -> Fx<'a> {
        w.remote.forget();
        w.remote.fail_issue_writes(false);
        let owner = w.signup("Olivia").await;
        let (slug, _) = w.workspace(&owner, "Route Co").await;
        let member = w.signup("Mia").await;
        w.add_member(&owner, &slug, &member, "member").await;
        let viewer = w.signup("Vic").await;
        w.add_member(&owner, &slug, &viewer, "viewer").await;
        let base = format!("/api/w/{slug}");
        let web = expect(
            &w.post(&owner, &format!("{base}/projects"), &json!({ "name": "Web app" })).await,
            201,
        );
        let shop = expect(
            &w.post(&owner, &format!("{base}/projects"), &json!({ "name": "Shop" })).await,
            201,
        );
        let acme = expect(
            &w.post(
                &owner,
                &format!("{base}/integrations"),
                &json!({ "provider": "github", "token": "tok_acme", "label": "GitHub · Acme" }),
            )
            .await,
            201,
        );
        let conn = acme["connection"]["id"].as_str().unwrap().to_owned();
        let hook = acme["webhook"]["secret"].as_str().unwrap().to_owned();
        Fx { w, owner, member, viewer, base, web, shop, conn, hook }
    }

    fn rules(&self, project: &Value) -> String {
        format!("{}/projects/{}/routing-rules", self.base, project["id"].as_str().unwrap())
    }

    /// A rule of the owner's connection.
    async fn add(&self, project: &Value, source_path: &str, extra: &Value) -> Res {
        let mut body =
            json!({ "provider": "github", "sourcePath": source_path, "connectionId": self.conn });
        for (key, value) in extra.as_object().unwrap() {
            body[key] = value.clone();
        }
        self.w.post(&self.owner, &self.rules(project), &body).await
    }

    /// What the owner sees of a project's sources.
    async fn overview(&self, project: &Value) -> Value {
        expect(&self.w.get(&self.owner, &self.rules(project)).await, 200)
    }

    /// What GitHub sends, signed with the owner's connection.
    async fn deliver(&self, event: &str, payload: &Value) -> Res {
        self.w.github(&self.conn, &self.hook, event, payload).await
    }

    async fn task(&self, who: &Person, key: &str) -> Value {
        expect(&self.w.get(who, &format!("{}/tasks/{key}", self.base)).await, 200)
    }

    /// The owner moves a task to `status`.
    async fn set_status(&self, key: &str, status: &str) {
        let res = self
            .w
            .patch(&self.owner, &format!("{}/tasks/{key}", self.base), &json!({ "status": status }))
            .await;
        expect(&res, 200);
    }

    async fn personal(&self, who: &Person, token: &str) -> Value {
        expect(
            &self
                .w
                .post(who, "/api/me/connections", &json!({ "provider": "github", "token": token }))
                .await,
            201,
        )
    }
}

fn issue(repo: &str, number: i64, over: &Value, action: &str) -> Value {
    let mut merged = json!({
        "number": number,
        "title": format!("Issue {number}"),
        "html_url": format!("https://github.com/{repo}/issues/{number}"),
    });
    for (key, value) in over.as_object().unwrap() {
        merged[key] = value.clone();
    }
    gh_issue(repo, &merged, action)
}

fn first_key(res: &Res) -> String {
    res.body["issues"][0].as_str().unwrap_or_else(|| panic!("{}", res.text())).to_owned()
}

// ───────────────────────────── rules ─────────────────────────────

#[tokio::test]
async fn rules() {
    let Some(w) = World::new().await else { return };

    // adds a source, lists it with its connection and health, edits and removes it
    let f = Fx::new(&w).await;
    let rule = expect(&f.add(&f.web, "https://github.com/acme/web.git", &json!({})).await, 201);
    assert_subset(
        &rule,
        &json!({
            "projectId": f.web["id"], "provider": "github", "host": "github.com",
            "sourcePath": "acme/web", "direction": "inbound", "filters": {}, "health": "ok",
            "taskCount": 0,
            "connection": { "id": f.conn, "label": "GitHub · Acme", "ownerType": "workspace" },
        }),
        "rule",
    );
    let overview = f.overview(&f.web).await;
    assert_eq!(overview["rules"].as_array().unwrap().len(), 1);
    assert_eq!(
        overview["stats"],
        json!({ "tasksArrived": 0, "unmatchedPlaced": 0, "rulesFailing": 0 })
    );
    assert_eq!(overview["canManage"], true);
    let text = overview.to_string();
    assert!(
        !text.contains("tok_") && !text.contains("\"secret\"") && !text.contains("webhookSecret")
    );

    let rule_uri = format!("{}/{}", f.rules(&f.web), rule["id"].as_str().unwrap());
    let edited = expect(
        &w.patch(
            &f.owner,
            &rule_uri,
            &json!({ "direction": "two_way", "filters": { "labels": ["bug"] } }),
        )
        .await,
        200,
    );
    assert_subset(
        &edited,
        &json!({ "direction": "two_way", "filters": { "labels": ["bug"] } }),
        "edited",
    );
    assert_eq!(w.delete(&f.owner, &rule_uri).await.status, StatusCode::NO_CONTENT);
    assert_eq!(f.overview(&f.web).await["rules"], json!([]));
    assert_eq!(w.delete(&f.owner, &rule_uri).await.status, StatusCode::NOT_FOUND);

    // rejects a source that is not valid for the connection
    let f = Fx::new(&w).await;
    for (extra, source_path, status) in [
        (json!({}), "acme", 400),
        (json!({}), "a/b/c", 400),
        (json!({}), "https://gitlab.com/a/b", 400),
        (json!({ "provider": "gitlab" }), "acme/web", 400),
        (json!({ "provider": "svn" }), "acme/web", 400),
        (json!({ "connectionId": "ic_nope" }), "acme/web", 404),
        (json!({ "direction": "both" }), "acme/web", 400),
        (
            json!({ "filters": { "labels": (0..11).map(|i| format!("l{i}")).collect::<Vec<_>>() } }),
            "acme/web",
            400,
        ),
    ] {
        let res = f.add(&f.web, source_path, &extra).await;
        assert_eq!(res.status.as_u16(), status, "{source_path} {extra}: {}", res.text());
    }

    // one source, one project: duplicates and overlaps are a 409
    let f = Fx::new(&w).await;
    expect(&f.add(&f.web, "acme/web", &json!({})).await, 201);
    // the same source again, in another letter case, here or in another project
    assert_eq!(f.add(&f.web, "acme/web", &json!({})).await.status, StatusCode::CONFLICT);
    assert_eq!(f.add(&f.web, "ACME/Web", &json!({})).await.status, StatusCode::CONFLICT);
    let other = f.add(&f.shop, "acme/web", &json!({})).await;
    assert_eq!(other.status, StatusCode::CONFLICT);
    assert!(other.message().contains("\"Web app\""), "{}", other.message());
    assert!(
        other.message().to_lowercase().contains("one source, one project"),
        "{}",
        other.message()
    );
    // a group over a repository that is already routed, and a repository inside a routed group
    assert_eq!(f.add(&f.shop, "acme/*", &json!({})).await.status, StatusCode::CONFLICT);
    assert_eq!(f.add(&f.shop, "lab/*", &json!({})).await.status, StatusCode::CREATED);
    assert_eq!(f.add(&f.web, "lab/tools", &json!({})).await.status, StatusCode::CONFLICT);
    assert_eq!(f.add(&f.web, "lab/*", &json!({})).await.status, StatusCode::CONFLICT);
    // a name that merely starts the same is not inside acme/*
    assert_eq!(f.add(&f.shop, "acme-labs/app", &json!({})).await.status, StatusCode::CREATED);
    // filters keep two rules on one source apart only when they cannot match the same item
    let by = |milestone: &str| json!({ "filters": { "milestone": milestone } });
    assert_eq!(f.add(&f.web, "split/app", &by("v1")).await.status, StatusCode::CREATED);
    assert_eq!(f.add(&f.shop, "split/app", &by("v2")).await.status, StatusCode::CREATED);
    assert_eq!(f.add(&f.shop, "split/app", &by("V1")).await.status, StatusCode::CONFLICT);
    assert_eq!(
        f.add(&f.shop, "split/app", &json!({ "filters": { "labels": ["bug"] } })).await.status,
        StatusCode::CONFLICT
    );
    assert_eq!(f.add(&f.shop, "split/app", &json!({})).await.status, StatusCode::CONFLICT);

    // editing filters cannot create an overlap
    let f = Fx::new(&w).await;
    assert_eq!(f.add(&f.web, "split/app", &by("v1")).await.status, StatusCode::CREATED);
    let second = expect(&f.add(&f.shop, "split/app", &by("v2")).await, 201);
    let second_uri = format!("{}/{}", f.rules(&f.shop), second["id"].as_str().unwrap());
    let clash = w.patch(&f.owner, &second_uri, &json!({ "filters": { "milestone": "v1" } })).await;
    assert_eq!(clash.status, StatusCode::CONFLICT);
    let fine = w.patch(&f.owner, &second_uri, &json!({ "filters": { "milestone": "v3" } })).await;
    assert_eq!(fine.status, StatusCode::OK, "{}", fine.message());
    w.drop().await;
}

// ───────────────────────────── permissions ─────────────────────────────

#[tokio::test]
async fn permissions() {
    let Some(w) = World::new().await else { return };

    // lets anyone who sees the project read its sources, and only people who can create tasks
    // change them
    let f = Fx::new(&w).await;
    expect(&f.add(&f.web, "acme/web", &json!({})).await, 201);
    let rules = f.rules(&f.web);
    let overview = expect(&w.get(&f.viewer, &rules).await, 200);
    assert_eq!(overview["rules"].as_array().unwrap().len(), 1);
    assert_eq!(overview["canManage"], false);
    let forbidden = w
        .post(
            &f.viewer,
            &rules,
            &json!({ "provider": "github", "sourcePath": "acme/api", "connectionId": f.conn }),
        )
        .await;
    assert_eq!(forbidden.status, StatusCode::FORBIDDEN);
    let suggestions = w.get(&f.viewer, &format!("{rules}/suggestions?provider=github")).await;
    assert_eq!(suggestions.status, StatusCode::FORBIDDEN);

    // a member may add sources through their own connection, never through one they cannot pick
    let mine =
        f.personal(&f.member, "tok_mia").await["connection"]["id"].as_str().unwrap().to_owned();
    let through_workspace = w
        .post(
            &f.member,
            &rules,
            &json!({ "provider": "github", "sourcePath": "mia/notes", "connectionId": f.conn }),
        )
        .await;
    // a workspace connection needs the integrations permission
    assert_eq!(through_workspace.status, StatusCode::NOT_FOUND);
    let added = expect(
        &w.post(
            &f.member,
            &rules,
            &json!({ "provider": "github", "sourcePath": "mia/notes", "connectionId": mine }),
        )
        .await,
        201,
    );
    assert_subset(
        &added["connection"],
        &json!({ "ownerType": "user", "ownerName": "Mia", "mine": true }),
        "connection",
    );
    let seen_by_owner = f.overview(&f.web).await;
    let theirs =
        seen_by_owner["rules"].as_array().unwrap().iter().find(|r| r["id"] == added["id"]).unwrap();
    assert!(theirs["connection"].get("mine").is_none());

    // someone else's personal connection is not theirs to use
    let olivia =
        f.personal(&f.owner, "tok_olivia").await["connection"]["id"].as_str().unwrap().to_owned();
    let other = w
        .post(
            &f.member,
            &rules,
            &json!({ "provider": "github", "sourcePath": "mia/other", "connectionId": olivia }),
        )
        .await;
    assert_eq!(other.status, StatusCode::NOT_FOUND);
    let rule_uri = format!("{rules}/{}", added["id"].as_str().unwrap());
    assert_eq!(
        w.patch(&f.member, &rule_uri, &json!({ "connectionId": olivia })).await.status,
        StatusCode::NOT_FOUND
    );

    // taking createIssues away from the role takes the right to change sources with it
    let workspace = expect(&w.get(&f.owner, &f.base).await, 200);
    let caps: Vec<Value> = workspace["settings"]["roles"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == "member")
        .unwrap()["capabilities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| *c != "createIssues")
        .cloned()
        .collect();
    let patched = w
        .patch(&f.owner, &format!("{}/roles/member", f.base), &json!({ "capabilities": caps }))
        .await;
    assert_eq!(patched.status, StatusCode::OK, "{}", patched.message());
    let more = w
        .post(
            &f.member,
            &rules,
            &json!({ "provider": "github", "sourcePath": "mia/more", "connectionId": mine }),
        )
        .await;
    assert_eq!(more.status, StatusCode::FORBIDDEN);
    assert_eq!(w.delete(&f.member, &rule_uri).await.status, StatusCode::FORBIDDEN);
    assert_eq!(expect(&w.get(&f.member, &rules).await, 200)["canManage"], false);

    // hides a project from someone whose access does not include it
    let f = Fx::new(&w).await;
    expect(&f.add(&f.web, "acme/web", &json!({})).await, 201);
    let members = expect(&w.get(&f.owner, &format!("{}/members", f.base)).await, 200);
    let membership = members
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["userId"] == f.member.id.as_str())
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let limited = json!({ "access": { "projects": { "all": false, "projectIds": [f.shop["id"]] }, "includeUnassigned": false } });
    let res = w.patch(&f.owner, &format!("{}/members/{membership}", f.base), &limited).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.message());
    assert_eq!(w.get(&f.member, &f.rules(&f.web)).await.status, StatusCode::NOT_FOUND);
    let hidden = w
        .post(
            &f.member,
            &f.rules(&f.web),
            &json!({ "provider": "github", "sourcePath": "x/y", "connectionId": f.conn }),
        )
        .await;
    assert_eq!(hidden.status, StatusCode::NOT_FOUND);
    assert_eq!(w.get(&f.member, &f.rules(&f.shop)).await.status, StatusCode::OK);

    // does not let another workspace touch a rule
    let f = Fx::new(&w).await;
    let rule = expect(&f.add(&f.web, "acme/web", &json!({})).await, 201);
    let stranger = w.signup("Stan").await;
    assert_eq!(w.get(&stranger, &f.rules(&f.web)).await.status, StatusCode::NOT_FOUND);
    let uri = format!("{}/{}", f.rules(&f.web), rule["id"].as_str().unwrap());
    assert_eq!(w.delete(&stranger, &uri).await.status, StatusCode::NOT_FOUND);
    w.drop().await;
}

// ───────────────────────────── sources of a repository the connection can see ─────────────────

#[tokio::test]
async fn suggestions_and_connection_options() {
    let Some(w) = World::new().await else { return };

    // suggests repositories and says where they already go
    let f = Fx::new(&w).await;
    expect(&f.add(&f.web, "acme/web", &json!({})).await, 201);
    expect(&f.add(&f.shop, "acme/shop", &json!({})).await, 201);
    let uri =
        format!("{}/suggestions?provider=github&connectionId={}&q=acme/", f.rules(&f.web), f.conn);
    let res = expect(&w.get(&f.owner, &uri).await, 200);
    let items = res["items"].as_array().unwrap();
    let by = |path: &str| items.iter().find(|i| i["sourcePath"] == path);
    assert_subset(by("acme/checkout").unwrap(), &json!({ "status": "available" }), "acme/checkout");
    assert_subset(by("acme/web").unwrap(), &json!({ "status": "this_project" }), "acme/web");
    assert_subset(
        by("acme/shop").unwrap(),
        &json!({ "status": "other_project", "projectName": "Shop" }),
        "acme/shop",
    );
    assert!(by("acme/*").is_some());
    assert_eq!(items[0]["status"], "available");
    assert!(res.get("error").is_none());

    // lists the connections a person may pick, with the workspace one suggested
    let f = Fx::new(&w).await;
    f.personal(&f.owner, "tok_olivia").await;
    let options = expect(
        &w.get(&f.owner, &format!("{}/connections?provider=github", f.rules(&f.web))).await,
        200,
    );
    let shape: Vec<(String, String, bool)> = options
        .as_array()
        .unwrap()
        .iter()
        .map(|o| {
            (
                o["label"].as_str().unwrap().to_owned(),
                o["ownerType"].as_str().unwrap().to_owned(),
                o["suggested"].as_bool().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        shape,
        [
            ("GitHub · Acme".to_owned(), "workspace".to_owned(), true),
            ("GitHub · olivia".to_owned(), "user".to_owned(), false)
        ]
    );
    assert_eq!(options[0]["id"], f.conn.as_str());
    w.drop().await;
}

// ───────────────────────────── inbound routing ─────────────────────────────

#[tokio::test]
async fn inbound_routing() {
    let Some(w) = World::new().await else { return };

    // places an issue no task explains in the rule's project, once, and follows its state
    let f = Fx::new(&w).await;
    expect(&f.add(&f.web, "acme/web", &json!({})).await, 201);
    let opened = f.deliver("issues", &issue("acme/web", 31, &json!({}), "opened")).await;
    assert_eq!(opened.status, StatusCode::OK, "{}", opened.text());
    assert_subset(&opened.body, &json!({ "status": "processed", "routed": "created" }), "opened");
    let key = first_key(&opened);
    let task = f.task(&f.owner, &key).await;
    assert_subset(
        &task,
        &json!({
            "projectId": f.web["id"], "title": "Issue 31", "source": "github", "kind": "bug",
            "status": "backlog", "externalUrl": "https://github.com/acme/web/issues/31",
        }),
        "task",
    );
    // a redelivery or an edit makes no second task
    let edited = f.deliver("issues", &issue("acme/web", 31, &json!({}), "edited")).await;
    assert_eq!(edited.status, StatusCode::ACCEPTED);
    assert_eq!(edited.body["status"], "ignored");
    let overview = f.overview(&f.web).await;
    assert_subset(&overview["rules"][0], &json!({ "taskCount": 1, "health": "ok" }), "rule");
    assert!(overview["rules"][0]["lastSyncAt"].as_str().is_some());
    assert_subset(&overview["stats"], &json!({ "tasksArrived": 1, "unmatchedPlaced": 0 }), "stats");
    // the host closes it, then reopens it: the task follows
    let closed = json!({ "state": "closed" });
    assert_eq!(
        f.deliver("issues", &issue("acme/web", 31, &closed, "closed")).await.status,
        StatusCode::OK
    );
    assert_eq!(f.task(&f.owner, &key).await["status"], "done");
    assert_eq!(
        f.deliver("issues", &issue("acme/web", 31, &json!({}), "reopened")).await.status,
        StatusCode::OK
    );
    assert_eq!(f.task(&f.owner, &key).await["status"], "todo");
    let not_planned = json!({ "state": "closed", "state_reason": "not_planned" });
    assert_eq!(
        f.deliver("issues", &issue("acme/web", 31, &not_planned, "closed")).await.status,
        StatusCode::OK
    );
    assert_eq!(f.task(&f.owner, &key).await["status"], "canceled");

    // leaves alone what no rule takes: another repository, a closed issue it never saw, a label
    // it does not match
    let f = Fx::new(&w).await;
    expect(&f.add(&f.web, "acme/web", &json!({})).await, 201);
    expect(
        &f.add(&f.shop, "acme/shop", &json!({ "filters": { "labels": ["frontend"] } })).await,
        201,
    );
    let elsewhere = f.deliver("issues", &issue("other/repo", 1, &json!({}), "opened")).await;
    assert_eq!(elsewhere.status, StatusCode::ACCEPTED);
    assert!(
        elsewhere.body["reason"].as_str().unwrap().contains("no routing rule"),
        "{}",
        elsewhere.text()
    );
    let unseen = f.deliver("issues", &issue("acme/web", 2, &closed, "closed")).await;
    assert_eq!(
        (unseen.status, unseen.body["status"].as_str()),
        (StatusCode::ACCEPTED, Some("ignored"))
    );
    let backend = json!({ "labels": [{ "name": "backend" }] });
    let other_label = f.deliver("issues", &issue("acme/shop", 3, &backend, "opened")).await;
    assert_eq!(
        (other_label.status, other_label.body["status"].as_str()),
        (StatusCode::ACCEPTED, Some("ignored"))
    );
    let frontend = json!({ "labels": [{ "name": "Frontend" }, { "name": "ui" }] });
    let matched = f.deliver("issues", &issue("acme/shop", 4, &frontend, "opened")).await;
    assert_eq!(matched.status, StatusCode::OK, "{}", matched.text());
    assert_eq!(f.task(&f.owner, &first_key(&matched)).await["projectId"], f.shop["id"]);

    // prefers the repository rule to a group rule that also contains it
    let f = Fx::new(&w).await;
    expect(&f.add(&f.shop, "acme/*", &json!({})).await, 201);
    let sent = f.deliver("issues", &issue("acme/anything", 8, &json!({}), "opened")).await;
    assert_eq!(sent.status, StatusCode::OK, "{}", sent.text());
    assert_eq!(f.task(&f.owner, &first_key(&sent)).await["projectId"], f.shop["id"]);

    // places a pull request that names no task, and keeps the one that does with its task
    let f = Fx::new(&w).await;
    expect(&f.add(&f.web, "acme/web", &json!({})).await, 201);
    let pr = |over: Value, action: &str| {
        let mut merged = json!({ "number": 5, "html_url": "https://github.com/acme/web/pull/5" });
        for (key, value) in over.as_object().unwrap() {
            merged[key] = value.clone();
        }
        let mut payload = gh_pull_request(&merged, action);
        payload["repository"] = repo_of("acme/web");
        payload
    };
    let placed = f
        .deliver(
            "pull_request",
            &pr(json!({ "title": "Refactor login", "body": "No key here" }), "opened"),
        )
        .await;
    assert_eq!(placed.status, StatusCode::OK, "{}", placed.text());
    assert_subset(&placed.body, &json!({ "status": "processed", "routed": "created" }), "placed");
    let key = first_key(&placed);
    let task = f.task(&f.owner, &key).await;
    assert_subset(
        &task,
        &json!({ "projectId": f.web["id"], "title": "Refactor login", "status": "in_review" }),
        "task",
    );
    let artifacts_uri = format!("{}/tasks/{}/artifacts", f.base, task["id"].as_str().unwrap());
    let artifacts = expect(&w.get(&f.owner, &artifacts_uri).await, 200);
    assert_eq!(artifacts.as_array().unwrap().len(), 1);
    assert_subset(
        &artifacts[0],
        &json!({ "kind": "pull_request", "externalId": "#5", "state": "open" }),
        "artifact",
    );
    // a later event of the same pull request updates it and creates nothing
    let merged = f
        .deliver(
            "pull_request",
            &pr(json!({ "title": "Refactor login", "body": "No key here", "state": "closed", "merged": true }), "closed"),
        )
        .await;
    assert_eq!(merged.status, StatusCode::OK, "{}", merged.text());
    assert_subset(&merged.body, &json!({ "status": "processed", "artifactsUpdated": 1 }), "merged");
    assert_eq!(expect(&w.get(&f.owner, &artifacts_uri).await, 200)[0]["state"], "merged");
    let overview = f.overview(&f.web).await;
    assert_eq!(overview["rules"][0]["taskCount"], 1);
    assert_subset(&overview["stats"], &json!({ "tasksArrived": 1, "unmatchedPlaced": 1 }), "stats");
    // a pull request that carries a task key is matched by key, as before; the rule places nothing
    let existing = expect(
        &w.post(
            &f.owner,
            &format!("{}/tasks", f.base),
            &json!({ "title": "Existing work", "kind": "feature", "projectId": f.web["id"] }),
        )
        .await,
        201,
    );
    let existing_key = existing["key"].as_str().unwrap();
    let keyed = f
        .deliver(
            "pull_request",
            &pr(
                json!({
                    "number": 6,
                    "title": format!("{existing_key}: Implement it"),
                    "html_url": "https://github.com/acme/web/pull/6",
                }),
                "opened",
            ),
        )
        .await;
    assert_eq!(keyed.status, StatusCode::OK, "{}", keyed.text());
    assert_eq!(keyed.body["issues"], json!([existing_key]));
    assert!(keyed.body.get("routed").is_none());
    assert_eq!(f.overview(&f.web).await["rules"][0]["taskCount"], 1);

    // routes the events of a personal connection through its rules
    let f = Fx::new(&w).await;
    let created = f.personal(&f.member, "tok_mia").await;
    let mine = created["connection"]["id"].as_str().unwrap();
    let rule = expect(
        &w.post(
            &f.member,
            &f.rules(&f.web),
            &json!({ "provider": "github", "sourcePath": "mia/notes", "connectionId": mine }),
        )
        .await,
        201,
    );
    let secret = created["webhook"]["secret"].as_str().unwrap();
    let sent = w.github(mine, secret, "issues", &issue("mia/notes", 3, &json!({}), "opened")).await;
    assert_eq!(sent.status, StatusCode::OK, "{}", sent.text());
    assert_eq!(sent.body["routed"], "created");
    assert_eq!(f.task(&f.member, &first_key(&sent)).await["projectId"], f.web["id"]);
    let seen = expect(&w.get(&f.member, &f.rules(&f.web)).await, 200);
    let ours = seen["rules"].as_array().unwrap().iter().find(|r| r["id"] == rule["id"]).unwrap();
    assert_eq!(ours["taskCount"], 1);

    // does not route events that arrive through another connection than the rule's
    let f = Fx::new(&w).await;
    expect(&f.add(&f.web, "acme/web", &json!({})).await, 201);
    let mine = f.personal(&f.member, "tok_mia").await;
    let sent = w
        .github(
            mine["connection"]["id"].as_str().unwrap(),
            mine["webhook"]["secret"].as_str().unwrap(),
            "issues",
            &issue("acme/web", 9, &json!({}), "opened"),
        )
        .await;
    assert_eq!(sent.status, StatusCode::ACCEPTED, "{}", sent.text());
    assert_eq!(sent.body["status"], "ignored");
    w.drop().await;
}

// ───────────────────────────── two-way sync ─────────────────────────────

#[tokio::test]
async fn two_way_sync() {
    let Some(w) = World::new().await else { return };

    // closes and reopens the external issue when the task is closed and reopened in Trama
    let f = Fx::new(&w).await;
    expect(&f.add(&f.web, "two/way", &json!({ "direction": "two_way" })).await, 201);
    let key = first_key(&f.deliver("issues", &issue("two/way", 7, &json!({}), "opened")).await);
    w.remote.forget();
    f.set_status(&key, "done").await;
    w.settle_two_way(&f.owner, &f.base).await;
    let writes = w.remote.issue_writes();
    assert_eq!(writes.len(), 1);
    assert_eq!(writes[0].url, "https://api.github.com/repos/two/way/issues/7");
    assert_subset(
        writes[0].body.as_ref().unwrap(),
        &json!({ "state": "closed", "state_reason": "completed" }),
        "close",
    );
    // moving between two open or two closed statuses writes nothing
    f.set_status(&key, "canceled").await;
    w.settle_two_way(&f.owner, &f.base).await;
    assert_eq!(w.remote.issue_writes().len(), 1);
    f.set_status(&key, "todo").await;
    w.settle_two_way(&f.owner, &f.base).await;
    let writes = w.remote.issue_writes();
    assert_eq!(writes.len(), 2);
    assert_subset(
        writes[1].body.as_ref().unwrap(),
        &json!({ "state": "open", "state_reason": "reopened" }),
        "reopen",
    );
    assert_subset(
        &f.overview(&f.web).await["rules"][0],
        &json!({ "direction": "two_way", "health": "ok" }),
        "rule",
    );

    // closes as not planned when the task is canceled
    let f = Fx::new(&w).await;
    expect(&f.add(&f.web, "two/way", &json!({ "direction": "two_way" })).await, 201);
    let key = first_key(&f.deliver("issues", &issue("two/way", 8, &json!({}), "opened")).await);
    w.remote.forget();
    f.set_status(&key, "canceled").await;
    w.settle_two_way(&f.owner, &f.base).await;
    assert_subset(
        w.remote.issue_writes()[0].body.as_ref().unwrap(),
        &json!({ "state": "closed", "state_reason": "not_planned" }),
        "cancel",
    );

    // does nothing for an inbound rule, and never echoes what the host itself closed
    let f = Fx::new(&w).await;
    expect(&f.add(&f.web, "in/only", &json!({})).await, 201);
    expect(&f.add(&f.shop, "two/way", &json!({ "direction": "two_way" })).await, 201);
    let inbound = first_key(&f.deliver("issues", &issue("in/only", 1, &json!({}), "opened")).await);
    let both = first_key(&f.deliver("issues", &issue("two/way", 2, &json!({}), "opened")).await);
    w.remote.forget();
    f.set_status(&inbound, "done").await;
    let closed =
        f.deliver("issues", &issue("two/way", 2, &json!({ "state": "closed" }), "closed")).await;
    assert_eq!(closed.status, StatusCode::OK, "{}", closed.text());
    w.settle_two_way(&f.owner, &f.base).await;
    assert_eq!(f.task(&f.owner, &both).await["status"], "done");
    assert!(w.remote.issue_writes().is_empty());

    // shows a failed write on the rule, and clears it on the next one that works
    let f = Fx::new(&w).await;
    expect(&f.add(&f.web, "two/way", &json!({ "direction": "two_way" })).await, 201);
    let key = first_key(&f.deliver("issues", &issue("two/way", 3, &json!({}), "opened")).await);
    w.remote.fail_issue_writes(true);
    f.set_status(&key, "done").await;
    w.settle_two_way(&f.owner, &f.base).await;
    let overview = f.overview(&f.web).await;
    assert_eq!(overview["rules"][0]["health"], "error");
    let reason = overview["rules"][0]["healthReason"].as_str().unwrap();
    assert!(reason.contains("Could not close two/way#3"), "{reason}");
    assert_eq!(overview["stats"]["rulesFailing"], 1);
    w.remote.fail_issue_writes(false);
    // the host still has it open: nothing to write
    f.set_status(&key, "todo").await;
    f.set_status(&key, "done").await;
    w.settle_two_way(&f.owner, &f.base).await;
    assert_eq!(f.overview(&f.web).await["rules"][0]["health"], "ok");

    // refuses two-way where the host cannot close issues
    let f = Fx::new(&w).await;
    // bitbucket has no connection here, so this is rejected for the provider before the
    // connection is looked at
    let res =
        f.add(&f.web, "a/b", &json!({ "provider": "bitbucket", "direction": "two_way" })).await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    w.drop().await;
}

// ───────────────────────────── health ─────────────────────────────

#[tokio::test]
async fn health() {
    let Some(w) = World::new().await else { return };
    // reports a rule whose connection was revoked or removed, and recovers when switched
    let f = Fx::new(&w).await;
    let first =
        f.personal(&f.member, "tok_mia").await["connection"]["id"].as_str().unwrap().to_owned();
    let second = expect(
        &w.post(
            &f.member,
            "/api/me/connections",
            &json!({ "provider": "github", "token": "tok_mia-work", "label": "GitHub · work" }),
        )
        .await,
        201,
    )["connection"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let rule = expect(
        &w.post(
            &f.member,
            &f.rules(&f.web),
            &json!({ "provider": "github", "sourcePath": "client-group/*", "connectionId": first }),
        )
        .await,
        201,
    );

    let revoked = w.post_empty(&f.member, &format!("/api/me/connections/{first}/revoke")).await;
    assert_eq!(revoked.status, StatusCode::OK, "{}", revoked.message());
    let seen = f.overview(&f.web).await;
    assert_subset(&seen["rules"][0], &json!({ "id": rule["id"], "health": "error" }), "rule");
    assert_eq!(
        seen["rules"][0]["healthReason"],
        "Mia's connection was revoked. New issues from client-group aren't arriving."
    );
    assert_eq!(seen["stats"]["rulesFailing"], 1);

    // switching to a connection that works puts it right; a revoked one cannot be picked
    let uri = format!("{}/{}", f.rules(&f.web), rule["id"].as_str().unwrap());
    assert_eq!(
        w.patch(&f.member, &uri, &json!({ "connectionId": first })).await.status,
        StatusCode::NOT_FOUND
    );
    let switched = expect(&w.patch(&f.member, &uri, &json!({ "connectionId": second })).await, 200);
    assert_subset(
        &switched,
        &json!({ "health": "ok", "connection": { "label": "GitHub · work" } }),
        "switched",
    );

    // deleting the connection leaves the rule in place, in error
    assert_eq!(
        w.delete(&f.member, &format!("/api/me/connections/{second}")).await.status,
        StatusCode::NO_CONTENT
    );
    let seen = f.overview(&f.web).await;
    assert!(seen["rules"][0].get("connectionId").is_none());
    assert_eq!(seen["rules"][0]["health"], "error");
    assert!(seen["rules"][0]["healthReason"].as_str().unwrap().contains("was removed"));
    w.drop().await;
}
