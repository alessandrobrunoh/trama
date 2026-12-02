//! OAuth 2.1 for MCP clients: client registration, consent, the code and refresh grants and
//! revocation.
//!
//! An access token is an ordinary API token (`trm_…`, `api_tokens`) acting as the person who
//! approved, in the workspace they chose, with the scope they granted. Everything that applies
//! to API tokens applies to it: the guard, the scope cap, the request budget, and revocation from
//! Settings → API tokens (which deletes the grant and so its refresh token). A refresh rotates
//! both secrets of the same row, so a connection stays one row in that list.

use axum::http::StatusCode;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{TimeDelta, Utc};
use sea_orm::sea_query::Expr;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, DbErr, EntityTrait,
    QueryFilter, Set, TransactionTrait,
};
use serde_json::{Value, json};
use subtle::ConstantTimeEq;
use trama_auth::context::WorkspaceContext;
use trama_auth::service::workspaces_of;
use trama_auth::tokens::{NewToken, TOKEN_PREFIX, create_token, display_prefix, generate_secret};
use trama_common::crypto::sha256_hex;
use trama_contracts::common::ActorRef;
use trama_contracts::roles::{
    Capability, GUEST_ROLE_ID, TokenScope, find_workspace_role, role_has_admin_power,
    role_has_capability,
};
use trama_core::ids::uid;
use trama_core::{AppError, Config};
use trama_entities::{api_tokens, oauth_clients, oauth_codes, oauth_grants};

use crate::rules::{
    self, MAX_NAME_LEN, MAX_REDIRECT_URIS, MAX_URL_LEN, SCOPES, parse_scope, redirect_matches,
    strongest_scope, with_params,
};
use crate::schemas::{
    AuthorizeInfo, AuthorizeQuery, ConsentClient, ConsentWorkspace, RegisterBody, Registered,
    TokenForm, TokenResponse,
};

/// An authorization code is valid this long.
pub const CODE_TTL: TimeDelta = TimeDelta::minutes(10);
/// An access token is valid this long.
pub const ACCESS_TTL: TimeDelta = TimeDelta::hours(1);
/// A refresh token is valid this long after it was issued; each refresh starts it again.
pub const REFRESH_TTL: TimeDelta = TimeDelta::days(30);
/// Refresh tokens carry this prefix (they are never accepted as API tokens).
pub const REFRESH_PREFIX: &str = "trr_";
/// Client secrets carry this prefix.
pub const CLIENT_SECRET_PREFIX: &str = "trc_";
/// The default client name.
const UNNAMED_CLIENT: &str = "MCP client";

/// Where the authorization server lives. The issuer is the web app (`APP_URL`): its
/// `/oauth/authorize` page is the authorization endpoint and the reverse proxy sends its
/// `/.well-known/oauth-authorization-server` here. The other endpoints are API routes, under
/// `PUBLIC_URL` when the API has its own origin.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Endpoints {
    /// `issuer` (RFC 8414).
    pub issuer: String,
    /// The consent page of the web app.
    pub authorization: String,
    /// `POST /api/oauth/token`.
    pub token: String,
    /// `POST /api/oauth/register`.
    pub registration: String,
    /// `POST /api/oauth/revoke`.
    pub revocation: String,
}

impl Endpoints {
    /// The endpoints for `config`.
    #[must_use]
    pub fn of(config: &Config) -> Self {
        let issuer = config.app_url.clone();
        let api = format!("{}/api/oauth", config.public_url.as_deref().unwrap_or(&issuer));
        Self {
            authorization: format!("{issuer}/oauth/authorize"),
            token: format!("{api}/token"),
            registration: format!("{api}/register"),
            revocation: format!("{api}/revoke"),
            issuer,
        }
    }

