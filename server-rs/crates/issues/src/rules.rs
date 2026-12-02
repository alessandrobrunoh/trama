//! The workspace's task rules: the `requireLabel` and `requireEstimate` settings.
//!
//! They apply to what people and agents send through the tasks routes (`POST` and `PATCH
//! /tasks`, `POST /tasks/bulk`), which the web app, the CLI and the MCP server all use. Intake
//! from routing rules and the importers calls the service directly and is not checked: nobody
//! picks labels there.
//!
//! A new task must satisfy every rule that is on. A task that already lacks a label or an estimate
//! stays valid: an edit is refused only when it removes the last label or clears the estimate,
//! so old tasks can still change status or assignee without being filled in first. The estimate
//! rule is off while the workspace's estimate scale is `none`.

use trama_contracts::settings::{EstimateScale, WorkspaceSettings};
use trama_core::AppError;
use trama_core::validation::Checks;
use trama_entities::issues;

use crate::rows::strings;
use crate::service::IssueInput;

/// Refusal of a new task without a label.
pub const LABEL_REQUIRED: &str = "A task needs at least one label in this workspace";
/// Refusal of an edit that removes the last label.
pub const LABEL_KEPT: &str =
    "A task needs at least one label in this workspace; the last label cannot be removed";
/// Refusal of a new task without an estimate.
pub const ESTIMATE_REQUIRED: &str = "A task needs an estimate in this workspace";
/// Refusal of an edit that clears the estimate.
pub const ESTIMATE_KEPT: &str =
    "A task needs an estimate in this workspace; the estimate cannot be cleared";

/// Which rules a workspace enforces.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TaskRules {
    /// At least one label.
    pub label: bool,
    /// An estimate.
    pub estimate: bool,
}

/// Whether a task has a label and an estimate.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Filled {
    /// At least one label.
    pub label: bool,
    /// An estimate.
    pub estimate: bool,
}

impl Filled {
    /// What a stored task has.
    #[must_use]
    pub fn of_row(row: &issues::Model) -> Self {
        Self { label: !strings(&row.labels).is_empty(), estimate: row.estimate.is_some() }
    }

    /// What the task has once `patch` is applied.
    #[must_use]
    pub fn after(self, patch: &IssueInput) -> Self {
        Self {
            label: patch.labels.as_ref().map_or(self.label, |labels| !labels.is_empty()),
            estimate: patch.estimate.map_or(self.estimate, |estimate| estimate.is_some()),
        }
    }
}

impl TaskRules {
    /// The rules `settings` turn on.
    #[must_use]
    pub fn of(settings: &WorkspaceSettings) -> Self {
        Self {
            label: settings.require_label,
            estimate: settings.require_estimate && settings.estimate_scale != EstimateScale::None,
        }
    }

    /// No rule is on.
    #[must_use]
    pub fn is_off(self) -> bool {
        !self.label && !self.estimate
    }

