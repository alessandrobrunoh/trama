# Server architecture (backend core)

Rust (edition 2024), Axum 0.8, SeaORM 2 and Postgres 18, as one Cargo workspace in `server-rs/` with one crate per domain. The wire contract (routes, bodies, error shapes) is documented in [api.md](./api.md); no ORM relations are used: entities are flat rows with explicit foreign keys in the baseline migration, and services validate cross-references through `trama_common::refs`.

```
server-rs/
  src/
    main.rs                       loads .env, tracing, calls trama_api::run()
    lib.rs                        routes() merges every module router; app() builds the Router; run() boots
    openapi.rs                    merges every crate's ApiDoc (/api/openapi.json, /api/docs outside production)
    demo_seed.rs + fixtures/      the demo workspace, compiled in (include_str!), loaded into an empty database
  crates/
    core/                         Config (every environment variable), AppError, AppState, ApiJson, ids, ISO dates, db, test databases
    common/                       secrets at rest, SSRF-safe outgoing HTTP, mail, rate limits, client address, counters, reference checks
    contracts/                    contracts/domain.ts in Rust: wire types, roles and capabilities, member access, settings, catalogs
    entities/                     SeaORM entities, one module per table (generated, see lib.rs)
    migration/                    SeaORM migrations (baseline + everything after it)
    auth/                         Routes and Gate, the access guard, sessions, API tokens, member access scoping, /api/auth/*
    workspaces/ projects/ milestones/ issues/ (the /tasks routes) artifacts/ comments/ views/ favorites/
    notifications/ snapshot/ system/ (health, config) uploads/ time-entries/ threads/ sharing/ external-identities/
    events/                       domain events, live events (SSE), stream re-checks
    attention/ search/ insights/  derived views over the workspace data
    integrations/ webhooks/ outgoing-webhooks/ routing/ importers/   git hosts, inbound and outbound webhooks, routing rules, GitHub and Linear imports
    ai/                           AI suggestions, assistant, project proposals, Grok Build
  tests/app.rs                    whole-application tests
```

Each domain crate exposes `router() -> trama_auth::Routes` (handlers with their access `Gate`), `ApiDoc` (its OpenAPI document), and keeps request and response bodies in `schemas.rs` (camelCase on the wire, dates through `trama_core::time::to_iso`), separate from the storage entities. Module crates depend on `core`, `common`, `contracts`, `entities` and `auth`, and on each other only when a domain really needs another.

## Request pipeline

1. `trama_common::with_platform_layers` applies the per-IP rate limiter and stores `X-Client-Id` per request (`trama_common::request_context::client_id()`, so `Events::publish` can echo it). `trama_core::http::with_http_layers` adds CORS (credentials) and the security headers (HSTS in production).
2. **The access guard** (`trama_auth::guard`) runs for every route in `routes()` unless its `Gate` is public: it authenticates (`Authorization: Bearer trm_…` through `trama_auth::tokens`, else the `trama_session` cookie, or the legacy `nabla_session`, through `trama_auth::service`), runs the CSRF checks for cookie mutations (custom header + JSON), and, if the route has a `{slug}` segment, resolves the workspace and the caller's role (404 for non-members, 403 for a too-low role). The result is an `AuthInfo` and a `WorkspaceContext` in the request extensions.
3. `ApiJson<T>` reads the body (2 MB limit, object only, no NUL, bounded arrays, unknown fields dropped, validation errors listed in `message`), the handler calls a service function.

### Gates and extractors (`trama_auth`)

Every handler is registered through `Routes` with a `Gate`; forgetting one is a compile error.

| Gate | Use |
|---|---|
| `Gate::public()` | skip authentication |
| `Gate::authenticated()` | default: signed in; on `/w/{slug}` a member, `viewer` for GET/HEAD and `member` for writes |
| `.roles(LegacyRole::Admin)` | minimum workspace role |
| `.can(Capability::ManageAgents)` | minimum role taken from the workspace's resolved permissions |
| `.require_user()` / `.session_only()` / `.allow_custom_token()` / `.multipart()` / `.no_guests()` | principal and transport restrictions |

| Extractor | Gives |
|---|---|
| `Ctx` | `WorkspaceContext`: workspace row and settings, actor, `user_id`, role, token scope, member access, `can_do(capability)`, `is_owner()`, `has_admin_power()` |
| `Actor` | `{ type: 'user' \| 'agent', id }` of the caller (use for `createdBy`, events) |
| `Auth` | `AuthInfo`: actor, user, token, method, session id; also on non-workspace routes (`Option<Auth>` on public ones) |

