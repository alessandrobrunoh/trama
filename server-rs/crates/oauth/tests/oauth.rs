//! The OAuth flow end to end against a real database: registration, consent, the code and
//! refresh grants and revocation, with the access guard in front of the consent routes.

#![allow(missing_docs)]

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use sea_orm::{ActiveModelTrait, DatabaseConnection, Set};
use sea_orm_migration::MigratorTrait;
use serde_json::{Value, json};
use tower::ServiceExt;
use trama_auth::tokens::{NewToken, authenticate, create_token};
use trama_contracts::common::ActorRef;
use trama_contracts::roles::{TokenScope, fresh_workspace_roles};
use trama_core::testkit::TestDb;
use trama_core::{AppState, Config};
use trama_entities::{memberships, users, workspaces};
use trama_oauth::rules::s256;

const HASH: &str = "$argon2id$v=19$m=65536,p=4,t=3$xV+4DNQq8ppsv6u/pifM1Q$oli1O6AARXzBwvEyabPrnDfW3iozierTQTNYkbYmuAU";
const VERIFIER: &str = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const REDIRECT: &str = "http://127.0.0.1:33418/callback";
const ISSUER: &str = "https://trama.test";

struct World {
    test: TestDb,
    app: Router,
}

struct Res {
    status: StatusCode,
    body: Value,
    headers: axum::http::HeaderMap,
}

impl World {
    async fn new() -> Option<Self> {
        let test = TestDb::create().await?;
        trama_migration::Migrator::up(&test.db, None).await.unwrap();
        let state = AppState::new(test.db.clone(), Config::from_vars(&[("APP_URL", ISSUER)]));
        let app = trama_oauth::router()
            .into_app(state.clone())
            .merge(trama_oauth::protocol_router().with_state(state));
        Some(Self { test, app })
    }

    fn db(&self) -> &DatabaseConnection {
        &self.test.db
    }

    async fn send(&self, req: Request<Body>) -> Res {
        let res = self.app.clone().oneshot(req).await.unwrap();
        let (parts, body) = res.into_parts();
        let bytes = body.collect().await.unwrap().to_bytes();
        Res {
            status: parts.status,
            body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
            headers: parts.headers,
        }
    }

    async fn register(&self, body: Value) -> Res {
        self.send(
            Request::post("/api/oauth/register")
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
    }

    async fn form(&self, uri: &str, pairs: &[(&str, &str)]) -> Res {
        let body =
            url::form_urlencoded::Serializer::new(String::new()).extend_pairs(pairs).finish();
        self.send(
            Request::post(uri)
                .header("content-type", "application/x-www-form-urlencoded")
                .body(Body::from(body))
                .unwrap(),
        )
        .await
    }

    async fn info(&self, cookie: &str, query: &str) -> Res {
        self.send(
            Request::get(format!("/api/oauth/authorize?{query}"))
                .header("cookie", cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
    }

    async fn approve(&self, cookie: &str, slug: &str, params: Value, scope: &str) -> Res {
        self.send(
            Request::post(format!("/api/w/{slug}/oauth/authorize"))
                .header("cookie", cookie)
                .header("x-client-id", "test")
                .header("content-type", "application/json")
                .body(Body::from(json!({ "params": params, "scope": scope }).to_string()))
                .unwrap(),
        )
        .await
    }
}

async fn person(db: &DatabaseConnection, ws: &str, id: &str, role: &str) -> String {
    users::ActiveModel {
        id: Set(id.to_owned()),
        name: Set(format!("User {id}")),
        email: Set(format!("{id}@test.dev")),
        password_hash: Set(HASH.to_owned()),
        avatar_hue: Set(7),
        ..Default::default()
    }
    .insert(db)
    .await
    .unwrap();
    memberships::ActiveModel {
        id: Set(format!("mb_{ws}_{id}")),
        workspace_id: Set(ws.to_owned()),
        user_id: Set(id.to_owned()),
        role: Set(role.to_owned()),
        ..Default::default()
    }
    .insert(db)
    .await
    .unwrap();
    let s = trama_auth::service::create_session(db, id, Some("test")).await.unwrap();
    format!("trama_session={}", s.raw)
}

async fn workspace(db: &DatabaseConnection, slug: &str) {
    workspaces::ActiveModel {
        id: Set(format!("ws_{slug}")),
        name: Set(slug.to_uppercase()),
        slug: Set(slug.to_owned()),
        settings: Set(json!({ "roles": fresh_workspace_roles() })),
        personal: Set(false),
        ..Default::default()
    }
    .insert(db)
    .await
    .unwrap();
}

fn params(client_id: &str) -> Value {
    json!({
        "client_id": client_id,
        "redirect_uri": REDIRECT,
        "response_type": "code",
        "state": "st-1",
        "scope": "read write",
        "code_challenge": s256(VERIFIER),
        "code_challenge_method": "S256",
        "resource": "https://trama.test/mcp",
    })
}

fn query(params: &Value) -> String {
    let pairs: Vec<(String, String)> = params
        .as_object()
        .unwrap()
        .iter()
        .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_owned()))
        .collect();
    url::form_urlencoded::Serializer::new(String::new()).extend_pairs(pairs).finish()
}

fn param_of(url: &str, name: &str) -> Option<String> {
    url::Url::parse(url)
        .unwrap()
        .query_pairs()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.into_owned())
}

