# Trama API e2e suite

Black-box tests for the Trama API (`server-rs/`): every spec drives a running API over real
HTTP (supertest, plus one raw SSE `fetch`) and asserts on the responses. Nothing here imports
code from the API; the package only shares the domain types in `../contracts/domain.ts`.

A failing spec means the API is wrong. Fix the API; do not weaken the assertion.

## Usage

Needs Node 22+, a Rust toolchain, and Postgres reachable with a role that may create databases
(the dev container from `server-rs/docker-compose.yml`: `docker compose up -d --wait postgres`).

```sh
cd e2e
npm ci
npm run e2e
```

`npm run e2e` is the orchestrator ([`scripts/run.mjs`](./scripts/run.mjs)):

1. creates the disposable database named by `E2E_DATABASE_URL`. It refuses to run when that
   database already exists, so it never overwrites data it did not create. The name must be
   `trama_e2e` or `trama_e2e_<suffix>`,
2. builds the API with `cargo build --release` in `server-rs/` (or uses the binary named by
   `TRAMA_API_BIN`) and starts it on a free port with `NODE_ENV=test SEED_DEMO=false
   TRAMA_ENABLE_ADMIN_RESET=true TRAMA_SSE_RECHECK_MS=100`; the API applies its own migrations,
3. waits for `GET /api/health`, then runs vitest sequentially (one shared API and database),
4. stops the API, drops the database, and exits with vitest's exit code.

To run against an API you started yourself (a debugger, a deployed instance, CI service):

```sh
E2E_API_URL=http://127.0.0.1:3000 \
E2E_DATABASE_URL=postgres://delta:delta@localhost:5435/trama \
  npm run e2e:remote
```

You manage that API and its database. Start it like the orchestrator does (`NODE_ENV=test`,
`SEED_DEMO=false`, `TRAMA_ENABLE_ADMIN_RESET=true`, `TRAMA_SSE_RECHECK_MS=100`); the suite creates
its own users and workspaces, so a database with data in it is fine, but do not point it at one
you care about.

## Environment

| Variable | Default | Used by | Meaning |
| --- | --- | --- | --- |
| `E2E_API_URL` | set by `npm run e2e` | specs, `e2e:remote` | Base URL of the API under test. Required by `e2e:remote`. |
| `E2E_DATABASE_URL` | `postgres://delta:delta@localhost:5435/trama_e2e` | `e2e`, specs | Database the API runs against. `npm run e2e` creates and drops it. `e2e:remote` needs it only for `auth` and `invites`, which expire tokens, sessions and invites with direct SQL. |
| `TRAMA_API_BIN` | unset | `e2e` | Prebuilt API binary to start instead of `cargo build --release`. |
| `E2E_BOOT_TIMEOUT_MS` | `60000` | `e2e` | How long to wait for the started API to answer `/api/health`. |
| `E2E_HEALTH_TIMEOUT_MS` | `20000` | vitest global setup | Health check budget for the API at `E2E_API_URL`. |

## Adding a spec

1. Create `specs/<name>.e2e-spec.ts`. Any file matching `specs/**/*.e2e-spec.ts` runs.
2. Use the helpers from [`support/app.ts`](./support/app.ts):

   ```ts
   import request from 'supertest';
   import { Client, TokenClient, createTestApp, uniq, type TestApp } from '../support/app.js';

   describe('feature', () => {
     let app: TestApp;
     beforeAll(async () => {
       app = await createTestApp();
     });
     afterAll(() => app.close());

     it('does the thing', async () => {
       const { client } = await Client.signup(app.getHttpServer());
       await client.get('/api/workspaces').expect(200);
     });
   });
   ```

   - `app.getHttpServer()` is the API base URL; pass it to `request(...)`, `Client` or
     `TokenClient`.
   - `Client` is a cookie-session client, `TokenClient` a bearer-token client, `uniq('x')` makes
     collision-free names and emails.
   - `app.db.query(sql, params)` returns rows from the API database, for side effects HTTP cannot
     produce (expiring a session, say). Use it sparingly: it makes the spec depend on the schema.
3. Keep specs independent of each other and of ordering: sign up fresh users and create fresh
   workspaces instead of relying on shared state.
4. Types from `../../contracts/domain.ts` may be imported; nothing else outside `e2e/`.

`npm run typecheck` type-checks the specs and the helpers.

## Layout

- `specs/` the specs, one file per area.
- `support/app.ts` the test app, database handle, `Client`, `TokenClient`.
- `support/global-setup.ts` fails fast when `E2E_API_URL` is unset or the API is unhealthy.
- `scripts/run.mjs` the orchestrator behind `npm run e2e`.

## Not covered

Behavior that needs a mock outside the API process cannot run black-box and is covered by the
Rust workspace tests instead: outbound integration and webhook HTTP, Web Push delivery,
external OAuth flows, GitHub-driven routing rules, and the cross-instance Postgres event relay.
