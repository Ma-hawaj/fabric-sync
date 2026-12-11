use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

use serde_json::json;
use sha2::{Digest, Sha256};
use tokio::sync::Semaphore;
use uuid::Uuid;

use super::{phone, ready_image, repository, types::*};
use crate::{error::AppError, features::invoices, state::AppState};

const MAX_PDF_BYTES: usize = 20 * 1024 * 1024;
static RENDER_SLOTS: Semaphore = Semaphore::const_new(2);

pub(crate) fn hash(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub(crate) fn validate_body(template: &str, error: &str) -> Result<(), AppError> {
    if template.contains("{{") {
        return Err(AppError::Unavailable(error.to_owned()));
    }
    Ok(())
}

pub(crate) struct Source {
    pub snapshot: Snapshot,
    pub html: String,
    pub artifact_hash: String,
    /// One pickup card per eligible destination, keyed by its mobile. Empty for
    /// notifications that attach the invoice PDF instead.
    pub cards: BTreeMap<String, ready_image::ReadyCard>,
    pub card_artwork: Option<Arc<Vec<u8>>>,
    pub recipients: Vec<Destination>,
}

/// Fills one pickup card per destination with only that destination's own
/// customers and measurements, so nobody is sent another customer's name. A
/// destination with no garment of its own (a buyer who paid for others' thobes)
/// is collecting everything, so its card lists every measurement on the invoice.
pub(crate) fn destination_cards(
    recipients: &[Destination],
    entries: &[repository::ReadyCardCustomer],
    receipt: &str,
    balance: &str,
    date: &str,
) -> BTreeMap<String, ready_image::ReadyCard> {
    recipients
        .iter()
        .map(|destination| {
            let own: Vec<_> = entries
                .iter()
                .filter(|entry| {
                    destination
                        .customers
                        .iter()
                        .any(|customer| customer.id == entry.customer_id)
                })
                .collect();
            let mut measurements: Vec<String> = own
                .iter()
                .filter_map(|entry| entry.measurement.clone())
                .collect();
            if measurements.is_empty() {
                measurements = entries
                    .iter()
                    .filter_map(|entry| entry.measurement.clone())
                    .collect();
            }
            let mut names: Vec<String> = own.iter().map(|entry| entry.name.clone()).collect();
            if names.is_empty() {
                names = destination
                    .customers
                    .iter()
                    .map(|c| c.name.clone())
                    .collect();
            }
            (
                destination.mobile.clone(),
                ready_image::ReadyCard::new(
                    names,
                    measurements,
                    receipt.to_owned(),
                    balance.to_owned(),
                    date.to_owned(),
                ),
            )
        })
        .collect()
}

fn card_fingerprints(
    cards: &BTreeMap<String, ready_image::ReadyCard>,
    artwork: &[u8],
) -> Result<BTreeMap<String, String>, AppError> {
    let artwork = ready_image::artwork_sha(artwork);
    cards
        .iter()
        .map(|(mobile, card)| Ok((mobile.clone(), ready_image::fingerprint(card, &artwork)?)))
        .collect()
}

pub(crate) async fn source(
    state: &AppState,
    invoice_id: Uuid,
    kind: &str,
    repair_id: Option<Uuid>,
) -> Result<Source, AppError> {
    if let Some(repair_id) = repair_id {
        if kind != "invoice_ready" {
            return Err(AppError::BadRequest(
                "Repair notifications must be pickup notices.".into(),
            ));
        }
        return repair_source(state, invoice_id, repair_id).await;
    }
    if ![
        "invoice_created",
        "invoice_updated",
        "invoice_ready",
        "manual_resend",
    ]
    .contains(&kind)
    {
        return Err(AppError::BadRequest("Unknown notification kind.".into()));
    }
    let (revision, _) = repository::revision(state.db(), invoice_id).await?;
    let detail = invoices::service::get_invoice(state, invoice_id).await?;
    if kind == "invoice_ready" && detail.collection_method == "delivery" {
        return Err(AppError::BadRequest(
            "Pickup notifications are only available for pickup invoices.".into(),
        ));
    }
    if kind == "invoice_ready" && detail.readiness.readiness_status != "ready" {
        return Err(AppError::Conflict(
            "This invoice is not ready for pickup. Refresh its orders first.".into(),
        ));
    }
    let customers = repository::customers(state.db(), invoice_id).await?;
    let config = state.notifications();
    let (recipients, exclusions) = phone::destinations(customers.clone(), &config.default_region);
    let html = invoices::document::render_snapshot(state, &detail).await?;
    let reference = invoices::types::reference(&detail.kind, detail.invoice_number);
    let balance = format!(
        "{} BHD",
        crate::document::format_amount(detail.totals.balance_due)
    );
    let (template_name, body_template) = if kind == "invoice_ready" {
        // The pickup branch is still required for the delivery-stage rules and
        // the card, even though the message body has no variables.
        if detail.branch_name.is_none() {
            return Err(AppError::BadRequest("Choose a pickup branch first.".into()));
        }
        (&config.ready_template, &config.ready_body)
    } else {
        (&config.invoice_template, &config.invoice_body)
    };
    validate_body(
        body_template,
        "The WhatsApp template must not contain variables.",
    )?;
    let body = body_template.clone();
    let artwork = if kind == "invoice_ready" {
        Some(Arc::new(ready_image::artwork_bytes(state)?))
    } else {
        None
    };
    let cards = if artwork.is_some() {
        let entries = repository::ready_card_customers(state.db(), invoice_id).await?;
        let date = crate::document::format_date(
            &detail.date.with_timezone(&state.timezone()?).date_naive(),
        );
        destination_cards(&recipients, &entries, &reference, &balance, &date)
    } else {
        BTreeMap::new()
    };
    let card_fingerprint = match &artwork {
        Some(artwork) => Some(card_fingerprints(&cards, artwork)?),
        None => None,
    };
    let source_hash = hash(&serde_json::to_vec(&json!({"detail":detail,"html":html,"customers":customers,"revision":revision,"kind":if kind == "invoice_ready" { "ready" } else { "document" },"template":template_name,"body":body_template,"language":config.language,"profile":config.renderer_profile,"card":card_fingerprint})).map_err(|e| AppError::Config(e.to_string()))?);
    let artifact_hash = hash(format!("{}\n{}", config.renderer_profile, html).as_bytes());
    if repository::revision(state.db(), invoice_id).await?.0 != revision {
        return Err(AppError::Conflict(
            "The invoice changed while preparing the preview. Please refresh.".into(),
        ));
    }
    Ok(Source {
        snapshot: Snapshot {
            repair_id: None,
            invoice_number: Some(detail.invoice_number),
            invoice_kind: Some(detail.kind.clone()),
            source_hash,
            revision,
            body,
            template_name: template_name.clone(),
            language: config.language.clone(),
            exclusions,
        },
        html,
        artifact_hash,
        cards,
        card_artwork: artwork,
        recipients,
    })
}

async fn repair_source(
    state: &AppState,
    invoice_id: Uuid,
    repair_id: Uuid,
) -> Result<Source, AppError> {
    let (revision, _) = repository::revision(state.db(), invoice_id).await?;
    let repair = repository::repair_ready_context(state.db(), invoice_id, repair_id).await?;
    if repair.status != "completed" || repair.outcome != "active" {
        return Err(AppError::Conflict(
            "This repair is not ready for pickup. Refresh its status first.".into(),
        ));
    }
    let completed_at = repair
        .completed_at
        .ok_or_else(|| AppError::Conflict("The repair has no completion date.".into()))?;
    let config = state.notifications();
    let (recipients, exclusions) = phone::destinations(
        vec![Customer {
            id: repair.customer_id,
            name: repair.name.clone(),
            mobile_no: repair.mobile_no.clone(),
            enabled: repair.enabled,
        }],
        &config.default_region,
    );
    if repair.branch_name.is_none() {
        return Err(AppError::BadRequest("Choose a pickup branch first.".into()));
    }
    let artwork = Arc::new(ready_image::artwork_bytes(state)?);
    validate_body(
        &config.ready_body,
        "The WhatsApp template must not contain variables.",
    )?;
    let body = config.ready_body.clone();
    let card = ready_image::ReadyCard::new(
        vec![repair.name.clone()],
        repair.measurement.clone().into_iter().collect(),
        format!("ORD-{}", repair.order_number),
        format!("{} BHD", crate::document::format_amount(repair.balance)),
        crate::document::format_date(&completed_at.with_timezone(&state.timezone()?).date_naive()),
    );
    // A repair belongs to one customer, so its at most one destination gets the same card.
    let cards: BTreeMap<_, _> = recipients
        .iter()
        .map(|destination| (destination.mobile.clone(), card.clone()))
        .collect();
    let card_fingerprint = ready_image::fingerprint(&card, &ready_image::artwork_sha(&artwork))?;
    let source_hash = hash(&serde_json::to_vec(&json!({"repairId":repair_id,"repair":repair,"revision":revision,"template":config.ready_template,"body":config.ready_body,"language":config.language,"card":card_fingerprint})).map_err(|e| AppError::Config(e.to_string()))?);
    if repository::revision(state.db(), invoice_id).await?.0 != revision {
        return Err(AppError::Conflict(
            "The repair changed while preparing the preview. Please refresh.".into(),
        ));
    }
    Ok(Source {
        snapshot: Snapshot {
            repair_id: Some(repair_id),
            invoice_number: Some(repair.invoice_number),
            invoice_kind: None,
            source_hash,
            revision,
            body,
            template_name: config.ready_template.clone(),
            language: config.language.clone(),
            exclusions,
        },
        html: String::new(),
        artifact_hash: String::new(),
        cards,
        card_artwork: Some(artwork),
        recipients,
    })
}

pub(crate) fn http_client() -> Result<reqwest::Client, AppError> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(45))
        .connect_timeout(std::time::Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| AppError::External(e.to_string()))
}