async fn client(world: &World) -> String {
    let res = world
        .register(
            json!({ "client_name": "Delta.dev", "redirect_uris": ["http://127.0.0.1:1/callback"] }),
        )
        .await;
    assert_eq!(res.status, StatusCode::CREATED, "{}", res.body);
    res.body["client_id"].as_str().unwrap().to_owned()
}

/// Approves as `cookie` in `acme` and returns the code.
async fn code(world: &World, cookie: &str, client_id: &str, scope: &str) -> String {
    let res = world.approve(cookie, "acme", params(client_id), scope).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.body);
    let url = res.body["redirectUrl"].as_str().unwrap();
    assert!(url.starts_with(REDIRECT), "{url}");
    assert_eq!(param_of(url, "state").as_deref(), Some("st-1"));
    assert_eq!(param_of(url, "iss").as_deref(), Some(ISSUER));
    param_of(url, "code").unwrap()
}

async fn exchange(world: &World, client_id: &str, code: &str, verifier: &str) -> Res {
    world
        .form(
            "/api/oauth/token",
            &[
                ("grant_type", "authorization_code"),
                ("client_id", client_id),
                ("code", code),
                ("redirect_uri", REDIRECT),
                ("code_verifier", verifier),
                ("resource", "https://trama.test/mcp"),
            ],
        )
        .await
}

#[tokio::test]
async fn a_client_signs_in_refreshes_and_is_revoked() {
    let Some(world) = World::new().await else { return };
    workspace(world.db(), "acme").await;
    let cookie = person(world.db(), "ws_acme", "u_ann", "member").await;
    let client_id = client(&world).await;

    // the consent screen: the client, the requested scope and the workspaces
    let info = world.info(&cookie, &query(&params(&client_id))).await;
    assert_eq!(info.status, StatusCode::OK, "{}", info.body);
    assert_eq!(info.body["client"]["name"], "Delta.dev");
    assert_eq!(info.body["requestedScope"], "write");
    assert_eq!(info.body["workspaces"][0]["slug"], "acme");
    assert_eq!(info.body["workspaces"][0]["canAuthorize"], true);
    assert_eq!(info.body["workspaces"][0]["canAdmin"], false);
    let deny = info.body["denyUrl"].as_str().unwrap();
    assert_eq!(param_of(deny, "error").as_deref(), Some("access_denied"));
    assert_eq!(param_of(deny, "state").as_deref(), Some("st-1"));

    let code = code(&world, &cookie, &client_id, "write").await;
    let tokens = exchange(&world, &client_id, &code, VERIFIER).await;
    assert_eq!(tokens.status, StatusCode::OK, "{}", tokens.body);
    assert_eq!(tokens.headers["cache-control"], "no-store");
    assert_eq!(tokens.body["token_type"], "Bearer");
    assert_eq!(tokens.body["scope"], "write");
    assert_eq!(tokens.body["expires_in"], 3600);
    let access = tokens.body["access_token"].as_str().unwrap().to_owned();
    let refresh = tokens.body["refresh_token"].as_str().unwrap().to_owned();
    assert!(access.starts_with("trm_"));

    // an ordinary API token: the person, the workspace, the granted scope, the client's name
    let token = authenticate(world.db(), &access).await.unwrap().expect("token resolves");
    assert_eq!(token.row.workspace_id, "ws_acme");
    assert_eq!(token.row.name, "Delta.dev");
    assert_eq!(token.scope, Some(TokenScope::Write));
    assert_eq!(token.actor.id.as_deref(), Some("u_ann"));
    assert!(token.row.expires_at.is_some());

    // the code is single-use
    let again = exchange(&world, &client_id, &code, VERIFIER).await;
    assert_eq!(again.body["error"], "invalid_grant");

    // refresh rotates both secrets on the same row
    let refreshed = world
        .form(
            "/api/oauth/token",
            &[
                ("grant_type", "refresh_token"),
                ("client_id", &client_id),
                ("refresh_token", &refresh),
            ],
        )
        .await;
    assert_eq!(refreshed.status, StatusCode::OK, "{}", refreshed.body);
    let access2 = refreshed.body["access_token"].as_str().unwrap().to_owned();
    let refresh2 = refreshed.body["refresh_token"].as_str().unwrap().to_owned();
    assert!(authenticate(world.db(), &access).await.unwrap().is_none());
    let row = authenticate(world.db(), &access2).await.unwrap().expect("new token resolves");
    assert_eq!(row.row.id, token.row.id);
    let reused = world
        .form(
            "/api/oauth/token",
            &[
                ("grant_type", "refresh_token"),
                ("client_id", &client_id),
                ("refresh_token", &refresh),
            ],
        )
        .await;
    assert_eq!(reused.body["error"], "invalid_grant");

    // a narrower scope may be asked for on refresh, a wider one not
    let wider = world
        .form(
            "/api/oauth/token",
            &[
                ("grant_type", "refresh_token"),
                ("client_id", &client_id),
                ("refresh_token", &refresh2),
                ("scope", "admin"),
            ],
        )
        .await;
    assert_eq!(wider.body["error"], "invalid_scope");

    // revocation by the client (RFC 7009) removes the API token and the grant
    let revoked =
        world.form("/api/oauth/revoke", &[("client_id", &client_id), ("token", &refresh2)]).await;
    assert_eq!(revoked.status, StatusCode::OK);
    assert!(authenticate(world.db(), &access2).await.unwrap().is_none());
    let after = world
        .form(
            "/api/oauth/token",
            &[
                ("grant_type", "refresh_token"),
                ("client_id", &client_id),
                ("refresh_token", &refresh2),
            ],
        )
        .await;
    assert_eq!(after.body["error"], "invalid_grant");
    world.test.drop().await;
}

