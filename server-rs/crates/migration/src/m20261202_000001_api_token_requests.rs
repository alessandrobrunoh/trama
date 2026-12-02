//! `api_token_requests` (Settings · API → a token's activity).
//!
//! One row per request an API token made: method, path and the status it got, refusals
//! included. Only the newest rows of each token are kept (`trama_auth::tokens::record_request`
//! prunes on insert), and the rows go with their token.

use sea_orm_migration::prelude::*;

const UP: &str = r#"
CREATE TABLE "api_token_requests" (
  "id" character varying NOT NULL,
  "tokenId" character varying NOT NULL,
  "at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  "method" character varying NOT NULL,
  "path" character varying NOT NULL,
  "status" smallint NOT NULL,
  CONSTRAINT "PK_api_token_requests" PRIMARY KEY ("id"),
  CONSTRAINT "FK_api_token_requests_token" FOREIGN KEY ("tokenId") REFERENCES "api_tokens"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE INDEX "IDX_api_token_requests_token" ON "api_token_requests" ("tokenId", "at");
"#;

const DOWN: &str = r#"DROP TABLE "api_token_requests";"#;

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
