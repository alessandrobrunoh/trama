//! `oauth_clients`, `oauth_codes` and `oauth_grants` (OAuth 2.1 for MCP clients).
//!
//! A client registers itself (RFC 7591) and is never tied to a workspace. An approved consent
//! leaves a short-lived, single-use authorization code. Exchanging it creates an ordinary API
//! token (`api_tokens`) and a grant that holds the refresh token of that token: revoking the API
//! token in Settings deletes the grant with it. Secrets, codes and refresh tokens are stored as
//! sha256 hashes only.

use sea_orm_migration::prelude::*;

const UP: &str = r#"
CREATE TABLE "oauth_clients" (
  "id" character varying NOT NULL,
  "name" character varying NOT NULL,
  "uri" character varying,
  "redirectUris" jsonb NOT NULL,
  "authMethod" character varying NOT NULL,
  "secretHash" character varying,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  CONSTRAINT "PK_oauth_clients" PRIMARY KEY ("id")
);
CREATE TABLE "oauth_codes" (
  "codeHash" character varying NOT NULL,
  "clientId" character varying NOT NULL,
  "userId" character varying NOT NULL,
  "workspaceId" character varying NOT NULL,
  "redirectUri" character varying NOT NULL,
  "codeChallenge" character varying NOT NULL,
  "scope" character varying NOT NULL,
  "resource" character varying,
  "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  CONSTRAINT "PK_oauth_codes" PRIMARY KEY ("codeHash"),
  CONSTRAINT "FK_oauth_codes_client" FOREIGN KEY ("clientId") REFERENCES "oauth_clients"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "FK_oauth_codes_user" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "FK_oauth_codes_workspace" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE TABLE "oauth_grants" (
  "id" character varying NOT NULL,
  "tokenId" character varying NOT NULL,
  "clientId" character varying NOT NULL,
  "refreshHash" character varying NOT NULL,
  "refreshExpiresAt" TIMESTAMP WITH TIME ZONE NOT NULL,
  "scope" character varying NOT NULL,
  "resource" character varying,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  CONSTRAINT "PK_oauth_grants" PRIMARY KEY ("id"),
  CONSTRAINT "UQ_oauth_grants_token" UNIQUE ("tokenId"),
  CONSTRAINT "UQ_oauth_grants_refresh" UNIQUE ("refreshHash"),
  CONSTRAINT "FK_oauth_grants_token" FOREIGN KEY ("tokenId") REFERENCES "api_tokens"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "FK_oauth_grants_client" FOREIGN KEY ("clientId") REFERENCES "oauth_clients"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
"#;

const DOWN: &str =
    r#"DROP TABLE "oauth_grants"; DROP TABLE "oauth_codes"; DROP TABLE "oauth_clients";"#;

/// See the module documentation.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager.get_connection().execute_unprepared(UP).await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager.get_connection().execute_unprepared(DOWN).await?;
        Ok(())
    }
}
