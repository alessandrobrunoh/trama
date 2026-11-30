//! Docs of a project: what it has settled, written down in markdown.
//!
//! Visibility follows the project: every function first resolves the project (by id or tag)
//! through [`crate::service::get`], so a project outside the request's access is a 404 before
//! anything is read or written. A doc row holds the current revision; each published revision is
//! also kept in `project_doc_revisions`, written in the same transaction.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use sea_orm::prelude::DateTimeWithTimeZone;
use sea_orm::sea_query::{Expr, ExprTrait, Func};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DbErr, EntityTrait, IntoActiveModel,
    PaginatorTrait, QueryFilter, QueryOrder, QuerySelect, Set, TransactionTrait,
};
use serde_json::json;
use trama_auth::WorkspaceContext;
use trama_common::util::is_unique_violation;
use trama_contracts::activity::LiveEventEntity;
use trama_contracts::common::{ActorRef, SubjectRef, SubjectType};
use trama_contracts::js;
use trama_contracts::projects::{
    PROJECT_DOC_BODY_MAX, PROJECT_DOC_EXCERPT_MAX, PROJECT_DOC_TITLE_MAX, PROJECT_DOC_TITLE_TAKEN,
    PROJECT_DOCS_MAX, ProjectDoc, ProjectDocRevision, ProjectDocSummary, ProjectDocThread,
    PushProjectDocResult,
};
use trama_core::ids::uid;
use trama_core::time::to_iso;
use trama_core::{AppError, AppState};
use trama_entities::{project_doc_revisions, project_docs, projects, task_thread_records};
use trama_events::{Events, LiveChange, RecordEvent};

use super::schemas::{DocPatch, NewProjectDoc};
use crate::service;

/// Most revisions `GET …/docs/{docId}/revisions` returns (the newest ones).
pub const PROJECT_DOC_REVISIONS_MAX: u64 = 100;

// ───────────────────────────── text rules ─────────────────────────────

/// Trimmed, single line, 1 to [`PROJECT_DOC_TITLE_MAX`] characters.
fn clean_title(value: &str) -> Result<String, AppError> {
    let title = js::trim(value);
    if title.is_empty() {
        return Err(AppError::bad_request("A doc needs a title"));
    }
    if title.contains(['\n', '\r']) {
        return Err(AppError::bad_request("A doc title is a single line"));
    }
    if js::len(title) > PROJECT_DOC_TITLE_MAX {
        return Err(AppError::bad_request(format!(
            "A doc title can have at most {PROJECT_DOC_TITLE_MAX} characters"
        )));
    }
    Ok(title.to_owned())
}

/// Trimmed, 1 to [`PROJECT_DOC_BODY_MAX`] characters.
fn clean_body(value: &str) -> Result<String, AppError> {
    let body = js::trim(value);
    if body.is_empty() {
        return Err(AppError::bad_request("A doc needs some text"));
    }
    if js::len(body) > PROJECT_DOC_BODY_MAX {
        return Err(AppError::bad_request(format!(
            "A doc can have at most {PROJECT_DOC_BODY_MAX} characters"
        )));
    }
    Ok(body.to_owned())
}

/// Trimmed; empty means none.
fn clean_optional(value: Option<&str>) -> Option<String> {
    value.map(js::trim).filter(|v| !v.is_empty()).map(str::to_owned)
}

/// Inline markdown reduced to its text: links keep their label, emphasis and code marks go.
fn plain_inline(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(start) = rest.find('[') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        if let Some((mid, end)) =
            after.find("](").and_then(|mid| after[mid + 2..].find(')').map(|end| (mid, end)))
        {
            out.push_str(&after[..mid]);
            rest = &after[mid + 2 + end + 1..];
        } else {
            out.push('[');
            rest = after;
        }
    }
    out.push_str(rest);
    out.chars().filter(|c| !matches!(c, '*' | '`' | '~')).collect::<String>().replace("__", "")
}

