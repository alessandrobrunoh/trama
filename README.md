<div align="center">
  <a href="https://trama.alessandrobrunoh.it">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="public/icons/trama-horizontal-white.svg">
      <img src="public/icons/trama-horizontal-black.svg" alt="Trama" height="64">
    </picture>
  </a>
</div>

# Trama

**A shared task tracker for software teams working with coding agents.**

Give an agent the context it needs to pick up a task, keep decisions where teammates can find them,
and link the pull requests, builds, and deployments that show what shipped. Trama works alongside
your editor and Git host instead of copying their transcripts or file edits.

[![License: PolyForm Shield 1.0.0](https://img.shields.io/badge/license-PolyForm%20Shield%201.0.0-1348dc?style=flat-square)](LICENSE)
[![GitHub releases](https://img.shields.io/github/v/release/alessandrobrunoh/trama?style=flat-square)](https://github.com/alessandrobrunoh/trama/releases)

[**Open the live instance**](https://trama.alessandrobrunoh.it) ·
[Run locally](#run-locally) · [Connect an agent](#connect-a-coding-agent) ·
[Self-host](#self-hosting) · [Contribute](#contributing)

> **Project status:** Trama is early-stage and not yet considered production-ready.
> It is [source-available](#license) and can be self-hosted.

## How it works

1. **Describe the problem.** A Task gives a person or agent the context and desired outcome.
   Add subtasks when the work needs to be split, or group related Tasks in a Project.
2. **Work from the Task.** Agents pick up work through MCP, the CLI, or the API. One coding
   session can cover several Tasks without creating a second status to maintain.
3. **Leave a record worth reading.** Use comments for findings, questions, and decisions.
   Attach the results as artifacts, such as a pull request, test report, or deployment.
4. **Review what needs a person.** The Attention queue surfaces reviews, failing CI, conflicts,
   and triage without changing where work status is tracked: on the Task.

For the rationale and scope, see the [vision](VISION.md) and [non-goals](NON-GOALS.md).

## What you can do

| | |
|---|---|
| **Connect your Git host** | Link pull or merge requests and receive webhooks from GitHub, GitLab, or Bitbucket Cloud. GitHub Enterprise and self-hosted GitLab are supported. |
| **Bring your coding agent** | Use the MCP server, CLI, or API. Give agents scoped tokens and usage caps, and track their actions in the activity trail. |
| **Work in the browser** | Find Tasks with search and the command palette, use keyboard shortcuts, and see changes as they happen. |
| **Bring existing work** | Import Tasks from GitHub Issues or Linear, or link a Task to an external issue. |
| **Run on your infrastructure** | Deploy the web app, API, and MCP server with Docker Compose and PostgreSQL. |

## Run locally

You'll need **Node.js 22.22.3 or later in the 22.x line**, **Rust 1.88+**, and **Docker with Compose**.

**1. Start PostgreSQL and the API.** From a terminal:

```bash
git clone https://github.com/alessandrobrunoh/trama.git
cd trama
docker compose -f server-rs/docker-compose.dev.yml up -d --wait
cp server-rs/.env.example server-rs/.env
cd server-rs
cargo run
```

PostgreSQL listens on `localhost:5435` and the API is at `http://localhost:3000/api`.
On first run, the API runs migrations and seeds an empty database with demo data.

**2. Start the web app.** In another terminal, from the repository root:

```bash
npm install
npm start
```

Open [localhost:4300](http://localhost:4300) and sign in to the `acme` demo workspace
with `demo@trama.dev` / `trama-demo`. To skip demo data on a fresh database, set
`SEED_DEMO=false` in `server-rs/.env` before starting the API.

## Connect a coding agent

Create a scoped token under **Settings → API tokens**. Give the agent only the permissions it needs.

- **MCP:** Follow the [MCP setup guide](mcp/README.md) to connect Claude Code, Cursor, VS Code,
  or another MCP client. The server exposes <!-- mcp-tools-count:start -->22 task-oriented tools by default (the `core` profile; the whole catalog stays one switch away)<!-- mcp-tools-count:end -->.
- **CLI:** Prefer a shell? Install the [`trama` CLI](cli/README.md) for macOS, Linux, or Windows.
  Run `trama login` to connect and `trama skill install` to install agent skills.
- **Agent skills:** The [skills guide](skills/README.md) explains how to teach an agent to
  pick up Tasks, report progress, and record decisions.

## Self-hosting

The [self-hosting guide](docs/self-hosting.md) walks through a Docker Compose deployment with
Caddy, PostgreSQL, and three Trama images: the web app, API, and MCP server. It covers configuration,
HTTPS, upgrades, backups, and rollback. You don't need Traefik or a fixed domain for a local trial.

See the [Docker reference](docker/README.md) for image details and the Traefik deployment.
Review the [security policy](SECURITY.md) before exposing an instance publicly.

## Development

| Directory | What's there |
|---|---|
| [`src/`](src/) | Angular web app with Tailwind CSS |
| [`server-rs/`](server-rs/) | Rust API built with Axum, SeaORM, and PostgreSQL |
| [`e2e/`](e2e/) | Black-box API tests over HTTP |
| [`mcp/`](mcp/) · [`cli/`](cli/) | Rust MCP server and `trama` command-line client |
| [`contracts/`](contracts/) · [`skills/`](skills/) | Shared domain contracts and agent skills |

| Check | Run from | Command |
|---|---|---|
| Web production build | Repository root | `npm run build` |
| Rust formatting | `server-rs/` | `cargo fmt --all --check` |
| Rust linting | `server-rs/` | `cargo clippy --workspace --all-targets --all-features -- -D warnings` |
| API tests | `server-rs/` | `cargo test --workspace` |
| API end-to-end tests | `e2e/` | `npm ci && npm run e2e` |

Database tests require `TEST_DATABASE_URL`; without it, they're skipped. Database tests and the
end-to-end suite create and drop test databases, so only point them at a disposable database server.
See the [API development guide](server-rs/README.md) and [end-to-end test guide](e2e/README.md) for details.

## Documentation

- **Product:** [Vision](VISION.md), [non-goals](NON-GOALS.md), and [design system](DESIGN.md)
- **API:** [Reference](server-rs/docs/api.md), [architecture](server-rs/docs/architecture.md),
  and [optional AI features](server-rs/docs/ai.md)
- **Agents:** [MCP server](mcp/README.md), [CLI](cli/README.md), and [agent skills](skills/README.md)
- **Operations:** [Self-hosting](docs/self-hosting.md), [Docker images](docker/README.md),
  and [upgrading from Nabla](server-rs/docs/upgrading-from-nabla.md)

## Contributing

Small fixes, documentation, tests, and accessibility improvements are welcome as pull requests.
For larger changes to the Task model, permissions, integrations, MCP, or the database schema,
start with an issue or discussion so we can agree on the approach.

Read the [contribution guide](CONTRIBUTING.md) and [Code of Conduct](CODE_OF_CONDUCT.md), and
sign the [Contributor License Agreement](CLA.md) on your first pull request. Report vulnerabilities
privately using the instructions in [SECURITY.md](SECURITY.md).

## License

Trama is **source-available** under the [PolyForm Shield License 1.0.0](LICENSE), not an OSI-approved
open-source license. You can read, modify, and self-host the code under its terms, but the license
restricts uses that compete with Trama. See the [full license](LICENSE) and [notices](NOTICE).
If your intended use falls outside the license, get in touch about separate terms.
