//! Fabric families: the colours of one fabric grouped under a shared price.
//! A family's price is what its colours sell at unless a colour carries its
//! own override (see `materials::repository::effective_prices`).
mod handlers;
mod repository;
mod routes;
mod service;
mod types;

pub use routes::router;
