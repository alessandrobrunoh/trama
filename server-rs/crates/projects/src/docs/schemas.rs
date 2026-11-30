//! Request bodies of the project doc routes. Responses are the `ProjectDoc*` types of
//! `trama_contracts::projects`.
//!
//! Like the other project DTOs, the fields keep the raw JSON so that a value of the wrong type is
//! reported with class-validator's wording (`title must be a string`).

use serde::Deserialize;
use serde_json::Value;
use trama_contracts::projects::{
    PROJECT_DOC_BODY_MAX, PROJECT_DOC_NOTE_MAX, PROJECT_DOC_SOURCE_LABEL_MAX,
    PROJECT_DOC_SOURCE_URL_MAX, PROJECT_DOC_TITLE_MAX,
};
use trama_core::AppError;
use trama_core::validation::{Checks, Patch};
use utoipa::ToSchema;

use crate::schemas::text;

/// Most turns a source thread may report.
pub const SOURCE_TURNS_MAX: i64 = 1_000_000;

/// What `POST /projects/{id}/docs` and `POST /projects/{id}/docs/push` carry once validated.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct NewProjectDoc {
    /// The title, as sent (trimmed by the service).
    pub title: String,
    /// The markdown, as sent (trimmed by the service).
    pub body: String,
    /// Where it was discussed.
    pub source_url: Option<String>,
    /// Name of the source.
    pub source_label: Option<String>,
    /// Turns of the source thread.
    pub source_turns: Option<i32>,
    /// What changed.
    pub note: Option<String>,
}

/// Changes to a doc: `None` leaves a field alone, `Some(None)` clears a source field.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DocPatch {
    /// New title.
    pub title: Option<String>,
    /// New markdown.
    pub body: Option<String>,
    /// New source URL; clearing it also clears the label and the turns.
    pub source_url: Option<Option<String>>,
    /// New source label.
    pub source_label: Option<Option<String>>,
    /// New source turns.
    pub source_turns: Option<Option<i32>>,
    /// What changed, kept on the revision this patch publishes.
    pub note: Option<String>,
}

/// `@IsUrl({ protocols: ['http', 'https'] }) @MaxLength(max)`.
fn source_url(c: &mut Checks, value: &Value) -> Option<String> {
    let s = value.as_str();
    c.check(
        s.is_none_or(|s| s.chars().count() <= PROJECT_DOC_SOURCE_URL_MAX),
        format!(
            "sourceUrl must be shorter than or equal to {PROJECT_DOC_SOURCE_URL_MAX} characters"
        ),
    );
    let ok = s
        .and_then(|s| url::Url::parse(s).ok())
        .is_some_and(|u| matches!(u.scheme(), "http" | "https") && u.host().is_some());
    c.check(ok, "sourceUrl must be an http(s) URL");
    s.filter(|_| ok).map(str::to_owned)
}

/// `@IsInt() @Min(0) @Max(SOURCE_TURNS_MAX)`.
fn source_turns(c: &mut Checks, value: &Value) -> Option<i32> {
    let n = value.as_f64();
    #[allow(clippy::cast_precision_loss)]
    let max = SOURCE_TURNS_MAX as f64;
    c.check(
        n.is_some_and(|n| n <= max),
        format!("sourceTurns must not be greater than {SOURCE_TURNS_MAX}"),
    );
    c.check(n.is_some_and(|n| n >= 0.0), "sourceTurns must not be less than 0");
    c.check(n.is_some_and(|n| n.fract() == 0.0), "sourceTurns must be an integer number");
    #[allow(clippy::cast_possible_truncation)]
    n.filter(|n| n.fract() == 0.0 && (0.0..=max).contains(n)).map(|n| n as i32)
}

fn present(value: Option<&Value>) -> Option<&Value> {
    value.filter(|v| !v.is_null())
}