/// The first paragraph of the markdown as plain text, at most [`PROJECT_DOC_EXCERPT_MAX`]
/// characters: headings, fenced code, rules and tables are skipped, list and quote marks dropped.
#[must_use]
pub fn excerpt(body: &str) -> String {
    let mut paragraph: Vec<String> = Vec::new();
    let mut in_fence = false;
    for raw in body.lines() {
        let line = raw.trim();
        if line.starts_with("```") || line.starts_with("~~~") {
            in_fence = !in_fence;
            if !paragraph.is_empty() {
                break;
            }
            continue;
        }
        if in_fence {
            continue;
        }
        let skip = line.starts_with('#')
            || line.starts_with('|')
            || line.chars().all(|c| matches!(c, '-' | '*' | '_' | ' ')) && line.len() >= 3;
        if line.is_empty() || skip {
            if !paragraph.is_empty() {
                break;
            }
            continue;
        }
        let mut text = line;
        for mark in ["> ", "- [ ] ", "- [x] ", "- ", "* ", "+ "] {
            if let Some(rest) = text.strip_prefix(mark) {
                text = rest;
                break;
            }
        }
        if let Some((n, rest)) = text.split_once(". ")
            && !n.is_empty()
            && n.chars().all(|c| c.is_ascii_digit())
        {
            text = rest;
        }
        paragraph.push(plain_inline(text));
    }
    let joined = paragraph.join(" ");
    let joined = joined.trim();
    if js::len(joined) <= PROJECT_DOC_EXCERPT_MAX {
        return joined.to_owned();
    }
    let cut = js::truncate(joined, PROJECT_DOC_EXCERPT_MAX - 1).trim_end();
    format!("{cut}…")
}

/// Words in the markdown: runs of characters with at least one letter or digit.
#[must_use]
pub fn words(body: &str) -> u32 {
    let n = body.split_whitespace().filter(|w| w.chars().any(char::is_alphanumeric)).count();
    u32::try_from(n).unwrap_or(u32::MAX)
}

// ───────────────────────────── presentation ─────────────────────────────

fn actor(value: &serde_json::Value) -> Result<ActorRef, AppError> {
    serde_json::from_value(value.clone()).map_err(AppError::internal)
}

fn summary(
    row: &project_docs::Model,
    thread: Option<ProjectDocThread>,
) -> Result<ProjectDocSummary, AppError> {
    Ok(ProjectDocSummary {
        id: row.id.clone(),
        workspace_id: row.workspace_id.clone(),
        project_id: row.project_id.clone(),
        title: row.title.clone(),
        excerpt: excerpt(&row.body),
        words: words(&row.body),
        revision: row.revision,
        source_url: row.source_url.clone(),
        source_label: row.source_label.clone(),
        source_turns: row.source_turns,
        source_thread: thread,
        created_by: actor(&row.created_by)?,
        updated_by: actor(&row.updated_by)?,
        created_at: to_iso(&row.created_at),
        updated_at: to_iso(&row.updated_at),
    })
}

fn full(
    row: &project_docs::Model,
    thread: Option<ProjectDocThread>,
) -> Result<ProjectDoc, AppError> {
    Ok(ProjectDoc { summary: summary(row, thread)?, body: row.body.clone() })
}

fn revision_view(row: &project_doc_revisions::Model) -> Result<ProjectDocRevision, AppError> {
    Ok(ProjectDocRevision {
        id: row.id.clone(),
        doc_id: row.doc_id.clone(),
        revision: row.revision,
        title: row.title.clone(),
        body: row.body.clone(),
        note: row.note.clone(),
        source_url: row.source_url.clone(),
        source_label: row.source_label.clone(),
        source_turns: row.source_turns,
        author: actor(&row.author)?,
        created_at: to_iso(&row.created_at),
    })
}

/// The latest `trama sync` of each of these thread URLs, from the task thread records of the
/// workspace. A thread linked to several tasks reports its most recent sync.
async fn source_threads<C: ConnectionTrait>(
    db: &C,
    workspace_id: &str,
    urls: Vec<String>,
) -> Result<HashMap<String, ProjectDocThread>, AppError> {
    let mut threads = HashMap::new();
    if urls.is_empty() {
        return Ok(threads);
    }
    let rows = task_thread_records::Entity::find()
        .filter(task_thread_records::Column::WorkspaceId.eq(workspace_id))
        .filter(task_thread_records::Column::ThreadUrl.is_in(urls))
        .order_by_asc(task_thread_records::Column::LastSyncAt)
        .all(db)
        .await?;
    for row in rows {
        if let Some(url) = row.thread_url {
            threads.insert(
                url,
                ProjectDocThread { turns: row.turns, last_sync_at: to_iso(&row.last_sync_at) },
            );
        }
    }
    Ok(threads)
}

async fn thread_of<C: ConnectionTrait>(
    db: &C,
    row: &project_docs::Model,
) -> Result<Option<ProjectDocThread>, AppError> {
    let Some(url) = row.source_url.clone() else { return Ok(None) };
    Ok(source_threads(db, &row.workspace_id, vec![url.clone()]).await?.remove(&url))
}

