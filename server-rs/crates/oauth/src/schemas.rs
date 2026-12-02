//! Bodies of the OAuth routes. The consent routes the web app calls are camelCase like the rest
//! of the API; the protocol endpoints (metadata, registration, token, revocation) use the
//! `snake_case` names their RFCs define.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

/// The authorization request, as the client put it on `/oauth/authorize` (RFC 6749 §4.1.1 with
/// PKCE and the resource indicator). Every field is checked by the service.
#[derive(Clone, Debug, Default, Deserialize, IntoParams, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct AuthorizeQuery {
    /// The registered client.
    pub client_id: Option<String>,
    /// One of the client's registered redirect URIs.
    pub redirect_uri: Option<String>,
    /// Always `code`.
    pub response_type: Option<String>,
    /// Opaque value echoed back to the client.
    pub state: Option<String>,
    /// Space-separated: `read`, `write`, `admin`; unknown values are ignored.
    pub scope: Option<String>,
    /// PKCE challenge (`S256`).
    pub code_challenge: Option<String>,
    /// Always `S256`.
    pub code_challenge_method: Option<String>,
    /// RFC 8707 resource indicator, such as the MCP server URL.
    pub resource: Option<String>,
}

impl AuthorizeQuery {
    /// The request from the query parameters the web app forwards as an object.
    #[must_use]
    pub fn from_params(params: &HashMap<String, String>) -> Self {
        let get = |name: &str| params.get(name).cloned();
        Self {
            client_id: get("client_id"),
            redirect_uri: get("redirect_uri"),
            response_type: get("response_type"),
            state: get("state"),
            scope: get("scope"),
            code_challenge: get("code_challenge"),
            code_challenge_method: get("code_challenge_method"),
            resource: get("resource"),
        }
    }
}

/// The client asking for access, as the consent screen shows it.
#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConsentClient {
    /// `client_id`.
    pub id: String,
    /// The name it registered with.
    pub name: String,
    /// Its home page, when it gave one.
    pub uri: Option<String>,
}

/// A workspace the signed-in person could connect.
#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConsentWorkspace {
    /// Workspace id.
    pub id: String,
    /// Workspace slug (the approve route takes it).
    pub slug: String,
    /// Display name.
    pub name: String,
    /// Whether this person may create API tokens there.
    pub can_authorize: bool,
    /// Whether this person may grant the `admin` scope there.
    pub can_admin: bool,
}

/// What the consent screen needs.
#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizeInfo {
    /// The client.
    pub client: ConsentClient,
    /// The validated redirect URI.
    pub redirect_uri: String,
    /// The strongest scope the client asked for, if any.
    pub requested_scope: Option<String>,
    /// The person's workspaces.
    pub workspaces: Vec<ConsentWorkspace>,
    /// Where to send the browser when the person cancels (`error=access_denied`).
    pub deny_url: String,
}

/// The person approved the request.
#[derive(Clone, Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApproveBody {
    /// The query parameters of `/oauth/authorize`, unchanged.
    pub params: HashMap<String, String>,
    /// The access the person grants: `read`, `write` or `admin`.
    pub scope: String,
}

/// Where to send the browser next.
#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Approved {
    /// The client's redirect URI with `code`, `state` and `iss`.
    pub redirect_url: String,
}

/// RFC 7591 client metadata. Only what Trama uses is read; anything else is ignored.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct RegisterBody {
    /// Required, at least one.
    pub redirect_uris: Option<Vec<String>>,
    /// Shown on the consent screen and as the API token name.
    pub client_name: Option<String>,
    /// The client's home page.
    pub client_uri: Option<String>,
    /// `none` (default), `client_secret_post` or `client_secret_basic`.
    pub token_endpoint_auth_method: Option<String>,
    /// A subset of `authorization_code` and `refresh_token`.
    pub grant_types: Option<Vec<String>>,
    /// A subset of `code`.
    pub response_types: Option<Vec<String>>,
    /// Space-separated scopes the client may ask for (informational).
    pub scope: Option<String>,
}

/// RFC 7591 §3.2.1 registration response.
#[derive(Clone, Debug, Serialize)]
pub struct Registered {
    /// The new client id.
    pub client_id: String,
    /// Seconds since the epoch.
    pub client_id_issued_at: i64,
    /// Only for confidential clients; shown once.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_secret: Option<String>,
    /// `0`: the secret does not expire. Only with a secret.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_secret_expires_at: Option<i64>,
    /// As registered.
    pub client_name: String,
    /// As registered.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_uri: Option<String>,
    /// As registered.
    pub redirect_uris: Vec<String>,
    /// As registered.
    pub token_endpoint_auth_method: String,
    /// Always both.
    pub grant_types: Vec<&'static str>,
    /// Always `code`.
    pub response_types: Vec<&'static str>,
    /// The scopes Trama knows.
    pub scope: String,
}

/// The token request (RFC 6749 §4.1.3 and §6), form-encoded.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct TokenForm {
    /// `authorization_code` or `refresh_token`.
    pub grant_type: Option<String>,
    /// For `authorization_code`.
    pub code: Option<String>,
    /// For `authorization_code`: the one the authorization request used.
    pub redirect_uri: Option<String>,
    /// For `authorization_code`: the PKCE verifier.
    pub code_verifier: Option<String>,
    /// For `refresh_token`.
    pub refresh_token: Option<String>,
    /// Public clients, and `client_secret_post`.
    pub client_id: Option<String>,
    /// `client_secret_post`.
    pub client_secret: Option<String>,
    /// RFC 8707; must match the authorization request when both name one.
    pub resource: Option<String>,
    /// On refresh, may narrow the granted scope.
    pub scope: Option<String>,
}

/// RFC 6749 §5.1.
#[derive(Clone, Debug, Serialize)]
pub struct TokenResponse {
    /// A Trama API token (`trm_…`).
    pub access_token: String,
    /// `Bearer`.
    pub token_type: &'static str,
    /// Seconds.
    pub expires_in: i64,
    /// Rotated on every use.
    pub refresh_token: String,
    /// The granted Trama scope.
    pub scope: String,
}

/// The revocation request (RFC 7009 §2.1), form-encoded.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct RevokeForm {
    /// An access or refresh token.
    pub token: Option<String>,
    /// A hint only; both kinds are looked up.
    pub token_type_hint: Option<String>,
    /// Public clients, and `client_secret_post`.
    pub client_id: Option<String>,
    /// `client_secret_post`.
    pub client_secret: Option<String>,
}
