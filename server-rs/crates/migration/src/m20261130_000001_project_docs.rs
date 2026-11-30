//! `project_docs` and `project_doc_revisions` (Project · Docs).
//!
//! A doc is what a project has settled, written down in markdown; every change to its title or
//! text is a new row in `project_doc_revisions`. Titles are unique within a project, ignoring
//! case. Both tables go with their project and their workspace.

use sea_orm_migration::prelude::*;

const UP: &str = r#"
CREATE TABLE "project_docs" (
  "id" character varying NOT NULL,
  "workspaceId" character varying NOT NULL,
  "projectId" character varying NOT NULL,
  "title" character varying NOT NULL,
  "body" text NOT NULL,
  "sourceUrl" character varying,
  "sourceLabel" character varying,
  "sourceTurns" integer,
  "revision" integer NOT NULL DEFAULT 1,
  "createdBy" jsonb NOT NULL,
  "updatedBy" jsonb NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  CONSTRAINT "PK_project_docs" PRIMARY KEY ("id"),
  CONSTRAINT "FK_project_docs_workspace" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "FK_project_docs_project" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX "UQ_project_docs_title" ON "project_docs" ("projectId", lower("title"));
CREATE INDEX "IDX_project_docs_project" ON "project_docs" ("projectId", "updatedAt");
CREATE TABLE "project_doc_revisions" (
  "id" character varying NOT NULL,
  "workspaceId" character varying NOT NULL,
  "docId" character varying NOT NULL,
  "revision" integer NOT NULL,
  "title" character varying NOT NULL,
  "body" text NOT NULL,
  "note" character varying,
  "sourceUrl" character varying,
  "sourceLabel" character varying,
  "sourceTurns" integer,
  "author" jsonb NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  CONSTRAINT "PK_project_doc_revisions" PRIMARY KEY ("id"),
  CONSTRAINT "FK_project_doc_revisions_workspace" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "FK_project_doc_revisions_doc" FOREIGN KEY ("docId") REFERENCES "project_docs"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX "UQ_project_doc_revisions_revision" ON "project_doc_revisions" ("docId", "revision");
"#;

const DOWN: &str = r#"DROP TABLE "project_doc_revisions"; DROP TABLE "project_docs";"#;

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