    /// The refusals for a task going from `before` (`None` for a new task) to `after`.
    #[must_use]
    pub fn problems(self, before: Option<Filled>, after: Filled) -> Vec<&'static str> {
        let mut out = Vec::new();
        if self.label && !after.label {
            match before {
                None => out.push(LABEL_REQUIRED),
                Some(b) if b.label => out.push(LABEL_KEPT),
                Some(_) => {}
            }
        }
        if self.estimate && !after.estimate {
            match before {
                None => out.push(ESTIMATE_REQUIRED),
                Some(b) if b.estimate => out.push(ESTIMATE_KEPT),
                Some(_) => {}
            }
        }
        out
    }

    /// Checks a new task.
    ///
    /// # Errors
    ///
    /// 400 naming each missing field.
    pub fn check_new(
        self,
        labels: Option<&[String]>,
        estimate: Option<f64>,
    ) -> Result<(), AppError> {
        let after =
            Filled { label: labels.is_some_and(|l| !l.is_empty()), estimate: estimate.is_some() };
        finish(self.problems(None, after).into_iter().map(str::to_owned))
    }

    /// Checks an edit of `row`.
    ///
    /// # Errors
    ///
    /// 400 when the edit removes the last label or clears the estimate.
    pub fn check_edit(self, row: &issues::Model, patch: &IssueInput) -> Result<(), AppError> {
        let before = Filled::of_row(row);
        finish(self.problems(Some(before), before.after(patch)).into_iter().map(str::to_owned))
    }

    /// Checks one patch applied to several tasks; each refusal names its task.
    ///
    /// # Errors
    ///
    /// 400 when the patch removes the last label of any task.
    pub fn check_bulk(
        self,
        rows: &[issues::Model],
        add: &[String],
        remove: &[String],
    ) -> Result<(), AppError> {
        if !self.label || remove.is_empty() {
            return Ok(());
        }
        let mut messages = Vec::new();
        for row in rows {
            let current = strings(&row.labels);
            let before = Filled::of_row(row);
            let label = current.iter().chain(add).any(|label| !remove.contains(label));
            let after = Filled { label, ..before };
            for problem in self.problems(Some(before), after) {
                messages.push(format!("{}: {problem}", row.key));
            }
        }
        finish(messages)
    }
}

fn finish(messages: impl IntoIterator<Item = String>) -> Result<(), AppError> {
    let mut c = Checks::new();
    for message in messages {
        c.check(false, message);
    }
    c.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use trama_contracts::settings::default_workspace_settings;

    const ON: TaskRules = TaskRules { label: true, estimate: true };
    const BOTH: Filled = Filled { label: true, estimate: true };
    const NONE: Filled = Filled { label: false, estimate: false };

    #[test]
    fn reads_the_settings_and_skips_estimates_on_the_none_scale() {
        let mut settings = default_workspace_settings();
        assert!(TaskRules::of(&settings).is_off());
        settings.require_label = true;
        settings.require_estimate = true;
        assert_eq!(TaskRules::of(&settings), ON);
        settings.estimate_scale = EstimateScale::None;
        assert_eq!(TaskRules::of(&settings), TaskRules { label: true, estimate: false });
    }

    #[test]
    fn a_new_task_needs_everything_that_is_on() {
        assert_eq!(ON.problems(None, NONE), [LABEL_REQUIRED, ESTIMATE_REQUIRED]);
        assert!(ON.problems(None, BOTH).is_empty());
        assert!(TaskRules::default().problems(None, NONE).is_empty());
        let only_label = TaskRules { label: true, estimate: false };
        assert!(only_label.problems(None, Filled { label: true, estimate: false }).is_empty());
        assert!(ON.check_new(Some(&[]), Some(3.0)).is_err());
        assert!(ON.check_new(None, Some(0.0)).is_err());
        assert!(ON.check_new(Some(&["lb_1".to_owned()]), Some(0.0)).is_ok());
    }

    #[test]
    fn an_edit_is_refused_only_when_it_removes_what_was_there() {
        assert_eq!(ON.problems(Some(BOTH), NONE), [LABEL_KEPT, ESTIMATE_KEPT]);
        // an old task without a label or an estimate can still be edited
        assert!(ON.problems(Some(NONE), NONE).is_empty());
        assert!(ON.problems(Some(BOTH), BOTH).is_empty());
    }

    #[test]
    fn applies_a_patch_to_what_the_task_has() {
        let patch = IssueInput { labels: Some(vec![]), estimate: Some(None), ..Default::default() };
        assert_eq!(BOTH.after(&patch), NONE);
        assert_eq!(BOTH.after(&IssueInput::default()), BOTH);
        let fill = IssueInput {
            labels: Some(vec!["a".into()]),
            estimate: Some(Some(1.0)),
            ..Default::default()
        };
        assert_eq!(NONE.after(&fill), BOTH);
    }
}
