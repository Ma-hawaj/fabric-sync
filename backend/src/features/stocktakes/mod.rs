//! Stocktakes: a saved draft count per location, counted over as many days
//! as it takes and then applied in one go. See `service::confirm_stocktake`
//! for how a count taken days before confirm is still applied correctly.
mod handlers;
mod repository;
mod routes;
mod service;
mod types;

#[cfg(test)]
mod tests;

pub use routes::router;