/// `POST /api/w/{slug}/projects/{id}/docs` and `…/docs/push` (`CreateProjectDocDto`).
#[derive(Debug, Default, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectDocDto {
    /// 1 to 200 characters once trimmed; unique in the project, ignoring case.
    #[schema(value_type = String)]
    pub title: Option<Value>,
    /// Markdown, 1 to 100000 characters once trimmed.
    #[schema(value_type = String)]
    pub body: Option<Value>,
    /// Where the doc was discussed: a Delta thread or any http(s) link.
    #[schema(value_type = Option<String>)]
    pub source_url: Option<Value>,
    /// Name of the source, e.g. the thread title (at most 200 characters).
    #[schema(value_type = Option<String>)]
    pub source_label: Option<Value>,
    /// Turns the source thread has now (0 to 1000000).
    #[schema(value_type = Option<i32>)]
    pub source_turns: Option<Value>,
    /// What changed (at most 500 characters), kept on the revision.
    #[schema(value_type = Option<String>)]
    pub note: Option<Value>,
}

impl CreateProjectDocDto {
    /// The class-validator rules of `CreateProjectDocDto`.
    ///
    /// # Errors
    ///
    /// 400 listing every failed rule.
    pub fn validate(self) -> Result<NewProjectDoc, AppError> {
        let mut c = Checks::new();
        let title = text(&mut c, "title", self.title.as_ref(), None, Some(PROJECT_DOC_TITLE_MAX));
        let body = text(&mut c, "body", self.body.as_ref(), None, Some(PROJECT_DOC_BODY_MAX));
        let source_url = present(self.source_url.as_ref()).and_then(|v| source_url(&mut c, v));
        let source_label = present(self.source_label.as_ref()).and_then(|v| {
            text(&mut c, "sourceLabel", Some(v), None, Some(PROJECT_DOC_SOURCE_LABEL_MAX))
        });
        let source_turns =
            present(self.source_turns.as_ref()).and_then(|v| source_turns(&mut c, v));
        let note = present(self.note.as_ref())
            .and_then(|v| text(&mut c, "note", Some(v), None, Some(PROJECT_DOC_NOTE_MAX)));
        c.finish()?;
        Ok(NewProjectDoc {
            title: title.unwrap_or_default(),
            body: body.unwrap_or_default(),
            source_url,
            source_label,
            source_turns,
            note,
        })
    }
}

/// `PATCH /api/w/{slug}/projects/{id}/docs/{docId}` (`UpdateProjectDocDto`): `title`, `body` and
/// `note` refuse `null`; the source fields accept it to clear them.
#[derive(Debug, Default, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProjectDocDto {
    /// New title; publishes a new revision.
    #[serde(default)]
    #[schema(value_type = Option<String>)]
    pub title: Patch<Value>,
    /// New markdown; publishes a new revision.
    #[serde(default)]
    #[schema(value_type = Option<String>)]
    pub body: Patch<Value>,
    /// New source URL; `null` clears the source.
    #[serde(default)]
    #[schema(value_type = Option<String>)]
    pub source_url: Patch<Value>,
    /// New source label; `null` clears it.
    #[serde(default)]
    #[schema(value_type = Option<String>)]
    pub source_label: Patch<Value>,
    /// New source turns; `null` clears them.
    #[serde(default)]
    #[schema(value_type = Option<i32>)]
    pub source_turns: Patch<Value>,
    /// What changed, kept on the revision this edit publishes.
    #[serde(default)]
    #[schema(value_type = Option<String>)]
    pub note: Patch<Value>,
}

/// `@OptionalNotNull() @IsString() @MaxLength(max)`: absent is fine, `null` fails.
fn required_text(c: &mut Checks, field: &str, value: &Patch<Value>, max: usize) -> Option<String> {
    match value {
        Patch::Missing => None,
        Patch::Null => text(c, field, None, None, Some(max)),
        Patch::Value(v) => text(c, field, Some(v), None, Some(max)),
    }
}