    /// The authorization server metadata (RFC 8414 §2).
    #[must_use]
    pub fn metadata(&self) -> Value {
        let auth_methods = ["none", "client_secret_post", "client_secret_basic"];
        json!({
            "issuer": self.issuer,
            "authorization_endpoint": self.authorization,
            "token_endpoint": self.token,
            "registration_endpoint": self.registration,
            "revocation_endpoint": self.revocation,
            "scopes_supported": SCOPES,
            "response_types_supported": ["code"],
            "response_modes_supported": ["query"],
            "grant_types_supported": ["authorization_code", "refresh_token"],
            "code_challenge_methods_supported": ["S256"],
            "token_endpoint_auth_methods_supported": auth_methods,
            "revocation_endpoint_auth_methods_supported": auth_methods,
            "authorization_response_iss_parameter_supported": true,
        })
    }
}

/// An error of a protocol endpoint: `{ error, error_description }` (RFC 6749 §5.2).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OAuthError {
    /// 400, or 401 for `invalid_client`.
    pub status: StatusCode,
    /// The RFC error code.
    pub error: &'static str,
    /// For people.
    pub description: String,
}

impl OAuthError {
    fn new(error: &'static str, description: impl Into<String>) -> Self {
        let status = if error == "invalid_client" {
            StatusCode::UNAUTHORIZED
        } else {
            StatusCode::BAD_REQUEST
        };
        Self { status, error, description: description.into() }
    }

    /// The JSON body.
    #[must_use]
    pub fn body(&self) -> Value {
        json!({ "error": self.error, "error_description": self.description })
    }
}

impl From<DbErr> for OAuthError {
    fn from(err: DbErr) -> Self {
        tracing::error!(%err, "oauth database error");
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            error: "server_error",
            description: "The server could not complete the request".into(),
        }
    }
}

fn random_secret(prefix: &str) -> String {
    let bytes: [u8; 32] = rand::random();
    format!("{prefix}{}", URL_SAFE_NO_PAD.encode(bytes))
}

fn redirect_uris(client: &oauth_clients::Model) -> Vec<String> {
    serde_json::from_value(client.redirect_uris.clone()).unwrap_or_default()
}

// ───────────────────────────── registration ─────────────────────────────

fn metadata_error(description: impl Into<String>) -> OAuthError {
    OAuthError::new("invalid_client_metadata", description)
}

/// Registers a client (RFC 7591). Open to anyone, as MCP clients register themselves; the rate
/// limiter caps it per address. A client is not tied to a workspace and can do nothing until a
/// person approves it.
///
/// # Errors
///
/// `invalid_redirect_uri` or `invalid_client_metadata`, or a database error.
pub async fn register_client<C: ConnectionTrait>(
    db: &C,
    body: RegisterBody,
) -> Result<Registered, OAuthError> {
    let uris = body.redirect_uris.unwrap_or_default();
    if uris.is_empty() {
        return Err(OAuthError::new("invalid_redirect_uri", "redirect_uris is required"));
    }
    if uris.len() > MAX_REDIRECT_URIS {
        return Err(OAuthError::new(
            "invalid_redirect_uri",
            format!("at most {MAX_REDIRECT_URIS} redirect URIs"),
        ));
    }
    for uri in &uris {
        rules::validate_redirect_uri(uri)
            .map_err(|m| OAuthError::new("invalid_redirect_uri", m))?;
    }
    let name: String = body
        .client_name
        .as_deref()
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(MAX_NAME_LEN)
        .collect();
    let name = if name.is_empty() { UNNAMED_CLIENT.to_owned() } else { name };
    let uri = body.client_uri.filter(|u| !u.trim().is_empty());
    if let Some(uri) = &uri {
        let ok = uri.len() <= MAX_URL_LEN
            && url::Url::parse(uri).is_ok_and(|u| matches!(u.scheme(), "https" | "http"));
        if !ok {
            return Err(metadata_error("client_uri must be an http(s) URL"));
        }
    }
    let method = body.token_endpoint_auth_method.unwrap_or_else(|| "none".into());
    if !matches!(method.as_str(), "none" | "client_secret_post" | "client_secret_basic") {
        return Err(metadata_error(format!(
            "token_endpoint_auth_method \"{method}\" is not supported"
        )));
    }
    if let Some(bad) = body
        .grant_types
        .unwrap_or_default()
        .into_iter()
        .find(|g| g != "authorization_code" && g != "refresh_token")
    {
        return Err(metadata_error(format!("grant type \"{bad}\" is not supported")));
    }
    if let Some(bad) = body.response_types.unwrap_or_default().into_iter().find(|r| r != "code") {
        return Err(metadata_error(format!("response type \"{bad}\" is not supported")));
    }
    let secret = (method != "none").then(|| random_secret(CLIENT_SECRET_PREFIX));
    let row = oauth_clients::ActiveModel {
        id: Set(uid("oac")),
        name: Set(name),
        uri: Set(uri),
        redirect_uris: Set(json!(uris)),
        auth_method: Set(method),
        secret_hash: Set(secret.as_deref().map(sha256_hex)),
        ..Default::default()
    }
    .insert(db)
    .await?;
    Ok(Registered {
        client_id: row.id,
        client_id_issued_at: row.created_at.timestamp(),
        client_secret_expires_at: secret.as_ref().map(|_| 0),
        client_secret: secret,
        client_name: row.name,
        client_uri: row.uri,
        redirect_uris: uris,
        token_endpoint_auth_method: row.auth_method,
        grant_types: vec!["authorization_code", "refresh_token"],
        response_types: vec!["code"],
        scope: SCOPES.join(" "),
    })
}

