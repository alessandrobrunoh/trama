//! Sidebar preferences: the projects and sidebar sections one person hides in one workspace.
//!
//! Like favorites they are personal and private. Hiding only shapes that person's sidebar: search,
//! the Projects page and links still reach everything, so nothing here is an access rule. Project
//! ids are kept as given (a shared project placed in this workspace belongs to another one), and
//! the client ignores ids it cannot resolve.

use chrono::Utc;
use sea_orm::sea_query::OnConflict;
use sea_orm::{ColumnTrait, EntityTrait, QueryFilter, Set};
use serde::Deserialize;
use serde_json::Value;
use trama_contracts::activity::LiveEventEntity;
use trama_contracts::identity::{
    MAX_SIDEBAR_HIDDEN_PROJECTS, SIDEBAR_SECTIONS, SidebarPreferences, SidebarSection,
};
use trama_core::ids::uid;
use trama_core::time::to_iso;
use trama_core::validation::{Checks, js_len};
use trama_core::{AppError, AppState};
use trama_entities::sidebar_preferences;
use trama_events::{Events, LiveChange};
use utoipa::ToSchema;

/// The longest project id.
const PROJECT_ID_MAX: usize = 100;

/// Body of `PUT /api/w/{slug}/sidebar`. Each field given replaces the stored list; a field left
/// out keeps it.
///
/// The fields are read as raw JSON so a wrong type produces a validation message instead of a
/// serde error.
#[derive(Debug, Default, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSidebarDto {
    /// Projects to leave out of the sidebar; at most 500 ids of at most 100 characters.
    #[serde(default)]
    #[schema(value_type = Option<Vec<String>>, max_items = 500)]
    pub hidden_project_ids: Option<Value>,
    /// Sections to leave out of the sidebar.
    #[serde(default)]
    #[schema(value_type = Option<Vec<SidebarSection>>)]
    pub hidden_sections: Option<Value>,
}

/// A validated [`UpdateSidebarDto`]: `None` keeps the stored list.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct SidebarChange {
    /// New hidden projects, without duplicates, in the order given.
    pub hidden_project_ids: Option<Vec<String>>,
    /// New hidden sections, without duplicates, in the order given.
    pub hidden_sections: Option<Vec<SidebarSection>>,
}

impl UpdateSidebarDto {
    /// Checks the types, sizes and section names.
    ///
    /// # Errors
    ///
    /// 400 listing every failed rule.
    pub fn validate(&self) -> Result<SidebarChange, AppError> {
        let mut c = Checks::new();
        let projects = self.hidden_project_ids.as_ref().map(|v| {
            let list = v.as_array();
            c.check(list.is_some(), "hiddenProjectIds must be an array");
            let items = list.map(Vec::as_slice).unwrap_or_default();
            c.max_items("hiddenProjectIds", items.len(), MAX_SIDEBAR_HIDDEN_PROJECTS);
            c.check(
                items.iter().all(Value::is_string),
                "each value in hiddenProjectIds must be a string",
            );
            c.check(
                items.iter().filter_map(Value::as_str).all(|s| {
                    let n = js_len(s);
                    n > 0 && n <= PROJECT_ID_MAX
                }),
                format!(
                    "each value in hiddenProjectIds must be between 1 and {PROJECT_ID_MAX} characters"
                ),
            );
            dedupe(items.iter().filter_map(Value::as_str).map(str::to_owned))
        });
        let sections = self.hidden_sections.as_ref().map(|v| {
            let list = v.as_array();
            c.check(list.is_some(), "hiddenSections must be an array");
            let items = list.map(Vec::as_slice).unwrap_or_default();
            let parsed: Vec<Option<SidebarSection>> =
                items.iter().map(|s| s.as_str().and_then(SidebarSection::parse)).collect();
            let allowed: Vec<&str> = SIDEBAR_SECTIONS.iter().map(|s| s.as_str()).collect();
            c.check(
                parsed.iter().all(Option::is_some),
                format!(
                    "each value in hiddenSections must be one of the following values: {}",
                    allowed.join(", ")
                ),
            );
            dedupe(parsed.into_iter().flatten())
        });
        c.finish()?;
        Ok(SidebarChange { hidden_project_ids: projects, hidden_sections: sections })
    }
}

fn dedupe<T: PartialEq>(items: impl Iterator<Item = T>) -> Vec<T> {
    let mut out: Vec<T> = Vec::new();
    for item in items {
        if !out.contains(&item) {
            out.push(item);
        }
    }
    out
}