impl UpdateProjectDocDto {
    /// The class-validator rules of `UpdateProjectDocDto`.
    ///
    /// # Errors
    ///
    /// 400 listing every failed rule.
    pub fn validate(self) -> Result<DocPatch, AppError> {
        let mut c = Checks::new();
        let title = required_text(&mut c, "title", &self.title, PROJECT_DOC_TITLE_MAX);
        let body = required_text(&mut c, "body", &self.body, PROJECT_DOC_BODY_MAX);
        let note = required_text(&mut c, "note", &self.note, PROJECT_DOC_NOTE_MAX);
        let source_url = match &self.source_url {
            Patch::Missing => None,
            Patch::Null => Some(None),
            Patch::Value(v) => source_url(&mut c, v).map(Some),
        };
        let source_label = match &self.source_label {
            Patch::Missing => None,
            Patch::Null => Some(None),
            Patch::Value(v) => {
                text(&mut c, "sourceLabel", Some(v), None, Some(PROJECT_DOC_SOURCE_LABEL_MAX))
                    .map(Some)
            }
        };
        let source_turns = match &self.source_turns {
            Patch::Missing => None,
            Patch::Null => Some(None),
            Patch::Value(v) => source_turns(&mut c, v).map(Some),
        };
        c.finish()?;
        Ok(DocPatch { title, body, source_url, source_label, source_turns, note })
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn create(body: &Value) -> Result<NewProjectDoc, AppError> {
        serde_json::from_value::<CreateProjectDocDto>(body.clone()).unwrap().validate()
    }

    fn update(body: &Value) -> Result<DocPatch, AppError> {
        serde_json::from_value::<UpdateProjectDocDto>(body.clone()).unwrap().validate()
    }

    #[test]
    fn create_needs_a_title_and_a_body() {
        let doc = create(&json!({
            "title": "Records model",
            "body": "# Decision",
            "sourceUrl": "https://delta.app/t/abc",
            "sourceLabel": "Immutable records",
            "sourceTurns": 36,
            "note": "First write-up",
        }))
        .unwrap();
        assert_eq!(doc.title, "Records model");
        assert_eq!(doc.source_url.as_deref(), Some("https://delta.app/t/abc"));
        assert_eq!(doc.source_turns, Some(36));
        assert_eq!(doc.note.as_deref(), Some("First write-up"));
        // nulls are absent
        let bare = create(&json!({ "title": "T", "body": "B", "sourceUrl": null, "note": null }));
        assert_eq!(bare.unwrap().source_url, None);
        for bad in [
            json!({}),
            json!({ "title": "T" }),
            json!({ "title": 1, "body": "B" }),
            json!({ "title": "x".repeat(PROJECT_DOC_TITLE_MAX + 1), "body": "B" }),
            json!({ "title": "T", "body": "x".repeat(PROJECT_DOC_BODY_MAX + 1) }),
            json!({ "title": "T", "body": "B", "sourceUrl": "javascript:alert(1)" }),
            json!({ "title": "T", "body": "B", "sourceUrl": "not a url" }),
            json!({ "title": "T", "body": "B", "sourceTurns": -1 }),
            json!({ "title": "T", "body": "B", "sourceTurns": 1.5 }),
            json!({ "title": "T", "body": "B", "sourceLabel": 3 }),
            json!({ "title": "T", "body": "B", "note": "x".repeat(PROJECT_DOC_NOTE_MAX + 1) }),
        ] {
            assert!(create(&bad).is_err(), "{bad}");
        }
        assert!(create(&json!({})).unwrap_err().to_string().contains("title must be a string"));
    }

    #[test]
    fn update_distinguishes_absent_null_and_a_value() {
        assert_eq!(update(&json!({})).unwrap(), DocPatch::default());
        assert_eq!(
            update(&json!({ "body": "New", "sourceUrl": null, "sourceTurns": 4 })).unwrap(),
            DocPatch {
                body: Some("New".into()),
                source_url: Some(None),
                source_turns: Some(Some(4)),
                ..DocPatch::default()
            }
        );
        assert!(update(&json!({ "title": null })).is_err());
        assert!(update(&json!({ "body": null })).is_err());
        assert!(update(&json!({ "sourceUrl": "ftp://x.y" })).is_err());
        assert!(update(&json!({ "sourceTurns": "4" })).is_err());
    }
}