async fn present_full<C: ConnectionTrait>(
    db: &C,
    row: &project_docs::Model,
) -> Result<ProjectDoc, AppError> {
    full(row, thread_of(db, row).await?)
}

// ───────────────────────────── lookups ─────────────────────────────

/// `new Date()`: the current time in whole milliseconds.
fn now_millis() -> DateTimeWithTimeZone {
    let now = Utc::now();
    DateTime::from_timestamp_millis(now.timestamp_millis()).unwrap_or(now).fixed_offset()
}

fn project_subject(project_id: &str) -> SubjectRef {
    SubjectRef { kind: SubjectType::Project, id: project_id.to_owned() }
}

/// The project by id, or by its tag in any case (`WEB`), as the request may see it.
///
/// # Errors
///
/// 404 when neither matches a visible project.
pub async fn project_of<C: ConnectionTrait>(
    db: &C,
    workspace_id: &str,
    id_or_key: &str,
) -> Result<projects::Model, AppError> {
    let by_id = projects::Entity::find()
        .filter(projects::Column::WorkspaceId.eq(workspace_id))
        .filter(projects::Column::Id.eq(id_or_key))
        .one(db)
        .await?;
    let row = match by_id {
        Some(row) => Some(row),
        None => {
            projects::Entity::find()
                .filter(projects::Column::WorkspaceId.eq(workspace_id))
                .filter(Func::upper(Expr::col(projects::Column::Key)).eq(id_or_key.to_uppercase()))
                .one(db)
                .await?
        }
    };
    match row {
        Some(row) => service::get(db, workspace_id, &row.id).await,
        None => Err(AppError::entity_not_found("Project", id_or_key)),
    }
}

async fn find<C: ConnectionTrait>(
    db: &C,
    workspace_id: &str,
    project_id: &str,
    doc_id: &str,
) -> Result<project_docs::Model, AppError> {
    project_docs::Entity::find()
        .filter(project_docs::Column::WorkspaceId.eq(workspace_id))
        .filter(project_docs::Column::ProjectId.eq(project_id))
        .filter(project_docs::Column::Id.eq(doc_id))
        .one(db)
        .await?
        .ok_or_else(|| AppError::entity_not_found("Doc", doc_id))
}

async fn find_by_title<C: ConnectionTrait>(
    db: &C,
    project_id: &str,
    title: &str,
) -> Result<Option<project_docs::Model>, AppError> {
    Ok(project_docs::Entity::find()
        .filter(project_docs::Column::ProjectId.eq(project_id))
        .filter(
            Func::lower(Expr::col(project_docs::Column::Title))
                .eq(Func::lower(Expr::val(title.to_owned()))),
        )
        .one(db)
        .await?)
}

/// The 409 for a title another doc of the project has (`{ statusCode, error, code, message, docId }`).
fn title_taken(title: &str, doc_id: &str) -> AppError {
    AppError::with_body(
        axum::http::StatusCode::CONFLICT,
        json!({
            "statusCode": 409,
            "error": "Conflict",
            "code": PROJECT_DOC_TITLE_TAKEN,
            "message": format!("This project already has a doc called \"{title}\""),
            "docId": doc_id,
        }),
    )
}

fn map_unique(title: &str) -> impl Fn(DbErr) -> AppError + '_ {
    move |err| {
        if is_unique_violation(&err) { title_taken(title, "") } else { AppError::from(err) }
    }
}

// ───────────────────────────── reads ─────────────────────────────

/// The docs of one project without their bodies, most recently updated first.
///
/// # Errors
///
/// 404 when the project does not exist or is outside the request's access.
pub async fn list<C: ConnectionTrait>(
    db: &C,
    workspace_id: &str,
    project: &str,
) -> Result<Vec<ProjectDocSummary>, AppError> {
    let project = project_of(db, workspace_id, project).await?;
    let rows = project_docs::Entity::find()
        .filter(project_docs::Column::WorkspaceId.eq(workspace_id))
        .filter(project_docs::Column::ProjectId.eq(&project.id))
        .order_by_desc(project_docs::Column::UpdatedAt)
        .order_by_desc(project_docs::Column::Id)
        .limit(PROJECT_DOCS_MAX)
        .all(db)
        .await?;
    let urls = rows.iter().filter_map(|r| r.source_url.clone()).collect::<Vec<_>>();
    let threads = source_threads(db, workspace_id, urls).await?;
    rows.iter()
        .map(|row| {
            let thread = row.source_url.as_ref().and_then(|u| threads.get(u).cloned());
            summary(row, thread)
        })
        .collect()
}

