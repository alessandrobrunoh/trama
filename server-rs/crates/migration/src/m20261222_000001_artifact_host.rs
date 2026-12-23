//! `artifacts.host`: the git host a PR or MR came from.
//!
//! Two connections of one provider (gitlab.com and a self-hosted GitLab) can both have
//! `team/app !5`. Without the host the artifact linker took one for the other and a CI result
//! of one reached the other. Existing rows get the host of their `url`, which the webhooks fill
//! with the provider's web link (`html_url`, `object_attributes.url`, `links.html.href`), so it
//! is the same host as the connection's (`connection_host`: lowercased, with the port only when
//! it is not the scheme's default). Rows without a usable url keep a NULL host; the linker
//! still matches them and stamps the host on their next event.

use sea_orm_migration::prelude::*;

const UP: &str = r#"
ALTER TABLE "artifacts" ADD COLUMN "host" character varying;

UPDATE "artifacts" AS a
SET "host" = CASE
    WHEN lower(a."url") LIKE 'https://%' THEN regexp_replace(s.authority, ':443$', '')
    WHEN lower(a."url") LIKE 'http://%' THEN regexp_replace(s.authority, ':80$', '')
    ELSE s.authority
END
FROM (
    SELECT "id",
           lower(substring("url" FROM '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^@/?#]*@)?([^/?#]+)'))
               AS authority
    FROM "artifacts"
    WHERE "repository" IS NOT NULL AND "url" IS NOT NULL
) AS s
WHERE a."id" = s."id" AND s.authority IS NOT NULL AND s.authority <> '';
"#;

const DOWN: &str = r#"ALTER TABLE "artifacts" DROP COLUMN "host";"#;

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
