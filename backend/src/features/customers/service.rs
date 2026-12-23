use uuid::Uuid;

use crate::{
    error::AppError,
    list::{self, ListParams},
    state::AppState,
};

use super::{
    repository,
    types::{
        measurement_values_equal, normalize_customer_identity, normalized_field,
        validate_measurement, CreateCustomerInput, CreateMeasurementInput, Customer,
        UpdateCustomerInput,
    },
};

pub async fn list_customers(
    state: &AppState,
    params: &ListParams,
) -> Result<list::Page<Customer>, AppError> {
    repository::list_customers(state, params).await
}

pub async fn get_customer(state: &AppState, customer_id: Uuid) -> Result<Customer, AppError> {
    repository::get_customer(state, customer_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("customer {customer_id} not found")))
}

pub async fn create_customer(
    state: &AppState,
    input: CreateCustomerInput,
) -> Result<Customer, AppError> {
    let (name, mobile_no) = normalize_customer_identity(&input.name, &input.mobile_no)?;

    if let Some(number) = input.customer_number {
        if number < 1 {
            return Err(AppError::BadRequest(
                "customer number must be a whole number above zero".to_string(),
            ));
        }
    }

    if let Some(measurement) = input.measurement.as_ref() {
        validate_measurement(measurement)?;
    }

    let customer_id = repository::create_customer(
        state,
        &name,
        &mobile_no,
        input.whatsapp_notifications_enabled,
        input.address.as_deref(),
        input.customer_number,
        input.measurement.as_ref(),
    )
    .await
    .map_err(|error| match &error {
        sqlx::Error::Database(db_error)
            if db_error.constraint() == Some("customers_customer_number_key") =>
        {
            AppError::Conflict(format!(
                "customer number C-{} is already taken",
                input.customer_number.unwrap_or_default()
            ))
        }
        _ => error.into(),
    })?;

    let customer = repository::get_customer(state, customer_id)
        .await?
        .expect("customer was just created");

    tracing::info!(customer_id = %customer.id, "customer created");

    Ok(customer)
}

pub async fn update_customer(
    state: &AppState,
    customer_id: Uuid,
    input: UpdateCustomerInput,
) -> Result<Customer, AppError> {
    let name = input
        .name
        .as_deref()
        .map(|name| normalized_field(name, "customer name"))
        .transpose()?;
    let mobile_no = input
        .mobile_no
        .as_deref()
        .map(|mobile_no| normalized_field(mobile_no, "phone number"))
        .transpose()?;

    if name.is_none()
        && mobile_no.is_none()
        && input.whatsapp_notifications_enabled.is_none()
        && input.address.is_none()
    {
        return Err(AppError::BadRequest("nothing to update".to_string()));
    }

    let customer = repository::update_customer(
        state,
        customer_id,
        name.as_deref(),
        mobile_no.as_deref(),
        input.whatsapp_notifications_enabled,
        input.address.as_deref(),
    )
    .await?
    .ok_or_else(|| AppError::NotFound(format!("customer {customer_id} not found")))?;

    tracing::info!(customer_id = %customer_id, "customer updated");

    Ok(customer)
}

