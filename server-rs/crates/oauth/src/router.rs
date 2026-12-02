//! The OAuth routes.
//!
//! The consent routes the web app calls go through [`router`] and the access guard like any
//! other route. The protocol endpoints in [`protocol_router`] do not: clients call them without
//! credentials, the token and revocation requests are form-encoded (RFC 6749 §4.1.3), and their
//! errors use the RFC body (`{ error, error_description }`) instead of the API's.

use axum::body::Bytes;
use axum::extract::rejection::FormRejection;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Form, Json, Router};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use percent_encoding::percent_decode_str;
use serde::Serialize;
use trama_auth::{Auth, Ctx, Gate, Routes};
use trama_contracts::roles::Capability;
use trama_core::{ApiJson, AppError, AppState};
use utoipa::OpenApi;

use crate::schemas::{
    ApproveBody, Approved, AuthorizeInfo, AuthorizeQuery, ConsentClient, ConsentWorkspace,
    RegisterBody, RevokeForm, TokenForm,
};
use crate::service::{self, ClientCredentials, Endpoints, OAuthError};

/// Where clients read the authorization server metadata (RFC 8414 §3, issuer without a path).
pub const METADATA_PATH: &str = "/.well-known/oauth-authorization-server";

/// OpenAPI document of the consent routes.
#[derive(OpenApi)]
#[openapi(
    paths(authorize_info, approve),
    components(schemas(AuthorizeInfo, ConsentClient, ConsentWorkspace, ApproveBody, Approved))
)]
pub struct ApiDoc;

/// The consent routes, relative to `/api`. Browser sessions only: an API token cannot approve
/// a client.
pub fn router() -> Routes {
    Routes::new()
        .get(
            "/oauth/authorize",
            Gate::authenticated().require_user().session_only(),
            authorize_info,
        )
        .post(
            "/w/{slug}/oauth/authorize",
            Gate::authenticated()
                .no_guests()
                .require_user()
                .session_only()
                .can(Capability::ManageTokens),
            approve,
        )
}

/// The protocol endpoints, with their full paths. Merge it next to the `/api` router.
pub fn protocol_router() -> Router<AppState> {
    Router::new()
        .route(METADATA_PATH, get(metadata))
        .route("/api/oauth/register", post(register))
        .route("/api/oauth/token", post(token))
        .route("/api/oauth/revoke", post(revoke))
}

/// Checks an authorization request for the consent screen.
#[utoipa::path(
    get,
    path = "/api/oauth/authorize",
    tag = "oauth",
    params(AuthorizeQuery),
    responses(
        (status = 200, description = "The client and the person's workspaces", body = AuthorizeInfo),
        (status = 400, description = "Invalid request; with `redirectUrl` when the client must be told"),
        (status = 401, description = "Not signed in"),
        (status = 403, description = "Called with an API token"),
    )
)]
async fn authorize_info(
    auth: Auth,
    State(state): State<AppState>,
    Query(query): Query<AuthorizeQuery>,
) -> Result<Json<AuthorizeInfo>, AppError> {
    let user = auth.require_user()?;
    Ok(Json(service::authorize_info(&state.db, &state.config, &user.id, &query).await?))
}

/// Approves an authorization request for this workspace.
#[utoipa::path(
    post,
    path = "/api/w/{slug}/oauth/authorize",
    tag = "oauth",
    params(("slug" = String, Path, description = "Workspace slug")),
    request_body = ApproveBody,
    responses(
        (status = 200, description = "Where to send the browser", body = Approved),
        (status = 400, description = "Invalid request or scope"),
        (status = 403, description = "Cannot create tokens here, or grant that scope"),
    )
)]
async fn approve(
    ctx: Ctx,
    auth: Auth,
    State(state): State<AppState>,
    ApiJson(body): ApiJson<ApproveBody>,
) -> Result<Json<Approved>, AppError> {
    let user = auth.require_user()?;
    let query = AuthorizeQuery::from_params(&body.params);
    let redirect_url =
        service::approve(&state.db, &state.config, &ctx, &user.id, &query, &body.scope).await?;
    Ok(Json(Approved { redirect_url }))
}

// ───────────────────────────── protocol endpoints ─────────────────────────────

