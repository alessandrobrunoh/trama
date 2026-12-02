//! Favorites of the Trama API: the port of `server/src/favorites`.
//!
//! A person's own pins (issues, projects, views) in one workspace. Personal, so agent tokens get
//! 403; viewers may keep favorites too.
//!
//! * [`router`]: `GET` and `POST /api/w/{slug}/favorites`, `DELETE
//!   /api/w/{slug}/favorites/{type}/{subjectId}`;
//! * [`service`]: the same operations for other crates;
//! * [`sidebar`]: what the person hides from their sidebar (`GET` and `PUT
//!   /api/w/{slug}/sidebar`), personal in the same way.

pub mod router;
pub mod schemas;
pub mod service;
pub mod sidebar;

pub use router::{ApiDoc, router};
