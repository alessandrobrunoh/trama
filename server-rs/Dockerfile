# syntax=docker/dockerfile:1.7
# Trama API (Rust). Build context: the repository root (the Dockerfile lives in server-rs/):
#   docker build -f server-rs/Dockerfile -t ghcr.io/alessandrobrunoh/trama-server:latest .
#
# Dependencies are compiled in their own layer (cargo-chef), so a change to the API source rebuilds only
# the workspace crates, not the whole dependency tree.

# Same version as server-rs/rust-toolchain.toml.
ARG RUST_IMAGE=rust:1.98.1-bookworm

FROM ${RUST_IMAGE} AS chef
RUN cargo install cargo-chef --locked --version 0.1.78
WORKDIR /src

# The dependency recipe: changes only when a Cargo.toml / Cargo.lock does.
FROM chef AS planner
COPY server-rs/Cargo.toml server-rs/Cargo.lock ./
COPY server-rs/crates ./crates
COPY server-rs/src ./src
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS build
COPY --from=planner /src/recipe.json recipe.json
RUN cargo chef cook --release --locked --recipe-path recipe.json
COPY server-rs/Cargo.toml server-rs/Cargo.lock ./
COPY server-rs/crates ./crates
COPY server-rs/src ./src
# The demo workspace (src/demo_seed.rs include_str!s it) and the baseline SQL are compiled into the binary.
COPY server-rs/fixtures ./fixtures
RUN cargo build --release --locked --bin trama-api \
 && strip target/release/trama-api \
 && cp target/release/trama-api /trama-api

FROM debian:bookworm-slim AS runtime
ARG VERSION=dev
LABEL org.opencontainers.image.title="trama" org.opencontainers.image.version="${VERSION}" org.opencontainers.image.source="https://github.com/alessandrobrunoh/trama"
# ca-certificates: outgoing HTTPS (AI provider, integrations, webhooks). curl: the healthcheck only.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin trama
COPY --from=build /trama-api /usr/local/bin/trama-api
ENV NODE_ENV=production PORT=3000 RUST_LOG=trama=info,tower_http=info,sqlx=warn
USER trama
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["sh", "-c", "curl -fsS -o /dev/null http://127.0.0.1:${PORT}/api/health"]
# The server handles SIGTERM (graceful shutdown); run with `init: true` so signals and zombies are handled.
# Pending database migrations run when it boots, so an upgrade is: new tag, up -d.
ENTRYPOINT ["/usr/local/bin/trama-api"]