// ───────────────────────────── authorization ─────────────────────────────

/// A checked authorization request.
#[derive(Clone, Debug)]
pub struct ValidRequest {
    /// The client.
    pub client: oauth_clients::Model,
    /// The redirect URI to answer on.
    pub redirect_uri: String,
    /// Whether the request named it (then the token request must repeat it).
    pub redirect_given: bool,
    /// Echoed back.
    pub state: Option<String>,
    /// The strongest scope asked for.
    pub requested: Option<TokenScope>,
    /// PKCE `S256` challenge.
    pub challenge: String,
    /// RFC 8707 resource.
    pub resource: Option<String>,
}

impl ValidRequest {
    fn redirect(&self, issuer: &str, params: &[(&str, &str)]) -> String {
        let mut all: Vec<(&str, &str)> = params.to_vec();
        if let Some(state) = &self.state {
            all.push(("state", state));
        }
        all.push(("iss", issuer));
        with_params(&self.redirect_uri, &all)
    }
}

/// A request error shown on the consent page (the client or redirect URI cannot be trusted, so
/// nothing is sent back to it).
fn fatal(error: &str, message: impl Into<String>) -> AppError {
    AppError::with_body(
        StatusCode::BAD_REQUEST,
        json!({ "statusCode": 400, "message": message.into(), "error": error }),
    )
}

/// A request error reported to the client: the page sends the browser to `redirectUrl`.
fn redirected(request: &ValidRequest, issuer: &str, error: &str, message: &str) -> AppError {
    let url = request.redirect(issuer, &[("error", error), ("error_description", message)]);
    AppError::with_body(
        StatusCode::BAD_REQUEST,
        json!({ "statusCode": 400, "message": message, "error": error, "redirectUrl": url }),
    )
}