const NO_STORE: [(header::HeaderName, HeaderValue); 2] = [
    (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
    (header::PRAGMA, HeaderValue::from_static("no-cache")),
];

fn reply(status: StatusCode, body: impl Serialize) -> Response {
    (status, NO_STORE, Json(body)).into_response()
}

impl IntoResponse for OAuthError {
    fn into_response(self) -> Response {
        let mut res = reply(self.status, self.body());
        if self.status == StatusCode::UNAUTHORIZED {
            res.headers_mut().insert(
                header::WWW_AUTHENTICATE,
                HeaderValue::from_static("Basic realm=\"trama\""),
            );
        }
        res
    }
}

async fn metadata(State(state): State<AppState>) -> Response {
    (
        [(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=300"))],
        Json(Endpoints::of(&state.config).metadata()),
    )
        .into_response()
}

async fn register(State(state): State<AppState>, body: Bytes) -> Response {
    let Ok(body) = serde_json::from_slice::<RegisterBody>(&body) else {
        return OAuthError {
            status: StatusCode::BAD_REQUEST,
            error: "invalid_client_metadata",
            description: "The body must be a JSON object of client metadata".into(),
        }
        .into_response();
    };
    match service::register_client(&state.db, body).await {
        Ok(registered) => reply(StatusCode::CREATED, registered),
        Err(err) => err.into_response(),
    }
}

/// `Authorization: Basic` client credentials; both parts are form-urlencoded first (RFC 6749
/// §2.3.1).
fn basic_credentials(headers: &HeaderMap) -> Option<(String, String)> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, encoded) = value.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("basic") {
        return None;
    }
    let decoded = String::from_utf8(STANDARD.decode(encoded.trim()).ok()?).ok()?;
    let (id, secret) = decoded.split_once(':')?;
    let unescape =
        |s: &str| percent_decode_str(&s.replace('+', " ")).decode_utf8_lossy().into_owned();
    Some((unescape(id), unescape(secret)))
}

fn credentials(
    headers: &HeaderMap,
    id: Option<&String>,
    secret: Option<&String>,
) -> ClientCredentials {
    match basic_credentials(headers) {
        Some((id, secret)) => ClientCredentials { id: Some(id), secret: Some(secret), basic: true },
        None => ClientCredentials { id: id.cloned(), secret: secret.cloned(), basic: false },
    }
}

fn bad_form() -> OAuthError {
    OAuthError {
        status: StatusCode::BAD_REQUEST,
        error: "invalid_request",
        description: "The body must be application/x-www-form-urlencoded".into(),
    }
}

async fn token(
    State(state): State<AppState>,
    headers: HeaderMap,
    form: Result<Form<TokenForm>, FormRejection>,
) -> Response {
    let Ok(Form(form)) = form else { return bad_form().into_response() };
    let result = async {
        let creds = credentials(&headers, form.client_id.as_ref(), form.client_secret.as_ref());
        let client = service::authenticate_client(&state.db, &creds).await?;
        match form.grant_type.as_deref() {
            Some("authorization_code") => service::exchange_code(&state.db, &client, &form).await,
            Some("refresh_token") => service::refresh(&state.db, &client, &form).await,
            Some(other) => Err(OAuthError {
                status: StatusCode::BAD_REQUEST,
                error: "unsupported_grant_type",
                description: format!("grant_type \"{other}\" is not supported"),
            }),
            None => Err(OAuthError {
                status: StatusCode::BAD_REQUEST,
                error: "invalid_request",
                description: "grant_type is required".into(),
            }),
        }
    }
    .await;
    match result {
        Ok(tokens) => reply(StatusCode::OK, tokens),
        Err(err) => err.into_response(),
    }
}

async fn revoke(
    State(state): State<AppState>,
    headers: HeaderMap,
    form: Result<Form<RevokeForm>, FormRejection>,
) -> Response {
    let Ok(Form(form)) = form else { return bad_form().into_response() };
    let creds = credentials(&headers, form.client_id.as_ref(), form.client_secret.as_ref());
    let client = match service::authenticate_client(&state.db, &creds).await {
        Ok(client) => client,
        Err(err) => return err.into_response(),
    };
    let Some(token) = form.token.as_deref().filter(|t| !t.is_empty()) else {
        return bad_form_token().into_response();
    };
    match service::revoke(&state.db, &client, token).await {
        // RFC 7009 §2.2: 200 whether or not the token was known
        Ok(()) => (StatusCode::OK, NO_STORE).into_response(),
        Err(err) => OAuthError::from(err).into_response(),
    }
}

fn bad_form_token() -> OAuthError {
    OAuthError {
        status: StatusCode::BAD_REQUEST,
        error: "invalid_request",
        description: "token is required".into(),
    }
}
