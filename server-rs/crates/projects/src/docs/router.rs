//! Routes of the docs of a project, mounted under `/api`.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use trama_auth::{Ctx, Gate, Routes};
use trama_contracts::projects::{
    ProjectDoc, ProjectDocRevision, ProjectDocSummary, ProjectDocThread, PushProjectDocResult,
};
use trama_core::{ApiJson, AppError, AppState};
use utoipa::OpenApi;

use super::schemas::{CreateProjectDocDto, UpdateProjectDocDto};
use super::service;

/// OpenAPI document of the doc routes.
#[derive(OpenApi)]
#[openapi(
    paths(list, create, push, get, update, remove, revisions),
    components(schemas(
        CreateProjectDocDto,
        ProjectDoc,
        ProjectDocRevision,
        ProjectDocSummary,
        ProjectDocThread,
        PushProjectDocResult,
        UpdateProjectDocDto
    ))
)]
pub struct ApiDoc;

/// Routes of the docs of a project. Reads are open to every member who can see the project;
/// writes need the `projects:update` member permission (`projects:delete` to delete), which the
/// guard derives from the route, so guests read only. API tokens need `projects:read` or
/// `projects:write`.
pub fn router() -> Routes {
    Routes::new()
        .get("/w/{slug}/projects/{id}/docs", Gate::authenticated(), list)
        .post("/w/{slug}/projects/{id}/docs", Gate::authenticated(), create)
        .post("/w/{slug}/projects/{id}/docs/push", Gate::authenticated(), push)
        .get("/w/{slug}/projects/{id}/docs/{docId}", Gate::authenticated(), get)
        .patch("/w/{slug}/projects/{id}/docs/{docId}", Gate::authenticated(), update)
        .delete("/w/{slug}/projects/{id}/docs/{docId}", Gate::authenticated(), remove)
        .get("/w/{slug}/projects/{id}/docs/{docId}/revisions", Gate::authenticated(), revisions)
}

/// The docs of a project without their bodies, most recently updated first.
#[utoipa::path(
    get,
    path = "/api/w/{slug}/projects/{id}/docs",
    tag = "projects",
    params(
        ("slug" = String, Path, description = "Workspace slug"),
        ("id" = String, Path, description = "Project id or tag"),
    ),
    responses(
        (status = 200, description = "Docs, most recently updated first", body = [ProjectDocSummary]),
        (status = 401, description = "Not signed in"),
        (status = 404, description = "Unknown workspace or project, or outside the caller's access"),
    )
)]
async fn list(
    ctx: Ctx,
    State(state): State<AppState>,
    Path((_slug, id)): Path<(String, String)>,
) -> Result<Json<Vec<ProjectDocSummary>>, AppError> {
    service::list(&state.db, &ctx.workspace.id, &id).await.map(Json)
}

/// Creates a doc (revision 1).
#[utoipa::path(
    post,
    path = "/api/w/{slug}/projects/{id}/docs",
    tag = "projects",
    params(
        ("slug" = String, Path, description = "Workspace slug"),
        ("id" = String, Path, description = "Project id or tag"),
    ),
    request_body = CreateProjectDocDto,
    responses(
        (status = 201, description = "The new doc", body = ProjectDoc),
        (status = 400, description = "Invalid body, or the project has too many docs"),
        (status = 401, description = "Not signed in"),
        (status = 403, description = "No right to edit the project"),
        (status = 404, description = "Unknown workspace or project, or outside the caller's access"),
        (status = 409, description = "Another doc of the project has the title (`project_doc_title_taken`)"),
    )
)]
async fn create(
    ctx: Ctx,
    State(state): State<AppState>,
    Path((_slug, id)): Path<(String, String)>,
    ApiJson(dto): ApiJson<CreateProjectDocDto>,
) -> Result<(StatusCode, Json<ProjectDoc>), AppError> {
    let input = dto.validate()?;
    let doc = service::create(&state, &ctx, &id, input).await?;
    Ok((StatusCode::CREATED, Json(doc)))
}