/// Records a new measurement visit. Existing records are never edited: orders
/// and repairs point at the exact snapshot a garment was cut to, so "updating"
/// a customer's measurements means adding the visit that becomes current.
/// A copy of the latest record is refused rather than stored twice.
pub async fn add_measurement(
    state: &AppState,
    customer_id: Uuid,
    input: CreateMeasurementInput,
) -> Result<Customer, AppError> {
    validate_measurement(&input)?;

    let mut tx = state.db().begin().await?;
    if !repository::lock_customer(&mut tx, customer_id).await? {
        return Err(AppError::NotFound(format!(
            "customer {customer_id} not found"
        )));
    }
    if let Some((_, latest)) = repository::latest_measurement(&mut tx, customer_id).await? {
        if measurement_values_equal(&latest, &input) {
            return Err(AppError::BadRequest(
                "these measurements match the latest record; change at least one value".to_string(),
            ));
        }
    }
    repository::insert_measurement(&mut tx, customer_id, &input).await?;
    tx.commit().await?;

    tracing::info!(customer_id = %customer_id, "measurement recorded");

    get_customer(state, customer_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[sqlx::test]
    async fn adding_a_measurement_records_a_new_current_visit(pool: sqlx::PgPool) {
        let state = crate::test_support::state(pool, None, None).await;
        let customer = create_customer(
            &state,
            serde_json::from_value(serde_json::json!({
                "name": "Remeasured customer", "mobileNo": "33112233",
                "measurement": {
                    "date": "2026-01-10", "type": "thobe", "fit": "regular", "chest": 44.0,
                },
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        let original = customer.measurements[0].id;

        let updated = add_measurement(
            &state,
            customer.id,
            serde_json::from_value(serde_json::json!({
                "date": "2026-11-20", "type": "thobe", "fit": "regular", "chest": 45.5,
            }))
            .unwrap(),
        )
        .await
        .unwrap();

        // The new visit is current; the old one is kept untouched beneath it.
        assert_eq!(updated.measurements.len(), 2);
        assert_eq!(updated.measurements[0].chest, Some(45.5));
        assert_eq!(updated.measurements[1].id, original);
        assert_eq!(updated.measurements[1].chest, Some(44.0));
    }

    #[sqlx::test]
    async fn adding_a_measurement_refuses_an_unchanged_copy_and_bad_input(pool: sqlx::PgPool) {
        let state = crate::test_support::state(pool, None, None).await;
        let customer = create_customer(
            &state,
            serde_json::from_value(serde_json::json!({
                "name": "Same customer", "mobileNo": "33112233",
                "measurement": {
                    "date": "2026-01-10", "type": "thobe", "fit": "regular", "chest": 44.0,
                },
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        let input = |value: serde_json::Value| serde_json::from_value(value).unwrap();

        // Only the date differs: nothing was actually re-measured.
        let same = add_measurement(
            &state,
            customer.id,
            input(serde_json::json!({
                "date": "2026-11-20", "type": "thobe", "fit": "regular", "chest": 44.0,
            })),
        )
        .await;
        assert!(matches!(same, Err(AppError::BadRequest(_))));

        let no_fit = add_measurement(
            &state,
            customer.id,
            input(serde_json::json!({ "date": "2026-11-20", "type": "thobe", "chest": 46.0 })),
        )
        .await;
        assert!(matches!(no_fit, Err(AppError::BadRequest(_))));

        let missing = add_measurement(
            &state,
            Uuid::nil(),
            input(serde_json::json!({
                "date": "2026-11-20", "type": "thobe", "fit": "regular", "chest": 46.0,
            })),
        )
        .await;
        assert!(matches!(missing, Err(AppError::NotFound(_))));

        assert_eq!(
            get_customer(&state, customer.id)
                .await
                .unwrap()
                .measurements
                .len(),
            1
        );
    }

    #[test]
    fn normalize_customer_identity_trims_both_fields() {
        assert_eq!(
            normalize_customer_identity("  Ahmed  ", "  33112233\n").unwrap(),
            ("Ahmed".to_string(), "33112233".to_string())
        );
    }

    #[test]
    fn normalized_field_trims_surrounding_whitespace() {
        assert_eq!(
            normalized_field("  Layla Haddad \n", "customer name").unwrap(),
            "Layla Haddad"
        );
    }

    #[test]
    fn normalized_field_rejects_blank_values() {
        for value in ["", "   ", "\t\n"] {
            let error = normalized_field(value, "customer name").unwrap_err();
            assert!(matches!(error, AppError::BadRequest(_)), "{value:?}");
        }
    }

    #[sqlx::test]
    async fn customer_numbers_are_assigned_across_creation_paths_and_survive_edits(
        pool: sqlx::PgPool,
    ) {
        let state = crate::test_support::state(pool.clone(), None, None).await;
        let customer = create_customer(
            &state,
            serde_json::from_value(serde_json::json!({
                "name": "Numbered customer", "mobileNo": "33112233"
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(customer.customer_number, 1);
        assert_eq!(
            serde_json::to_value(&customer).unwrap()["customerNumber"],
            1
        );

        // Invoice creation uses this same transaction-scoped repository path.
        let mut tx = pool.begin().await.unwrap();
        let next =
            repository::insert_customer(&mut tx, "Next customer", "33112233", true, None, None)
                .await
                .unwrap();
        tx.commit().await.unwrap();
        assert_eq!(get_customer(&state, next).await.unwrap().customer_number, 2);

        let renamed = update_customer(
            &state,
            customer.id,
            serde_json::from_value(serde_json::json!({"name": "Renamed"})).unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(renamed.customer_number, customer.customer_number);
        assert_eq!(renamed.id, customer.id);
    }

    #[sqlx::test]
    async fn failed_customer_inserts_do_not_skip_numbers(pool: sqlx::PgPool) {
        let state = crate::test_support::state(pool.clone(), None, None).await;
        let input = |name: &str| {
            serde_json::from_value(serde_json::json!({"name": name, "mobileNo": "33112233"}))
                .unwrap()
        };
        let first = create_customer(&state, input("First")).await.unwrap();

        // An invoice for a new customer that is refused after the customer
        // row was written rolls the whole transaction back.
        let mut tx = pool.begin().await.unwrap();
        repository::insert_customer(&mut tx, "Abandoned", "33112233", true, None, None)
            .await
            .unwrap();
        tx.rollback().await.unwrap();

        // A duplicate name + phone is refused.
        let duplicate = create_customer(&state, input("First")).await.unwrap_err();
        assert!(matches!(duplicate, AppError::Conflict(_)), "{duplicate:?}");

        let next = create_customer(&state, input("Second")).await.unwrap();
        assert_eq!(next.customer_number, first.customer_number + 1);

        // The number is permanent.
        let changed = sqlx::query("UPDATE customers SET customer_number = 99 WHERE id = $1")
            .bind(first.id)
            .execute(&pool)
            .await;
        assert!(changed.is_err());
    }

    #[sqlx::test]
    async fn a_new_customer_can_be_given_a_specific_number(pool: sqlx::PgPool) {
        let state = crate::test_support::state(pool, None, None).await;
        let input = |name: &str, number: Option<i64>| {
            serde_json::from_value(serde_json::json!({
                "name": name, "mobileNo": "33112233", "customerNumber": number,
            }))
            .unwrap()
        };

        let chosen = create_customer(&state, input("Chosen", Some(500)))
            .await
            .unwrap();
        assert_eq!(chosen.customer_number, 500);

        // Automatic numbers carry on after the chosen one, so they can't
        // later run into it.
        let next = create_customer(&state, input("Next", None)).await.unwrap();
        assert_eq!(next.customer_number, 501);

        // A lower free number can still be chosen without moving the counter.
        let lower = create_customer(&state, input("Lower", Some(7)))
            .await
            .unwrap();
        assert_eq!(lower.customer_number, 7);
        let after = create_customer(&state, input("After", None)).await.unwrap();
        assert_eq!(after.customer_number, 502);

        let taken = create_customer(&state, input("Taken", Some(500)))
            .await
            .unwrap_err();
        assert!(
            matches!(&taken, AppError::Conflict(message) if message.contains("C-500")),
            "{taken:?}"
        );

        for invalid in [0, -3] {
            let error = create_customer(&state, input("Invalid", Some(invalid)))
                .await
                .unwrap_err();
            assert!(matches!(error, AppError::BadRequest(_)), "{error:?}");
        }
    }

    #[sqlx::test]
    async fn custom_fits_survive_save_and_reload(pool: sqlx::PgPool) {
        let state = crate::test_support::state(pool, None, None).await;
        for fit in ["Slim with extra chest room", "واسع", "42", "medium"] {
            let customer = create_customer(
                &state,
                serde_json::from_value(serde_json::json!({
                    "name": format!("Custom fit customer {fit}"), "mobileNo": "33112233",
                    "measurement": {
                        "date": "2026-11-06", "type": "thobe", "fit": fit,
                    },
                }))
                .unwrap(),
            )
            .await
            .unwrap();
            let reloaded = get_customer(&state, customer.id).await.unwrap();
            assert_eq!(reloaded.measurements[0].fit.as_deref(), Some(fit));
        }
    }

    #[sqlx::test]
    async fn measurement_eighths_survive_save_and_reload(pool: sqlx::PgPool) {
        let state = crate::test_support::state(pool, None, None).await;
        let customer = create_customer(
            &state,
            serde_json::from_value(serde_json::json!({
                "name": "Fraction customer", "mobileNo": "33112233",
                "measurement": {
                    "date": "2026-10-24", "type": "body", "fit": "medium",
                    "frontHeight": 55.125, "chest": 42.375, "shoulder": 17.625,
                    "bottomFold": 3.875,
                },
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        let reloaded = get_customer(&state, customer.id).await.unwrap();
        let measurement = &reloaded.measurements[0];
        assert_eq!(measurement.front_height, Some(55.125));
        assert_eq!(measurement.chest, Some(42.375));
        assert_eq!(measurement.shoulder, Some(17.625));
        assert_eq!(measurement.bottom_fold, Some(3.875));
    }

    #[sqlx::test]
    async fn multiline_addresses_are_trimmed_and_blank_addresses_clear(pool: sqlx::PgPool) {
        let state = crate::test_support::state(pool, None, None).await;
        for (index, blank) in ["", "   ", "\r\n\t", "\u{2003}\u{a0}\t\n"]
            .iter()
            .enumerate()
        {
            let customer = create_customer(
                &state,
                serde_json::from_value(serde_json::json!({
                    "name": format!("Address customer {index}"), "mobileNo": "33112233",
                    "address": blank,
                }))
                .unwrap(),
            )
            .await
            .unwrap();
            assert_eq!(customer.address, None);

            let updated = update_customer(
                &state,
                customer.id,
                serde_json::from_value(serde_json::json!({
                    "address": "\n\t Building 10\nRoad 20, Manama \r\n\u{2003}",
                }))
                .unwrap(),
            )
            .await
            .unwrap();
            assert_eq!(
                updated.address.as_deref(),
                Some("Building 10\nRoad 20, Manama")
            );

            let preserved = update_customer(
                &state,
                customer.id,
                serde_json::from_value(serde_json::json!({"whatsappNotificationsEnabled": false}))
                    .unwrap(),
            )
            .await
            .unwrap();
            assert_eq!(preserved.address, updated.address);

            let cleared = update_customer(
                &state,
                customer.id,
                serde_json::from_value(serde_json::json!({"address": blank})).unwrap(),
            )
            .await
            .unwrap();
            assert_eq!(cleared.address, None);
        }
    }

    #[sqlx::test]
    async fn creation_defaults_to_whatsapp_updates_and_accepts_an_opt_out(pool: sqlx::PgPool) {
        let state = crate::test_support::state(pool, None, None).await;
        let customer = create_customer(
            &state,
            serde_json::from_value(serde_json::json!({
                "name": "Default preference", "mobileNo": "33112233"
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        assert!(customer.whatsapp_notifications_enabled);

        let opted_out = create_customer(
            &state,
            serde_json::from_value(serde_json::json!({
                "name": "Opted out", "mobileNo": "33991122",
                "whatsappNotificationsEnabled": false
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        assert!(!opted_out.whatsapp_notifications_enabled);
        assert!(
            !get_customer(&state, opted_out.id)
                .await
                .unwrap()
                .whatsapp_notifications_enabled
        );
    }

    #[sqlx::test]
    async fn customer_save_updates_the_preference_and_invalidates_invoice_previews(
        pool: sqlx::PgPool,
    ) {
        let (invoice, _, _, _) = crate::test_support::invoice(&pool, 1, false).await;
        let customer_id: Uuid = sqlx::query_scalar("SELECT customer_id FROM measurements LIMIT 1")
            .fetch_one(&pool)
            .await
            .unwrap();
        let before: i64 =
            sqlx::query_scalar("SELECT notification_revision FROM invoices WHERE id=$1")
                .bind(invoice)
                .fetch_one(&pool)
                .await
                .unwrap();
        let state = crate::test_support::state(pool.clone(), None, None).await;
        let saved = update_customer(
            &state,
            customer_id,
            serde_json::from_value(serde_json::json!({
                "name": "Updated customer", "mobileNo": "33991122",
                "whatsappNotificationsEnabled": false
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(saved.name, "Updated customer");
        assert_eq!(saved.mobile_no, "33991122");
        assert!(!saved.whatsapp_notifications_enabled);
        let after: i64 =
            sqlx::query_scalar("SELECT notification_revision FROM invoices WHERE id=$1")
                .bind(invoice)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(after > before);

        let renamed = update_customer(
            &state,
            customer_id,
            serde_json::from_value(serde_json::json!({"name": "Renamed"})).unwrap(),
        )
        .await
        .unwrap();
        assert!(!renamed.whatsapp_notifications_enabled);
        let enabled = update_customer(
            &state,
            customer_id,
            serde_json::from_value(serde_json::json!({"whatsappNotificationsEnabled": true}))
                .unwrap(),
        )
        .await
        .unwrap();
        assert!(enabled.whatsapp_notifications_enabled);
        assert_eq!(enabled.name, "Renamed");
    }

    #[sqlx::test]
    async fn conflicting_customer_details_do_not_persist_the_preference(pool: sqlx::PgPool) {
        crate::test_support::invoice(&pool, 1, false).await;
        let state = crate::test_support::state(pool, None, None).await;
        let customer = create_customer(
            &state,
            serde_json::from_value(serde_json::json!({
                "name": "Other customer", "mobileNo": "33991122"
            }))
            .unwrap(),
        )
        .await
        .unwrap();
        let result = update_customer(
            &state,
            customer.id,
            serde_json::from_value(serde_json::json!({
                "name": "First Customer", "mobileNo": "33112233",
                "whatsappNotificationsEnabled": false
            }))
            .unwrap(),
        )
        .await;
        assert!(matches!(result, Err(AppError::Conflict(_))));
        let unchanged = get_customer(&state, customer.id).await.unwrap();
        assert_eq!(unchanged.name, customer.name);
        assert_eq!(unchanged.mobile_no, customer.mobile_no);
        assert!(unchanged.whatsapp_notifications_enabled);
    }
}
