#[cfg(test)]
mod customer_number_filter_tests;
mod document;
mod handlers;
pub(crate) mod readiness;
mod readiness_repository;
mod repair_document;
pub(crate) mod repository;
mod routes;
pub(crate) mod service;
pub(crate) mod types;

pub use routes::router;