#[tokio::test]
async fn revoking_the_api_token_in_settings_ends_the_connection() {
    let Some(world) = World::new().await else { return };
    workspace(world.db(), "acme").await;
    let cookie = person(world.db(), "ws_acme", "u_ann", "member").await;
    let client_id = client(&world).await;
    let code = code(&world, &cookie, &client_id, "read").await;
    let tokens = exchange(&world, &client_id, &code, VERIFIER).await;
    let access = tokens.body["access_token"].as_str().unwrap();
    let token = authenticate(world.db(), access).await.unwrap().unwrap();
    assert_eq!(token.scope, Some(TokenScope::Read));

    // Settings lists it under the client's name, expiring with its refresh token, not in an hour
    let listed = trama_workspaces::service::list_tokens(world.db(), "ws_acme", None).await.unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].name, "Delta.dev");
    let expires =
        chrono::DateTime::parse_from_rfc3339(listed[0].expires_at.as_deref().unwrap()).unwrap();
    assert!(expires > chrono::Utc::now() + chrono::TimeDelta::days(29));

    trama_auth::tokens::revoke(world.db(), &token.row.id).await.unwrap();
    let refresh = tokens.body["refresh_token"].as_str().unwrap();
    let res = world
        .form(
            "/api/oauth/token",
            &[
                ("grant_type", "refresh_token"),
                ("client_id", &client_id),
                ("refresh_token", refresh),
            ],
        )
        .await;
    assert_eq!(res.body["error"], "invalid_grant");
    world.test.drop().await;
}

#[tokio::test]
async fn a_wrong_verifier_burns_the_code() {
    let Some(world) = World::new().await else { return };
    workspace(world.db(), "acme").await;
    let cookie = person(world.db(), "ws_acme", "u_ann", "member").await;
    let client_id = client(&world).await;
    let code = code(&world, &cookie, &client_id, "write").await;
    let wrong = exchange(&world, &client_id, &code, &"x".repeat(43)).await;
    assert_eq!(wrong.status, StatusCode::BAD_REQUEST);
    assert_eq!(wrong.body["error"], "invalid_grant");
    let right = exchange(&world, &client_id, &code, VERIFIER).await;
    assert_eq!(right.body["error"], "invalid_grant");

    // and a code is bound to its client
    let other = client(&world).await;
    let code = code_for(&world, &cookie, &client_id).await;
    let stolen = exchange(&world, &other, &code, VERIFIER).await;
    assert_eq!(stolen.body["error"], "invalid_grant");
    world.test.drop().await;
}

async fn code_for(world: &World, cookie: &str, client_id: &str) -> String {
    code(world, cookie, client_id, "write").await
}

