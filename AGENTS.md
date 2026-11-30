# Repository Guidelines

## Project Structure

The Angular frontend lives in `src/`: `app/core` contains shared state and services, `app/features` contains product areas, `app/shared` and `app/ui` contain reusable components, and `public/` holds static assets. The API is a Rust (Axum + SeaORM) Cargo workspace in `server-rs/`, with one crate per domain under `server-rs/crates/`; unit tests sit beside the implementation, database tests in each crate's `tests/`, and API documentation and architecture notes in `server-rs/docs/` (see `server-rs/README.md`). The black-box end-to-end suite that runs against a built API is the npm package in `e2e/`. Shared domain contracts are in `contracts/` (mirrored in Rust by `server-rs/crates/contracts`), with synchronization tooling in `scripts/`. The MCP server is in `mcp/` and the `trama` CLI in `cli/`, both Rust.

## Build, Test, and Development

Install frontend dependencies with `npm install`. Use `npm start` to run the Angular app at `http://localhost:4300`, and `npm run build` for a production build. `npm test` runs Angular tests.

Start PostgreSQL for development with `docker compose -f server-rs/docker-compose.dev.yml up -d --wait` (published on `localhost:5435`), copy `server-rs/.env.example` to `server-rs/.env`, then run the API with `cd server-rs && cargo run` (`http://localhost:3000/api`; it creates the database, runs migrations and seeds an empty one). Check it with `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --all-features -- -D warnings` and `cargo test --workspace -- --test-threads=4`. Database tests use `TEST_DATABASE_URL` and create and drop their own throwaway `trama_rs_test_*` databases; without it they are skipped.

The black-box suite runs the built API over HTTP: `cd e2e && npm ci && npm run e2e` (it creates and drops its own database, `E2E_DATABASE_URL`, default `postgres://delta:delta@localhost:5435/trama_e2e`; `npm run e2e:remote` targets an API already running at `E2E_API_URL`). Schema changes are SeaORM migrations in `server-rs/crates/migration`; the old TypeORM chain is frozen. The API image is built with `docker build -f server-rs/Dockerfile .` (see `docker/README.md`).

## Coding Style

Use two spaces, UTF-8, and a final newline. TypeScript uses single quotes; Prettier is configured for a 100-character print width and Angular HTML templates. Rust code follows `server-rs/rustfmt.toml` and `clippy.toml` (clippy warnings are errors in CI). Follow nearby Angular and Rust patterns, use descriptive kebab-case filenames for TypeScript, and model domain concepts with explicit types instead of `any`. Keep persisted domain state separate from UI state and validate external input.

## Testing

API unit and database tests are Rust tests (`#[test]` / `#[tokio::test]`, beside the code or in a crate's `tests/`); wire-level behavior is covered by the specs in `e2e/`. Add or update focused tests for behavior changes, and run the relevant suite plus fmt/clippy checks before opening a pull request. No repository-wide coverage threshold is configured.

## Commits and Pull Requests

Recent history uses short imperative summaries; `CONTRIBUTING.md` says there is no strict Conventional Commits requirement. Keep commit messages specific (for example, `Fix workspace scoping in execution query`). Keep pull requests focused and describe the problem, approach, trade-offs, and verification. Include screenshots or recordings for meaningful UI changes, and note migrations or compatibility impacts.

## Security and Configuration

Use `server-rs/.env.example` for local API configuration. Never commit credentials or tokens. Read `SECURITY.md` before changing authentication, authorization, integrations, webhooks, or agent execution.
