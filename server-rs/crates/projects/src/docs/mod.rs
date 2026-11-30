//! Docs of a project (Project · Docs): what the project has settled, written down in markdown,
//! usually published by the agent of the Delta thread where it was discussed (`trama docs push`).
//! Not a wiki: no folders, no rich editor, one list per project.
//!
//! | Route | Gate |
//! | --- | --- |
//! | `GET /api/w/{slug}/projects/{id}/docs` | any member who can see the project; summaries, no body |
//! | `POST /api/w/{slug}/projects/{id}/docs` | 201, `projects:update` |
//! | `POST /api/w/{slug}/projects/{id}/docs/push` | `projects:update`; create or revise by title |
//! | `GET /api/w/{slug}/projects/{id}/docs/{docId}` | any member who can see the project |
//! | `PATCH /api/w/{slug}/projects/{id}/docs/{docId}` | `projects:update` |
//! | `DELETE /api/w/{slug}/projects/{id}/docs/{docId}` | 204, `projects:delete` |
//! | `GET /api/w/{slug}/projects/{id}/docs/{docId}/revisions` | any member who can see the project |
//!
//! `{id}` is the project id or its tag. A project the caller cannot see is a 404 on every route.
//! Publishing a revision records `project.doc_published` (`{ docId, title, revision, created,
//! sourceUrl }`); deleting records `project.doc_deleted` (`{ docId, title }`). Both publish the
//! live entity `project_doc`.

pub mod router;
pub mod schemas;
pub mod service;
