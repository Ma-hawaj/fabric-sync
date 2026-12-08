mod handlers;
mod repository;
mod routes;
// `service` is shared with the users feature, which edits a person's stages.
pub(crate) mod service;
mod types;

pub use routes::router;
