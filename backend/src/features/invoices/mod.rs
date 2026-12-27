pub(crate) mod designs;
pub(crate) mod document;
mod handlers;
pub(crate) mod history;
mod packages;
mod routes;
pub(crate) mod service;
// Shared with the orders feature: PaymentType for the payments recorded when
// orders are collected, and the repository for validating and inserting those
// payments against the invoice's ledger.
pub(crate) mod repository;
pub(crate) mod types;

pub use routes::router;

#[cfg(test)]
mod attribution_tests;
#[cfg(test)]
mod customer_number_lock_tests;
#[cfg(test)]
mod history_tests;
#[cfg(test)]
mod location_tests;
#[cfg(test)]
mod material_sale_tests;
#[cfg(test)]
mod new_buyer_tests;
#[cfg(test)]
mod package_sale_tests;
#[cfg(test)]
mod package_variant_tests;
#[cfg(test)]
mod payment_correction_tests;
#[cfg(test)]
mod payment_idempotency_tests;
#[cfg(test)]
mod payment_response_tests;

#[cfg(test)]
mod stock_lock_tests;
#[cfg(test)]
mod vat_snapshot_tests;
#[cfg(test)]
mod voucher_vat_tests;

#[cfg(test)]
mod design_group_tests;
#[cfg(test)]
mod production_location_tests;
