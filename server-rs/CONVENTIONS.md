# Conventions of the Rust API

Rules every module follows, so crates written at different times fit together. The wire contract
(`contracts/domain.ts` and the paths, status codes and bodies the Angular app, the `trama` CLI and
the MCP server rely on) is what these rules protect; the black-box suite in `e2e/` checks it over
HTTP.

## Crate shape

- One crate per domain in `crates/<name>`, package `trama-<name>`, added to
  `[workspace.dependencies]` in the root `Cargo.toml` as `trama-<name> = { path = "crates/<name>" }`.
  Use `version.workspace = true` (and edition, rust-version, publish) and `[lints] workspace = true`.
- Files: `lib.rs` (crate docs, `pub use router::{router, ApiDoc}`), `router.rs` (handlers, a
  `pub fn router() -> trama_auth::Routes` with paths relative to `/api`, and
  `#[derive(OpenApi)] pub struct ApiDoc`), `schemas.rs` (request/response bodies),
  `service.rs` (database work, callable from other crates). Split further when a file grows.
- Handlers are private `async fn`s annotated with `#[utoipa::path(...)]` (full path including
  `/api`, a `tag` named after the crate, every response status).
- Wire a new crate in yourself: merge its `router()` in `routes()` in `src/lib.rs`, add its
  `ApiDoc` to `api_doc()` in `src/openapi.rs` (and a tag there), and add it to the root
  package's `[dependencies]`. Keep those lists sorted by crate name.
- External dependencies come from `[workspace.dependencies]`; add new ones there.
- Module crates depend on `trama-core`, `trama-common`, `trama-contracts`, `trama-entities` and
  `trama-auth`, and on each other only when a domain really needs another (`issues` on `auth`,
  not the reverse).

## Wire format

- Response bodies are structs in `schemas.rs` with `#[serde(rename_all = "camelCase")]`,
  matching the TypeScript contract in `contracts/domain.ts` field for field, including which
  fields are omitted vs `null` (`#[serde(skip_serializing_if = "Option::is_none")]` for optional
  TS fields `foo?:`, plain `Option<T>` for `foo: T | null`).
- Types and rules that `contracts/domain.ts` already defines come from `trama-contracts`; use
  them instead of redefining them (`trama_contracts::issues::Issue`, `roles::role_allows`,
  `settings::resolve_workspace_settings`, `status::require_status`, ...). Its crate docs explain
  the conventions. A change to `contracts/domain.ts` is mirrored there by hand. Endpoint-specific
  bodies (DTOs, list wrappers) stay in the module's `schemas.rs`.
- Dates: `trama_core::time::to_iso` (`2026-11-25T14:01:36.424Z`). Ids: `trama_core::ids::uid`
  with the entity's prefix. Entities (`trama-entities`) are storage rows; map them into schemas.
- Status codes: a `POST` that creates answers 201 unless the endpoint is an action that returns
  200; keep each route's existing status.

## Input

- JSON bodies: `trama_core::ApiJson<T>` (object only, NUL and list-size checks, unknown fields
  dropped, 413 `request entity too large` past 2 MB). Value rules:
  `trama_core::validation::Checks`. Optional fields that may be cleared with `null` or omitted:
  `#[serde(default)] Patch<T>`. Thread URLs: `trama_common::validation::thread_url`.
- Query strings: `axum::extract::Query` with a typed struct. A `%00` anywhere in the path or
  query is already refused with 400 by the HTTP layers.
- Errors: the `AppError` constructors (`AppError::entity_not_found("Issue", key)` for a missing
  record). They render the `{ statusCode, message, error }` body the clients parse.

## Configuration

Never read `std::env` in a module. Every variable is a field of `trama_core::Config`
(`state.config`): `mail`, `ai`, `grok`, `push` (VAPID), `rate_limit`, `outbound`, `encryption`,
`seed`, `public_views`, `app_url`, `public_url`, `mcp_url`, `trust_proxy`, `demo_login`,
`admin_reset_enabled`, `import_runner_enabled`, `sse_recheck_ms`, `webhook_retry_ms`,
`production`. A new variable is parsed in `crates/core/src/config.rs` and documented in
`.env.example`.

In tests build configuration with `Config::from_vars(&[("NODE_ENV", "production")])`, not by
overriding single fields (derived values such as `outbound.require_https` would not follow).

## Platform services (`trama-common`)

Use these instead of writing your own; the crate docs list them all.