/// Checks an authorization request: the client and redirect URI first (errors stay on the page),
/// then the rest (errors go back to the client, RFC 6749 §4.1.2.1).
///
/// # Errors
///
/// 400 with `error` set to the RFC code, and `redirectUrl` when the error goes to the client.
pub async fn validate_request<C: ConnectionTrait>(
    db: &C,
    endpoints: &Endpoints,
    q: &AuthorizeQuery,
) -> Result<ValidRequest, AppError> {
    let client_id = q.client_id.as_deref().filter(|c| !c.is_empty());
    let Some(client_id) = client_id else {
        return Err(fatal("invalid_request", "The request has no client_id"));
    };
    let Some(client) = oauth_clients::Entity::find_by_id(client_id.to_owned()).one(db).await?
    else {
        return Err(fatal("invalid_client", "This application is not registered with Trama"));
    };
    let registered = redirect_uris(&client);
    let redirect_given = q.redirect_uri.as_deref().is_some_and(|r| !r.is_empty());
    let redirect_uri = match q.redirect_uri.as_deref().filter(|r| !r.is_empty()) {
        Some(uri) if redirect_matches(&registered, uri) => uri.to_owned(),
        Some(_) => {
            return Err(fatal(
                "invalid_request",
                "The redirect URI is not one this application registered",
            ));
        }
        None if registered.len() == 1 => registered[0].clone(),
        None => return Err(fatal("invalid_request", "The request has no redirect_uri")),
    };
    let request = ValidRequest {
        client,
        redirect_uri,
        redirect_given,
        state: q.state.clone().filter(|s| !s.is_empty()),
        requested: strongest_scope(q.scope.as_deref()),
        challenge: q.code_challenge.clone().unwrap_or_default(),
        resource: q.resource.clone().filter(|r| !r.is_empty()),
    };
    let issuer = &endpoints.issuer;
    if q.response_type.as_deref() != Some("code") {
        return Err(redirected(
            &request,
            issuer,
            "unsupported_response_type",
            "Only response_type=code is supported",
        ));
    }
    if q.code_challenge_method.as_deref() != Some("S256")
        || !rules::valid_challenge(&request.challenge)
    {
        return Err(redirected(
            &request,
            issuer,
            "invalid_request",
            "PKCE is required: send code_challenge with code_challenge_method=S256",
        ));
    }
    if request.resource.as_deref().is_some_and(|r| !rules::valid_resource(r)) {
        return Err(redirected(
            &request,
            issuer,
            "invalid_target",
            "resource must be an absolute URI",
        ));
    }
    Ok(request)
}

/// What the consent screen shows for a valid request.
///
/// # Errors
///
/// See [`validate_request`], or a database error.
pub async fn authorize_info<C: ConnectionTrait>(
    db: &C,
    config: &Config,
    user_id: &str,
    q: &AuthorizeQuery,
) -> Result<AuthorizeInfo, AppError> {
    let endpoints = Endpoints::of(config);
    let request = validate_request(db, &endpoints, q).await?;
    let workspaces = workspaces_of(db, user_id)
        .await?
        .into_iter()
        .map(|w| {
            let roles = &w.workspace.settings.roles;
            let member = w.role != GUEST_ROLE_ID;
            ConsentWorkspace {
                can_authorize: member
                    && role_has_capability(roles, &w.role, Capability::ManageTokens),
                can_admin: member
                    && role_has_admin_power(find_workspace_role(roles, Some(&w.role))),
                id: w.workspace.id,
                slug: w.workspace.slug,
                name: w.workspace.name,
            }
        })
        .collect();
    let deny_url = request.redirect(
        &endpoints.issuer,
        &[("error", "access_denied"), ("error_description", "The person declined the request")],
    );
    Ok(AuthorizeInfo {
        client: ConsentClient {
            id: request.client.id.clone(),
            name: request.client.name.clone(),
            uri: request.client.uri.clone(),
        },
        redirect_uri: request.redirect_uri,
        requested_scope: request.requested.map(|s| s.as_str().to_owned()),
        workspaces,
        deny_url,
    })
}