/// One doc with its body.
///
/// # Errors
///
/// 404 for a project that is not visible or a doc of another project.
pub async fn get<C: ConnectionTrait>(
    db: &C,
    workspace_id: &str,
    project: &str,
    doc_id: &str,
) -> Result<ProjectDoc, AppError> {
    let project = project_of(db, workspace_id, project).await?;
    let row = find(db, workspace_id, &project.id, doc_id).await?;
    present_full(db, &row).await
}

/// The published revisions of a doc, newest first, at most [`PROJECT_DOC_REVISIONS_MAX`].
///
/// # Errors
///
/// 404 for a project that is not visible or a doc of another project.
pub async fn revisions<C: ConnectionTrait>(
    db: &C,
    workspace_id: &str,
    project: &str,
    doc_id: &str,
) -> Result<Vec<ProjectDocRevision>, AppError> {
    let project = project_of(db, workspace_id, project).await?;
    let row = find(db, workspace_id, &project.id, doc_id).await?;
    project_doc_revisions::Entity::find()
        .filter(project_doc_revisions::Column::DocId.eq(&row.id))
        .order_by_desc(project_doc_revisions::Column::Revision)
        .limit(PROJECT_DOC_REVISIONS_MAX)
        .all(db)
        .await?
        .iter()
        .map(revision_view)
        .collect()
}

// ───────────────────────────── writes ─────────────────────────────

fn revision_row(
    doc: &project_docs::Model,
    note: Option<String>,
    author: &serde_json::Value,
) -> project_doc_revisions::ActiveModel {
    project_doc_revisions::ActiveModel {
        id: Set(uid("pdr")),
        workspace_id: Set(doc.workspace_id.clone()),
        doc_id: Set(doc.id.clone()),
        revision: Set(doc.revision),
        title: Set(doc.title.clone()),
        body: Set(doc.body.clone()),
        note: Set(note),
        source_url: Set(doc.source_url.clone()),
        source_label: Set(doc.source_label.clone()),
        source_turns: Set(doc.source_turns),
        author: Set(author.clone()),
        created_at: Set(doc.updated_at),
    }
}

async fn record_published(
    state: &AppState,
    ctx: &WorkspaceContext,
    doc: &project_docs::Model,
    created: bool,
) -> Result<(), AppError> {
    let live = if created {
        LiveChange::created(LiveEventEntity::ProjectDoc, &doc.id)
    } else {
        LiveChange::updated(LiveEventEntity::ProjectDoc, &doc.id)
    };
    Events::of(state)
        .record(
            &state.db,
            RecordEvent::new(
                &doc.workspace_id,
                ctx.actor.clone(),
                "project.doc_published",
                project_subject(&doc.project_id),
            )
            .data(json!({
                "docId": doc.id,
                "title": doc.title,
                "revision": doc.revision,
                "created": created,
                "sourceUrl": doc.source_url,
            }))
            .live(live),
        )
        .await?;
    Ok(())
}

async fn insert(
    state: &AppState,
    ctx: &WorkspaceContext,
    project: &projects::Model,
    input: NewProjectDoc,
) -> Result<project_docs::Model, AppError> {
    let workspace_id = ctx.workspace.id.as_str();
    let title = clean_title(&input.title)?;
    let body = clean_body(&input.body)?;
    if let Some(taken) = find_by_title(&state.db, &project.id, &title).await? {
        return Err(title_taken(&title, &taken.id));
    }
    let count = project_docs::Entity::find()
        .filter(project_docs::Column::ProjectId.eq(&project.id))
        .count(&state.db)
        .await?;
    if count >= PROJECT_DOCS_MAX {
        return Err(AppError::bad_request(format!(
            "A project can have at most {PROJECT_DOCS_MAX} docs"
        )));
    }
    let source_url = clean_optional(input.source_url.as_deref());
    let author = serde_json::to_value(&ctx.actor).map_err(AppError::internal)?;
    let now = now_millis();
    let txn = state.db.begin().await?;
    let doc = project_docs::ActiveModel {
        id: Set(uid("pd")),
        workspace_id: Set(workspace_id.to_owned()),
        project_id: Set(project.id.clone()),
        title: Set(title.clone()),
        body: Set(body),
        source_label: Set(source_url.as_ref().and(clean_optional(input.source_label.as_deref()))),
        source_turns: Set(source_url.as_ref().and(input.source_turns)),
        source_url: Set(source_url),
        revision: Set(1),
        created_by: Set(author.clone()),
        updated_by: Set(author.clone()),
        created_at: Set(now),
        updated_at: Set(now),
    }
    .insert(&txn)
    .await
    .map_err(map_unique(&title))?;
    revision_row(&doc, clean_optional(input.note.as_deref()), &author).insert(&txn).await?;
    txn.commit().await?;
    record_published(state, ctx, &doc, true).await?;
    Ok(doc)
}