/// The stored row as the API shows it. Values that are not strings, or sections that no longer
/// exist, are skipped.
#[must_use]
pub fn preferences(row: &sidebar_preferences::Model) -> SidebarPreferences {
    let strings = |v: &Value| -> Vec<String> {
        v.as_array()
            .map(|list| list.iter().filter_map(Value::as_str).map(str::to_owned).collect())
            .unwrap_or_default()
    };
    SidebarPreferences {
        hidden_project_ids: strings(&row.hidden_project_ids),
        hidden_sections: strings(&row.hidden_sections)
            .iter()
            .filter_map(|s| SidebarSection::parse(s))
            .collect(),
        updated_at: Some(to_iso(&row.updated_at)),
    }
}

/// The caller's sidebar preferences in this workspace; empty lists when nothing was changed yet.
///
/// # Errors
///
/// 500 when the database fails.
pub async fn get(
    state: &AppState,
    workspace_id: &str,
    user_id: &str,
) -> Result<SidebarPreferences, AppError> {
    Ok(find(state, workspace_id, user_id).await?.as_ref().map(preferences).unwrap_or_default())
}

/// Replaces the lists the change gives and keeps the others.
///
/// # Errors
///
/// 500 when the database fails.
pub async fn update(
    state: &AppState,
    workspace_id: &str,
    user_id: &str,
    change: SidebarChange,
) -> Result<SidebarPreferences, AppError> {
    let current = get(state, workspace_id, user_id).await?;
    let projects = change.hidden_project_ids.unwrap_or(current.hidden_project_ids);
    let sections: Vec<&str> = change
        .hidden_sections
        .unwrap_or(current.hidden_sections)
        .iter()
        .map(|s| s.as_str())
        .collect();
    let row = sidebar_preferences::ActiveModel {
        id: Set(uid("sbp")),
        workspace_id: Set(workspace_id.to_owned()),
        user_id: Set(user_id.to_owned()),
        hidden_project_ids: Set(Value::from(projects)),
        hidden_sections: Set(Value::from(sections)),
        updated_at: Set(Utc::now().fixed_offset()),
    };
    sidebar_preferences::Entity::insert(row)
        .on_conflict(
            OnConflict::columns([
                sidebar_preferences::Column::WorkspaceId,
                sidebar_preferences::Column::UserId,
            ])
            .update_columns([
                sidebar_preferences::Column::HiddenProjectIds,
                sidebar_preferences::Column::HiddenSections,
                sidebar_preferences::Column::UpdatedAt,
            ])
            .to_owned(),
        )
        .exec_without_returning(&state.db)
        .await?;
    let saved = find(state, workspace_id, user_id)
        .await?
        .ok_or_else(|| AppError::internal("sidebar preferences vanished after saving"))?;
    // Only the owner's other tabs and devices care.
    Events::of(state).publish_to_user(
        workspace_id,
        LiveChange::updated(LiveEventEntity::Sidebar, &saved.id),
        user_id,
    );
    Ok(preferences(&saved))
}

async fn find(
    state: &AppState,
    workspace_id: &str,
    user_id: &str,
) -> Result<Option<sidebar_preferences::Model>, AppError> {
    Ok(sidebar_preferences::Entity::find()
        .filter(sidebar_preferences::Column::WorkspaceId.eq(workspace_id))
        .filter(sidebar_preferences::Column::UserId.eq(user_id))
        .one(&state.db)
        .await?)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn dto(body: Value) -> UpdateSidebarDto {
        serde_json::from_value(body).unwrap()
    }

    #[test]
    fn keeps_fields_that_are_left_out() {
        let change = dto(json!({ "hiddenSections": ["views"] })).validate().unwrap();
        assert_eq!(change.hidden_project_ids, None);
        assert_eq!(change.hidden_sections, Some(vec![SidebarSection::Views]));
    }

    #[test]
    fn drops_duplicates_in_order() {
        let change = dto(json!({
            "hiddenProjectIds": ["pj_2", "pj_1", "pj_2"],
            "hiddenSections": ["agent", "shared", "agent"],
        }))
        .validate()
        .unwrap();
        assert_eq!(change.hidden_project_ids, Some(vec!["pj_2".to_owned(), "pj_1".to_owned()]));
        assert_eq!(
            change.hidden_sections,
            Some(vec![SidebarSection::Agent, SidebarSection::Shared])
        );
    }

    #[test]
    fn refuses_wrong_types_unknown_sections_and_long_lists() {
        let err = |body: Value| dto(body).validate().unwrap_err().to_string();
        assert!(err(json!({ "hiddenProjectIds": "pj_1" })).contains("must be an array"));
        assert!(err(json!({ "hiddenProjectIds": [1] })).contains("must be a string"));
        assert!(err(json!({ "hiddenProjectIds": [""] })).contains("between 1 and 100"));
        assert!(err(json!({ "hiddenSections": ["banana"] })).contains("one of the following"));
        let many: Vec<String> =
            (0..=MAX_SIDEBAR_HIDDEN_PROJECTS).map(|i| format!("pj_{i}")).collect();
        assert!(err(json!({ "hiddenProjectIds": many })).contains("no more than 500"));
    }
}