| Need | Use |
| --- | --- |
| Encrypt / decrypt integration credentials | `Secrets::of(&state)?` then `.encrypt(plain, aad)` / `.decrypt(payload, aad)` (`v2`) |
| Encrypt / decrypt a single secret, hash | `Secrets::encrypt_secret` / `decrypt_secret`, `crypto::sha256_hex` |
| A webhook signing secret | `crypto::generate_webhook_secret()` |
| An HTTP request to a user-supplied URL | `SafeRequest::post(url).header(..).body(..).timeout(..).send(&state.config.outbound).await` |
| Check a user-supplied URL | `safe_fetch::outbound_url_problem(url, &state.config.outbound).await` |
| A guarded client (Web Push) | `safe_fetch::guarded_client(&policy, Arc::new(SystemResolver))` |
| Send mail | `Mailer::of(&state).send(Mail { to, subject, text, html }).await` / `.enabled()` |
| Base URL of the web app | `state.config.app_url` (`trama_common::app_url`) |
| Public base URL of this API | `proxy::public_base_url(&state.config, Some(&parts))` |
| Client IP | the `proxy::ClientIp` extractor, or `proxy::client_ip(..)` |
| `X-Client-Id` of the request | `trama_common::client_id()`; read it before `tokio::spawn` and pass it on, or wrap the task in `request_context::scope` |
| Per-workspace counters | `counters::next(&txn, ws, name)`, `next_above`, `bump_to` (pass the transaction) |
| Check that referenced records exist | `refs::projects(&db, ws, &ids)`, `issues`, `users`, `subject_exists` |
| Slugs, unique names, unique violations | `util::slugify`, `util::unique`, `util::is_unique_violation(&db_err)` |

Process-wide services are registered on `AppState` at startup
(`trama_common::with_platform_services`) and looked up by type with `state.extension::<T>()`;
a crate that needs another process-wide service (a broadcast bus, a cache) registers it the
same way in `run()` rather than adding a field to `AppState`. In tests register fakes with
`AppState::new(db, config).with_extension(Mailer::capture(&config))` and read
`mailer.sent()`.

## Auth, permissions and events

Use the `trama-auth` extractors and the `trama-events` API as their crate docs describe. Every
mutating route needs its permission check, role check and project scope, and every domain change
records its event.

Routes and gates (`trama_auth::{Routes, Gate}`):

- Register every handler with `Routes::new().get(path, gate, handler)` (`post`, `put`,
  `patch`, `delete`; `route_with` to layer one method router, e.g. a body limit). There is no
  gateless registration, and the guard treats anything without an entry as
  `Gate::authenticated()`.
- A gate is built from `Gate::authenticated()` (any signed-in caller), `Gate::public()`,
  `.roles(LegacyRole::Admin)`, `.can(Capability::...)`, `.allow_custom_token()`, `.session_only()`,
  `.require_user()`, `.multipart()` and `.no_guests()`. A gate shared by a whole controller is a
  `const` that the handlers extend (`const ADMIN: Gate = Gate::authenticated().roles(LegacyRole::Admin);`).
- Name the workspace segment `{slug}`: the guard resolves `/w/{slug}` (404 `Workspace "<slug>"
  not found` also for non-members, then the guest, token scope, role and capability 403s)
  before the handler runs. The guard derives the custom-token permission, the upload-bytes rule
  and the member grant from the path, so new resources must be registered in
  `trama_auth::permissions` (unregistered resources fail closed).

In handlers:

- `Ctx` is the `WorkspaceContext`: `ctx.workspace`, `ctx.settings`, `ctx.role`, `ctx.access`,
  `ctx.can_do(..)`, `ctx.is_owner()`, `ctx.has_admin_power()`.
- `Auth` is the `AuthInfo` (`auth.user`, `auth.token`, `auth.require_user()?`); take
  `Option<Auth>` on a public route.
- `Actor` is the acting `ActorRef`.

In services, project scoping reads the request's member access from a task-local:

- `member_access::project_hidden`, `assert_can_use_project` for one record;
- `apply_project_scope(query, column)` or `project_scope_condition(column)` for lists;
- `can_view`, `scope_snapshot`;
- `upload_caller::current_upload_caller()`.

Both task-locals are lost across `tokio::spawn`: capture `current_access()` first and re-enter
with `with_access` (same for `with_upload_caller`).

### Recording and publishing events (`trama-events`)

