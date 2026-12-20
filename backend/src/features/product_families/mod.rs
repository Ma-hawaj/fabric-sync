//! Product families: the sizes or colours of one product grouped under a
//! shared price. Each variant is an ordinary product (own SKU, stock and
//! history); its own price, when it has one, overrides the family's (see
//! `products::repository::effective_prices`). A package can offer "any
//! variant of" a family, chosen when it is sold.
mod handlers;
mod repository;
mod routes;
mod service;
mod types;

pub use routes::router;