/// Creates a doc (revision 1) and records `project.doc_published`. A source label or turns
/// without a source URL are dropped.
///
/// # Errors
///
/// 404 when the project is not visible; 400 for an empty or over-long title or body, or a
/// project already at [`PROJECT_DOCS_MAX`]; 409 `project_doc_title_taken`.
pub async fn create(
    state: &AppState,
    ctx: &WorkspaceContext,
    project: &str,
    input: NewProjectDoc,
) -> Result<ProjectDoc, AppError> {
    let project = project_of(&state.db, &ctx.workspace.id, project).await?;
    let doc = insert(state, ctx, &project, input).await?;
    present_full(&state.db, &doc).await
}

/// What [`apply`] did.
struct Applied {
    doc: project_docs::Model,
    revised: bool,
}

async fn apply(
    state: &AppState,
    ctx: &WorkspaceContext,
    row: project_docs::Model,
    patch: DocPatch,
) -> Result<Applied, AppError> {
    let title = patch.title.as_deref().map(clean_title).transpose()?;
    let body = patch.body.as_deref().map(clean_body).transpose()?;
    let next_title = title.filter(|t| *t != row.title);
    let next_body = body.filter(|b| *b != row.body);
    if let Some(title) = &next_title
        && let Some(taken) = find_by_title(&state.db, &row.project_id, title).await?
        && taken.id != row.id
    {
        return Err(title_taken(title, &taken.id));
    }

    // the source: a new URL drops the label and turns that described the old one, unless they
    // come with it; clearing the URL clears both
    let mut source_url = row.source_url.clone();
    let mut source_label = row.source_label.clone();
    let mut source_turns = row.source_turns;
    if let Some(url) = patch.source_url {
        let url = clean_optional(url.as_deref());
        if url != source_url {
            source_label = None;
            source_turns = None;
        }
        source_url = url;
    }
    if let Some(label) = patch.source_label {
        source_label = clean_optional(label.as_deref());
    }
    if let Some(turns) = patch.source_turns {
        source_turns = turns;
    }
    if source_url.is_none() {
        source_label = None;
        source_turns = None;
    }
    let source_changed = source_url != row.source_url
        || source_label != row.source_label
        || source_turns != row.source_turns;
    let revised = next_title.is_some() || next_body.is_some();
    if !revised && !source_changed {
        return Ok(Applied { doc: row, revised: false });
    }

    let author = serde_json::to_value(&ctx.actor).map_err(AppError::internal)?;
    let next_revision = if revised { row.revision + 1 } else { row.revision };
    let conflict_title = next_title.clone().unwrap_or_else(|| row.title.clone());
    let mut active = row.into_active_model();
    if let Some(title) = next_title {
        active.title = Set(title);
    }
    if let Some(body) = next_body {
        active.body = Set(body);
    }
    active.source_url = Set(source_url);
    active.source_label = Set(source_label);
    active.source_turns = Set(source_turns);
    active.revision = Set(next_revision);
    active.updated_by = Set(author.clone());
    active.updated_at = Set(now_millis());
    let txn = state.db.begin().await?;
    let saved = active.update(&txn).await.map_err(map_unique(&conflict_title))?;
    if revised {
        revision_row(&saved, clean_optional(patch.note.as_deref()), &author).insert(&txn).await?;
    }
    txn.commit().await?;
    if revised {
        record_published(state, ctx, &saved, false).await?;
    } else {
        Events::of(state).publish_with(
            &saved.workspace_id,
            LiveChange::updated(LiveEventEntity::ProjectDoc, &saved.id),
            None,
            Some(project_subject(&saved.project_id).into()),
        );
    }
    Ok(Applied { doc: saved, revised })
}

