//! `SeaORM` Entity of `oauth_clients` (see the `m20261202_000001_oauth` migration).

use sea_orm::entity::prelude::*;

#[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
#[sea_orm(table_name = "oauth_clients")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false)]
    pub id: String,
    pub name: String,
    pub uri: Option<String>,
    #[sea_orm(column_name = "redirectUris", column_type = "JsonBinary")]
    pub redirect_uris: Json,
    #[sea_orm(column_name = "authMethod")]
    pub auth_method: String,
    #[sea_orm(column_name = "secretHash")]
    pub secret_hash: Option<String>,
    #[sea_orm(column_name = "createdAt")]
    pub created_at: DateTimeWithTimeZone,
}

#[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
pub enum Relation {}

impl ActiveModelBehavior for ActiveModel {}
