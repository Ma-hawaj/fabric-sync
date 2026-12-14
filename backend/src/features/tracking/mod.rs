//! The customer-facing order tracking page: a public, no-login page reached
//! from the "Track order" button on the invoice WhatsApp message. It shows each
//! garment on the invoice as Booked → Stitching → Ready.
//!
//! The page is server-rendered (like the printed invoice) rather than a
//! frontend route: every frontend route sits inside the staff shell and its
//! OIDC session, which a customer opening a WhatsApp link has no business
//! loading. Access is by the invoice's unguessable token alone, so the page
//! shows as little as it can — order numbers, garments and progress, never a
//! name, phone number, measurement or price.

mod handlers;
mod page;
pub(crate) mod repository;
mod routes;
pub(crate) mod service;
mod types;

pub use routes::public_router;

#[cfg(test)]
mod tests;
