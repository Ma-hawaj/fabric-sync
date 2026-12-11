-- Immutable document previews, approved notifications, delivery attempts, and webhooks.

-- One stable parent for each customer notification action. Ordinary data edits
-- and imports do not create these records. Manual previews become actionable
-- only after a send is approved. Never replace a request when a new action occurs.
CREATE TABLE notification_requests (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    invoice_id UUID REFERENCES invoices(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (
        kind IN ('invoice', 'invoice_ready', 'repair_ready', 'invoice_collected', 'repair_collected', 'gift_card')
    ),
    repair_id UUID REFERENCES order_repairs(id) ON DELETE CASCADE,
    gift_card_id UUID REFERENCES gift_cards(id) ON DELETE CASCADE,
    origin TEXT NOT NULL DEFAULT 'business' CHECK (origin IN ('business', 'manual')),
    requested_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CHECK (
        (kind IN ('invoice', 'invoice_ready', 'invoice_collected') AND invoice_id IS NOT NULL AND repair_id IS NULL AND gift_card_id IS NULL)
        OR (kind IN ('repair_ready', 'repair_collected') AND invoice_id IS NOT NULL AND repair_id IS NOT NULL AND gift_card_id IS NULL)
        OR (kind = 'gift_card' AND invoice_id IS NULL AND repair_id IS NULL AND gift_card_id IS NOT NULL)
    ),
    UNIQUE (id, invoice_id),
    UNIQUE (id, gift_card_id)
);
CREATE INDEX notification_request_invoice_history
    ON notification_requests(invoice_id, kind, repair_id, requested_at DESC, id DESC);
CREATE INDEX notification_request_gift_card_history
    ON notification_requests(gift_card_id, requested_at DESC, id DESC) WHERE kind = 'gift_card';

CREATE FUNCTION immutable_notification_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Notification requests are immutable; create a new request' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER notification_request_immutable BEFORE UPDATE ON notification_requests
    FOR EACH ROW EXECUTE FUNCTION immutable_notification_request();

-- Staff can dismiss an outstanding request they do not intend to send. Requests
-- are immutable, so the decision lives beside them. A dismissal covers only that
-- request: a later business event creates a new request that needs attention
-- again, and a send approved after the dismissal supersedes it.
CREATE TABLE notification_dismissals (
    request_id UUID PRIMARY KEY REFERENCES notification_requests(id) ON DELETE CASCADE,
    dismissed_by TEXT NOT NULL,
    dismissed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE document_artifacts (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    invoice_id UUID REFERENCES invoices(id),
    gift_card_id UUID REFERENCES gift_cards(id),
    source_hash TEXT NOT NULL,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL DEFAULT 'application/pdf' CHECK (mime_type IN ('application/pdf', 'image/jpeg')),
    sha256 TEXT NOT NULL,
    byte_length BIGINT NOT NULL CHECK (byte_length > 0),
    content BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (num_nonnulls(invoice_id, gift_card_id) = 1),
    CHECK ((invoice_id IS NOT NULL AND mime_type IN ('application/pdf', 'image/jpeg'))
        OR (gift_card_id IS NOT NULL AND mime_type = 'image/jpeg')),
    CHECK (mime_type <> 'image/jpeg' OR byte_length <= 5242880),
    CHECK (mime_type <> 'image/jpeg' OR sha256 ~ '^[0-9a-f]{64}$'),
    UNIQUE (invoice_id, source_hash)
);

CREATE TABLE notifications (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    invoice_id UUID REFERENCES invoices(id),
    gift_card_id UUID REFERENCES gift_cards(id),
    kind TEXT NOT NULL CHECK (
        kind IN ('invoice_created', 'invoice_updated', 'invoice_ready', 'invoice_collected', 'manual_resend', 'gift_card')
    ),
    notification_request_id UUID NOT NULL REFERENCES notification_requests(id),
    FOREIGN KEY (notification_request_id, invoice_id) REFERENCES notification_requests(id, invoice_id),
    FOREIGN KEY (notification_request_id, gift_card_id) REFERENCES notification_requests(id, gift_card_id),
    CHECK ((kind = 'gift_card' AND gift_card_id IS NOT NULL AND invoice_id IS NULL)
        OR (kind <> 'gift_card' AND invoice_id IS NOT NULL AND gift_card_id IS NULL)),
    command_id UUID UNIQUE,
    event_key TEXT NOT NULL,
    source_hash TEXT NOT NULL,
    preview_version UUID NOT NULL,
    state TEXT NOT NULL DEFAULT 'draft'
        CHECK (state IN ('draft', 'approved', 'stale', 'cancelled')),
    snapshot JSONB NOT NULL,
    artifact_id UUID REFERENCES document_artifacts(id),
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    approved_by TEXT,
    approved_at TIMESTAMPTZ,
    resend_of UUID REFERENCES notifications(id)
);

CREATE UNIQUE INDEX notifications_active_event
    ON notifications (invoice_id, event_key)
    WHERE state IN ('draft', 'approved');

-- Once approved, a business event cannot be approved again even if its queue
-- later becomes stale or is cancelled. Intentional resends get a new event key.
CREATE UNIQUE INDEX notifications_approved_event
    ON notifications (invoice_id, event_key)
    WHERE approved_at IS NOT NULL;

CREATE INDEX notifications_preview_cleanup
    ON notifications (created_at)
    WHERE approved_at IS NULL;

CREATE INDEX notifications_versions
    ON notifications (invoice_id, source_hash, approved_at DESC, id DESC)
    WHERE approved_at IS NOT NULL;
CREATE INDEX notifications_request_history
    ON notifications(notification_request_id, approved_at DESC, id DESC);
CREATE INDEX notifications_gift_card_history
    ON notifications(gift_card_id, approved_at DESC, id DESC) WHERE gift_card_id IS NOT NULL;

CREATE TABLE notification_recipients (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    notification_id UUID NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
    normalized_mobile TEXT NOT NULL CHECK (normalized_mobile ~ '^\+[1-9][0-9]{7,14}$'),
    customers JSONB NOT NULL,
    -- A pickup card is filled in per destination (its own customers' names and
    -- measurements), so it is attached here rather than on the notification.
    artifact_id UUID REFERENCES document_artifacts(id),
    selected BOOLEAN NOT NULL DEFAULT TRUE,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (
        status IN (
            'draft', 'queued', 'submitting', 'accepted', 'delivered',
            'read', 'failed', 'uncertain', 'cancelled'
        )
    ),
    provider_message_id TEXT UNIQUE,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    claimed_at TIMESTAMPTZ,
    error_message TEXT,
    sent_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(notification_id, normalized_mobile)
);

CREATE INDEX notification_delivery_queue
    ON notification_recipients (next_attempt_at)
    WHERE status = 'queued';

CREATE TABLE notification_attempts (
    id UUID PRIMARY KEY DEFAULT uuidv7(),
    recipient_id UUID NOT NULL REFERENCES notification_recipients(id),
    attempt_number INTEGER NOT NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ,
    outcome TEXT,
    provider_message_id TEXT,
    error_message TEXT,
    UNIQUE(recipient_id, attempt_number)
);

CREATE TABLE whatsapp_webhook_events (
    id BIGSERIAL PRIMARY KEY,
    event_hash TEXT NOT NULL UNIQUE,
    payload JSONB NOT NULL,
    processed BOOLEAN NOT NULL DEFAULT FALSE,
    last_checked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX whatsapp_webhook_pending
    ON whatsapp_webhook_events (id)
    WHERE NOT processed;

-- An unapproved manual preview is not a reminder. Only actual notification
-- requests participate, so imported business records cannot create a backlog.
CREATE VIEW notification_current_requests AS
SELECT DISTINCT ON (r.kind, r.invoice_id, r.repair_id, r.gift_card_id) r.*
FROM notification_requests r
WHERE r.origin = 'business'
   OR EXISTS (SELECT 1 FROM notifications n WHERE n.notification_request_id = r.id AND n.approved_at IS NOT NULL)
ORDER BY r.kind, r.invoice_id, r.repair_id, r.gift_card_id, r.requested_at DESC, r.id DESC;

-- Automatic replies are independent of staff-approved invoice notifications.
CREATE TABLE whatsapp_auto_reply_settings (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    message TEXT NOT NULL DEFAULT '' CHECK (char_length(message) <= 4096),
    cooldown_hours INTEGER NOT NULL DEFAULT 24 CHECK (cooldown_hours BETWEEN 1 AND 168),
    max_per_minute INTEGER NOT NULL DEFAULT 10 CHECK (max_per_minute BETWEEN 1 AND 60),
    updated_by TEXT,
    button JSONB,
    CHECK (button IS NULL OR (
        jsonb_typeof(button) = 'object'
        AND button ?& ARRAY['label', 'url']
        AND jsonb_typeof(button->'label') = 'string'
        AND jsonb_typeof(button->'url') = 'string'
        AND char_length(btrim(button->>'label')) BETWEEN 1 AND 20
        AND char_length(button->>'url') BETWEEN 1 AND 2048
        AND char_length(message) <= 1024
    )),
    CHECK (NOT enabled OR char_length(btrim(message)) > 0)
);
INSERT INTO whatsapp_auto_reply_settings(singleton) VALUES(TRUE);

CREATE TABLE whatsapp_auto_reply_contacts (
    phone_number_id TEXT NOT NULL,
    customer_key TEXT NOT NULL,
    last_attempt_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY(phone_number_id, customer_key)
);

CREATE TABLE whatsapp_auto_replies (
    inbound_message_id TEXT PRIMARY KEY,
    phone_number_id TEXT NOT NULL,
    customer_key TEXT NOT NULL,
    -- The customer's other identifier (their business-scoped user id when
    -- customer_key is the phone number). Cooldowns are recorded and checked
    -- under both, so one person is never treated as two.
    alias_key TEXT,
    destination TEXT NOT NULL,
    destination_field TEXT NOT NULL CHECK (destination_field IN ('to', 'recipient')),
    received_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    status TEXT NOT NULL DEFAULT 'suppressed' CHECK (status IN (
        'suppressed', 'queued', 'submitting', 'accepted', 'delivered', 'read', 'failed',
        'uncertain', 'cancelled'
    )),
    attempted_at TIMESTAMPTZ,
    dispatch_started_at TIMESTAMPTZ,
    provider_message_id TEXT UNIQUE,
    error_message TEXT
);
CREATE UNIQUE INDEX whatsapp_auto_reply_one_pending_contact
    ON whatsapp_auto_replies(phone_number_id, customer_key)
    WHERE status IN ('queued', 'submitting');
CREATE INDEX whatsapp_auto_reply_queue ON whatsapp_auto_replies(created_at)
    WHERE status = 'queued';
CREATE INDEX whatsapp_auto_reply_rate ON whatsapp_auto_replies(dispatch_started_at)
    WHERE dispatch_started_at IS NOT NULL;
CREATE INDEX whatsapp_auto_reply_reservations ON whatsapp_auto_replies(attempted_at)
    WHERE status = 'submitting' AND dispatch_started_at IS NULL;
