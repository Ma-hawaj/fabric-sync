//! Stock history and reorder levels. The ledger itself is written by a
//! database trigger (see `crate::stock_ledger`); this feature reads it and
//! sets per-location reorder levels.
mod handlers;
mod repository;
mod routes;
mod service;
mod types;

#[cfg(test)]
mod tests;

pub use routes::router;