/// The person approved: stores a single-use code for the chosen workspace and scope and returns
/// the client's redirect URI carrying it. The route's gate already checked that the person can
/// manage tokens in that workspace, from a browser session.
///
/// # Errors
///
/// See [`validate_request`]; 400 for an unknown scope, 403 when the scope exceeds the person's
/// role; or a database error.
pub async fn approve<C: ConnectionTrait>(
    db: &C,
    config: &Config,
    ctx: &WorkspaceContext,
    user_id: &str,
    q: &AuthorizeQuery,
    scope: &str,
) -> Result<String, AppError> {
    let endpoints = Endpoints::of(config);
    let request = validate_request(db, &endpoints, q).await?;
    let Some(scope) = parse_scope(scope) else {
        return Err(AppError::bad_request("scope must be read, write or admin"));
    };
    if scope == TokenScope::Admin && !ctx.has_admin_power() {
        return Err(AppError::forbidden(
            "Only someone who can administer the workspace can grant admin access",
        ));
    }
    let now = Utc::now();
    // codes nobody exchanged: cheap to clear here, there are few
    oauth_codes::Entity::delete_many()
        .filter(oauth_codes::Column::ExpiresAt.lt(now))
        .exec(db)
        .await?;
    let code = random_secret("");
    oauth_codes::ActiveModel {
        code_hash: Set(sha256_hex(&code)),
        client_id: Set(request.client.id.clone()),
        user_id: Set(user_id.to_owned()),
        workspace_id: Set(ctx.workspace.id.clone()),
        // the token request must name the same URI when the authorization request did
        redirect_uri: Set(if request.redirect_given {
            request.redirect_uri.clone()
        } else {
            String::new()
        }),
        code_challenge: Set(request.challenge.clone()),
        scope: Set(scope.as_str().to_owned()),
        resource: Set(request.resource.clone()),
        expires_at: Set((now + CODE_TTL).fixed_offset()),
        ..Default::default()
    }
    .insert(db)
    .await?;
    Ok(request.redirect(&endpoints.issuer, &[("code", &code)]))
}

// ───────────────────────────── token endpoint ─────────────────────────────

/// Client credentials of a token or revocation request: `client_id` (and `client_secret`) from
/// the form, or HTTP Basic.
#[derive(Clone, Debug, Default)]
pub struct ClientCredentials {
    /// `client_id`.
    pub id: Option<String>,
    /// `client_secret`.
    pub secret: Option<String>,
    /// Sent with HTTP Basic.
    pub basic: bool,
}

/// Resolves and authenticates the client of a token or revocation request.
///
/// # Errors
///
/// `invalid_client` (401), or a database error.
pub async fn authenticate_client<C: ConnectionTrait>(
    db: &C,
    credentials: &ClientCredentials,
) -> Result<oauth_clients::Model, OAuthError> {
    let invalid = || OAuthError::new("invalid_client", "Unknown client or bad client credentials");
    let Some(id) = credentials.id.as_deref().filter(|i| !i.is_empty()) else {
        return Err(invalid());
    };
    let Some(client) = oauth_clients::Entity::find_by_id(id.to_owned()).one(db).await? else {
        return Err(invalid());
    };
    if client.auth_method == "none" {
        return Ok(client);
    }
    let presented = credentials.secret.as_deref().map(sha256_hex);
    let matches = match (presented, &client.secret_hash) {
        (Some(given), Some(stored)) => bool::from(given.as_bytes().ct_eq(stored.as_bytes())),
        _ => false,
    };
    if matches { Ok(client) } else { Err(invalid()) }
}

fn token_response(access: String, refresh: String, scope: &str) -> TokenResponse {
    TokenResponse {
        access_token: access,
        token_type: "Bearer",
        expires_in: ACCESS_TTL.num_seconds(),
        refresh_token: refresh,
        scope: scope.to_owned(),
    }
}

