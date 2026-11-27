# Upgrading from the Nabla name

Trama was called Nabla. Nothing you already run breaks:

- **Database name.** The default `DATABASE_URL` is `postgres://delta:delta@localhost:5435/trama`. A local database named `nabla` is not renamed or touched; to keep using it, set `DATABASE_URL=postgres://delta:delta@localhost:5435/nabla` in `server-rs/.env`.
- **Demo login.** A fresh seed uses `demo@trama.dev` / `trama-demo`. A database seeded earlier keeps `demo@nabla.dev` / `nabla-demo`.
- **Environment variables.** `NABLA_ENCRYPTION_KEY`, `NABLA_ALLOW_PRIVATE_WEBHOOKS` and `NABLA_WEBHOOK_RETRY_MS` are still read when their `TRAMA_ENCRYPTION_KEY`, `TRAMA_OUTBOUND_ALLOW_PRIVATE` and `TRAMA_WEBHOOK_RETRY_MS` counterparts are unset. `SECRETS_KEY` is read as a last resort for the encryption key.
- **API tokens.** New tokens start with `trm_`. Existing `nbl_` tokens keep authenticating.
- **Session cookie.** The cookie is `trama_session`. A `nabla_session` cookie is still accepted until the session expires, and is cleared on the next login or logout.
- **Webhooks.** Deliveries carry `X-Trama-Event`, `X-Trama-Delivery` and `X-Trama-Signature`, plus the old `X-Nabla-*` headers with identical values.
- **Migration names.** The TypeORM migration `NablaBaseline1791387672836` keeps its name inside the Rust baseline (`crates/migration/src/baseline.sql`): the baseline records the old migrations as applied, so a database built by the previous NestJS API is adopted as is, and renaming it would make the history look unknown.
- **Dev-only key material.** The fixed development keys (`nabla-dev-only-integration-key`, `nabla-dev-only-secrets-key`) are hashed into AES keys. They are kept verbatim so values encrypted in development still decrypt.
