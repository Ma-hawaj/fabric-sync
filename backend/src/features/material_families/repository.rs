use uuid::Uuid;

use crate::{
    error::AppError,
    features::materials::{self, types::MaterialPrices},
    list::{self, ColumnDef, ColumnKind, ListParams, ListSpec},
    state::AppState,
};

use super::{service::NewColour, types::MaterialFamily};

// Stock is summed per colour first, so joining several stock rows per colour
// can't multiply the colour and override counts.
const SPEC: ListSpec = ListSpec {
    base_sql: r#"
        SELECT
            f.id,
            f.name,
            f.junior_price::float8 AS junior_price,
            f.normal_price::float8 AS normal_price,
            f.large_price::float8 AS large_price,
            count(m.id) AS colour_count,
            count(m.id) FILTER (WHERE m.normal_price IS NOT NULL) AS override_count,
            COALESCE(sum(stock.quantity), 0)::float8 AS total_quantity
        FROM material_families f
        LEFT JOIN materials m ON m.family_id = f.id
        LEFT JOIN (
            SELECT material_id, sum(quantity) AS quantity
            FROM material_stock
            GROUP BY material_id
        ) stock ON stock.material_id = m.id
        GROUP BY f.id
    "#,
    columns: &[
        ("id", ColumnDef::new("id", ColumnKind::Uuid)),
        ("name", ColumnDef::new("name", ColumnKind::Text)),
        (
            "normalPrice",
            ColumnDef::new("normal_price", ColumnKind::Number),
        ),
        (
            "colourCount",
            ColumnDef::new("colour_count", ColumnKind::Number),
        ),
        (
            "overrideCount",
            ColumnDef::new("override_count", ColumnKind::Number),
        ),
        (
            "totalQuantity",
            ColumnDef::new("total_quantity", ColumnKind::Number),
        ),
    ],
    default_order: "name ASC, id ASC",
};

