//! OAuth 2.1 authorization server for MCP clients (the MCP authorization spec).
//!
//! MCP clients (Delta.dev, Claude, …) discover it from the MCP server's protected resource
//! metadata, register themselves (RFC 7591), send the person to the web app's consent page
//! (`/oauth/authorize`, authorization code with PKCE `S256`), and exchange the code at
//! `/api/oauth/token`. The access token they get is an ordinary Trama API token acting as that
//! person in the workspace they chose, with the scope they granted (`read`, `write` or
//! `admin`), so the API's permissions apply unchanged and the connection can be revoked from
//! Settings → API tokens. Bearer API keys keep working as before.
//!
//! * [`router`]: the consent routes the web app calls (`GET /api/oauth/authorize`,
//!   `POST /api/w/{slug}/oauth/authorize`), behind the access guard;
//! * [`protocol_router`]: the metadata (`/.well-known/oauth-authorization-server`), registration,
//!   token and revocation endpoints, outside the guard;
//! * [`service`]: the grants; [`rules`]: redirect URI, PKCE and scope rules.

pub mod router;
pub mod rules;
pub mod schemas;
pub mod service;

pub use router::{ApiDoc, METADATA_PATH, protocol_router, router};