Routes are declared as `/w/{slug}/<things>`; every query must be scoped by `ctx.workspace.id` (all domain rows carry `workspaceId`; it is hidden from the wire on artifacts because the contract has no such field). Project scoping for limited members and guests goes through `trama_auth::member_access` (`apply_project_scope`, `assert_can_use_project`, `project_hidden`); the scope lives in a task-local, so capture it before `tokio::spawn` and re-enter with `with_access`. The public path for issues is `/w/{slug}/tasks`; the internal type, table and subject type stay `Issue` / `issues` / `issue`, and the stored membership grants stay `issues:*` while API token permissions are `tasks:*`.

Agent tokens: `actor = { type: 'agent', id }`, role `member`, `ctx.user_id` is `None` (use `.require_user()` for human-only routes). User tokens act as the user with that user's membership role. Token scopes cap the effective role in the guard, so every role check downstream already respects them.

## Serialization

Entities are storage rows and are never serialized directly. Each crate's `schemas.rs` holds the wire types: optional fields are skipped when absent (the contract uses optional fields, not `null`), and secrets (`passwordHash`, `tokenHash`, integration `secret`/`webhookSecret`/`config`, internal `workspaceId`) have no field on the wire type at all. Errors are `trama_core::AppError`, rendered in the `{ statusCode, message, error }` shape the web app and the CLI read.

## Events

`trama_events::Events` (registered on `AppState` at startup, `Events::of(&state)`):

```rust
events.record(&txn_or_db, RecordEvent::new(workspace_id, actor, "issue.created", subject).data(json!({ ... }))).await?;
//  inserts a DomainEvent AND publishes a LiveEvent for SSE. `<x>.created` → created, `<x>.deleted` → deleted, else updated.
//  .without_live() → persist only;  a custom LiveChange → custom live event.
events.publish(workspace_id, LiveChange::updated(entity, id));   // LiveEvent only (client id and timestamp added automatically)
events.subscribe_recorded();                 // every non-backdated DomainEvent, after persisting
```

Pass the transaction to write atomically with the mutation. Every mutating service calls `record(...)`. Event types are listed in [api.md](./api.md); add new types freely (they are plain strings). Live events travel between API instances through Postgres `NOTIFY` / `LISTEN`, so several instances can serve `GET /events/stream`; notifications, outgoing webhooks and imports consume the recorded stream of the instance that recorded the event.

## Numbering

Issue sequences use `issue-key:<prefix>` counters (`AUTH-142` or `UNPR-7`, table `workspace_counters`, `trama_common::counters`) and are atomic per workspace and prefix. Allocation checks retained aliases when first initializing a prefix counter, so a project tag can be reused without issuing an ambiguous old key. Project tags are unique in a workspace and limited to four characters; changing a tag or moving an issue re-keys affected issues and keeps prior keys in `aliases`. Changing an issue's `kind` only changes its classification. `adr` is a reserved project key.

## Database

- Entities: `crates/entities` (one module per table, generated with `sea-orm-cli generate entity` from a migrated database; the one hand edit is listed in `lib.rs`).
- Migrations: `crates/migration`. The first one, `m20261125_000001_baseline`, creates the schema in an empty database (`baseline.sql`) and adopts a database the old NestJS/TypeORM migrations built (they are frozen at `TimeEntrySource1794700000000`); anything else is refused. New schema changes are new SeaORM migrations registered in `Migrator::migrations()`; they run when the server boots (`Migrator::up`), and SeaORM records them in `seaql_migrations` next to TypeORM's old `migrations` table.
- The database named in `DATABASE_URL` is created on boot if missing (`trama_core::db::ensure_database`, which connects to `postgres` first).
- Polymorphic references (dependencies `from/to`, comments/events `subject`) have no FKs: services clean them up on delete.
- Removing a product area is a data migration, not just code: the TypeORM migration `RemoveObsoleteFeatures` deleted the comments, events, favorites, notifications, saved views and attention rows of the removed subjects (teams, repositories, decisions, input requests, releases, customers and intake), kept every issue row, turned `team` actors into `system`, rewrote `issues:*` token permissions to `tasks:*` and dropped the tables. It is part of the baseline.
- Integration secrets: `integration_connections.secret` / `webhookSecret` hold `trama_common::Secrets` output (AES-256-GCM, key from `TRAMA_ENCRYPTION_KEY`); they never reach a wire type (`webhookConfigured` is derived). `config` (jsonb) is for non-secret provider settings and is also hidden.
- `attention_state(userId, workspaceId, itemId, state, snoozedUntil, since)` backs the attention crate.

## Seed

`src/demo_seed.rs` loads `fixtures/demo-seed-v1.json` (the Acme workspace with its event history) into an empty database on boot (not in production; `SEED_DEMO=false` disables it, `SEED_MOCK_HISTORY=false` skips the generated estimate history). `POST /api/admin/reset` re-runs it (only with `TRAMA_ENABLE_ADMIN_RESET=true`, never in production). The fixture is compiled into the binary, so the Docker image reads no files at runtime.

