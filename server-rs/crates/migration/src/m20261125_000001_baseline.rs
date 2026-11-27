//! Baseline: the schema as the TypeORM migrations of the former NestJS API left it, up to
//! [`LAST_TYPEORM_MIGRATION`]. That chain is frozen; every later change is a SeaORM migration
//! registered after this one in [`crate::Migrator`].
//!
//! * Empty database: runs `baseline.sql`, which also fills TypeORM's `migrations` table up to
//!   [`LAST_TYPEORM_MIGRATION`], so the schema looks the same whether it was created here or by
//!   NestJS.
//! * Database a NestJS release migrated to [`LAST_TYPEORM_MIGRATION`]: adopted as is, nothing is
//!   changed.
//! * Anything else (a database an older NestJS release left behind, or tables without TypeORM's
//!   bookkeeping): refused, because running the baseline there would fail half-way or hide
//!   drift. An older NestJS database must first be brought to [`LAST_TYPEORM_MIGRATION`] with
//!   the last NestJS release.

use sea_orm_migration::prelude::*;
use sea_orm_migration::sea_orm::{ConnectionTrait, DbBackend, Statement};

/// The newest TypeORM migration included in `baseline.sql`.
pub const LAST_TYPEORM_MIGRATION: &str = "TimeEntrySource1794700000000";

const BASELINE_SQL: &str = include_str!("baseline.sql");

/// What the database looked like before the baseline ran.
#[derive(Debug, PartialEq, Eq)]
pub enum Found {
    /// No tables: the baseline creates the schema.
    Empty,
    /// Built by the TypeORM migrations up to [`LAST_TYPEORM_MIGRATION`]: nothing to do.
    TypeormSchema,
}

/// See the module documentation.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        match inspect(db).await? {
            Found::Empty => {
                db.execute_unprepared(BASELINE_SQL).await?;
                tracing::info!("created the schema from the baseline");
            }
            Found::TypeormSchema => {
                tracing::info!("adopted the schema built by the TypeORM migrations");
            }
        }
        Ok(())
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        Err(DbErr::Migration("the baseline cannot be reverted".to_owned()))
    }
}

/// Classifies the database the baseline is about to run on.
///
/// # Errors
///
/// Returns [`DbErr::Migration`] for a schema the baseline must not touch.
pub async fn inspect(db: &impl ConnectionTrait) -> Result<Found, DbErr> {
    let tables = scalar_i64(
        db,
        "SELECT count(*) FROM information_schema.tables \
         WHERE table_schema = 'public' AND table_name <> 'seaql_migrations'",
        [],
    )
    .await?;
    if tables == 0 {
        return Ok(Found::Empty);
    }

    let has_typeorm = scalar_i64(
        db,
        "SELECT count(*) FROM information_schema.tables \
         WHERE table_schema = 'public' AND table_name = 'migrations'",
        [],
    )
    .await?
        > 0;
    if !has_typeorm {
        return Err(DbErr::Migration(
            "the database has tables but no TypeORM `migrations` table; refusing to apply the \
             baseline over an unknown schema (a database from an older NestJS release must first \
             be brought to the final TypeORM migration with the last NestJS release)"
                .to_owned(),
        ));
    }

    let applied = scalar_i64(
        db,
        "SELECT count(*) FROM migrations WHERE name = $1",
        [LAST_TYPEORM_MIGRATION.into()],
    )
    .await?
        > 0;
    if applied {
        Ok(Found::TypeormSchema)
    } else {
        Err(DbErr::Migration(format!(
            "this database predates the TypeORM migration {LAST_TYPEORM_MIGRATION}; bring it \
             there with the last NestJS release first (run that release once, it migrates on \
             boot), then start this API"
        )))
    }
}

async fn scalar_i64<const N: usize>(
    db: &impl ConnectionTrait,
    sql: &str,
    values: [sea_orm_migration::sea_orm::Value; N],
) -> Result<i64, DbErr> {
    let row = db
        .query_one_raw(Statement::from_sql_and_values(DbBackend::Postgres, sql, values))
        .await?
        .ok_or_else(|| DbErr::Custom(format!("no row from {sql}")))?;
    row.try_get_by_index(0)
}
