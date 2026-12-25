//! One garment design cut from several materials is saved as one order per
//! material, tied by `orders.design_group`, and read back for the edit form.

use super::service;
use crate::{error::AppError, test_support};
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

fn garment(
    original: Uuid,
    fabric: &str,
    workshop: Uuid,
    group: Option<Uuid>,
    collar: &str,
) -> Value {
    json!({
        "originalOrderId": original,
        "materialSource": "customer",
        "customerMaterialDescription": fabric,
        "materialAmount": 3,
        "productionLocationId": workshop,
        "collar": collar,
        "designGroup": group,
    })
}

#[sqlx::test]
async fn an_order_in_several_materials_keeps_its_group_through_an_edit(db: PgPool) {
    let (invoice, orders, workshop, _) = test_support::invoice(&db, 3, false).await;
    sqlx::query("INSERT INTO design_options(category,slug,label,cost) VALUES('neck','round','Round',0),('neck','square','Square',0)")
        .execute(&db)
        .await
        .unwrap();
    let state = test_support::state(db.clone(), None, None).await;
    let customer = service::get_invoice_for_edit(&state, invoice)
        .await
        .unwrap()
        .customers[0]
        .existing_customer_id;
    let group = Uuid::from_u128(0x0197fdd2_6a67_7000_8000_00000000a001);
    let payload = |lines: Vec<Value>| {
        serde_json::from_value(
            json!({"expectedVatRate":0.1,"discountUnit":"amount","customers":[{
                "existingCustomerId": customer,
                "measurement": {"date":"2026-11-07","type":"body","fit":"medium"},
                "orders": lines,
            }]}),
        )
        .unwrap()
    };

    service::update_invoice(
        &state,
        invoice,
        payload(vec![
            garment(orders[0], "White", workshop, Some(group), "round"),
            garment(orders[1], "Grey", workshop, Some(group), "round"),
            garment(orders[2], "Navy", workshop, None, "square"),
        ]),
        "staff",
        true,
    )
    .await
    .unwrap();
    let edit = service::get_invoice_for_edit(&state, invoice)
        .await
        .unwrap();
    let groups: Vec<_> = edit.customers[0]
        .orders
        .iter()
        .map(|order| {
            (
                order.customer_material_description.clone(),
                order.design_group,
            )
        })
        .collect();
    assert_eq!(
        groups,
        vec![
            (Some("White".into()), Some(group)),
            (Some("Grey".into()), Some(group)),
            (Some("Navy".into()), None),
        ]
    );

    // The materials of one order are one design. (An edit rebuilds the
    // orders, so they are named by their new ids.)
    let rebuilt: Vec<Uuid> = edit.customers[0]
        .orders
        .iter()
        .map(|order| order.original_order_id)
        .collect();
    let error = service::update_invoice(
        &state,
        invoice,
        payload(vec![
            garment(rebuilt[0], "White", workshop, Some(group), "round"),
            garment(rebuilt[1], "Grey", workshop, Some(group), "square"),
            garment(rebuilt[2], "Navy", workshop, None, "square"),
        ]),
        "staff",
        true,
    )
    .await
    .unwrap_err();
    assert!(
        matches!(&error, AppError::BadRequest(message) if message.contains("share its designs")),
        "{error:?}"
    );
}
