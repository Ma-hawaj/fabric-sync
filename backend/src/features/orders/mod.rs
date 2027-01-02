#[cfg(test)]
mod customer_number_filter_tests;
mod document;
mod handlers;
pub(crate) mod readiness;
mod readiness_repository;
mod repair_document;
pub(crate) mod repository;
mod routes;
#[cfg(test)]
mod search_tests;
mod service;
#[cfg(test)]
mod sheet_print_tests;
pub(crate) mod types;

pub use routes::router;

#[cfg(test)]
mod product_repair_tests;