pub async fn list_families(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<MaterialFamily>, AppError> {
    list::fetch_page(state.db(), &SPEC, params).await
}

pub async fn get_family(
    state: &AppState,
    family_id: Uuid,
) -> Result<Option<MaterialFamily>, AppError> {
    list::fetch_by_id(state.db(), &SPEC, family_id).await
}

/// Creates a family and, in the same transaction, any colours listed with it
/// — a failing colour (say a bad stock location) leaves no family behind.
pub async fn create_family(
    state: &AppState,
    name: &str,
    prices: &MaterialPrices,
    colours: &[NewColour<'_>],
    context: &crate::stock_ledger::StockContext,
) -> Result<Uuid, sqlx::Error> {
    let mut tx = state.db().begin().await?;
    let family_id = sqlx::query_scalar!(
        r#"
        INSERT INTO material_families (name, junior_price, normal_price, large_price)
        VALUES ($1, $2::float8, $3::float8, $4::float8)
        RETURNING id
        "#,
        name,
        prices.junior_price,
        prices.normal_price,
        prices.large_price,
    )
    .fetch_one(&mut *tx)
    .await?;
    for colour in colours {
        materials::repository::insert_material(
            &mut tx,
            &colour.name,
            colour.sku,
            colour.unit,
            Some(family_id),
            colour.prices.as_ref(),
            &colour.input.entries,
            context,
        )
        .await?;
    }
    tx.commit().await?;
    Ok(family_id)
}

pub enum UpdateResult {
    Updated,
    NotFound,
    /// Overrides can't be reset on a family with no price of its own: its
    /// colours would be left with no price at all.
    Unpriced,
}

/// Renames and/or reprices a family, and optionally drops its colours' own
/// prices, as one transaction. COALESCE leaves omitted fields untouched.
pub async fn update_family(
    state: &AppState,
    family_id: Uuid,
    name: Option<&str>,
    prices: Option<&MaterialPrices>,
    reset_overrides: bool,
) -> Result<UpdateResult, sqlx::Error> {
    let mut tx = state.db().begin().await?;
    let priced = sqlx::query_scalar!(
        r#"
        UPDATE material_families
        SET name = COALESCE($2, name),
            junior_price = COALESCE($3::float8, junior_price),
            normal_price = COALESCE($4::float8, normal_price),
            large_price = COALESCE($5::float8, large_price)
        WHERE id = $1
        RETURNING normal_price IS NOT NULL AS "priced!"
        "#,
        family_id,
        name,
        prices.map(|p| p.junior_price),
        prices.map(|p| p.normal_price),
        prices.map(|p| p.large_price),
    )
    .fetch_optional(&mut *tx)
    .await?;
    let Some(priced) = priced else {
        return Ok(UpdateResult::NotFound);
    };
    if reset_overrides {
        if !priced {
            return Ok(UpdateResult::Unpriced);
        }
        sqlx::query!(
            r#"
            UPDATE materials
            SET junior_price = NULL, normal_price = NULL, large_price = NULL
            WHERE family_id = $1 AND normal_price IS NOT NULL
            "#,
            family_id,
        )
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(UpdateResult::Updated)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::PgPool;

    fn prices(normal: f64) -> MaterialPrices {
        MaterialPrices {
            junior_price: normal - 5.0,
            normal_price: normal,
            large_price: normal + 5.0,
        }
    }

    async fn colour(pool: &PgPool, family: Uuid, name: &str, own: Option<f64>) -> Uuid {
        sqlx::query_scalar(
            "INSERT INTO materials(name, family_id, junior_price, normal_price, large_price)
             VALUES($1, $2, $3 - 5, $3, $3 + 5) RETURNING id",
        )
        .bind(name)
        .bind(family)
        .bind(own)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn normal_price(state: &AppState, material: Uuid) -> Option<f64> {
        crate::features::materials::repository::get_material(state, material)
            .await
            .unwrap()
            .unwrap()
            .normal_price
    }

    #[sqlx::test]
    async fn repricing_a_family_reprices_colours_without_their_own_price(pool: PgPool) {
        let state = crate::test_support::state(pool.clone(), None, None).await;
        let family = create_family(
            &state,
            "Zabrjad",
            &prices(20.0),
            &[],
            &crate::stock_ledger::StockContext::new(
                crate::stock_ledger::Reason::Receipt,
                &crate::stock_ledger::Actor::default(),
            ),
        )
        .await
        .unwrap();
        let follows = colour(&pool, family, "Zabrjad 1", None).await;
        let custom = colour(&pool, family, "Zabrjad 2", Some(35.0)).await;
        let branch: Uuid =
            sqlx::query_scalar("INSERT INTO branch(name) VALUES('Store') RETURNING id")
                .fetch_one(&pool)
                .await
                .unwrap();
        for (material, quantity) in [(follows, 4.0), (custom, 6.5)] {
            sqlx::query(
                "INSERT INTO material_stock(material_id, branch_id, quantity) VALUES($1, $2, $3)",
            )
            .bind(material)
            .bind(branch)
            .bind(quantity)
            .execute(&pool)
            .await
            .unwrap();
        }

        let listed = get_family(&state, family).await.unwrap().unwrap();
        assert_eq!((listed.colour_count, listed.override_count), (2, 1));
        assert_eq!(listed.total_quantity, 10.5);
        assert_eq!(normal_price(&state, follows).await, Some(20.0));

        assert!(matches!(
            update_family(&state, family, None, Some(&prices(25.0)), false)
                .await
                .unwrap(),
            UpdateResult::Updated
        ));
        assert_eq!(normal_price(&state, follows).await, Some(25.0));
        assert_eq!(normal_price(&state, custom).await, Some(35.0));

        update_family(&state, family, Some("Zabrjad GS"), None, true)
            .await
            .unwrap();
        let listed = get_family(&state, family).await.unwrap().unwrap();
        assert_eq!(listed.name, "Zabrjad GS");
        assert_eq!(listed.override_count, 0);
        assert_eq!(normal_price(&state, custom).await, Some(25.0));
        let material = crate::features::materials::repository::get_material(&state, custom)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(material.family.as_deref(), Some("Zabrjad GS"));
        assert!(!material.price_overridden);
    }

    #[sqlx::test]
    async fn an_unpriced_family_keeps_its_colours_own_prices(pool: PgPool) {
        let state = crate::test_support::state(pool.clone(), None, None).await;
        let family: Uuid =
            sqlx::query_scalar("INSERT INTO material_families(name) VALUES('Legacy') RETURNING id")
                .fetch_one(&pool)
                .await
                .unwrap();
        let custom = colour(&pool, family, "Legacy 1", Some(12.0)).await;
        assert!(matches!(
            update_family(&state, family, None, None, true)
                .await
                .unwrap(),
            UpdateResult::Unpriced
        ));
        assert_eq!(normal_price(&state, custom).await, Some(12.0));
        assert!(matches!(
            update_family(&state, Uuid::new_v4(), None, None, false)
                .await
                .unwrap(),
            UpdateResult::NotFound
        ));
    }
}
