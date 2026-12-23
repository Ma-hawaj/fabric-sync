use uuid::Uuid;

use crate::{
    error::AppError,
    list::{self, ColumnDef, ColumnKind, ListParams, ListSpec},
    state::AppState,
};

use super::types::{FabricPriceRange, Package, PackageProductInput};

// Inactive packages are returned too, for the catalog page's status filter; the
// invoice form narrows to the active ones itself. Products are
// aggregated in a subquery to keep one row per package.
const SPEC: ListSpec = ListSpec {
    base_sql: r#"
        SELECT
            k.id,
            k.name,
            k.price::float8 AS price,
            k.thobe_count,
            k.is_active,
            CASE WHEN k.is_active THEN 'active' ELSE 'inactive' END AS status,
            COALESCE((
                SELECT json_agg(
                    json_build_object(
                        'id', kp.id,
                        'productId', p.id,
                        'familyId', pf.id,
                        'options', choice.options,
                        'name', COALESCE(p.name, pf.name, choice.name),
                        'quantity', kp.quantity,
                        'unitPrice', CASE
                            WHEN p.id IS NOT NULL THEN COALESCE(p.unit_price, ppf.unit_price)
                            ELSE pf.unit_price
                        END,
                        'variants', COALESCE((
                            SELECT json_agg(
                                json_build_object(
                                    'productId', v.id,
                                    'name', v.name,
                                    'unitPrice', COALESCE(v.unit_price, vf.unit_price)
                                )
                                ORDER BY vf.name NULLS FIRST, v.id
                            )
                            FROM products v
                            LEFT JOIN product_families vf ON vf.id = v.family_id
                            WHERE v.is_active AND (
                                v.family_id = pf.id
                                OR EXISTS (
                                    SELECT 1 FROM package_product_options o
                                    WHERE o.package_product_id = kp.id
                                      AND (o.product_id = v.id OR o.family_id = v.family_id)
                                )
                            )
                        ), '[]')
                    )
                    ORDER BY COALESCE(p.name, pf.name, choice.name), kp.id
                )
                FROM package_products kp
                LEFT JOIN products p ON p.id = kp.product_id
                LEFT JOIN product_families ppf ON ppf.id = p.family_id
                LEFT JOIN product_families pf ON pf.id = kp.family_id
                CROSS JOIN LATERAL (
                    SELECT
                        COALESCE(json_agg(
                            json_build_object(
                                'productId', o.product_id,
                                'familyId', o.family_id,
                                'name', COALESCE(op.name, ofam.name)
                            )
                            ORDER BY o.id
                        ), '[]') AS options,
                        string_agg(
                            COALESCE(op.name, ofam.name || ' (any size)'), ' or ' ORDER BY o.id
                        ) AS name
                    FROM package_product_options o
                    LEFT JOIN products op ON op.id = o.product_id
                    LEFT JOIN product_families ofam ON ofam.id = o.family_id
                    WHERE o.package_product_id = kp.id
                ) choice
                WHERE kp.package_id = k.id
            ), '[]') AS products,
            k.min_fabric_price::float8 AS min_fabric_price,
            k.max_fabric_price::float8 AS max_fabric_price
        FROM packages k
    "#,
    columns: &[
        ("id", ColumnDef::new("id", ColumnKind::Uuid)),
        ("name", ColumnDef::new("name", ColumnKind::Text)),
        ("price", ColumnDef::new("price", ColumnKind::Number)),
        (
            "thobeCount",
            ColumnDef::new("thobe_count", ColumnKind::Number),
        ),
        ("isActive", ColumnDef::new("is_active", ColumnKind::Bool)),
        ("status", ColumnDef::new("status", ColumnKind::Text)),
    ],
    default_order: "name ASC",
};

pub async fn list_packages(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<Package>, AppError> {
    list::fetch_page(state.db(), &SPEC, params).await
}

pub async fn get_package(state: &AppState, package_id: Uuid) -> Result<Option<Package>, AppError> {
    list::fetch_by_id(state.db(), &SPEC, package_id).await
}

/// Locks the package row for the rest of `tx`, then reads it there, so a
/// partial update builds on the latest committed values and a concurrent one
/// waits instead of being overwritten. A plain runtime query: it reads no
/// columns, so there is nothing for the compile-time check to verify.
pub async fn get_package_for_update(
    tx: &mut sqlx::PgTransaction<'_>,
    package_id: Uuid,
) -> Result<Option<Package>, AppError> {
    let locked = sqlx::query("SELECT 1 FROM packages WHERE id = $1 FOR UPDATE")
        .bind(package_id)
        .fetch_optional(&mut **tx)
        .await?;
    if locked.is_none() {
        return Ok(None);
    }
    list::fetch_by_id(&mut **tx, &SPEC, package_id).await
}

pub async fn insert_package(
    tx: &mut sqlx::PgTransaction<'_>,
    name: &str,
    price: f64,
    thobe_count: i32,
    fabric_price: FabricPriceRange,
) -> Result<Uuid, sqlx::Error> {
    sqlx::query_scalar!(
        r#"INSERT INTO packages (name, price, thobe_count, min_fabric_price, max_fabric_price)
        VALUES ($1, $2::float8, $3, $4::float8, $5::float8) RETURNING id"#,
        name,
        price,
        thobe_count,
        fabric_price.min,
        fabric_price.max,
    )
    .fetch_one(&mut **tx)
    .await
}

pub async fn update_package(
    tx: &mut sqlx::PgTransaction<'_>,
    package_id: Uuid,
    name: &str,
    price: f64,
    thobe_count: i32,
    is_active: bool,
    fabric_price: FabricPriceRange,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"UPDATE packages
        SET name = $2, price = $3::float8, thobe_count = $4, is_active = $5,
            min_fabric_price = $6::float8, max_fabric_price = $7::float8
        WHERE id = $1"#,
        package_id,
        name,
        price,
        thobe_count,
        is_active,
        fabric_price.min,
        fabric_price.max,
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn replace_products(
    tx: &mut sqlx::PgTransaction<'_>,
    package_id: Uuid,
    products: &[PackageProductInput],
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "DELETE FROM package_products WHERE package_id = $1",
        package_id
    )
    .execute(&mut **tx)
    .await?;
    for line in products {
        let item_id = sqlx::query_scalar!(
            r#"INSERT INTO package_products (package_id, product_id, family_id, quantity)
            VALUES ($1, $2, $3, $4::float8) RETURNING id"#,
            package_id,
            line.product_id,
            line.family_id,
            line.quantity,
        )
        .fetch_one(&mut **tx)
        .await?;
        for option in &line.options {
            sqlx::query!(
                r#"INSERT INTO package_product_options (package_product_id, product_id, family_id)
                VALUES ($1, $2, $3)"#,
                item_id,
                option.product_id,
                option.family_id,
            )
            .execute(&mut **tx)
            .await?;
        }
    }
    Ok(())
}