`trama_events::Events` is one process-wide, cheap-to-clone value registered on the `AppState` at
startup. In a handler or service that has the state, `let events = Events::of(&state);` (a bare
test state falls back to a shared process-local instance, so a test sees its own events; to
isolate a test, register `Events::local()` with `with_extension`). Add `trama-events` to the
crate's `[dependencies]`.

`events.record(...)` takes the connection to write with: pass `&txn` to write atomically with the
mutation, else `&state.db`. It returns the stored `domain_events::Model`.

```rust
use trama_events::{Events, LiveChange, RecordEvent};
use trama_contracts::activity::LiveEventEntity;
use trama_contracts::common::{SubjectRef, SubjectType};

let events = Events::of(&state);
let subject = SubjectRef { kind: SubjectType::Issue, id: issue.id.clone() };

// a recorded event with its default live event
events.record(&txn, RecordEvent::new(&ws.id, actor.clone(), "issue.created", subject.clone())
    .data(json!({ "title": issue.title, "projectId": issue.project_id }))).await?;
// no live event
events.record(&txn, RecordEvent::new(..).without_live()).await?;
// a custom live event (still scoped by `subject`): { type: 'created', entity: 'comment', id }
events.record(&txn, RecordEvent::new(..).live(LiveChange::created(LiveEventEntity::Comment, &c.id))).await?;
// `at` (seed only): backdates the row and keeps it off `subscribe_recorded`
RecordEvent::new(..).at(when)
```

- The default live event is `<x>.created` -> `created`, `<x>.deleted` -> `deleted`, anything else
  -> `updated`, with `entity` = the subject type and `id` = the subject id. `data` must be a JSON
  object (anything else stores `{}`). Keep `projectId`, `issueId`, `issueIds` and `projectIds`
  in `data`: they are what the visibility rules read for deleted records.
- Call `record` inside the transaction that makes the change. The live event goes out right
  after the insert; it does not wait for the commit.
- `events.publish(ws, LiveChange::updated(LiveEventEntity::Workspace, id))` sends a live event
  that is not recorded. With a recipient: `publish_to_user(ws, change, user_id)` (notifications,
  favorites: only that person's streams, whatever their project access). With the owning record,
  so a narrowed member's project access decides: `publish_with(ws, change, None,
  Some(subject.into()))` (e.g. a comment event about its issue).
  `LiveChange::{created, updated, deleted, new}` build the change.
- `publish` is synchronous and returns at once. It stamps `at` and the request's `X-Client-Id`
  (`trama_common::client_id()`, a task-local): call it inside the request, or wrap work moved to
  `tokio::spawn` in `trama_common::request_context::scope(id, fut)` with the id read before
  spawning.
- Events travel as JSON on the Postgres channel `trama_live` (`NOTIFY`), so every API instance
  pushes them to its own streams. One `LISTEN` connection per process reconnects with a 1 s..30 s
  backoff; while it is down, events reach this instance's streams only.
- Subscribers: `events.subscribe()` (every `PublishedEvent` of every workspace) and
  `events.subscribe_recorded()` (every `domain_events` row this instance wrote, not backdated
  ones). Both are `tokio::sync::broadcast` receivers: spawn a task that loops on `recv()`, and
  treat `RecvError::Lagged` as "resynchronise". Outgoing webhooks, notifications and two-way sync
  consume `recorded`.
- Project visibility of events: `trama_events::visibility::filter_events(&db, ws_id, events,
  ctx.access.as_ref())` (works on `domain_events::Model`, `trama_contracts::activity::DomainEvent`
  and `visibility::ScopedRef`) and `visibility::is_live_visible(..)`. Use them for snapshots and
  any other place that returns events.

## Tests

- Every endpoint's behaviour is covered by Rust tests next to its crate (`crates/<name>/tests`
  for routes, unit tests in the modules for pure rules); the wire-level contract is covered by
  the `e2e/` suite, which runs against a started API.
- Test a module's routes with `router().into_app(state)` and real sessions or tokens
  (`trama_auth::service::create_session`, `trama_auth::tokens::create_token`); the guard runs as
  in production.
- Database tests: `let Some(test) = trama_core::testkit::TestDb::create().await else { return };`
  then `trama_migration::Migrator::up(&test.db, None)`, and `test.drop().await` at the end.
  Test routers with `tower::ServiceExt::oneshot`.
- Before committing, from `server-rs/`: `cargo fmt --all`,
  `cargo clippy --workspace --all-targets --all-features -- -D warnings` and
  `TEST_DATABASE_URL=postgres://delta:delta@localhost:5435/trama_core_test cargo test --workspace`.