/// Edits a doc. A new title or text publishes a new revision (and records
/// `project.doc_published`); a change to the source alone is made in place. An edit that changes
/// nothing returns the doc as it is.
///
/// # Errors
///
/// 404 for a project that is not visible or a doc of another project; 400 for an empty or
/// over-long title or body; 409 `project_doc_title_taken`.
pub async fn update(
    state: &AppState,
    ctx: &WorkspaceContext,
    project: &str,
    doc_id: &str,
    patch: DocPatch,
) -> Result<ProjectDoc, AppError> {
    let workspace_id = ctx.workspace.id.as_str();
    let project = project_of(&state.db, workspace_id, project).await?;
    let row = find(&state.db, workspace_id, &project.id, doc_id).await?;
    let applied = apply(state, ctx, row, patch).await?;
    present_full(&state.db, &applied.doc).await
}

/// What `trama docs push` calls: creates the doc with this title, or publishes a new revision of
/// the doc that has it (ignoring case; the doc keeps its title). The same text again only
/// refreshes the source; a source not sent is kept.
///
/// # Errors
///
/// As [`create`] and [`update`].
pub async fn push(
    state: &AppState,
    ctx: &WorkspaceContext,
    project: &str,
    input: NewProjectDoc,
) -> Result<PushProjectDocResult, AppError> {
    let workspace_id = ctx.workspace.id.as_str();
    let project = project_of(&state.db, workspace_id, project).await?;
    let title = clean_title(&input.title)?;
    let Some(row) = find_by_title(&state.db, &project.id, &title).await? else {
        let doc = insert(state, ctx, &project, input).await?;
        let doc = present_full(&state.db, &doc).await?;
        return Ok(PushProjectDocResult { doc, created: true, revised: true });
    };
    // the title matched ignoring case: keep the one the doc has
    let patch = DocPatch {
        title: None,
        body: Some(input.body),
        source_url: input.source_url.map(Some),
        source_label: input.source_label.map(Some),
        source_turns: input.source_turns.map(Some),
        note: input.note,
    };
    let applied = apply(state, ctx, row, patch).await?;
    let doc = present_full(&state.db, &applied.doc).await?;
    Ok(PushProjectDocResult { doc, created: false, revised: applied.revised })
}

/// Deletes a doc and its revisions, and records `project.doc_deleted`.
///
/// # Errors
///
/// 404 for a project that is not visible or a doc of another project.
pub async fn remove(
    state: &AppState,
    ctx: &WorkspaceContext,
    project: &str,
    doc_id: &str,
) -> Result<(), AppError> {
    let workspace_id = ctx.workspace.id.as_str();
    let project = project_of(&state.db, workspace_id, project).await?;
    let row = find(&state.db, workspace_id, &project.id, doc_id).await?;
    project_docs::Entity::delete_by_id(row.id.as_str()).exec(&state.db).await?;
    Events::of(state)
        .record(
            &state.db,
            RecordEvent::new(
                workspace_id,
                ctx.actor.clone(),
                "project.doc_deleted",
                project_subject(&row.project_id),
            )
            .data(json!({ "docId": row.id, "title": row.title }))
            .live(LiveChange::deleted(LiveEventEntity::ProjectDoc, &row.id)),
        )
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excerpt_takes_the_first_paragraph_as_plain_text() {
        let body = "# Records model\n\n## Decision\n\nA record is **frozen** when its\n[Delta thread](https://x.y) closes.\n\nSecond paragraph.";
        assert_eq!(excerpt(body), "A record is frozen when its Delta thread closes.");
        assert_eq!(excerpt("```\ncode\n```\n\n- first item\n- second"), "first item second");
        assert_eq!(excerpt("1. Step one\n2. Step two"), "Step one Step two");
        assert_eq!(excerpt("# Only a heading"), "");
        let long = "word ".repeat(200);
        let cut = excerpt(&long);
        assert!(cut.ends_with('…'));
        assert!(js::len(&cut) <= PROJECT_DOC_EXCERPT_MAX);
    }

    #[test]
    fn words_count_runs_with_letters_or_digits() {
        assert_eq!(words("# Title\n\nOne two - three, 4"), 5);
        assert_eq!(words(""), 0);
    }

    #[test]
    fn titles_are_one_trimmed_line() {
        assert_eq!(clean_title("  Records  ").unwrap(), "Records");
        assert!(clean_title("   ").is_err());
        assert!(clean_title("a\nb").is_err());
        assert!(clean_body(" \n ").is_err());
    }
}
