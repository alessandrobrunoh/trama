//! The protocol rules that need no database: redirect URIs, PKCE, scopes and the redirect that
//! carries the result back to the client.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};
use trama_contracts::roles::TokenScope;
use url::Url;

/// Scopes a client can ask for, weakest first. Each is the Trama token scope of the same name.
pub const SCOPES: [&str; 3] = ["read", "write", "admin"];

/// At most this many redirect URIs per client.
pub const MAX_REDIRECT_URIS: usize = 10;
/// Longest accepted redirect URI, client name or URL.
pub const MAX_URL_LEN: usize = 2000;
/// Longest client name.
pub const MAX_NAME_LEN: usize = 100;

/// Schemes a redirect URI can never use: they run code or read local data in the browser.
const FORBIDDEN_SCHEMES: [&str; 7] =
    ["javascript", "data", "file", "vbscript", "about", "blob", "ftp"];

fn is_loopback(url: &Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

/// Checks a redirect URI a client registers: absolute, no fragment, and either `https`, `http`
/// on a loopback host (native apps, RFC 8252 §7.3) or a private-use scheme such as
/// `com.example.app:/callback` (RFC 8252 §7.1).
///
/// # Errors
///
/// What is wrong with it.
pub fn validate_redirect_uri(raw: &str) -> Result<Url, String> {
    if raw.len() > MAX_URL_LEN {
        return Err("redirect URI is too long".into());
    }
    let url =
        Url::parse(raw).map_err(|_| format!("redirect URI \"{raw}\" is not an absolute URI"))?;
    if url.fragment().is_some() {
        return Err(format!("redirect URI \"{raw}\" must not contain a fragment"));
    }
    match url.scheme() {
        "https" if url.host().is_some() => Ok(url),
        "http" if is_loopback(&url) => Ok(url),
        "http" | "https" => {
            Err(format!("redirect URI \"{raw}\" must use https (http only for localhost)"))
        }
        scheme if FORBIDDEN_SCHEMES.contains(&scheme) => {
            Err(format!("redirect URI scheme \"{scheme}\" is not allowed"))
        }
        _ => Ok(url),
    }
}

/// Does `requested` match one of the `registered` URIs? Exact string comparison, except that a
/// loopback `http` URI may use any port (RFC 8252 §7.3: native apps pick a free port at run
/// time).
#[must_use]
pub fn redirect_matches(registered: &[String], requested: &str) -> bool {
    if registered.iter().any(|r| r == requested) {
        return true;
    }
    let Ok(wanted) = Url::parse(requested) else { return false };
    if wanted.scheme() != "http" || !is_loopback(&wanted) {
        return false;
    }
    registered.iter().filter_map(|r| Url::parse(r).ok()).any(|mut r| {
        if r.scheme() != "http" || !is_loopback(&r) {
            return false;
        }
        let mut w = wanted.clone();
        // set_port only fails for URLs that cannot have a port, which these can
        let _ = r.set_port(None);
        let _ = w.set_port(None);
        r == w
    })
}

/// A PKCE code verifier: 43 to 128 characters of `[A-Za-z0-9-._~]` (RFC 7636 §4.1).
#[must_use]
pub fn valid_verifier(verifier: &str) -> bool {
    (43..=128).contains(&verifier.len())
        && verifier
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~'))
}

/// A PKCE `S256` code challenge: 43 base64url characters (a sha256 digest).
#[must_use]
pub fn valid_challenge(challenge: &str) -> bool {
    challenge.len() == 43
        && challenge.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// `BASE64URL(SHA256(verifier))`, the `S256` transformation of RFC 7636 §4.2.
#[must_use]
pub fn s256(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// The strongest Trama scope named in a space-separated `scope` parameter. Unknown values (for
/// example `openid` or `offline_access`) are ignored, as RFC 6749 §3.3 allows; `None` when it
/// names none.
#[must_use]
pub fn strongest_scope(raw: Option<&str>) -> Option<TokenScope> {
    let words: Vec<&str> = raw.unwrap_or_default().split_whitespace().collect();
    SCOPES.iter().rev().find(|s| words.contains(s)).and_then(|s| parse_scope(s))
}

/// One of [`SCOPES`] as a token scope.
#[must_use]
pub fn parse_scope(raw: &str) -> Option<TokenScope> {
    match raw {
        "read" => Some(TokenScope::Read),
        "write" => Some(TokenScope::Write),
        "admin" => Some(TokenScope::Admin),
        _ => None,
    }
}

/// `redirect_uri` with `params` added to its query, keeping the query it already has.
#[must_use]
pub fn with_params(redirect_uri: &str, params: &[(&str, &str)]) -> String {
    let Ok(mut url) = Url::parse(redirect_uri) else { return redirect_uri.to_owned() };
    {
        let mut query = url.query_pairs_mut();
        for (name, value) in params {
            query.append_pair(name, value);
        }
    }
    url.into()
}

/// The `resource` indicator (RFC 8707): an absolute URI without a fragment.
#[must_use]
pub fn valid_resource(raw: &str) -> bool {
    raw.len() <= MAX_URL_LEN && Url::parse(raw).is_ok_and(|u| u.fragment().is_none())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_https_loopback_and_private_schemes() {
        assert!(validate_redirect_uri("https://claude.ai/api/mcp/auth_callback").is_ok());
        assert!(validate_redirect_uri("http://localhost:33418/callback").is_ok());
        assert!(validate_redirect_uri("http://127.0.0.1/cb").is_ok());
        assert!(validate_redirect_uri("http://[::1]:8080/cb").is_ok());
        assert!(validate_redirect_uri("dev.delta.app:/oauth/callback").is_ok());
        assert!(validate_redirect_uri("cursor://anysphere.cursor-mcp/oauth/callback").is_ok());
    }

    #[test]
    fn refuses_plain_http_fragments_and_script_schemes() {
        assert!(validate_redirect_uri("http://example.com/cb").is_err());
        assert!(validate_redirect_uri("https://example.com/cb#x").is_err());
        assert!(validate_redirect_uri("javascript:alert(1)").is_err());
        assert!(validate_redirect_uri("data:text/html,x").is_err());
        assert!(validate_redirect_uri("/relative").is_err());
        assert!(
            validate_redirect_uri(&format!("https://e.com/{}", "a".repeat(MAX_URL_LEN))).is_err()
        );
    }

    #[test]
    fn matches_exactly_except_the_loopback_port() {
        let registered =
            vec!["https://app.example/cb".to_owned(), "http://127.0.0.1:1234/callback".to_owned()];
        assert!(redirect_matches(&registered, "https://app.example/cb"));
        assert!(!redirect_matches(&registered, "https://app.example/cb/"));
        assert!(!redirect_matches(&registered, "https://app.example:8443/cb"));
        assert!(redirect_matches(&registered, "http://127.0.0.1:55555/callback"));
        assert!(redirect_matches(&registered, "http://127.0.0.1/callback"));
        assert!(!redirect_matches(&registered, "http://127.0.0.1:55555/other"));
        assert!(!redirect_matches(&registered, "http://localhost:1234/callback"));
    }

    #[test]
    fn verifies_pkce_s256() {
        // RFC 7636 appendix B
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(s256(verifier), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        assert!(valid_verifier(verifier));
        assert!(valid_challenge(&s256(verifier)));
        assert!(!valid_verifier("short"));
        assert!(!valid_verifier(&"a".repeat(129)));
        assert!(!valid_verifier(&format!("{}!", "a".repeat(50))));
        assert!(!valid_challenge("plain-challenge"));
    }

    #[test]
    fn picks_the_strongest_known_scope() {
        assert_eq!(strongest_scope(None), None);
        assert_eq!(strongest_scope(Some("openid offline_access")), None);
        assert_eq!(strongest_scope(Some("read")), Some(TokenScope::Read));
        assert_eq!(strongest_scope(Some("read write")), Some(TokenScope::Write));
        assert_eq!(strongest_scope(Some(" admin  read ")), Some(TokenScope::Admin));
        assert_eq!(parse_scope("custom"), None);
    }

    #[test]
    fn adds_params_to_the_redirect() {
        assert_eq!(
            with_params("https://a.example/cb?x=1", &[("code", "c 1"), ("state", "s")]),
            "https://a.example/cb?x=1&code=c+1&state=s"
        );
        assert_eq!(with_params("app.scheme:/cb", &[("code", "c")]), "app.scheme:/cb?code=c");
    }

    #[test]
    fn checks_resource_indicators() {
        assert!(valid_resource("https://trama.example/mcp"));
        assert!(!valid_resource("https://trama.example/mcp#x"));
        assert!(!valid_resource("mcp"));
    }
}