#[tokio::test]
async fn consent_follows_the_role_and_needs_a_browser_session() {
    let Some(world) = World::new().await else { return };
    workspace(world.db(), "acme").await;
    let member = person(world.db(), "ws_acme", "u_ann", "member").await;
    let viewer = person(world.db(), "ws_acme", "u_vic", "viewer").await;
    let owner = person(world.db(), "ws_acme", "u_own", "owner").await;
    let client_id = client(&world).await;

    let info = world.info(&viewer, &query(&params(&client_id))).await;
    assert_eq!(info.body["workspaces"][0]["canAuthorize"], false);
    assert_eq!(
        world.approve(&viewer, "acme", params(&client_id), "read").await.status,
        StatusCode::FORBIDDEN
    );

    let res = world.approve(&member, "acme", params(&client_id), "admin").await;
    assert_eq!(res.status, StatusCode::FORBIDDEN, "{}", res.body);
    assert_eq!(
        world.approve(&member, "acme", params(&client_id), "custom").await.status,
        StatusCode::BAD_REQUEST
    );

    let info = world.info(&owner, &query(&params(&client_id))).await;
    assert_eq!(info.body["workspaces"][0]["canAdmin"], true);
    let code = code(&world, &owner, &client_id, "admin").await;
    let tokens = exchange(&world, &client_id, &code, VERIFIER).await;
    assert_eq!(tokens.body["scope"], "admin");

    // an API token cannot approve a client
    let (_, secret) = create_token(
        world.db(),
        NewToken {
            workspace_id: "ws_acme".into(),
            name: "cli".into(),
            actor: ActorRef::user("u_own".to_owned()),
            scope: Some(TokenScope::Admin),
            permissions: None,
            limits: None,
            created_by_user_id: Some("u_own".into()),
            expires_at: None,
        },
    )
    .await
    .unwrap();
    let res = world
        .send(
            Request::get(format!("/api/oauth/authorize?{}", query(&params(&client_id))))
                .header("authorization", format!("Bearer {secret}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
    world.test.drop().await;
}

#[tokio::test]
async fn bad_requests_stay_on_the_page_or_go_back_to_the_client() {
    let Some(world) = World::new().await else { return };
    workspace(world.db(), "acme").await;
    let cookie = person(world.db(), "ws_acme", "u_ann", "member").await;
    let client_id = client(&world).await;

    // an unknown client or redirect URI is never redirected to
    let mut p = params("oac_nope");
    let res = world.info(&cookie, &query(&p)).await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    assert_eq!(res.body["error"], "invalid_client");
    assert!(res.body.get("redirectUrl").is_none());
    p = params(&client_id);
    p["redirect_uri"] = json!("https://evil.example/cb");
    let res = world.info(&cookie, &query(&p)).await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    assert!(res.body.get("redirectUrl").is_none());

    // missing PKCE is reported to the client
    p = params(&client_id);
    p.as_object_mut().unwrap().remove("code_challenge");
    let res = world.info(&cookie, &query(&p)).await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    let url = res.body["redirectUrl"].as_str().unwrap();
    assert_eq!(param_of(url, "error").as_deref(), Some("invalid_request"));
    assert_eq!(param_of(url, "state").as_deref(), Some("st-1"));
    p = params(&client_id);
    p["code_challenge_method"] = json!("plain");
    assert!(world.info(&cookie, &query(&p)).await.body["redirectUrl"].is_string());
    world.test.drop().await;
}

#[tokio::test]
async fn registration_and_metadata() {
    let Some(world) = World::new().await else { return };
    let res = world.register(json!({ "redirect_uris": ["http://evil.example/cb"] })).await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    assert_eq!(res.body["error"], "invalid_redirect_uri");
    let res = world.register(json!({ "client_name": "X" })).await;
    assert_eq!(res.body["error"], "invalid_redirect_uri");
    let res = world
        .register(json!({ "redirect_uris": ["https://a.example/cb"], "grant_types": ["client_credentials"] }))
        .await;
    assert_eq!(res.body["error"], "invalid_client_metadata");

    // a confidential client gets a secret once and must present it
    let res = world
        .register(json!({
            "client_name": "Claude",
            "redirect_uris": ["https://claude.ai/api/mcp/auth_callback"],
            "token_endpoint_auth_method": "client_secret_post",
        }))
        .await;
    assert_eq!(res.status, StatusCode::CREATED, "{}", res.body);
    assert!(res.body["client_secret"].as_str().unwrap().starts_with("trc_"));
    let id = res.body["client_id"].as_str().unwrap();
    let res = world
        .form(
            "/api/oauth/token",
            &[("grant_type", "refresh_token"), ("client_id", id), ("refresh_token", "x")],
        )
        .await;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
    assert_eq!(res.body["error"], "invalid_client");

    let res = world.form("/api/oauth/token", &[("grant_type", "password")]).await;
    assert_eq!(res.body["error"], "invalid_client");

    let meta = world
        .send(Request::get("/.well-known/oauth-authorization-server").body(Body::empty()).unwrap())
        .await;
    assert_eq!(meta.status, StatusCode::OK);
    assert_eq!(meta.body["issuer"], ISSUER);
    assert_eq!(meta.body["authorization_endpoint"], format!("{ISSUER}/oauth/authorize"));
    assert_eq!(meta.body["token_endpoint"], format!("{ISSUER}/api/oauth/token"));
    assert_eq!(meta.body["registration_endpoint"], format!("{ISSUER}/api/oauth/register"));
    world.test.drop().await;
}
