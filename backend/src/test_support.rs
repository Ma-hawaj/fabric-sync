use crate::{
    auth::TokenIntrospection, config::Config, features::users::zitadel::ZitadelUserDirectory,
    state::AppState,
};
use sqlx::PgPool;
use uuid::Uuid;

pub async fn state(db: PgPool, renderer: Option<String>, provider: Option<String>) -> AppState {
    state_with(db, renderer, provider, |_| {}).await
}

/// `state`, with a last chance to adjust the config (say, to turn delivery off).
pub async fn state_with(
    db: PgPool,
    renderer: Option<String>,
    provider: Option<String>,
    configure: impl FnOnce(&mut Config),
) -> AppState {
    let mut config = Config::from_env();
    config.delivery_charge = Some("3".into());
    config.urgent_charge_amount = Some("5".into());
    config.urgent_charge_unit = "amount".into();
    config.customer_material_base_price = Some("15".into());
    config.zitadel_project_id = Some("test-project".into());
    config.zitadel_organization_id = Some("test-org".into());
    config.oauth_issuer_url = "http://127.0.0.1:1".into();
    config.oauth_introspection_url = Some("http://127.0.0.1:1/introspect".into());
    config.zitadel_users_client_id = Some("test".into());
    config.zitadel_users_client_secret = Some("test".into());
    config.notifications.enabled = true;
    config.notifications.renderer_url = renderer;
    config.notifications.phone_number_id = Some("test-phone".into());
    config.notifications.access_token = Some("test-token".into());
    config.notifications.test_graph_url = provider;
    config.notifications.app_secret = Some("test-webhook-secret".into());
    config.notifications.verification_token = Some("test-verify-token".into());
    configure(&mut config);
    let auth = TokenIntrospection::discover(&config).await.unwrap();
    let users = ZitadelUserDirectory::discover(&config).await.unwrap();
    AppState::new(config, db, auth, users)
}

pub async fn invoice(
    db: &PgPool,
    count: usize,
    separate_pickup: bool,
) -> (Uuid, Vec<Uuid>, Uuid, Uuid) {
    crate::seed::run_reference_data(db).await.unwrap();
    if separate_pickup {
        sqlx::query("INSERT INTO order_stages(name,sort_order,requires_delivery) VALUES('Test delivery',7,true) ON CONFLICT(name) DO NOTHING")
            .execute(db)
            .await
            .unwrap();
    }
    let production: Uuid =
        sqlx::query_scalar("INSERT INTO branch(name,produces_orders) VALUES($1,true) RETURNING id")
            .bind(format!("Production {}", Uuid::new_v4()))
            .fetch_one(db)
            .await
            .unwrap();
    let pickup = if separate_pickup {
        sqlx::query_scalar("INSERT INTO branch(name) VALUES($1) RETURNING id")
            .bind(format!("Pickup {}", Uuid::new_v4()))
            .fetch_one(db)
            .await
            .unwrap()
    } else {
        production
    };
    let customer: Uuid = sqlx::query_scalar(
        "INSERT INTO customers(name,mobile_no) VALUES('First Customer','33112233') RETURNING id",
    )
    .fetch_one(db)
    .await
    .unwrap();
    let measurement: Uuid =
        sqlx::query_scalar("INSERT INTO measurements(customer_id) VALUES($1) RETURNING id")
            .bind(customer)
            .fetch_one(db)
            .await
            .unwrap();
    let invoice: Uuid = sqlx::query_scalar(
        "INSERT INTO invoices(branch_id,total_price,vat_rate,taxable_amount,vat_amount) VALUES($1,$2::float8,0.10,round($2::numeric / 1.1,2),$2::numeric - round($2::numeric / 1.1,2)) RETURNING id",
    )
    .bind(pickup)
    .bind(count as f64 * 100.0)
    .fetch_one(db)
    .await
    .unwrap();
    let mut orders = Vec::new();
    for _ in 0..count {
        let order:Uuid=sqlx::query_scalar("INSERT INTO orders(invoice_id,measurement_id,material_source,customer_material_description,material_amount,price,production_branch_id) VALUES($1,$2,'customer','Customer cotton',3,100,$3) RETURNING id").bind(invoice).bind(measurement).bind(production).fetch_one(db).await.unwrap();
        orders.push(order);
    }
    // This fixture represents an application-created sale. Import fixtures
    // deliberately omit notification_requests instead of inventing old work.
    crate::features::notifications::repository::request_notification(
        &mut *db.acquire().await.unwrap(),
        invoice,
        "invoice",
        None,
    )
    .await
    .unwrap();
    (invoice, orders, production, pickup)
}

pub async fn finish_stages(db: &PgPool, order: Uuid, pickup: Uuid) {
    sqlx::query("INSERT INTO order_stage_progress(order_id,stage_id,status,location_id) SELECT $1,id,'done',CASE WHEN requires_delivery THEN $2 ELSE NULL END FROM order_stages WHERE is_active").bind(order).bind(pickup).execute(db).await.unwrap();
}

/// A repair with its own invoice, as the service would issue it, for tests
/// that need a repair row without going through the HTTP-shaped flow. The
/// charge is VAT-inclusive, like every price.
pub async fn repair(db: &PgPool, order_id: Uuid, reason: &str, charge: f64, status: &str) -> Uuid {
    let invoice: Uuid = sqlx::query_scalar(
        "INSERT INTO invoices(kind,total_price,vat_rate,taxable_amount,vat_amount,customer_id,branch_id,issuing_branch_id,collection_method)
         SELECT 'repair',$2::numeric,0.10,round($2::numeric/1.10,2),$2::numeric-round($2::numeric/1.10,2),
                m.customer_id,i.branch_id,i.issuing_branch_id,i.collection_method
         FROM orders o JOIN measurements m ON m.id=o.measurement_id JOIN invoices i ON i.id=o.invoice_id
         WHERE o.id=$1 RETURNING id",
    )
    .bind(order_id)
    .bind(charge)
    .fetch_one(db)
    .await
    .unwrap();
    let item: Uuid = sqlx::query_scalar("INSERT INTO invoice_items(invoice_id,kind,description,quantity,unit_price,line_total) VALUES($1,'repair',$2,1,$3::numeric,$3::numeric) RETURNING id")
        .bind(invoice)
        .bind(format!("Repair — {reason}"))
        .bind(charge)
        .fetch_one(db)
        .await
        .unwrap();
    sqlx::query_scalar(
        "INSERT INTO order_repairs(order_id,invoice_id,invoice_item_id,reason,status,completed_at)
         VALUES($1,$2,$3,$4,$5,CASE WHEN $5 IN ('completed','received') THEN now() END) RETURNING id",
    )
    .bind(order_id)
    .bind(invoice)
    .bind(item)
    .bind(reason)
    .bind(status)
    .fetch_one(db)
    .await
    .unwrap()
}

/// Marks an order as handed over, the precondition for opening a repair on it.
pub async fn collect(db: &PgPool, order_id: Uuid) {
    sqlx::query("UPDATE orders SET status='collected',collected_at=now() WHERE id=$1")
        .bind(order_id)
        .execute(db)
        .await
        .unwrap();
}

/// The payments body of a collection, one entry per method used.
pub fn paid(
    payments: &[(f64, crate::features::invoices::types::PaymentType)],
) -> Vec<crate::features::invoices::types::CreatePaymentInput> {
    payments
        .iter()
        .map(
            |&(amount, payment_type)| crate::features::invoices::types::CreatePaymentInput {
                amount,
                payment_type,
            },
        )
        .collect()
}
