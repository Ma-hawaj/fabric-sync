# Invoice PDFs and WhatsApp notifications

Invoices and order readiness are saved independently of notifications. Creation
opens a preview, successful edits offer an updated-invoice resend preview, and
invoice detail/list actions offer **Resend invoice via WhatsApp**. Marking the
last uncollected order ready offers the pickup preview with a filled order-ready
card. Closing or skipping a preview does not undo the saved invoice or readiness.

A pickup notice can also go out **before every order is ready** — for an urgent
garment finished ahead of the rest. **Notify ready orders** on a partially ready
invoice (or **Notify ready for pickup** on a ready order) opens the same preview,
but the card lists only the ready orders' customers and measurements and adds a
**Ready Garments** field ("1 of 3"), only the
buyer and those customers are recipients, and the preview says how many orders are
ready. The early send stays on the Notifications page like any other (a failed
one still needs attention). Marking the remaining orders ready later still raises
the normal full pickup notice.

Marking a repair **Ready** offers the same pickup notification preview. It uses
the existing ready template, identifies the invoice and repaired order, shows
the repair's own outstanding charge, and selects only that order's customer.
It works after the original order has been collected, without marking other
orders ready. **Notify ready for pickup** on a ready repair reopens the preview.
Closing it leaves the repair ready; Send queues delivery through the existing
worker. Reopening, cancelling, collecting, or changing the repair or recipient
invalidates an unsent preview. Customer notification preferences still apply.

A premade item's repair is announced the same way, but under its own `REP-`
invoice, since it has no order: the message and card name the `REP-` number.

## Production and pickup locations

The production branch is the physical location where a garment is made. It is
selected per order as **Made at** / **Production Location**. The invoice's pickup
branch is where the customer collects the finished garment. A single location
can serve both purposes.

Readiness requires an explicitly assigned production location and a pickup
branch so it can determine whether the garment must move between locations.
If they differ, the delivery stage must record delivery to the pickup branch.
If they match, no transfer is needed. Production stages and repairs must also
be complete, and staff must confirm the garment is physically at the pickup
branch. An inferred stock location is a suggestion until assigned to the order.

Collection is a separate action from readiness: it records that the customer
has taken the garment. The database and API use `collected`, `collectedAt`,
`lastCollectedAt`, and `/collect` consistently.

## Database setup

The migrations are an ordered fresh-database baseline; see
[the migration guide](../backend/migrations/README.md). Notification fields are
declared directly in the core tables, with notification storage, readiness and
revision triggers, and list indexes in separate migrations.

All invoice customers are selected by default. The server parses numbers using
`WHATSAPP_DEFAULT_REGION` and groups them by E.164 mobile, so local and
international representations of a shared number receive one notification.
The preview lists the customers sharing each destination. Invalid numbers and
disabled WhatsApp update preferences appear as exclusions; a disabled customer
sharing a mobile blocks that destination. Preferences can be changed on the
customer form and saved with the name and mobile number using **Save**.
Changing the checkbox or cancelling the form does not persist the preference.
The preference defaults to enabled for new customers and is independent of
marketing messages.

### Sending to another number

**Send to another number** in the preview adds a number that isn't the
customer's, for invoice, pickup, and repair messages alike
(`POST /notifications/:id/recipients`). It is added beside the customers; untick
them to send only to the other number. The number is normalized the same way,
appears as **Other number** in the preview and delivery history, and applies to
that preview only: no customer record changes, and a refreshed preview or a
later resend starts from the invoice's customers again. A number excluded on
the preview because its customer disabled WhatsApp updates is refused.
A number that is typed but not added blocks Send, so it can't be missed.

## PDF rendering

Run `docker compose up -d document-renderer` and set
`DOCUMENT_RENDERER_URL=http://localhost:53000` in the backend's environment for
local development. The production compose file supplies the internal URL.

The pinned Gotenberg 8.38.0 image includes Noto Sans Arabic. Its browser cannot
fetch remote HTTP assets; invoice HTML, designs, logo, and QR are self-contained.
Its deny list also retains Gotenberg's default restriction on file URLs outside
`/tmp/`, alongside the HTTP(S) restriction.
The backend allows two simultaneous conversions, a 45-second HTTP timeout, and
a 20 MB PDF limit. It stores generated PDFs privately in Postgres with an input
fingerprint, byte count, and SHA-256. Preview/download/upload use those stored
bytes. Approval never regenerates an attachment.

