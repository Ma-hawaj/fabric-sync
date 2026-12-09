//! The card attached to the "thank you for collecting" notice. It shares the
//! ready card's pipeline: a bundled (or configured) artwork that carries every
//! fixed label, with the live values drawn onto its dotted fields.

use std::sync::Arc;

use minijinja::{context, AutoEscape, Environment};
use serde::Serialize;
use serde_json::json;

use super::{
    ready_image::{self, Artwork, ReadyImage, TextField},
    service::hash,
};
use crate::{error::AppError, state::AppState};

pub const WIDTH: u32 = 1080;
pub const HEIGHT: u32 = 1920;
const TEMPLATE: &str = include_str!("../../../templates/collected-card.svg");
/// Placeholder until the designer's artwork arrives; see
/// `assets/collected/README.md` for the field positions a replacement must keep.
const BUNDLED_ARTWORK: &[u8] = include_bytes!("../../../assets/collected/artwork.jpeg");
const CARD_VERSION: &str = "collected-card-v1";
const BASE_SIZE: f64 = 40.0;
const NAME_SIZE: f64 = 44.0;
const MAX_TEXT_WIDTH: f64 = 700.0;
/// Right edge (x) and baseline (y) of each dotted field: customer, receipt, date.
const POSITIONS: [(i32, i32); 3] = [(918, 1030), (918, 1270), (918, 1510)];

#[derive(Clone, Debug, Serialize)]
pub struct CollectedCard {
    pub customer: String,
    pub receipt: String,
    pub date: String,
}

impl CollectedCard {
    pub fn new(customers: Vec<String>, receipt: String, date: String) -> Self {
        Self {
            customer: ready_image::join_values(customers),
            receipt,
            date,
        }
    }
}

pub fn fingerprint(card: &CollectedCard, artwork_sha: &str) -> Result<String, AppError> {
    serde_json::to_vec(&json!({
        "version": CARD_VERSION,
        "card": card,
        "artwork": artwork_sha,
    }))
    .map(|value| hash(&value))
    .map_err(|error| AppError::Image(error.to_string()))
}

pub fn artwork_bytes(state: &AppState) -> Result<Vec<u8>, AppError> {
    match state.collected_artwork_path() {
        None => Ok(BUNDLED_ARTWORK.to_vec()),
        Some(path) => std::fs::read(path).map_err(|error| {
            AppError::Image(format!(
                "Could not read collection card artwork at {path}: {error}"
            ))
        }),
    }
}

fn environment() -> Result<Environment<'static>, AppError> {
    let mut env = Environment::new();
    env.set_auto_escape_callback(|_| AutoEscape::Html);
    env.add_template("collected-card.svg", TEMPLATE)?;
    Ok(env)
}

fn fields(env: &Environment<'_>, card: &CollectedCard) -> Vec<TextField> {
    [
        ("customer", &card.customer, NAME_SIZE),
        ("receipt", &card.receipt, BASE_SIZE),
        ("date", &card.date, BASE_SIZE),
    ]
    .into_iter()
    .zip(POSITIONS)
    .map(|((name, text, base), (x, y))| TextField {
        name,
        text: text.clone(),
        x,
        y,
        size: ready_image::fit_size(env, text, base, MAX_TEXT_WIDTH),
    })
    .collect()
}

fn svg(card: &CollectedCard, artwork: &Artwork) -> Result<String, AppError> {
    let env = environment()?;
    Ok(env.get_template("collected-card.svg")?.render(context! {
        background => artwork.data_url.as_str(),
        fields => fields(&env, card),
    })?)
}

fn render(card: &CollectedCard, artwork: &Artwork) -> Result<ReadyImage, AppError> {
    let bytes = ready_image::rasterize(&svg(card, artwork)?, WIDTH, HEIGHT)?;
    Ok(ReadyImage {
        sha256: hash(&bytes),
        bytes,
        filename: "collected-card.jpg".into(),
    })
}

pub async fn for_card(card: &CollectedCard, artwork: Arc<Vec<u8>>) -> Result<ReadyImage, AppError> {
    let card = card.clone();
    tokio::task::spawn_blocking(move || {
        let artwork = Artwork::from_bytes(&artwork)?;
        render(&card, &artwork)
    })
    .await
    .map_err(|error| AppError::Image(error.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::image as rendering;
    use resvg::usvg;

    fn card() -> CollectedCard {
        CollectedCard {
            customer: "أحمد المنصوري".into(),
            receipt: "INV-42".into(),
            date: "09-12-2026".into(),
        }
    }

    fn artwork() -> Artwork {
        Artwork::from_bytes(BUNDLED_ARTWORK).unwrap()
    }

    #[test]
    fn jpeg_is_deterministic_and_readable_without_system_fonts() {
        let first = render(&card(), &artwork()).unwrap();
        let second = render(&card(), &artwork()).unwrap();
        let decoded = image::load_from_memory(&first.bytes).unwrap().to_rgb8();
        assert_eq!(decoded.dimensions(), (WIDTH, HEIGHT));
        assert!(first.bytes.len() < rendering::MAX_BYTES);
        assert_eq!(first.bytes, second.bytes);
        assert_eq!(first.sha256, hash(&first.bytes));
        assert_eq!(first.filename, "collected-card.jpg");
        if let Ok(output) = std::env::var("COLLECTED_CARD_IMAGE_TEST_OUTPUT") {
            std::fs::write(output, &first.bytes).unwrap();
        }
    }

    #[test]
    fn values_are_escaped_and_fit_their_fields() {
        let long = CollectedCard {
            customer: "<b>First Customer</b> / Second Customer / Third Customer / +2".into(),
            ..card()
        };
        let source = svg(&long, &artwork()).unwrap();
        assert!(!source.contains("<b>"));
        assert!(source.contains("INV-42"));
        assert!(source.contains("09-12-2026"));
        let tree = usvg::Tree::from_str(
            &source,
            &usvg::Options {
                fontdb: rendering::fonts(),
                ..Default::default()
            },
        )
        .unwrap();
        for (name, (right, baseline)) in ["customer", "receipt", "date"].into_iter().zip(POSITIONS)
        {
            let bounds = tree.node_by_id(name).unwrap().abs_bounding_box();
            assert!(bounds.width() > 0.0, "Empty {name}");
            assert!(bounds.left() >= 160.0, "{name}: {bounds:?}");
            assert!(bounds.right() <= right as f32 + 2.0, "{name}: {bounds:?}");
            assert!(
                bounds.bottom() <= baseline as f32 + 16.0,
                "{name}: {bounds:?}"
            );
            assert!(bounds.top() >= baseline as f32 - 60.0, "{name}: {bounds:?}");
        }
    }

    #[test]
    fn fingerprint_tracks_card_and_artwork() {
        let base = fingerprint(&card(), "a").unwrap();
        assert_eq!(base, fingerprint(&card(), "a").unwrap());
        assert_ne!(base, fingerprint(&card(), "b").unwrap());
        let other = CollectedCard {
            date: "10-12-2026".into(),
            ..card()
        };
        assert_ne!(base, fingerprint(&other, "a").unwrap());
    }
}
