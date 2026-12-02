//! Splits the default "In Review / Waiting Input" issue status into In Review and Waiting Input.
//!
//! `waiting_input` is a new semantic type with its own seeded status; the type set lives in code,
//! so only stored data changes here. A workspace that saved its status catalog still holds the
//! seeded `in_review` entry under the old combined name: it is renamed to "In Review" unless the
//! workspace renamed it itself. The Waiting Input entry is not written: reading a stored catalog
//! restores every missing type at its place in the workflow. Tasks keep their status, so a task
//! that was in `in_review` stays In Review.
//!
//! Down moves tasks of a `waiting_input` status back to `in_review`, drops the catalog entries of
//! that type (an older API would discard them) and restores the old name.

use sea_orm_migration::prelude::*;

const UP: &str = r#"
UPDATE "workspaces" w
   SET "settings" = jsonb_set(w."settings", '{statuses,issue}', (
         SELECT jsonb_agg(
                  CASE WHEN e->>'id' = 'in_review' AND e->>'name' = 'In Review / Waiting Input'
                       THEN jsonb_set(e, '{name}', '"In Review"')
                       ELSE e END
                  ORDER BY t.ord)
           FROM jsonb_array_elements(w."settings"->'statuses'->'issue') WITH ORDINALITY AS t(e, ord)))
 WHERE jsonb_typeof(w."settings"->'statuses'->'issue') = 'array'
   AND w."settings"->'statuses'->'issue' @> '[{"id": "in_review", "name": "In Review / Waiting Input"}]';
"#;

const DOWN: &str = r#"
UPDATE "issues" i
   SET "status" = 'in_review'
 WHERE i."status" = 'waiting_input'
    OR EXISTS (
         SELECT 1
           FROM "workspaces" w,
                jsonb_array_elements(CASE WHEN jsonb_typeof(w."settings"->'statuses'->'issue') = 'array'
                                          THEN w."settings"->'statuses'->'issue'
                                          ELSE '[]'::jsonb END) AS e
          WHERE w."id" = i."workspaceId" AND e->>'type' = 'waiting_input' AND e->>'id' = i."status");
UPDATE "workspaces" w
   SET "settings" = jsonb_set(w."settings", '{statuses,issue}', COALESCE((
         SELECT jsonb_agg(
                  CASE WHEN e->>'id' = 'in_review' AND e->>'name' = 'In Review'
                       THEN jsonb_set(e, '{name}', '"In Review / Waiting Input"')
                       ELSE e END
                  ORDER BY t.ord)
           FROM jsonb_array_elements(w."settings"->'statuses'->'issue') WITH ORDINALITY AS t(e, ord)
          WHERE e->>'type' IS DISTINCT FROM 'waiting_input'), '[]'::jsonb))
 WHERE jsonb_typeof(w."settings"->'statuses'->'issue') = 'array';
"#;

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