/// `grant_type=authorization_code`: consumes the code, checks PKCE, and creates the API token
/// and its grant.
///
/// # Errors
///
/// `invalid_request` or `invalid_grant`, or a database error.
pub async fn exchange_code(
    db: &DatabaseConnection,
    client: &oauth_clients::Model,
    form: &TokenForm,
) -> Result<TokenResponse, OAuthError> {
    let (Some(code), Some(verifier)) = (form.code.as_deref(), form.code_verifier.as_deref()) else {
        return Err(OAuthError::new("invalid_request", "code and code_verifier are required"));
    };
    let invalid = |why: &str| OAuthError::new("invalid_grant", why);
    let txn = db.begin().await?;
    // single use: whoever deletes the row owns the code
    let consumed = oauth_codes::Entity::delete_many()
        .filter(oauth_codes::Column::CodeHash.eq(sha256_hex(code)))
        .exec_with_returning(&txn)
        .await?;
    let Some(row) = consumed.into_iter().next() else {
        return Err(invalid("The authorization code is unknown or was already used"));
    };
    if row.expires_at <= Utc::now() {
        txn.commit().await?;
        return Err(invalid("The authorization code has expired"));
    }
    if row.client_id != client.id {
        txn.commit().await?;
        return Err(invalid("The authorization code was issued to another client"));
    }
    if !row.redirect_uri.is_empty()
        && form.redirect_uri.as_deref() != Some(row.redirect_uri.as_str())
    {
        txn.commit().await?;
        return Err(invalid("redirect_uri does not match the authorization request"));
    }
    if !rules::valid_verifier(verifier) || rules::s256(verifier) != row.code_challenge {
        txn.commit().await?;
        return Err(invalid("The PKCE code_verifier does not match"));
    }
    if let (Some(asked), Some(granted)) = (form.resource.as_deref(), row.resource.as_deref())
        && asked != granted
    {
        txn.commit().await?;
        return Err(OAuthError::new(
            "invalid_target",
            "resource does not match the authorization request",
        ));
    }
    let scope = parse_scope(&row.scope).unwrap_or(TokenScope::Read);
    let now = Utc::now();
    let (token, access) = create_token(
        &txn,
        NewToken {
            workspace_id: row.workspace_id.clone(),
            name: client.name.clone(),
            actor: ActorRef::user(row.user_id.clone()),
            scope: Some(scope),
            permissions: None,
            limits: None,
            created_by_user_id: Some(row.user_id.clone()),
            expires_at: Some((now + ACCESS_TTL).fixed_offset()),
        },
    )
    .await?;
    let refresh = random_secret(REFRESH_PREFIX);
    oauth_grants::ActiveModel {
        id: Set(uid("oag")),
        token_id: Set(token.id),
        client_id: Set(client.id.clone()),
        refresh_hash: Set(sha256_hex(&refresh)),
        refresh_expires_at: Set((now + REFRESH_TTL).fixed_offset()),
        scope: Set(row.scope.clone()),
        resource: Set(row.resource.clone()),
        ..Default::default()
    }
    .insert(&txn)
    .await?;
    txn.commit().await?;
    Ok(token_response(access, refresh, &row.scope))
}

/// `grant_type=refresh_token`: rotates the refresh token and the access token of the same API
/// token row. The old pair stops working at once.
///
/// # Errors
///
/// `invalid_request`, `invalid_grant` or `invalid_scope`, or a database error.
pub async fn refresh(
    db: &DatabaseConnection,
    client: &oauth_clients::Model,
    form: &TokenForm,
) -> Result<TokenResponse, OAuthError> {
    let Some(presented) = form.refresh_token.as_deref().filter(|r| !r.is_empty()) else {
        return Err(OAuthError::new("invalid_request", "refresh_token is required"));
    };
    let invalid =
        || OAuthError::new("invalid_grant", "The refresh token is unknown, expired or revoked");
    let now = Utc::now();
    let next = random_secret(REFRESH_PREFIX);
    let txn = db.begin().await?;
    let rotated = oauth_grants::Entity::update_many()
        .col_expr(oauth_grants::Column::RefreshHash, Expr::value(sha256_hex(&next)))
        .col_expr(
            oauth_grants::Column::RefreshExpiresAt,
            Expr::value((now + REFRESH_TTL).fixed_offset()),
        )
        .col_expr(oauth_grants::Column::UpdatedAt, Expr::value(now.fixed_offset()))
        .filter(oauth_grants::Column::RefreshHash.eq(sha256_hex(presented)))
        .filter(oauth_grants::Column::ClientId.eq(client.id.clone()))
        .filter(oauth_grants::Column::RefreshExpiresAt.gt(now))
        .exec_with_returning(&txn)
        .await?;
    let Some(grant) = rotated.into_iter().next() else { return Err(invalid()) };
    // RFC 6749 §6: a narrower scope may be asked for, never a wider one
    let granted = parse_scope(&grant.scope).unwrap_or(TokenScope::Read);
    let scope = match form.scope.as_deref().filter(|s| !s.trim().is_empty()) {
        None => granted,
        Some(asked) => match strongest_scope(Some(asked)) {
            Some(s) if scope_rank(s) <= scope_rank(granted) => s,
            _ => return Err(OAuthError::new("invalid_scope", "The scope exceeds the granted one")),
        },
    };
    let access = generate_secret();
    let updated = api_tokens::Entity::update_many()
        .col_expr(api_tokens::Column::TokenHash, Expr::value(sha256_hex(&access)))
        .col_expr(api_tokens::Column::Prefix, Expr::value(display_prefix(&access)))
        .col_expr(api_tokens::Column::Scope, Expr::value(scope.as_str()))
        .col_expr(api_tokens::Column::ExpiresAt, Expr::value((now + ACCESS_TTL).fixed_offset()))
        .filter(api_tokens::Column::Id.eq(grant.token_id.clone()))
        .exec(&txn)
        .await?;
    if updated.rows_affected == 0 {
        return Err(invalid());
    }
    txn.commit().await?;
    Ok(token_response(access, next, scope.as_str()))
}