## How to add a domain module

1. Schema: a SeaORM migration in `crates/migration`, then regenerate or add the entity in `crates/entities`.
2. `cargo new --lib crates/<name>` (the workspace picks up `crates/*`), add `trama-<name>` to `[workspace.dependencies]` and to the root package, with `router.rs`, `service.rs`, `schemas.rs` and `lib.rs` exposing `router()` and `ApiDoc`.
3. Register every handler with `Routes::new().get("/w/{slug}/<name>", Gate::authenticated(), handler)`; add `.roles(LegacyRole::Admin)` or `.can(...)` on admin-only writes.
4. Scope every query by `ctx.workspace.id`; validate foreign ids with `trama_common::refs`.
5. After persisting: `Events::of(&state).record(...)`.
6. Merge the router in `routes()` (`src/lib.rs`) and the `ApiDoc` in `src/openapi.rs`.
7. Tests: unit tests beside the code, database tests in the crate's `tests/` (see Testing).

Webhook routes are public gates and verify signatures themselves; integration routes under `/w/{slug}/integrations` need the `manageIntegrations` capability.

## Testing

```sh
cd server-rs
cargo fmt --all --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test --workspace -- --test-threads=4
```

Database tests read only `TEST_DATABASE_URL` and create a throwaway `trama_rs_test_*` database each (`trama_core::testkit::TestDb`, enabled by the `test-support` feature), dropped afterwards; without the variable they are skipped. Each crate's `tests/common` builds its router behind the real access guard. The wire-level, black-box suite lives in [`e2e/`](../../e2e) and runs against a built API over HTTP; CI runs all of it (`.github/workflows/api-ci.yml`).

## Integrations and webhooks (`crates/integrations`, `crates/webhooks`)

```
integrations/  connections (CRUD, rotate secret, remote repos), providers (GitHub / GitLab / Bitbucket clients: current user,
               list repositories, get repository; rate-limit aware errors), http (the injectable `Http` client: tests register a
               fake with `state.with_extension(Http::new(fake))`, nothing hits the network), keys (issue key extraction),
               candidates (normalized PR/MR + CI patch), linker (candidate -> artifacts; keys from branch names, titles and descriptions, CI by sha)
webhooks/      public inbound endpoints for GitHub, GitLab and Bitbucket: authenticate the provider, dedupe, parse, apply
```

- Flow: the inbound endpoint loads the connection, decrypts the webhook secret, verifies the signature against the raw body, claims the delivery id (`webhook_deliveries`, scoped to the connection, released when processing fails so the provider can retry), maps the payload, finds the issue key in it, then the linker upserts the artifact or applies the CI result. The repository is kept as a plain full-name string on the artifact. Artifacts are created and updated through the same service code as manual edits, so events behave identically. Webhooks run as actor `{ type: 'system' }`.
- `artifact_sources(artifactId, repository, headSha, headBranch)` holds the git coordinates so CI events, which only know a sha, can find their PR/MR. `integration_connections.config` (hidden) holds `lastWebhookAt`.
- The linker serializes work per artifact identity with an in-process lock; running several API instances would need a DB unique index or advisory locks instead.
- Adding a webhook event: extend the pure payload mapping (with a unit test and a fixture), then apply the new kind in the linker. Adding a provider call: extend the provider client in `providers.rs`.

## Intelligence modules

The status catalog lives in `trama-contracts`. **Attention** (`crates/attention`) derives `review_requested` and `ci_failed` items from the artifacts attached to tasks the caller can see, adds the per-user `attention_state` (dismissed / snoozed) and sorts by severity then age. Nothing is stored for the items themselves. **Search** (`crates/search`) is read-only SQL (`ILIKE`) over projects, issues, artifacts and documents. **Insights** (`crates/insights`) are read-only aggregates. The MCP server is the separate Rust crate in `mcp/`.

## Access control, token scopes and outgoing webhooks

`.can(capability)` makes the guard take the minimum role from `workspace.resolved().permissions` instead of a hard-coded role. Token scopes cap the effective role in the guard, so every role check downstream already respects them; `ctx.member_role` is the uncapped role. Teams and their edit policies no longer exist. `crates/outgoing-webhooks`: the recorded-event stream feeds the dispatcher, which delivers through the injectable `Http` client and logs to `outgoing_webhook_deliveries`.

## Per-process state

Some state lives in memory of one API process, so it resets on restart and is not shared by replicas: the rate limiter (`TRAMA_RATE_LIMIT_*`), the AI request limits and the assistant's daily write budget, the SuperGrok login attempts and the integration linker locks. Put shared limits at the gateway when running more than one instance.
