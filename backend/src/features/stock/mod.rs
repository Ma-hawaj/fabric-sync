//! Stock history, reorder levels and stocktakes. The ledger itself is written
//! by a database trigger (see `crate::stock_ledger`); this feature reads it and
//! adds the two writes that exist only for stock keeping: setting reorder
//! levels and confirming a stocktake.
mod handlers;
mod repository;
mod routes;
mod service;
mod types;

#[cfg(test)]
mod tests;

pub use routes::router;
