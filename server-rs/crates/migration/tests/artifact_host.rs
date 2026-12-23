//! `m20261222_000001_artifact_host` against real PostgreSQL (skipped without
//! `TEST_DATABASE_URL`).

use sea_orm_migration::MigratorTrait;
use sea_orm_migration::sea_orm::{ConnectionTrait, DbBackend, Statement};
use trama_core::testkit::TestDb;
use trama_migration::Migrator;

/// Migrations before `artifact_host`: the baseline and the five that followed it.
const BEFORE_ARTIFACT_HOST: u32 = 6;

async fn host_of(db: &impl ConnectionTrait, id: &str) -> Option<String> {
    db.query_one_raw(Statement::from_sql_and_values(
        DbBackend::Postgres,
        r#"SELECT "host" FROM "artifacts" WHERE "id" = $1"#,
        [id.into()],
    ))
    .await
    .unwrap()
    .unwrap()
    .try_get_by_index(0)
    .unwrap()
}

#[tokio::test]
async fn fills_the_host_of_existing_artifacts_from_their_url() {
    let Some(test) = TestDb::create().await else { return };
    Migrator::up(&test.db, Some(BEFORE_ARTIFACT_HOST)).await.unwrap();
    test.db
        .execute_unprepared(
            r#"INSERT INTO "workspaces" ("id", "name", "slug") VALUES ('ws_1', 'Acme', 'acme')"#,
        )
        .await
        .unwrap();
    let rows = [
        (
            "ar_gitlab",
            Some("team/app"),
            Some("https://GitLab.Acme.dev/team/app/-/merge_requests/5"),
        ),
        ("ar_port", Some("team/app"), Some("https://git.acme.dev:8443/team/app/pull/5")),
        ("ar_default_port", Some("octo/app"), Some("https://github.com:443/octo/app/pull/5")),
        ("ar_no_url", Some("octo/app"), None),
        ("ar_no_repository", None, Some("https://example.com/report")),
        ("ar_upload", Some("octo/app"), Some("/uploads/up_1")),
    ];
    for (id, repository, url) in rows {
        test.db
            .execute_raw(Statement::from_sql_and_values(
                DbBackend::Postgres,
                r#"INSERT INTO "artifacts" ("id", "workspaceId", "repository", "kind", "title", "url", "legacyWorkstreamKey")
                   VALUES ($1, 'ws_1', $2, 'merge_request', 'Title', $3, 'legacy')"#,
                [id.into(), repository.into(), url.into()],
            ))
            .await
            .unwrap();
    }

    Migrator::up(&test.db, None).await.unwrap();

    assert_eq!(host_of(&test.db, "ar_gitlab").await.as_deref(), Some("gitlab.acme.dev"));
    assert_eq!(host_of(&test.db, "ar_port").await.as_deref(), Some("git.acme.dev:8443"));
    assert_eq!(host_of(&test.db, "ar_default_port").await.as_deref(), Some("github.com"));
    assert_eq!(host_of(&test.db, "ar_no_url").await, None);
    assert_eq!(host_of(&test.db, "ar_no_repository").await, None, "not a git artifact");
    assert_eq!(host_of(&test.db, "ar_upload").await, None, "a relative link has no host");
    test.drop().await;
}
