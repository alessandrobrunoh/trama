//! Schema migrations of the Trama database.
//!
//! The first migration is a baseline of the schema the TypeORM migrations of the former NestJS
//! API produced; that chain is frozen at `TimeEntrySource1794700000000`. The baseline creates the
//! schema in an empty database, adopts one NestJS already migrated that far and refuses anything
//! older; see [`m20261125_000001_baseline`]. SeaORM records its progress in `seaql_migrations`,
//! next to TypeORM's old `migrations` table, which is no longer written to.
//!
//! This crate owns the schema. A new change is a new migration module registered after the
//! baseline in [`Migrator`]; `server-rs/README.md` ("Changing the schema") has the
//! steps.

use sea_orm_migration::prelude::*;

pub mod m20261125_000001_baseline;
pub mod m20261130_000001_project_docs;
pub mod m20261202_000001_waiting_input_status;
pub mod m20261202_000002_oauth;
pub mod m20261202_000003_sidebar_preferences;
pub mod m20261202_000004_api_token_requests;
pub mod m20261222_000001_artifact_host;

/// Every migration, oldest first. Append new ones at the end of the list; never reorder or edit
/// one that has shipped.
pub struct Migrator;

#[async_trait::async_trait]
impl MigratorTrait for Migrator {
    fn migrations() -> Vec<Box<dyn MigrationTrait>> {
        vec![
            Box::new(m20261125_000001_baseline::Migration),
            Box::new(m20261130_000001_project_docs::Migration),
            Box::new(m20261202_000001_waiting_input_status::Migration),
            Box::new(m20261202_000002_oauth::Migration),
            Box::new(m20261202_000003_sidebar_preferences::Migration),
            Box::new(m20261202_000004_api_token_requests::Migration),
            Box::new(m20261222_000001_artifact_host::Migration),
        ]
    }
}