/// Renders (or reuses) each destination's pickup card, keyed by mobile.
pub(crate) async fn ready_artifacts(
    state: &AppState,
    invoice_id: Uuid,
    source: &Source,
) -> Result<BTreeMap<String, Uuid>, AppError> {
    let artwork = source.card_artwork.as_ref().ok_or_else(|| {
        AppError::BadRequest("This notification has no ready card artwork.".into())
    })?;
    let artwork_sha = ready_image::artwork_sha(artwork);
    let mut artifacts = BTreeMap::new();
    for (mobile, card) in &source.cards {
        // Keyed by the card's own content, so identical cards share one image and
        // a changed card never reuses a stale one.
        let artifact_hash = format!("card:{}", ready_image::fingerprint(card, &artwork_sha)?);
        let id = match repository::artifact_id(state.db(), invoice_id, &artifact_hash).await? {
            Some(id) => id,
            None => {
                let image = ready_image::for_card(card, Arc::clone(artwork)).await?;
                repository::store_invoice_image(
                    state.db(),
                    invoice_id,
                    &artifact_hash,
                    &image.filename,
                    &image.sha256,
                    &image.bytes,
                )
                .await?
            }
        };
        artifacts.insert(mobile.clone(), id);
    }
    Ok(artifacts)
}

pub(crate) async fn artifact(
    state: &AppState,
    invoice_id: Uuid,
    source: &Source,
) -> Result<Uuid, AppError> {
    if let Some(id) = repository::artifact_id(state.db(), invoice_id, &source.artifact_hash).await?
    {
        return Ok(id);
    }
    let url = state.notifications().renderer_url.as_deref().ok_or_else(|| AppError::Unavailable("PDF rendering is not configured. The invoice is saved; try the notification again after the renderer is available.".into()))?;
    let _permit = RENDER_SLOTS
        .acquire()
        .await
        .map_err(|e| AppError::Unavailable(e.to_string()))?;
    let part = reqwest::multipart::Part::text(source.html.clone())
        .file_name("index.html")
        .mime_str("text/html")
        .map_err(|e| AppError::External(e.to_string()))?;
    let form = reqwest::multipart::Form::new().part("files", part)
        .text("preferCssPageSize","true").text("printBackground","true")
        .text("waitForExpression", "(async () => { await document.fonts.ready; await Promise.all(Array.from(document.images).map(img => img.decode())); return true; })()");
    let mut response = http_client()?.post(format!("{}/forms/chromium/convert/html",url.trim_end_matches('/'))).multipart(form).send().await
        .map_err(|_| AppError::External("The PDF renderer could not be reached. Your invoice is saved; try preparing the preview again.".into()))?;
    if !response.status().is_success() {
        return Err(AppError::External(format!(
            "PDF rendering failed ({}). The invoice is saved.",
            response.status()
        )));
    }
    if response
        .content_length()
        .is_some_and(|size| size > MAX_PDF_BYTES as u64)
    {
        return Err(AppError::BadRequest(
            "The invoice PDF exceeds 20 MB.".into(),
        ));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| AppError::External("The PDF response was interrupted.".into()))?
    {
        if bytes.len() + chunk.len() > MAX_PDF_BYTES {
            return Err(AppError::BadRequest(
                "The invoice PDF exceeds 20 MB.".into(),
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    if !bytes.starts_with(b"%PDF-") {
        return Err(AppError::External(
            "The renderer did not return a PDF.".into(),
        ));
    }
    repository::store_artifact(
        state.db(),
        invoice_id,
        &source.artifact_hash,
        &format!(
            "{}.pdf",
            invoices::types::reference(
                source.snapshot.invoice_kind.as_deref().unwrap_or("sale"),
                source
                    .snapshot
                    .invoice_number
                    .ok_or_else(|| AppError::BadRequest(
                        "Only invoice notifications have a PDF document.".into()
                    ))?,
            )
        ),
        &hash(&bytes),
        &bytes,
    )
    .await
}

pub async fn get(state: &AppState, id: Uuid) -> Result<Notification, AppError> {
    let row = repository::get(state.db(), id).await?;
    Ok(Notification {
        id: row.id,
        invoice_id: row.invoice_id()?,
        kind: row.kind,
        state: row.state,
        preview_version: row.preview_version,
        snapshot: row.snapshot,
        artifact_id: row.artifact_id,
        recipients: repository::recipients(state.db(), id).await?,
        created_at: row.created_at,
        can_send: state.notifications().can_send(),
    })
}

fn event_key(input: &PrepareInput, request: Uuid) -> String {
    if input.resend_of.is_some() {
        format!("resend:{}", input.request_id)
    } else if input.kind == "manual_resend" {
        format!("manual:{}", input.request_id)
    } else {
        format!("request:{request}")
    }
}

pub async fn prepare(
    state: &AppState,
    invoice_id: Uuid,
    input: PrepareInput,
    actor: &str,
) -> Result<Notification, AppError> {
    let repair_id = if let Some(original) = input.resend_of {
        let previous = repository::get(state.db(), original).await?;
        if previous.invoice_id()? != invoice_id
            || (input.repair_id.is_some() && input.repair_id != previous.snapshot.repair_id)
        {
            return Err(AppError::BadRequest(
                "Choose a notification for this repair and invoice.".into(),
            ));
        }
        previous.snapshot.repair_id
    } else {
        input.repair_id
    };
    let source = source(state, invoice_id, &input.kind, repair_id).await?;
    let request_kind = repository::request_kind(&input.kind, repair_id);
    let previous_request = {
        let mut conn = state.db().acquire().await?;
        repository::request_id(&mut conn, invoice_id, request_kind, repair_id).await?
    };
    if let Some(request) = previous_request {
        let key = event_key(&input, request);
        if let Some(existing) = repository::event(state.db(), invoice_id, &key).await? {
            if existing.source_hash == source.snapshot.source_hash
                && (existing.state == "approved" || input.resend_of.is_none())
            {
                return get(state, existing.id).await;
            }
            if existing.state == "approved" && input.kind == "invoice_created" {
                return Err(AppError::Conflict("This invoice already has an approved creation notification. Use Resend invoice to preview the current version.".into()));
            }
        }
    }
    // A pickup notice sends each destination its own card; everything else
    // shares the one invoice PDF.
    let (artifact_id, cards) = if input.kind == "invoice_ready" {
        (None, ready_artifacts(state, invoice_id, &source).await?)
    } else {
        (
            Some(artifact(state, invoice_id, &source).await?),
            BTreeMap::new(),
        )
    };
    let mut tx = state.db().begin().await?;
    let current = repository::lock_invoice(&mut tx, invoice_id).await?;
    if current != source.snapshot.revision {
        return Err(AppError::Conflict(
            "The invoice changed while rendering. Refresh the preview.".into(),
        ));
    }
    let request = repository::ensure_request(&mut tx, invoice_id, request_kind, repair_id).await?;
    if previous_request.is_some_and(|previous| previous != request) {
        return Err(AppError::Conflict(
            "The notification action changed. Refresh the preview.".into(),
        ));
    }
    let event_key = event_key(&input, request);
    if let Some(approved) = repository::approved_event(&mut tx, invoice_id, &event_key).await? {
        if approved.source_hash == source.snapshot.source_hash && approved.state == "approved" {
            tx.commit().await?;
            return get(state, approved.id).await;
        }
        return Err(AppError::Conflict("This event already has an approved notification. Use Preview resend in notification history to review a new message.".into()));
    }
    if let Some(original) = input.resend_of {
        validate_resend(&mut tx, invoice_id, &input.kind, original).await?;
    }
    // A second request may have prepared the same event while rendering.
    let existing = repository::lock_event(&mut tx, invoice_id, &event_key).await?;
    if let Some((id, ref hash)) = existing {
        if hash == &source.snapshot.source_hash {
            tx.commit().await?;
            return get(state, id).await;
        }
    }
    if let Some((id, _)) = existing {
        repository::mark_stale(&mut tx, id).await?;
    }
    let id = repository::insert_notification(
        &mut tx,
        &input,
        request,
        &event_key,
        &source.snapshot,
        artifact_id,
        actor,
    )
    .await?;
    for recipient in &source.recipients {
        let card = cards.get(&recipient.mobile).copied();
        repository::insert_recipient(&mut tx, id, recipient, card).await?;
    }
    tx.commit().await?;
    get(state, id).await
}

pub async fn approve(
    state: &AppState,
    id: Uuid,
    input: SendInput,
    actor: &str,
    send: bool,
) -> Result<Notification, AppError> {
    let notification = repository::get(state.db(), id).await?;
    if send && !state.notifications().can_send() {
        return Err(AppError::Unavailable("WhatsApp delivery is not enabled or configured. The invoice is saved; this preview can be sent after configuration.".into()));
    }
    let source = source(
        state,
        notification.invoice_id()?,
        &notification.kind,
        notification.snapshot.repair_id,
    )
    .await?;
    if source.snapshot.source_hash != notification.source_hash {
        let mut tx = state.db().begin().await?;
        repository::lock_invoice(&mut tx, notification.invoice_id()?).await?;
        repository::lock_notification(&mut tx, id).await?;
        repository::mark_stale(&mut tx, id).await?;
        tx.commit().await?;
        return Err(AppError::Conflict(
            "This preview is out of date. Refresh it before sending.".into(),
        ));
    }
    let selected: BTreeSet<String> = input.selected_mobiles.iter().cloned().collect();
    if selected.is_empty() && send {
        return Err(AppError::BadRequest(
            "Select at least one unique mobile number.".into(),
        ));
    }
    let mut tx = state.db().begin().await?;
    let revision = repository::lock_invoice(&mut tx, notification.invoice_id()?).await?;
    let (status, version) = repository::lock_notification(&mut tx, id).await?;
    if version != input.preview_version || revision != source.snapshot.revision {
        return Err(AppError::Conflict(
            "The invoice or preview changed. Refresh before sending.".into(),
        ));
    }
    let valid = repository::mobiles(&mut tx, id, false).await?;
    if !selected.iter().all(|v| valid.contains(v)) || selected.len() != input.selected_mobiles.len()
    {
        return Err(AppError::BadRequest(
            "Recipients must be unique destinations from this preview.".into(),
        ));
    }
    if status == "approved" && send {
        let previous: BTreeSet<String> = repository::mobiles(&mut tx, id, true)
            .await?
            .into_iter()
            .collect();
        if previous != selected {
            return Err(AppError::Conflict(
                "This notification was already approved with different recipients.".into(),
            ));
        }
        tx.commit().await?;
        return get(state, id).await;
    }
    if status != "draft" {
        return Err(AppError::Conflict(
            "Only a current draft can be approved. Prepare a new preview.".into(),
        ));
    }
    let request_kind =
        repository::request_kind(&notification.kind, notification.snapshot.repair_id);
    let parent = notification.notification_request_id;
    if repository::request_id(
        &mut tx,
        notification.invoice_id()?,
        request_kind,
        notification.snapshot.repair_id,
    )
    .await?
        != Some(parent)
    {
        repository::mark_stale(&mut tx, id).await?;
        tx.commit().await?;
        return Err(AppError::Conflict(
            "A newer notification action exists. Refresh the preview.".into(),
        ));
    }
    if notification.resend_of.is_none()
        && notification.kind != "manual_resend"
        && repository::request_has_approval(&mut tx, parent).await?
    {
        repository::mark_stale(&mut tx, id).await?;
        tx.commit().await?;
        return Err(AppError::Conflict("This notification action already has an approved send. Use Preview resend in its history.".into()));
    }
    if let Some(original) = notification.resend_of {
        validate_resend(
            &mut tx,
            notification.invoice_id()?,
            &notification.kind,
            original,
        )
        .await?;
    }
    let selected: Vec<String> = selected.into_iter().collect();
    repository::select_recipients(&mut tx, id, &selected, send).await?;
    if send {
        repository::approve(&mut tx, id, actor).await?;
    } else {
        repository::refresh_version(&mut tx, id).await?;
    }
    tx.commit().await?;
    get(state, id).await
}

async fn validate_resend(
    conn: &mut sqlx::PgConnection,
    invoice_id: Uuid,
    kind: &str,
    original: Uuid,
) -> Result<(), AppError> {
    if !repository::belongs_to_invoice(conn, original, invoice_id).await? {
        return Err(AppError::BadRequest(
            "Choose an approved notification from this invoice to resend.".into(),
        ));
    }
    if repository::latest_approved(conn, invoice_id, kind == "invoice_ready", original).await?
        != Some(original)
    {
        return Err(AppError::Conflict(
            "Only the latest invoice or pickup notification can be resent. Refresh the notification history.".into(),
        ));
    }
    Ok(())
}

pub async fn cancel(state: &AppState, id: Uuid) -> Result<Notification, AppError> {
    let notification = repository::get(state.db(), id).await?;
    let mut tx = state.db().begin().await?;
    repository::lock_invoice(&mut tx, notification.invoice_id()?).await?;
    repository::lock_notification(&mut tx, id).await?;
    let started = repository::has_started(&mut tx, id).await?;
    if started {
        return Err(AppError::Conflict(
            "Sending has already started. This message cannot be recalled.".into(),
        ));
    }
    repository::cancel(&mut tx, id).await?;
    tx.commit().await?;
    get(state, id).await
}

pub async fn discard_preview(state: &AppState, id: Uuid) -> Result<(), AppError> {
    if let Some(invoice_id) = repository::preview_invoice(state.db(), id).await? {
        let mut tx = state.db().begin().await?;
        // Use the same lock order as approval. Closing a preview must never
        // remove a send that another request has already approved.
        repository::lock_invoice(&mut tx, invoice_id).await?;
        repository::delete_preview(&mut tx, id).await?;
        tx.commit().await?;
    }
    Ok(())
}

pub async fn document(state: &AppState, invoice_id: Uuid) -> Result<Uuid, AppError> {
    let source = source(state, invoice_id, "manual_resend", None).await?;
    artifact(state, invoice_id, &source).await
}

pub async fn resend(
    state: &AppState,
    id: Uuid,
    request_id: Uuid,
    actor: &str,
) -> Result<Notification, AppError> {
    let previous = repository::get(state.db(), id).await?;
    let kind = if previous.kind == "invoice_ready" {
        "invoice_ready"
    } else {
        "manual_resend"
    };
    prepare(
        state,
        previous.invoice_id()?,
        PrepareInput {
            repair_id: previous.snapshot.repair_id,
            kind: kind.into(),
            request_id,
            resend_of: Some(id),
        },
        actor,
    )
    .await
}