/// Creates the doc with this title, or publishes a new revision of the one that has it.
#[utoipa::path(
    post,
    path = "/api/w/{slug}/projects/{id}/docs/push",
    tag = "projects",
    params(
        ("slug" = String, Path, description = "Workspace slug"),
        ("id" = String, Path, description = "Project id or tag"),
    ),
    request_body = CreateProjectDocDto,
    responses(
        (status = 200, description = "The doc, and whether it was created or revised", body = PushProjectDocResult),
        (status = 400, description = "Invalid body, or the project has too many docs"),
        (status = 401, description = "Not signed in"),
        (status = 403, description = "No right to edit the project"),
        (status = 404, description = "Unknown workspace or project, or outside the caller's access"),
    )
)]
async fn push(
    ctx: Ctx,
    State(state): State<AppState>,
    Path((_slug, id)): Path<(String, String)>,
    ApiJson(dto): ApiJson<CreateProjectDocDto>,
) -> Result<Json<PushProjectDocResult>, AppError> {
    let input = dto.validate()?;
    service::push(&state, &ctx, &id, input).await.map(Json)
}

/// One doc with its body.
#[utoipa::path(
    get,
    path = "/api/w/{slug}/projects/{id}/docs/{docId}",
    tag = "projects",
    params(
        ("slug" = String, Path, description = "Workspace slug"),
        ("id" = String, Path, description = "Project id or tag"),
        ("docId" = String, Path, description = "Doc id"),
    ),
    responses(
        (status = 200, description = "The doc", body = ProjectDoc),
        (status = 401, description = "Not signed in"),
        (status = 404, description = "Unknown workspace, project or doc"),
    )
)]
async fn get(
    ctx: Ctx,
    State(state): State<AppState>,
    Path((_slug, id, doc_id)): Path<(String, String, String)>,
) -> Result<Json<ProjectDoc>, AppError> {
    service::get(&state.db, &ctx.workspace.id, &id, &doc_id).await.map(Json)
}

/// Edits a doc: a new title or text publishes a new revision, the source changes in place.
#[utoipa::path(
    patch,
    path = "/api/w/{slug}/projects/{id}/docs/{docId}",
    tag = "projects",
    params(
        ("slug" = String, Path, description = "Workspace slug"),
        ("id" = String, Path, description = "Project id or tag"),
        ("docId" = String, Path, description = "Doc id"),
    ),
    request_body = UpdateProjectDocDto,
    responses(
        (status = 200, description = "The doc", body = ProjectDoc),
        (status = 400, description = "Invalid body"),
        (status = 401, description = "Not signed in"),
        (status = 403, description = "No right to edit the project"),
        (status = 404, description = "Unknown workspace, project or doc"),
        (status = 409, description = "Another doc of the project has the title (`project_doc_title_taken`)"),
    )
)]
async fn update(
    ctx: Ctx,
    State(state): State<AppState>,
    Path((_slug, id, doc_id)): Path<(String, String, String)>,
    ApiJson(dto): ApiJson<UpdateProjectDocDto>,
) -> Result<Json<ProjectDoc>, AppError> {
    let patch = dto.validate()?;
    service::update(&state, &ctx, &id, &doc_id, patch).await.map(Json)
}

/// Deletes a doc and its revisions.
#[utoipa::path(
    delete,
    path = "/api/w/{slug}/projects/{id}/docs/{docId}",
    tag = "projects",
    params(
        ("slug" = String, Path, description = "Workspace slug"),
        ("id" = String, Path, description = "Project id or tag"),
        ("docId" = String, Path, description = "Doc id"),
    ),
    responses(
        (status = 204, description = "Deleted"),
        (status = 401, description = "Not signed in"),
        (status = 403, description = "No right to delete in the project"),
        (status = 404, description = "Unknown workspace, project or doc"),
    )
)]
async fn remove(
    ctx: Ctx,
    State(state): State<AppState>,
    Path((_slug, id, doc_id)): Path<(String, String, String)>,
) -> Result<StatusCode, AppError> {
    service::remove(&state, &ctx, &id, &doc_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The published revisions of a doc, newest first.
#[utoipa::path(
    get,
    path = "/api/w/{slug}/projects/{id}/docs/{docId}/revisions",
    tag = "projects",
    params(
        ("slug" = String, Path, description = "Workspace slug"),
        ("id" = String, Path, description = "Project id or tag"),
        ("docId" = String, Path, description = "Doc id"),
    ),
    responses(
        (status = 200, description = "Revisions, newest first", body = [ProjectDocRevision]),
        (status = 401, description = "Not signed in"),
        (status = 404, description = "Unknown workspace, project or doc"),
    )
)]
async fn revisions(
    ctx: Ctx,
    State(state): State<AppState>,
    Path((_slug, id, doc_id)): Path<(String, String, String)>,
) -> Result<Json<Vec<ProjectDocRevision>>, AppError> {
    service::revisions(&state.db, &ctx.workspace.id, &id, &doc_id).await.map(Json)
}
