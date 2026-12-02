//! `sidebar_preferences` (TRMA-42, customize the sidebar).
//!
//! One row per person and workspace: the projects and sidebar sections that person hides. The row
//! is created on the first change and goes with its user or its workspace.

use sea_orm_migration::prelude::*;

const UP: &str = r#"
CREATE TABLE "sidebar_preferences" (
  "id" character varying NOT NULL,
  "workspaceId" character varying NOT NULL,
  "userId" character varying NOT NULL,
  "hiddenProjectIds" jsonb NOT NULL DEFAULT '[]',
  "hiddenSections" jsonb NOT NULL DEFAULT '[]',
  "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  CONSTRAINT "PK_sidebar_preferences" PRIMARY KEY ("id"),
  CONSTRAINT "UQ_sidebar_preferences_workspace_user" UNIQUE ("workspaceId", "userId"),
  CONSTRAINT "FK_sidebar_preferences_workspace" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "FK_sidebar_preferences_user" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
"#;

const DOWN: &str = r#"DROP TABLE "sidebar_preferences";"#;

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