const fn scope_rank(scope: TokenScope) -> u8 {
    match scope {
        TokenScope::Read => 0,
        TokenScope::Write => 1,
        TokenScope::Admin | TokenScope::Custom => 2,
    }
}

/// Revokes the connection a token belongs to (RFC 7009): its API token row, and with it the
/// grant. Unknown tokens, and tokens of another client, are ignored (the endpoint answers 200
/// either way).
///
/// # Errors
///
/// A database error.
pub async fn revoke<C: ConnectionTrait>(
    db: &C,
    client: &oauth_clients::Model,
    token: &str,
) -> Result<(), DbErr> {
    let hash = sha256_hex(token);
    let grant = if token.starts_with(REFRESH_PREFIX) {
        oauth_grants::Entity::find()
            .filter(oauth_grants::Column::RefreshHash.eq(hash))
            .one(db)
            .await?
    } else if token.starts_with(TOKEN_PREFIX) {
        let Some(row) = api_tokens::Entity::find()
            .filter(api_tokens::Column::TokenHash.eq(hash))
            .one(db)
            .await?
        else {
            return Ok(());
        };
        oauth_grants::Entity::find()
            .filter(oauth_grants::Column::TokenId.eq(row.id))
            .one(db)
            .await?
    } else {
        None
    };
    if let Some(grant) = grant.filter(|g| g.client_id == client.id) {
        trama_auth::tokens::revoke(db, &grant.token_id).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoints_follow_app_and_public_urls() {
        let same = Endpoints::of(&Config::from_vars(&[("APP_URL", "https://trama.example")]));
        assert_eq!(same.issuer, "https://trama.example");
        assert_eq!(same.authorization, "https://trama.example/oauth/authorize");
        assert_eq!(same.token, "https://trama.example/api/oauth/token");
        let split = Endpoints::of(&Config::from_vars(&[
            ("APP_URL", "http://localhost:4300"),
            ("PUBLIC_URL", "http://localhost:3000"),
        ]));
        assert_eq!(split.issuer, "http://localhost:4300");
        assert_eq!(split.registration, "http://localhost:3000/api/oauth/register");
        assert_eq!(split.metadata()["code_challenge_methods_supported"], json!(["S256"]));
    }

    #[test]
    fn invalid_client_is_a_401() {
        assert_eq!(OAuthError::new("invalid_client", "x").status, StatusCode::UNAUTHORIZED);
        assert_eq!(OAuthError::new("invalid_grant", "x").status, StatusCode::BAD_REQUEST);
        assert_eq!(
            OAuthError::new("invalid_grant", "why").body(),
            json!({ "error": "invalid_grant", "error_description": "why" })
        );
    }
}