Design labels and images are resolved from the current design catalog when the
HTML is prepared. A catalog change invalidates an older preview; the original
stored PDF remains available in its notification history.

Keep `DOCUMENT_RENDERER_PROFILE` aligned with the pinned image and fonts. Change
it when their rendering behavior changes so cached PDFs are not silently reused
under a different renderer. Back up document artifacts with the database.

## Sender setup

Configure a Meta WhatsApp Business sender using the variables in
`backend/.env.example`. For local `cargo run`, copy that file to `backend/.env`.
The root `.env.example` contains compose infrastructure settings only, including
the renderer's published port. For production compose, supply the backend runtime
variables through the deployment environment; the compose file passes them into
the app container. Printed-document timezone configuration stays in
`backend/.env.example`; standalone runs read it from `backend/.env`.
Set `WHATSAPP_DELIVERY_ENABLED=true` only when the sender and approved templates
are available. Unconfigured delivery never reports simulated success. PDF
previews and invoice work are available independently of delivery configuration.

Register these utility templates in the configured language. The default is
`en_US`; the invoice PDF itself is bilingual. To use another approved language
or wording, set the template name, language, and exact body together. The body
shown in the preview must match the approved template, including punctuation,
footer, and buttons. The initial templates have no footer or buttons and **no
variables**: the attached PDF or generated card carries the customer, reference,
balance and date. A configured body containing `{{` is rejected rather than sent
with placeholders, and the message payload contains no body parameters. Templates
previously registered with numbered or named variables must be replaced with
variable-free templates before switching to this version.

| Template                 | Header       | Exact default body                                                        |
| ------------------------ | ------------ | ------------------------------------------------------------------------- |
| `invoice_document_v1`    | Document/PDF | `Your invoice is attached.`                                               |
| `invoice_ready_image_v1` | Image/JPEG   | `Your order is ready for pickup. The attached card has the details.`      |
| `gift_card_image_v1`     | Image/JPEG   | `Your gift card is attached. It includes the code and available balance.` |

Gift card codes are generated by the server when issued directly or sold on an
invoice. Codes use 12 random characters in three groups, for example
`GC-7KMP-4RWT-9DXH`, omitting `0`, `O`, `1`, and `I` to reduce typing mistakes.
At checkout, staff can enter the 12 characters without the `GC` prefix, spaces,
or dashes; matching is case-insensitive. The form fills in the stored code once
it finds the card. All entries are normalized to this format before lookup,
redemption, and duplicate-card validation. A database uniqueness constraint and
automatic retries handle generated-code collisions.

Each card requires a recipient phone number; **Bought for** is
optional and separate from the buyer. Staff can correct these details through
**Edit recipient** on the Gift Cards page. Codes and balances
cannot be changed there.

Choose **Send via WhatsApp** on a gift card to preview the destination and exact
message, then approve Send. A branded 1080×1920 portrait JPEG shows the available
balance, expiry, redeemable code, and a QR code containing the same code. The
preview includes the exact image to approve and a JPEG download link. **Download
image** on the Gift Cards list also works independently of WhatsApp setup and
does not require a saved recipient number. Voided, expired, and fully redeemed
cards are labelled accordingly.

When an invoice sells gift cards, saving it opens each card's recipient, JPEG,
and message preview in turn. Choose **Send via WhatsApp** to queue that card or
**Skip** to continue to the next one. The invoice notification preview follows
after the gift cards. Each card goes to its own saved recipient number, separate
from the invoice's customers. A send failure keeps the saved invoice and the
current preview open for retry; it does not create the invoice again. Skipped
cards remain available to send later from Gift Cards. Editing an invoice keeps
the updated-invoice notification flow and does not prompt to resend its cards.

Gift cards use one rendering path: the bundled designer artwork at
`backend/assets/gift-card/artwork.png`, embedded in the backend binary, with live
values overlaid by `backend/templates/gift-card.svg`. The artwork supplies all fixed
branding, wording, labels, and footer. Only the balance/currency or
denomination name, code, expiry, the recipient's name, QR, and status are drawn on top. Gift cards
issued for 20, 30, and 40 or more display Bronze, Silver, and Premium
respectively, based on their original amount. Other amounts show the remaining
numeric balance. The recipient's name (the card's "bought for" name), when
recorded, is centred above "a special gift just for you!" and shrinks to fit;
the buyer's name never appears on the image. The larger code and expiry sit below their labels,
with the full code on one line. The entire source image is fitted to the
portrait canvas, with no added mask, fade, crop, or branding override. See
`backend/assets/gift-card/README.md`.

