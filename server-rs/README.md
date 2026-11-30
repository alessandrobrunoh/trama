# Trama API

The backend of Trama, written in Rust with Axum and SeaORM as a Cargo workspace. It serves the
`/api` contract the Angular app, the `trama` CLI and the MCP server use (`contracts/domain.ts` is
the shared source of truth for the wire types). The code conventions every crate follows are in
[`CONVENTIONS.md`](CONVENTIONS.md).

## Layout

| Crate | Path | Holds |
| --- | --- | --- |
| `trama-api` | `src/` | The binary: wires every module router under `/api`, the OpenAPI document, the demo seed, startup and shutdown |
| `trama-auth` | `crates/auth` | The access guard and route gates (`Routes`, `Gate`), sessions, API tokens and their limits, member access scoping, `/api/auth/*` |
| `trama-core` | `crates/core` | Config (every environment variable), the error format, ids, ISO dates, the `ApiJson` body extractor, HTTP layers, test databases |
| `trama-common` | `crates/common` | Secrets at rest, SSRF-safe outgoing HTTP, mail, rate limits, client address, `X-Client-Id` context, counters, reference checks |
| `trama-contracts` | `crates/contracts` | `contracts/domain.ts` in Rust: wire types, roles and capabilities, member access, settings, status and label catalogs |
| `trama-entities` | `crates/entities` | SeaORM entities, one module per table |
| `trama-migration` | `crates/migration` | Schema migrations: the frozen TypeORM baseline, then SeaORM migrations |
| `trama-events` | `crates/events` | Domain events, live events and the SSE stream |
| `trama-notifications` | `crates/notifications` | The inbox, notification settings, Web Push, and the listener that turns recorded events into in-app, push and email notifications |
| `trama-routing` | `crates/routing` | Project-scoped git source rules, connection/suggestion endpoints, and routing/import lookups |
| `trama-system` | `crates/system` | `GET /api/health`, `GET /api/config` |
| `trama-uploads` | `crates/uploads` | File uploads: rules, storage, upload references, `/api/w/{slug}/uploads...` |

The remaining crates are one per domain (`ai`, `artifacts`, `attention`, `comments`, `favorites`,
`importers`, `insights`, `integrations`, `issues`, `milestones`, `outgoing-webhooks`, `projects`,
`search`, `sharing`, `snapshot`, `threads`, `time-entries`, `views`, `webhooks`, `workspaces`,
`external-identities`). A module crate exposes:

- `router() -> trama_auth::Routes`, every handler with its access `Gate`, merged in `routes()`
  in `src/lib.rs`;
- `ApiDoc`, its OpenAPI document, merged in `src/openapi.rs`;
- `schemas.rs` for request and response bodies (camelCase on the wire, dates via
  `trama_core::time::to_iso`), separate from the storage entities.

## Running

```sh
docker compose -f docker-compose.dev.yml up -d --wait   # dev PostgreSQL (delta-postgres, port 5435)
cp .env.example .env          # every variable is documented there; the defaults work as they are
cargo run                     # creates the database if missing, migrates, seeds the demo, serves on :3000
```

Outside production the OpenAPI document is at `/api/openapi.json` and a reference at `/api/docs`.

## Database and migrations

`trama-migration` owns the schema. SeaORM records applied migrations in `seaql_migrations`, and
`cargo run` applies the pending ones on boot.

The chain starts with a baseline (`crates/migration/src/baseline.sql`) of the schema the TypeORM
migrations of the former NestJS API produced. That TypeORM chain is frozen at
`TimeEntrySource1794700000000`; the baseline is never regenerated or edited. On first run it:

- creates the whole schema in an empty database (and fills TypeORM's `migrations` table, so the
  result is the same as a database NestJS migrated);
- adopts a database that NestJS already migrated to `TimeEntrySource1794700000000`, changing
  nothing;
- refuses an older or unknown schema. A database an older NestJS release left behind must first be
  brought to `TimeEntrySource1794700000000` by running the last NestJS release against it once
  (it migrates on boot); then start this API.

### Changing the schema

A schema change is a new SeaORM migration in `crates/migration`:

1. Add `crates/migration/src/m<YYYYMMDD>_<NNNNNN>_<what>.rs` with a `Migration` struct
   (`#[derive(DeriveMigrationName)]`, `impl MigrationTrait` with `up` and, when it can be
   reverted, `down`). Use the `SchemaManager` builders or `execute_unprepared` for raw SQL.
2. Declare it with `pub mod ...;` in `crates/migration/src/lib.rs` and append
   `Box::new(<module>::Migration)` to the end of the list in `Migrator::migrations`. Order is
   the order of that list, so keep the file names sorted the same way; never edit, reorder or
   remove a migration that has shipped.
3. Bring the entities in line (`crates/entities`). Either regenerate them from a database the
   migrations built:

   ```sh
   DATABASE_URL=postgres://delta:delta@localhost:5435/<scratch database> cargo run   # migrate it, stop it
   sea-orm-cli generate entity -u postgres://delta:delta@localhost:5435/<scratch database> \
     --lib -o crates/entities/src --ignore-tables migrations --with-serde none
   ```

   then restore the header and the hand edits listed in `crates/entities/src/lib.rs` (the
   generator mangles `issues::Relation::SelfRef`), or edit the affected entity files by hand when
   the change is a column or two. Use a scratch database, never one holding data you need.
4. Add a test next to the migration (`crates/migration/tests`) when the migration moves data, and
   run the workspace tests: each database test builds a fresh database through
   `Migrator::up`, so a broken migration fails them all.

## Demo data

On an empty database the server seeds a demo workspace unless `SEED_DEMO=false`; seeding never
runs in production, and `SEED_MOCK_HISTORY=false` seeds it without the generated activity
history. The data comes from `fixtures/demo-seed-v1.json`, which is the source of truth: to change
the demo, edit that file (there is no generator). Ids stay stable, rows refer to each other by
them, and both seed variants in the file (`data` and `withoutMockHistory`) are kept in step. The
rules, and the checks that guard them, are described at the top of `src/demo_seed.rs`; its unit
tests validate the fixture and load it into a throwaway database.

## Checks

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test --workspace -- --test-threads=3
```

Database tests read only `TEST_DATABASE_URL` and create a throwaway `trama_rs_test_*` database
each, dropped afterwards; without the variable they are skipped. With the compose database
running:

```sh
TEST_DATABASE_URL=postgres://delta:delta@localhost:5435/trama_core_test cargo test --workspace -- --test-threads=3
```

The wire-level suite lives in `../e2e`: `cd ../e2e && npm ci && npm run e2e` builds and starts this
API on a disposable database and runs every spec against it over HTTP (`npm run e2e:remote` targets
an API that is already running at `E2E_API_URL`).