`GIFT_CARD_ARTWORK_PATH` optionally selects a replacement image available to the
server; an explicitly configured missing or invalid file reports an error.
Blank uses the bundled designer artwork. The renderer needs no system fonts, PDF
renderer, or external image service. `COMPANY_*` settings continue to supply
invoice and notification-message branding; the gift card's fixed branding comes
from its image. Previously approved deliveries retain their original immutable
JPEG bytes.

The JPEG is attached as the WhatsApp template's image header; the code and balance
are printed on it since the message body has no variables. It does not attach the
buyer's invoice. The
approved template must have an **IMAGE** header; a text-only gift card template
cannot receive the image. Set `WHATSAPP_GIFT_CARD_TEMPLATE` and
`WHATSAPP_GIFT_CARD_BODY` to the approved gift card template and exact wording.
Delivery uses the existing sender configuration and signed status webhook.
Approval stores the exact JPEG bytes, filename, and SHA-256 in the shared
`document_artifacts` table. Invoice PDFs and gift-card JPEGs use the same
`notifications`, `notification_recipients`, and `notification_attempts` records,
worker, retry policy, lease recovery, and webhook status handling. The worker
checks attachment integrity before upload. Each gift-card approval freezes a
new JPEG attachment. The preview version includes the image hash, and retries
upload the same approved bytes. A failed image upload never submits a message.
The gift card list refreshes delivery status every ten seconds while open.
Accepted means the provider accepted the message; delivered/read require a
provider callback. Errors remain visible beside the status.

Approval queues a durable send; retries of the same approval request are
idempotent. Known transient errors retry with bounded backoff. Interrupted or
unknown submissions become uncertain and require checking delivery before an
explicit resend. Recipient, balance, expiry, or active-status changes cancel
unstarted sends. Once a gift card has any approved delivery history, the invoice
that sold it cannot be rebuilt, preserving the distributed code and delivery
audit. Recipient details can still be corrected from Gift Cards.

### Order-ready cards

Pickup and repair-ready notices use the same rendering pipeline as gift cards. A
bundled designer image at `backend/assets/ready/artwork.jpeg` supplies all fixed
branding, wording, labels, and footer; `backend/templates/ready-card.svg` draws
the live values onto the five dotted fields, right-aligned under their labels
(customer, receipt and measurement in the right column; balance and date in the
left). The result is a 1080×1920 portrait JPEG, the source image's aspect ratio,
with no system fonts or external renderer. The designer image is the white-thobe
"كشختك جاهزة!" artwork; its working-hours block is fixed artwork, not a live
value.

The fields are the customer name(s), the receipt (`INV-<number>`, or `ORD-<number>`
for a repair), the measurement number (`C-<customer>-<nnn>`), the outstanding
balance with BHD, and the date in the configured timezone. A repair card uses the
repaired garment's customer and measurement, its own outstanding charge, and the
completion date. When one invoice has several customers or measurements, their
values are deduplicated and joined on one line rather than split across separate
cards; long lists are shortened to fit the field. The fixed text, labels and
branding are never redrawn from configuration.

`READY_ARTWORK_PATH` optionally selects a replacement image available to the
server; a configured missing or invalid file is a rendering error. Blank uses the
bundled artwork. Changing artwork changes the preview fingerprint, so previously
approved previews cannot be reused silently. Preview shows the exact card and a
download link; approval freezes its JPEG bytes, SHA-256, and filename in
`document_artifacts` as an invoice-linked artifact. The worker uploads those
bytes as the WhatsApp template's image header after an integrity check, and a
failed upload never submits a message. Invoice PDF attachments are unchanged.

The ready template must have an **IMAGE** header; a text-only pickup template
cannot receive the card. Set `WHATSAPP_READY_TEMPLATE` and `WHATSAPP_READY_BODY`
to the approved image template and its exact wording. The body has no variables;
the reference, pickup branch, balance and date are printed on the card.

### English and Arabic in one message

The message body can contain both English and Arabic, with line breaks between
the two languages. Both appear in the same preview and are approved and sent
as one message. The invoice PDF remains bilingual.

Use the following as proposed bodies when submitting your templates to Meta.
The exact bilingual wording must be approved before delivery, as required by
[WhatsApp's template policy](https://business.whatsapp.com/policy/).

Invoice template `invoice_document_bilingual_v1`, with a Document/PDF header:

```text
Your invoice is attached.
فاتورتكم مرفقة.
```

Pickup template `invoice_ready_bilingual_v1`, with an IMAGE header for the
generated card:

```text
Your order is ready for pickup.
طلبكم جاهز للاستلام.
```

Neither template has variables. The reference, branch, balance and date are on
the attached PDF or ready card instead of in the message.

After approval, set the names and exact bodies in `backend/.env` or your
deployment environment. This example assumes both templates are approved under
the `ar` language code; use their actual approved code if different:

```dotenv
WHATSAPP_TEMPLATE_LANGUAGE=ar
WHATSAPP_INVOICE_TEMPLATE=invoice_document_bilingual_v1
WHATSAPP_READY_TEMPLATE=invoice_ready_bilingual_v1
WHATSAPP_INVOICE_BODY="Your invoice is attached.\nفاتورتكم مرفقة."
WHATSAPP_READY_BODY="Your order is ready for pickup.\nطلبكم جاهز للاستلام."
```

Double-quoted `.env` values turn `\n` into line breaks. For a deployment's
environment editor, enter the body with actual line breaks. The language code
selects one approved template variant; the bilingual text is written explicitly
in that variant's body. Configure both templates with the same language code,
which is shared by invoice and pickup notifications.

The generic invoice document wording is used for creation, edits, and explicit
resends. Set `WHATSAPP_INVOICE_BODY` / `WHATSAPP_READY_BODY` to the exact approved
wording if it differs. Approved template messages are used even outside the
24-hour customer-service window. Document media is uploaded only after approval.

Configure Meta's webhook at `https://YOUR_APP/api/webhooks/whatsapp`, with
`WHATSAPP_VERIFY_TOKEN` for the verification challenge and
`WHATSAPP_APP_SECRET` for raw-body HMAC verification. Subscribe to message
statuses. These routes authenticate Meta rather than staff OAuth tokens.

## Automatic replies on a separate notification number

A dedicated Cloud API number can send notifications while staff keep using the
shop's main WhatsApp Business number. Coexistence is not needed for that setup.
Customers can still reply to the notification number.

Managers and admins can open **Notifications → Automatic reply** to configure:

- **Enable automatic replies**, initially off.
- **Reply message**, up to 4,096 characters. Include the shop's main number or a
  contact link; no number or business-specific wording is inserted automatically.
- **Add button**, optionally attach a link with an editable label and destination.
  Use a complete HTTP/HTTPS URL, such as `https://wa.me/97333112233` for the shop's
  main WhatsApp number, or a website URL. **Remove button** returns to a text-only
  reply. WhatsApp's free-form CTA URL format supports one link button per message,
  labels up to 20 characters, and body text up to 1,024 characters when a button
  is attached. Invalid settings are rejected before saving; text is never truncated.
- **Hours between replies per customer**, initially 24; allowed range 1–168.
- **Maximum replies per minute**, initially 10 across all workers; allowed range 1–60.

For example: “This number sends automated notifications. For assistance, please
WhatsApp our shop at +973 YOUR_NUMBER.” Replace the example before enabling it.
The saved text and optional button are sent as a single free-form response to an
incoming customer message; it does not require a template. Existing invoice and gift-card sends still use
approved previews and templates. Automatic replies are separately authorized by
the enabled settings and do not create invoice notifications or change invoices.
Adding a button does not send an extra message or bypass the cooldown or overall
rate limit. Button settings are frozen when the worker claims a reply, along with
the message text. **Turn off now** preserves the saved button configuration.

Settings are stored in PostgreSQL and take effect without a restart. **Turn off
now** works even with unsaved form edits and cancels every waiting reply. A reply
whose submission has already started may still arrive. The existing
`WHATSAPP_DELIVERY_ENABLED=false` also disables all sending (restart required for
environment-variable changes). Configure the sender, access token, signed webhook,
and delivery before enabling automatic replies. Subscribe to Meta's **messages**
webhook field, which carries incoming messages and delivery statuses.

Replies run in a durable queue outside the webhook request. Message IDs prevent
duplicates even if Meta retries the same message in a different webhook envelope.
Per-customer cooldowns and the rolling one-minute cap count submission attempts,
including failed or uncertain attempts (except attempts that provably sent
nothing, below), and survive restarts and multiple workers. A customer is keyed on
their phone number when Meta sends one, with their business-scoped user ID kept
as an alias, so either identifier finds the same cooldown.
Only one reply per customer can wait or submit at once. Excess customers wait
behind the overall limit; excess messages from the same customer are suppressed.
Increasing a cooldown also applies to waiting replies.

Only supported incoming customer messages for the configured sender trigger a
reply. Status events, reactions, system messages, unsupported messages, messages
from the sender itself, and coexistence/history echoes do not. Username-only
customers can receive replies using Meta's business-scoped user ID. Messages older
than 23 hours are ignored, and waiting replies expire at the same age to leave a
margin inside Meta's 24-hour service window. Messages seen while disabled are
remembered and are not replayed when re-enabled.

Each automatic reply is submitted at most once. Timeouts, missing message IDs,
and interrupted workers are marked **uncertain** and never retried automatically,
because Meta may have received the message. Failed attempts also retain the
cooldown, except when nothing can have been sent: the connection to Meta was
never made (refused, DNS failure), or Meta refused it with a rate limit (429).
A server error (5xx) keeps the cooldown, since Meta may already have accepted
the message. Those attempts are marked **failed**, are not resent, and release
the customer's cooldown so their next message gets a reply. A worker that stops
after claiming a reply but before submitting it sent nothing; that reply is
marked **cancelled**. Meta's later delivered, read, and failed
statuses are recorded on the reply. Turning replies off cancels waiting replies
and any reply claimed but not yet submitted. Failures are logged without message
contents. Queue/attempt records
are kept for `WHATSAPP_WEBHOOK_RETENTION_DAYS` (at least eight days); inactive
cooldown records expire after eight days. This feature redirects replies; it
does not provide an inbox or forward customer messages to the shop's main number.

## Delivery and resending

### Notifications attention queue

The **Notifications** workspace page opens on **Needs attention**, ordered by
the oldest outstanding item. Its sidebar badge counts all outstanding invoice
and pickup messages, independently of pagination or table filters. The page
refreshes every 30 seconds and has a manual Refresh action.

Every row has an explicit **Notification type**: **Invoice send**, **Ready**,
**Repair ready**, or **Gift card**. Repair notices reuse the existing repair-ready
preview flow, carrying the repair ID through preparation, refreshing, and
resending. The server and preview reject a different repair context before
sending.

Invoice, pickup, and repair reminders come from specific application actions:
creating or explicitly editing an invoice, confirming pickup readiness, and
completing a repair. These actions persist a notification request in the same
transaction as the change. Gift card issuance creates a request for that card,
including cards sold on invoices and replacement cards. Requests are immutable:
each new action adds a row, preserving every older request and its sends.
The queue compares request identities independently of the broader revision
counter used for preview safety.
Customer and catalog edits, payments, production progress, internal repair edits,
and other incidental writes do not create another notification request.

Existing invoices and repairs are not backfilled when tracking starts, and
ingestion does not create requests. Historical imports therefore do not create
an unsent backlog. A subsequent live invoice edit, pickup confirmation, or repair
completion on an imported invoice creates only the relevant new reminder.
Actual approved attempts, including failed historical sends, remain visible.
Untracked gift cards also create no historical backlog.

Every send uses the mandatory `notifications.notification_request_id` foreign
key to its request. Composite foreign keys prevent a send from
linking to a request for a different invoice or gift card. The request identity is separate from
client retry/idempotency tokens and from the immutable content snapshot.

The attention queue starts from `notification_current_requests`, joins the
relevant business record for eligibility and display, and aggregates only linked
sends. It does not infer notification work from invoices, repairs, or gift cards
that happen to exist. A current request without a send remains outstanding;
an earlier request's delivery result is shown separately as previous history.

The query selects the latest sent request for each notification context as a
set, then joins its recipient results. Customer aggregates are computed once,
and current-request filters can reach the source view. This avoids rebuilding
delivery history for each outstanding request. A partial index on gift-card
invoice lines supports the original-sale lookup without scanning all lines.

```mermaid
flowchart LR
  Request[Notification request] --> Notification[Approved send]
  Notification --> Recipient[Recipient delivery]
  Recipient --> Attempt[Provider attempts]
  Notification --> Attachment[Optional PDF or JPEG]
```

Manual sending on an untracked invoice creates a request for its preview. That
manual request stays out of the attention queue if the preview is abandoned;
it becomes actionable only when an approved send exists. Gift card previewing
is read-only, and a manual parent is created at approval if needed. Resends reuse
the current request and retain their own approval and delivery records. A newer
business action creates a new request. Approval and worker preflight reject an
older request even if its content hash still matches.

When a new notification action supersedes an approved message, the row returns
to **Not sent** and **Needs attention**, labelled **Updated version not sent**.
The previous version's delivery result appears separately beneath it and in the
review panel; its delivered or accepted recipients do not count toward the new
request. Selective resends for the same request preserve unresolved destinations
even when incidental data changes require a fresh preview.
Opening, abandoning, or skipping a preview does not clear the outstanding
request. A new approval queues the current content, and the previous sends remain
in history. Late delivery callbacks for older content do not change the current
version's result. An uncertain previous delivery still requires checking before
opening the updated preview.

Completed repairs awaiting a notice appear separately, including repairs of
already-collected orders. Each repair has its own latest send and completion
cycle; one repair's message cannot overwrite another repair or the original
invoice pickup status. Reopening, receiving, opting out, and order closure remove
obsolete repair work from attention. Repair records link to their order (a
premade item's to its repair invoice) and
show the repair reason. Invoice history and resend validation use the same
separation. Queue identity comes from the request foreign key; message snapshots
remain frozen content, without extra queue metadata or required fields in the
repair workflow's snapshot constructors.

Gift cards use their own card code as the reference and open the existing
gift-card preview. The queue includes cards without a linked invoice and
keeps multiple cards on one invoice separate. Tracked active cards with balance
that have not expired appear as outstanding until a send is approved; failed,
uncertain, cancelled, and overdue queued gift-card deliveries join the same
attention count as invoice/pickup notices. Inactive, spent, and expired cards
do not create outstanding work, while their recorded outcomes remain in History.

- **Not sent** includes outstanding requests without an approved invoice send,
  cancelled deliveries, and pickup-ready invoices without a notice for their
  current request. Skipped, closed, and abandoned previews do not
  count as sends. Walk-in invoices without a customer and customers who have
  disabled notifications do not create new obligations.
- **Failed** includes partial failures. The recipient review shows each
  destination's latest outcome across sends for the same request, so
  resending to one recipient cannot hide another recipient's failure.
- **Check delivery** identifies uncertain submissions. Staff must confirm they
  checked delivery before opening the resend preview.
- **Waiting too long** identifies messages still queued/submitting 30 minutes
  after approval. They may be waiting for automatic retries; this view offers
  review rather than a new send.
- **History** shows the latest invoice, pickup, repair, and gift-card outcomes that do not currently
  require action, including queued and provider-accepted messages. Accepted is
  distinct from delivered. Per-version/send history remains on the invoice.

Pickup notices are actionable only for pickup invoices currently ready, with
new readiness generations requiring a new notice. Collection, reopening, and
opting out remove obsolete pickup work from the attention count. Sending from
this page always opens the shared preview/approval flow; viewing the queue
never prepares or submits a message. Sales, managers, and administrators can
access it under the existing notification permissions.

### Delivery history

Send commits the approved recipient selection and queues one delivery per
unique mobile. A Postgres-backed worker claims jobs across application
instances. Notification history distinguishes queued, provider-accepted,
delivered/read, failed, and uncertain results. Accepted does not mean delivered.
The invoice page shows the latest invoice and pickup notification statuses;
**View history** expands one entry per approved content version. Resending
unchanged content updates that entry's latest status and send count. Its
**Delivery details** retains every approved send, with recipient results under
each send. Earlier versions are read-only; resend is available from the latest
invoice and pickup entries and always previews the current invoice content.
The server rejects older resend links and a preview superseded by another send.
Opening, changing recipients, refreshing, or closing a preview adds no delivery
history. The history timestamp is the latest Send approval for that version.
The page loads the 100 most recent versions and always includes the latest
invoice and pickup entries, so a long history cannot hide either status.

Known transient failures retry the same approved payload with bounded backoff,
respecting `Retry-After` (up to 24 hours). `NOTIFICATION_MAX_ATTEMPTS` defaults
to five and supports 1–10 attempts. An interrupted message submission or an expired worker
lease is marked uncertain and is not automatically replayed: check delivery
before approving an explicit resend. Other accepted destinations are not
repeated when one destination fails. Each approved resend retains its own
delivery identity internally so late provider callbacks and retries cannot
overwrite a different send's results. The invoice page groups those sends under
their request and content version instead of adding a new history entry for each
resend. A new request remains a separate history entry even if its content is
identical to an earlier action.

Changes to invoice content, payment, recipients, or pickup readiness make old
previews stale. Refresh and approve the current version. Reopening production
prevents an unstarted pickup notice from being sent. An external send already
in progress cannot be recalled.

Previews are temporary database rows so approval can verify the exact text,
recipients, and PDF shown. Closing a preview deletes its unapproved row and
recipient selections. Unchanged PDFs are reused from a short cache. Hourly
maintenance deletes abandoned previews after `NOTIFICATION_DRAFT_RETENTION_DAYS`
(default 1), and never-approved stale/cancelled previews. It removes unreferenced
PDFs older than `DOCUMENT_ORPHAN_RETENTION_DAYS` (default 1), and webhook payloads
older than `WHATSAPP_WEBHOOK_RETENTION_DAYS` (default 90). Approved sends and their
artifacts remain available, even if delivery later becomes stale or cancelled.
Include these retained documents in database backups. Preview disposal never
cancels or deletes an approved send.

## Verification

The backend has real-Postgres tests for readiness, bulk rollback, simultaneous
confirmations, duplicate mobiles, approval/version checks, artifact reuse,
worker claiming/retries, uncertain outcomes, and webhook ordering. Run with
Postgres 18 and `DATABASE_URL` pointing to a dedicated test database; SQLx
creates isolated databases for integration tests.

The real-renderer test is separate:

```sh
DOCUMENT_RENDERER_TEST_URL=http://localhost:53000 \
DOCUMENT_RENDERER_TEST_OUTPUT=/tmp/fabric-sync-invoice.pdf \
cargo test real_chromium -- --ignored
```

The document CI job also checks that long invoices retain readable text across
multiple pages, repeat the invoice reference with the correct current and total
page numbers on every page, show `BHD 3000.000` beside `Balance due` for the
30-order unpaid fixture, and embed the Arabic font.
Provider tests use controlled local HTTP servers and
never contact Meta. Actual delivery still needs a staging smoke test with the
configured approved templates and a designated test recipient.

### Verified locally on 21 October 2026

- Backend: 235 tests passed, including temporary-preview disposal, approval races,
  cleanup, grouping resends by version, rejecting older resend links, and retaining
  both latest statuses in long histories. Formatting, compilation,
  fresh migrations, and `cargo sqlx prepare --check` passed.
- Frontend: 297 tests across 43 files passed; lint, formatting, and production
  build passed. Tests cover explicit approval, recipient grouping/selection,
  stale previews, successful/failed edits, skipping, and the separate resend
  button. A readiness transition preserves the open preview and its recipient
  selection without preparing it again. Closed and late-arriving previews are
  discarded; older sends and recipient delivery details expand on demand.
  Notification queries and mutations use separate hook files, and the touched
  screens use named React imports.
- Real Chromium (verified on 20 October): rendered a two-page A4 bilingual invoice with embedded
  Noto Sans Arabic fonts. The renderer test passed separately from the default
  backend suite.
- Local and production compose configurations validated. No deployment or real
  WhatsApp send was performed.
- The root env example contains only compose inputs. The production-configured
  renderer rejects HTTP(S) URLs and the URL route rejects local-file navigation;
  self-contained invoice conversion still passes with the file deny rule retained.
- The branch was rebased onto `ebd1b8a`, including the dynamic design catalog.
  The catalog integration test checks invalidation after a label change while
  retaining the original PDF.
- `tsc --noEmit` still reports 55 existing errors. Comparison with base revision
  `ebd1b8a` found the same errors; no new TypeScript errors were introduced.
