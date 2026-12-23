# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Fabric Sync: a Rust (Axum) API backend and a React (TanStack Start) frontend for a tailoring/textile business — customers, measurements, materials and their stock, locations, invoices, and orders. Backend and frontend are independent projects (`backend/`, `frontend/`) with separate CI workflows, deployed/run separately.

## Commands

### Backend (`cd backend`)

```bash
cargo run                    # run the server (reads config from env, see below)
cargo fmt --check            # formatting check (CI-enforced)
cargo check --all-targets
cargo test --all-targets
```

Local infra (Postgres + Zitadel OIDC issuer) via `docker-compose.yml` at repo root:

```bash
cp .env.example .env
docker compose up -d --wait
```

Postgres is pinned to **18+** (`POSTGRES_IMAGE` in `.env`/`.env.example`, and `postgres:18-alpine` in `.github/workflows/backend.yml`) — this is a hard requirement, not just the latest-available tag: schema id defaults use the native `uuidv7()` function, which only exists in Postgres 18+. The compose volume mount is `postgres-data:/var/lib/postgresql` (the whole data dir, not `.../data`) because the official image changed its on-disk layout starting in 18 to support `pg_upgrade --link`; mounting at the old `.../data` path makes 18+ images refuse to start. Bumping the Postgres image tag again always needs a fresh volume (`docker compose down && docker volume rm fabric-sync_postgres-data`) since minor/major version jumps aren't in-place compatible — remember this also resets local Zitadel state, since it shares the same Postgres instance.

Migrations live in `backend/migrations` and run automatically at startup (`sqlx::migrate!` in `main.rs`). The fresh-database baseline is split into core schema, notification schema, readiness/revision triggers, and list indexes; see `backend/migrations/README.md`.

`sqlx::query!`/`query_as!` macros check queries against a real schema at **compile time**, using either a live `DATABASE_URL` or the committed offline cache at `backend/.sqlx`. After adding/changing a query, regenerate and commit the cache:

```bash
cargo sqlx prepare
```

`cargo sqlx prepare --check` runs in CI and fails if `backend/.sqlx` is stale — regenerate it any time a query changes, not just when tests fail.

Sample data for local work lives in `backend/seeds/dev_seed.sql` and is loaded at startup by `SEED_DEV_DATA=true cargo run` (locations, materials, products, customers with repeat measurement visits, invoices across every payment state, gift cards, and twelve orders spread across the tracking checklist with four repairs and a few stage assignments). It only runs against a database with no customers yet — `seed::run` guards on that, so repeated runs are safe and it can never touch real rows. The script is executed with `sqlx::raw_sql`, **not** the `query!` macros, deliberately: `raw_sql` is unchecked, so the seed contributes nothing to `backend/.sqlx` and can't break `cargo sqlx prepare --check`. The backend reads the flag off the process env (`backend/.env` via `dotenvy` when running locally — copy `backend/.env.example` there); the root `.env` is for docker compose only.

### Frontend (`cd frontend`)

Package manager is **pnpm** (see `frontend/pnpm-lock.yaml`, `frontend/pnpm-workspace.yaml`, and CI) even though the root README says `npm` — use pnpm.

```bash
pnpm install
pnpm run dev          # vite dev server on :3000
pnpm run build
pnpm run check        # prettier --check .
pnpm run format       # prettier --write . && eslint --fix
pnpm run lint         # eslint
pnpm run test         # vitest run
pnpm exec vitest run <path/to/file.test.ts>   # single test file
```

Routes under `src/routes` are file-based (TanStack Router); `src/routeTree.gen.ts` is generated — don't hand-edit it (`pnpm run generate-routes` / `tsr generate` regenerates it, and the vite plugin also regenerates on dev/build).

API calls are same-origin in dev: `VITE_API_BASE_URL=/api` (see `frontend/.env.example`) sends every `apiClient` call through the Vite dev-server proxy (`/api` → the backend as-is, since the backend serves the API nested under `/api`; `BACKEND_URL` in `frontend/vite.config.ts` sets the target, default `http://localhost:8000`), so frontend and backend share one URL with no CORS involved. The IdP is hit directly: `VITE_OIDC_AUTHORITY=http://localhost:8080` (Zitadel serves discovery at the instance root, no per-provider path). Bypass the API proxy with a direct URL when needed:

```bash
VITE_API_BASE_URL=http://localhost:8000 pnpm run dev
```

## Backend architecture

Invoice notifications use `features/notifications` with mandatory draft approval,
immutable PDF artifacts, normalized unique mobile destinations, a durable worker,
and signed Meta status webhooks. Order readiness logic is in `orders/readiness.rs`
with queries in `orders/readiness_repository.rs`. The private Gotenberg service
in compose renders invoice PDFs; `DOCUMENT_RENDERER_PROFILE` must change with
renderer/font changes. Operational setup is in `docs/whatsapp-notifications.md`.
Delivery defaults off until a sender and the exact approved templates are
configured. Never send test notifications to real customers; provider tests use
local HTTP mocks and Chromium verification uses a dedicated test database.

- **Feature-module layout**: each domain feature lives under `backend/src/features/<name>/` with `routes.rs` (axum `Router`), `handlers.rs` (extract request data, call service), `service.rs` (business logic), `repository.rs` (sqlx queries), `types.rs` (DTOs). Follow this layering for new features — don't put query logic in handlers or business logic in repository.
- `app.rs` merges each feature's router (health, customers, materials, locations, invoices, orders) and applies `CorsLayer` (permissive `Any` origin/methods/headers — the frontend origin is never known at compile time and auth is bearer-token rather than cookie based) then `TraceLayer`, onto `AppState`.
- `AppState` (`state.rs`) holds `Config`, the `PgPool`, and `TokenIntrospection`, and is the single piece of shared state injected into handlers via axum's `State` extractor.
- **Auth**: `auth.rs` implements OAuth2/OIDC token introspection (`TokenIntrospection::discover` does OIDC discovery or uses `OAUTH_INTROSPECTION_URL` directly; `require_auth` is an axum middleware that validates the bearer token, enforces the shared method/path role policy (`frontend/src/lib/access-policy.json`), and inserts `AuthenticatedUser` as a request extension). `require_auth` is wired into `app.rs` via `.route_layer(middleware::from_fn_with_state(state.clone(), auth::require_auth))` on every domain feature router (`customers`, `materials`, `locations`, `invoices`, `orders`, `products`, `gift_cards`) — only `health` is unguarded. Adding a new feature router means adding this same `.route_layer(...)` call, not inventing a new mechanism. A missing/invalid bearer token returns 401 via `AppError::Unauthorized`, not a bare status code.
- **Errors**: all fallible backend code returns `Result<_, AppError>` (`error.rs`), a single enum with one `IntoResponse` impl. Variants: `Auth` (500, boot-time OIDC-discovery failure only), `Unauthorized` (401, per-request auth failures from `require_auth`), `Io`, `Sqlx`, `Migration` (all 500), `NotFound` (404), `Conflict` (409), `BadRequest` (400), `Forbidden` (403). Add new variants there rather than converting to strings/status codes ad hoc in handlers.
- **Postgres error codes map to HTTP automatically** in `From<sqlx::Error>`: SQLSTATE `23505` (unique_violation) becomes a 409 `Conflict`, `23503` (foreign_key_violation) becomes a 400 `BadRequest`. Leaning on a database constraint therefore gives you the right status for free — `branch.name`'s `UNIQUE` is what makes a duplicate location name a 409 rather than a 500, with no handler code involved.
- Config (`config.rs`) is read once from env vars at startup into a plain struct (`Config::from_env()`); there's no config file or hot-reload — add new settings as additional env-var-backed fields.

## Frontend architecture

- **Feature-module layout** mirrors the backend: `src/features/<name>/` contains `<name>.tsx` (list page), `components/`, `hooks/`, `types/`, and — where the feature needs them — `lib/` (zod schemas, pricing helpers) and `data/` (static option lists). Form pages sit at the feature root next to the list page (`customer-form.tsx`, `invoice-form.tsx`, `inventory-form.tsx`, `location-form.tsx`). Routes in `src/routes` are thin — they wire a route path to a feature page component.
- **Data fetching is real, not mocked**, via `axios`. `src/lib/api.ts` exports `apiClient` (an `axios.create({ baseURL: apiBaseUrl })` instance) and `ApiError`; every hook under `src/features/*/hooks/` calls `apiClient.get/post/patch` against a path (no `apiBaseUrl` string-templating in hook bodies) — there are no hardcoded arrays or artificial delays left anywhere. A request interceptor attaches `Authorization: Bearer <token>` (via `getAccessToken()` in `src/lib/oidc.ts`) to every call; a response interceptor normalizes every HTTP-level failure to `ApiError` (carrying `.status`), so hooks don't write their own try/catch just to get a status to branch on. The one exception is `use-gift-card-by-code.ts`, which still catches to turn a 404 into a `null` result (a miss is a valid answer there, not an error).
- **TanStack Query setup**: a single `QueryClient` is created once in `main.tsx` and passed both to `QueryClientProvider` (for component-level `useQuery`/`useMutation`) and into the router's context (`router.tsx`/`main.tsx`'s `<App>`) so route `loader`s can also use it (e.g. `context.queryClient.ensureQueryData(...)`). There's no central query-key or query-options registry — each feature hook defines its own `queryKey`/`queryFn`/`staleTime` inline and is the unit other components import (e.g. `customers.tsx` calls `useCustomers()`); follow that per-feature-hook pattern for new data, and keep `staleTime` explicit (every existing hook uses 5 minutes) rather than relying on the default.
- **Query keys are flat and sometimes shared across features**: `['customers']`, `['orders']`, `['invoices']`, `['locations']`, and `['materials']` — the last used by both `inventory/hooks/use-inventory.ts` and `invoices/hooks/use-materials.ts`, which keep separate `Material` types over the same endpoint. Keys are unparameterized on purpose; filtering happens client-side (see the locations section below), which also keeps `setQueryData`-based tests simple.
- **Mutation hooks** live beside the query hooks and follow one of two cache strategies. Patch the cache with `setQueryData` when the endpoint returns the affected entity (`use-create-customer.ts`, `use-add-stock.ts`, `use-create-location.ts`, `use-update-location.ts`); invalidate when one write touches several lists (`use-create-invoice.ts` invalidates `['customers']`, `['invoices']`, and `['orders']`). Prefix a floating invalidate with `void` — eslint's `no-floating-promises` is on.
- **Auth is real OIDC** (Authorization Code + PKCE via `react-oidc-context`/`oidc-client-ts`, generic/OIDC-standard — Zitadel locally, but not hardcoded to it). `src/lib/oidc.ts` holds the `UserManager` (config from `VITE_OIDC_*` env vars, token in `sessionStorage`) and `getAccessToken()`. `src/lib/auth.tsx`'s `AuthProvider` wraps `react-oidc-context`'s provider and adapts its state to the app's `AuthState` shape (`isAuthenticated`, `isLoading`, `user`, `signIn`, `signOut`); `useAuth()` is unchanged as the consumption point. `src/routes/_authenticated.tsx` guards routes via `beforeLoad`, calling `context.auth.signIn(location.href)` to redirect straight to the IdP's hosted login when unauthenticated — there is no local `/login` page (auto-redirect UX). `main.tsx` gates mounting `RouterProvider` on `auth.isLoading` so the redirect check never fires before `react-oidc-context` finishes resolving the session on boot.
- Protected pages live under `src/routes/_authenticated/`: customers, inventory, invoices, and locations (each an `index` + `new` pair; locations also has `$locationId/edit`), plus flat `orders.tsx`, `users.tsx`, and `dashboard.tsx`. Only `src/routes/index.tsx` is outside that guard. Each route file sets `staticData: { title }`, which is the entire breadcrumb integration — `components/breadcrumbs.tsx` reads titles off matches generically, so there's no route-segment-to-label map to update.
- **Names don't line up between the two sides**, which is the most common source of confusion:
  - frontend feature `inventory` (route `/inventory`) talks to the backend `materials` feature (`GET/POST /materials`, `POST /materials/:id/stock`)
  - backend feature `locations` reads and writes the table named `branch`
  - `routes/_authenticated/users.tsx` exists but isn't wired to the backend `users` feature below it
  - the invoice form's `receivingBranch` field is serialized as `branchId`
- **Measurements are described in one place**: `features/customers/data/measurement-fields.ts` lists every measurement once — label, group, and input kind (number/text/select + options). Both the entry form (`components/measurement-fields.tsx`) and the read-only customer sheet (`components/customer-details-sheet.tsx`) render from that list, and `components/thob-diagram.tsx` draws the front+back thobe sheet itself from its own `THOBE_VALUE_SLOTS` table (garment paths included, so the print export in `lib/print-measurements.ts` reuses the same constants as strings). Field names match the sheet slots wherever the drawing has one (`frontHeight`, `neckSize`, `hip`, `armhole`, `bottomFold`, `frontPocketLength`, `sidePocket`, `cuffSize`); the pocket L×W stays one text field with a single slot, the back shoulder slot reads the plain shoulder width, and slot-less fields (side/mobile L×W) are form + grid only. Armhole, sleeve length, bottom and sleeve half are **text** inputs (`measurements.armhole`/`sleeve_length`/`bottom`/`sleeve_half` are `TEXT`), because the sheet writes them as pairs, sums and ranges ("22 - 33", "26/26 ½", "30 + 5 ½", "7 - 17 ½"); the frontend has no paired-input kind. `measurements.notes` is free text written only by the legacy import; the app does not show or edit it yet. Adding a measurement means adding a `MeasurementDraft` field plus one entry here (a test asserts the two stay in step) — not touching either page.
- UI primitives in `src/components/ui/` are generated by shadcn. **Do not edit generated shadcn components manually.** Update the preset and regenerate them with the CLI. Keep application-specific presentation and behavior in wrappers or feature components; table density, pinned-cell styling, and scrolling belong in `components/data-table/`.
- **Adding shadcn components**: use the project's installed `shadcn` CLI, configured via `components.json` (style `base-mira`, base color `neutral`, icon library `lucide`, `rtl: true`). Add a new primitive with:

  ```bash
  cd frontend
  pnpm exec shadcn add <component>
  ```

  This writes into `src/components/ui/` using the aliases in `components.json` (`@/components`, `@/lib`, `@/hooks`, etc.) — run it from `frontend/` so paths resolve correctly. The current preset uses Mira, small radii, Lucide icons, Space Grotesk body text, and JetBrains Mono headings. To reapply it and regenerate installed components:

  ```bash
  cd frontend
  pnpm exec shadcn apply b3Dq1M4vfE --yes
  ```

- Styling: Tailwind CSS 4 via the `@tailwindcss/vite` plugin (no separate Tailwind config file to edit — see `src/styles.css` for theme tokens). Toasts are `sonner`; theming is `components/theme-provider.tsx`.
- **Shared code boundaries**: `src/components/`, `src/hooks/`, `src/lib/`, and `src/config/` must not import feature modules, routes, or application composition. Reusable controls accept data and configuration through props. Business widgets live under `src/features/<owner>/`; the sidebar and the Sonner adapter using our existing theme provider live under `src/app/`. Do not add a second theme provider or `next-themes`. ESLint and the shared-boundary test enforce this dependency direction.
- Import `useState` by name in app-owned code. Keep generated shadcn files and `hooks/use-mobile.ts` in the CLI's emitted form.

## Forms and validation

`@tanstack/react-form` with `zod` v4 — **not** react-hook-form, and no resolver package: the zod schema is handed straight to `validators: { onSubmit: schema }` via standard-schema, so validation runs on submit only. Schemas live at `features/<name>/lib/<name>-schema.ts`; cross-field rules go in `.superRefine`/`.refine` with an explicit `path`, and messages are sentence-case with a trailing period ("Enter a location name.").

Shared field wrappers are in `src/components/form/fields.tsx` (`TextField`, `NumberField`, `SelectField`) and `segmented-options.tsx` (`SegmentedOptions`, a `role="radiogroup"` of buttons — the house control for a small closed set of choices). `fields.tsx` deliberately types its form prop as `AnyFormApi = any` and its render props as `field: any`; the comment at the top of that file explains why (pinning TanStack Form's eleven validator generics collapses method signatures to `never`, and dynamic array paths break `DeepKeys<T>` inference). Follow that convention in new field components rather than trying to "fix" the types.

Every form page repeats the same submit shape, and it is load-bearing:

```tsx
const pending = mutation.mutateAsync(value)
toast.promise(pending, { loading: '...', success: (x) => `...`, error: (e) => ... })
try { await pending } catch { return }   // don't navigate away from a failed save
await navigate({ to: '/somewhere' })
```

Branch on `error.status === 409` in the `error` callback to turn a constraint violation into a readable message.

## API calls and errors

Hooks call `apiClient` (an axios instance, `src/lib/api.ts`) rather than `fetch` — `apiClient.get<T>('/path')` / `.post<T>('/path', body)` / `.patch<T>('/path', body)`, reading the response via `.data`. Both the bearer-token attachment and error normalization happen once, centrally, via axios interceptors on `apiClient` — hooks don't write their own auth headers or `try`/`catch`. Any non-2xx response comes out of `apiClient` as `ApiError` (also defined in `src/lib/api.ts`, carrying `.status`) so forms can branch on it (e.g. `error instanceof ApiError && error.status === 409`) with no per-hook error-handling code. The one hook that still needs its own `try`/`catch` is `use-gift-card-by-code.ts`, which catches `ApiError` to turn a 404 into a `null` result — a miss is a valid answer there, not an error.

## Data tables and URL state

`src/hooks/use-data-table.ts` is the entry point (note: `src/hooks/`, not `src/components/data-table/`), and it syncs page, perPage, sort, and filters into the URL query string via **`nuqs`** — the adapter is wired in `routes/__root.tsx`. `src/components/data-table/` holds the presentational pieces (`DataTable`, toolbar, column header, pagination, filter controls); all five feature tables compose from there, so prefer that over bespoke table UI.

Keep `components/data-table/` and `use-data-table.ts` generic: feature column definitions own widths, labels, and resize limits; feature pages explicitly configure pinning, default search fields, and quick-filter columns. Do not infer business behavior from column IDs in shared table code.

Columns drive their own filter UI through `meta`: set `label`, `placeholder`, and `variant` (`'text' | 'multiSelect' | …`, plus `options` for the select variants) and the toolbar builds the control. One gotcha — a `multiSelect` filter's value arrives at `filterFn` as a `string[]` (nuqs parses it with `parseAsArrayOf`), so the filter function must handle arrays and return `true` when the array is empty. Supporting modules: `src/config/data-table.ts` (filter operator registry), `src/types/data-table.ts`, `src/lib/data-table.ts`, `src/lib/parsers.ts`.

## Database schema notes

`backend/migrations/0001_core_schema.sql` defines `branch`, `customers`, `materials`, `material_stock`, `invoices`, `measurements`, `orders`, `order_stages`, `order_repairs`, `order_stage_progress`. All primary keys are `UUID DEFAULT uuidv7()` — time-ordered (sortable/monotonic by creation, unlike `gen_random_uuid()`'s v4), which is why Postgres 18+ is required (see above).

`measurements` is one flat row per visit (`measurement_date` plus 24 measurement columns) — repeat visits are repeat rows, which is exactly what the `json_agg (... ORDER BY m.measurement_date DESC)` aggregation below depends on. `material_stock` holds a quantity per material/location pair (`UNIQUE (material_id, branch_id)`) because a material can be stocked at more than one location.

## Order tracking and repairs

Production progress is **derived, never stored per order**. Four tables carry it:

- `order_stages` — the staff-editable catalog (`name UNIQUE`, `sort_order`, `requires_delivery`, `is_active`), seeded by `backend/seeds/reference_data.sql` with order cutting / cutting / stitching / finishing / ironing / checking. It's a table rather than more values on `orders.status` precisely so staff can change it, and it retires with `is_active` like `branch` rather than deleting.
- `order_repairs` — a garment brought back for rework. An order can have several; each is `open → in_progress → completed | cancelled` with an optional `charge` (recorded for the books, never billed to an invoice).
- `order_stage_progress` — only the stages actually acted on (`done` or `skipped`), one checklist per order (`UNIQUE (order_id, stage_id)`). A repair does **not** get its own pass through these stages — it's tracked by `order_repairs.status` alone (`open → in_progress → completed | cancelled`, moved by staff via `PATCH .../repairs/:repairId`, not by acting on a checklist).
- `order_stage_assignments` — who's assigned to a stage, deliberately **separate** from `order_stage_progress` (`UNIQUE (order_id, stage_id)`, no status column at all). A stage is assignable before it's ever touched, so this can't live on a row that only exists once a stage is done or skipped — assignment and progress are independent, and a stage can be assigned, reassigned, or cleared regardless of where it is in the checklist. `assignee_id`/`assignee_name` are plain `TEXT`, not a foreign key — see the `users` note below.

A checklist is built by overlaying the progress rows onto the live catalog, so **adding or retiring a stage takes effect on in-flight orders with no backfill**, and invoice creation seeds nothing (`insert_order` is unchanged). A retired stage stays on an order that already recorded it. Undoing a stage **deletes** its row — absence _is_ "not done yet", which is why there is no stored `pending`.

`orders.production_branch_id` is where the garment is made; the invoice's `branch_id` is where the customer collects. A `requires_delivery` stage is reported `applicable: false` when the two match or either is unknown, so it never blocks an order that never had to move.

**Stock origin and production are independent.** The invoice form writes `materialLocationId` to `orders.material_stock_branch_id` and `productionLocationId` to `orders.production_branch_id`. Shop stock is deducted and restored at the original stock location; changing production never moves that allocation. Customer fabric has no stock source.

Legacy XLSM imports set the issuing/pickup branch and default production to the first active branch with `produces_orders` (ordered by id), with `--production-branch` as an explicit override. Their stock source remains NULL because the import never deducts stock. Never substitute production for a missing stock origin when displaying/editing an order or restoring stock. Both ingestion scripts select and validate branches by capability; newly created pickup, warehouse, and workshop branches enable only the requested role.

For new automatic production selections, the invoice form prefers the selected material source when it is active and produces orders, then the eligible user default, then the sole eligible production location. Source changes update automatic production selections; saved and manually chosen production branches are preserved. Customer fabric uses the production fallback without a material source.

**Production location is inferred when it isn't set, and only from eligible production locations.** An explicit `orders.production_branch_id` (set via `PATCH /orders/:id`) always wins. Absent one, `orders/service.rs::effective_production` looks at `material_stock` for the order's material: if it's stocked at exactly one active location that holds stock, explicitly produces orders, and has `quantity > 0`, that location is used and the response carries `productionLocationInferred: true`; a material split across several locations (or with none) is left `null` for staff to assign, since there's nothing to disambiguate it with. `orders/repository.rs::single_stock_locations` does the underlying query (`GROUP BY material_id HAVING COUNT(DISTINCT branch_id) = 1`), batched once per `GET /orders` call. The inferred value feeds `stage_applies` exactly like an explicit one, so a delivery stage can become required with no staff action at all.

**Stage timing is derived, not stored.** `OrderStageEntry.startedAt` has no backing column — `orders/service.rs::with_start_times` chains each stage's start to the previous stage's `completedAt` (a non-applicable stage is transparent to the chain: no start time, and it doesn't block the next one from getting one). The very first stage's start is midnight UTC on `invoice_date` — the closest thing to a creation timestamp the schema has, since `orders` has no `created_at`. Only a recorded stage or the current outstanding one gets a start time; anything further down the queue is `null` since work hasn't reached it.

**An order can jump several stages at once.** `PUT /orders/:id/current-stage` (body `{ stageId, reopen? }`, production role) makes that stage the current one in a single transaction; `stageId: null` finishes the checklist. `plan_stage_move` decides what changes: earlier applicable pending stages become `done` (all with the same completion time), stages already done or skipped keep their record, a delivery passed on the way goes to the invoice's receiving branch, and the target plus anything recorded after it is reopened. Reopening needs `reopen: true`, otherwise it's a 409. A retired or non-applicable target is a 400. The frontend mirrors the plan in `planStageMove` (`order-tracking.ts`) to preview it — keep the two in step. The UI is `components/move-stage.tsx`: `MoveStageMenu` (the arrow beside the table's Finish button, and "Move to stage" in the tracking panel) and `useStageMove`, which the panel's "Move here" / "Back to here" row buttons share and which confirms a move back.

**A stage is assignable independent of its status.** `PUT /orders/:id/stages/:stageId/assignee` (body `{ assigneeId }`, omitted or `null` clears it) upserts `order_stage_assignments`; `orders/service.rs::set_assignee` resolves `assigneeId` against `users::service::list_users` server-side and stores the resolved name, rather than trusting a display name from the client. `orders/service.rs::with_assignees` overlays the result onto an already-assembled checklist — it's a separate pass from `assemble_stages`/`with_start_times`, since assignment has nothing to do with progress.

The assembly lives in pure functions in `orders/service.rs` (`stage_applies`, `assemble_stages`, `current_stage_name`, `effective_production`, `with_start_times`, `with_assignees`) fed by flat queries rather than one lateral join — that is the only seam the backend's test setup can exercise. **`orders.status` and invoice settlement are untouched by all of this**: `collect_order` still works with stages outstanding, and `invoice_fully_collected` still counts `status <> 'collected'`.

**Payments are a ledger, not two columns.** `invoice_payments` holds every payment (advances at creation, per-pickup payments when orders are collected one by one, till payments via `POST /invoices/:id/payments`); `invoices` stores no money state at all. `amount_paid` is the ledger sum, `payment_status` derives from the balance (`paid`/`partial`/`unpaid`), and `payment_method` is the latest payment's method — all worked out in the queries via lateral joins, with `service::payment_summary`/`validate_payment_amount` as the pure, tested seam. `POST /orders/:id/collect` takes `{amount, paymentType}` (zero collects with no money) and refuses already-collected orders so a retry can't double-charge; `POST /invoices/:id/collect` marks every pending order and settles the remainder in one payment (no money when the balance is already zero). An invoice is settled only once every order is collected _and_ the balance reaches zero; overpaying the balance is a 400, and concurrent pickups serialize on a `FOR UPDATE` invoice lock. Editing preserves the payment ledger and refuses totals below existing payments/tender; collected orders, returns or refunds block a rebuild. Production no longer blocks an edit: stage progress, assignments, repairs, readiness and the garment's `order_number` are carried onto the rebuilt rows (matched by `originalOrderId`), and removing a garment that already has production records is refused. Editing an invoice once any garment has production activity is manager-only (`update_invoice`'s `may_edit_started_work`, from `Role::Manager` in the handler; a 403 otherwise). Every create/edit appends a field-level diff to `invoice_edit_events`; `GET /invoices/:id/history` merges those events with the payment/collection/return/refund ledgers into one timeline, rendered by `features/invoices/components/invoice-history.tsx`. The diff is the pure `history::diff_invoice_edits`; it matches rebuilt lines back to their original ids so an unchanged line is not reported as an add/remove pair. Managers correct the ledger with `PATCH /invoices/:id/payments/:paymentId` (`{amount?, paymentType?, reason}`) and `DELETE` on the same path (`{reason}`): the `invoice_payments` row is changed or deleted **in place**, so every balance query and the `invoice_balances` view stay correct with no voided-row filter, and the previous values, reason and actor go to `invoice_payment_corrections`, which the history merges as `correction` entries. A correction may leave money owing but never overpays (`refund_due` must stay zero), and is refused on invoices with returns or refunds. A removed payment's `request_id` is kept there so a late retry of the original `POST .../payments` is a 409 rather than a re-recorded payment.

Frontend display rules live in one place, `features/orders/lib/order-tracking.ts` (`currentStageLabel`, `stageFilterOptions`, `openRepairCount`, `stageTimingLabel`, …) — the Stage/Repairs columns and the tracking sheet both read from it. The catalog is administered at `/order-stages`, a file-for-file mirror of the `locations` feature. The assignee picker in the tracking sheet (`components/order-tracking-sheet.tsx`) is fed by `features/users/hooks/use-users.ts`, a plain `GET /users` query — unrelated to `routes/_authenticated/users.tsx`, which is still its own unwired stub.

Current backend routes, by feature module:

| Module           | Routes                                                                                                                                                                                                                                                                                                               |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `health`         | `GET /health`                                                                                                                                                                                                                                                                                                        |
| `customers`      | `GET /customers`, `POST /customers`                                                                                                                                                                                                                                                                                  |
| `materials`      | `GET /materials`, `POST /materials`, `POST /materials/:id/stock`                                                                                                                                                                                                                                                     |
| `locations`      | `GET /locations`, `POST /locations`, `PATCH /locations/:id`                                                                                                                                                                                                                                                          |
| `invoices`       | `GET /invoices`, `POST /invoices`, `GET /invoices/:id`, `PUT /invoices/:id`, `GET /invoices/:id/edit`, `GET /invoices/:id/history`, `GET /invoices/:id/document`, `POST /invoices/:id/collect`, `POST /invoices/:id/payments`, `PATCH /invoices/:id/payments/:paymentId`, `DELETE /invoices/:id/payments/:paymentId` |
| `orders`         | `GET /orders`, `PATCH /orders/:id`, `POST /orders/:id/collect`, `POST /orders/:id/stages/:stageId`, `PUT /orders/:id/current-stage`, `PUT /orders/:id/stages/:stageId/assignee`, `POST /orders/:id/repairs`, `PATCH /orders/:id/repairs/:repairId`                                                                                                    |
| `order_stages`   | `GET /order-stages`, `POST /order-stages`, `PATCH /order-stages/:id`                                                                                                                                                                                                                                                 |
| `design_options` | `GET /design-options`, `POST /design-options`, `PATCH /design-options/:id`, `GET /design-options/:id/image` (public — an `<img>` can't send auth)                                                                                                                                                                    |
| `users`          | `GET /users`                                                                                                                                                                                                                                                                                                         |

Path params use axum 0.7's `:id` syntax (0.8 switched to `{id}` — don't copy that from newer axum docs).

**`users` is backed by Zitadel's real user directory**, not a table — `features/users/service.rs::list_users` delegates to `features/users/zitadel.rs::ZitadelUserDirectory`, so there's still no `repository.rs`. `id` is a plain `String` rather than a `Uuid` because it holds a Zitadel subject (`userId`), not an id this app generates. It's `pub(crate)` (see `users/mod.rs`) so `orders/service.rs::set_assignee` can resolve an assignee's display name against it directly — the same cross-feature-call pattern `invoices` already uses against `customers`/`products`.

`ZitadelUserDirectory` calls Zitadel's own v2 Users API (`POST {issuer}/v2/users`) — not part of the OIDC standard, so unlike `auth::TokenIntrospection` it is unapologetically Zitadel-specific. It authenticates via the OAuth2 client-credentials grant as a **dedicated Zitadel machine user** (`ZITADEL_USERS_CLIENT_ID`/`ZITADEL_USERS_CLIENT_SECRET`), deliberately separate from `OAUTH_CLIENT_ID`/`OAUTH_CLIENT_SECRET`: the latter authenticates an API resource-server credential used only to introspect end-user tokens, which has no grantable directory-read permission of its own in Zitadel. The machine user needs the org-level `ORG_USER_MANAGER` role granted to it in the Zitadel console (see `backend/.env.example`) — there's no way to check that from code, so a missing grant surfaces as a 500 from `GET /users` (Zitadel's API rejects the call). `ZitadelUserDirectory::discover` runs at boot next to `TokenIntrospection::discover` in `main.rs` and fails startup the same way (`AppError::Auth`) if the credentials are missing or the token endpoint is unreachable; a per-request failure (token exchange or the users call itself) is `AppError::Zitadel` instead, kept distinct from `Auth` because `Auth` is documented as boot-time-only. Machine users (service accounts) have no `human` profile and are filtered out — assignment targets must be real people. Besides `id`/`name` the endpoint also passes through `email` and `avatarUrl` (both ride along in the search response) plus `roles` (one batched management-v1 user-grants search per listing, indexed by user id), which the assignee picker and the Users table render. Role enrichment is best-effort — without grant-read permission it warns and returns empty roles rather than failing the call. `groups` is always empty: Zitadel has no usable groups-of-a-user API, so there is nothing to fill it from.

**Line prices are VAT-inclusive.** Backend `VAT_RATE` configuration defaults to `0.10` and is exposed by `/pricing`; the frontend must not define an independent rate. `service::breakdown` accepts the applicable rate, extracts rounded net from the discounted gross plus urgency, and computes VAT as the remainder. Invoices persist `vat_rate`, `taxable_amount`, and `vat_amount` alongside `total_price`; reads, documents and QR codes use these saved figures. Edits retain the original rate and update the saved amounts atomically. Create/update requests supply `expectedVatRate`; mismatches return 409 before writes. Bahrain single-purpose gift card sales include VAT at issue; only redemption value backed by a sale invoice is excluded from new VAT. Uninvoiced credit is tender and leaves VAT on the goods. Cards have no types; the server derives `taxedAtIssue` from invoice history, following `replaces_card_id` to the original card. Replacements transfer remaining balance atomically, disable old codes, and retain issuer attribution. Both invoiced and uninvoiced cards may be renewed with a new nullable expiry even after expiration; renewal preserves the original VAT history. Card codes and replacement references open card details via the existing by-code API. Refunds and existing invoice tender follow the latest replacement; retired codes cannot fund new purchases. Fully prepaid redemptions print receipts; uninvoiced credit does not by itself qualify a purchase for a receipt. There are no legacy gift cards to migrate. The original core migration defines gift-card issuer/replacement links and the sales/document reporting view using saved tax figures. See `docs/bahrain-gift-card-vat.md`. Currency remains BHD; stored money is two decimals, printed amounts three.

**Prices are not checked against what the form showed, except VAT and delivery.** Thobe prices (fabric tiers and design costs) and package prices are looked up again on save, so a catalog change while a form is open saves silently at the new price. Retail product and material lines save the submitted `unitPrice` instead. See `docs/stale-prices.md` before adding a priced catalog, and for the planned fix.

**Each product line on an invoice has its own "Sold From" location** (`products[].branchId`, stored on `invoice_items.branch_id`), as direct material lines do, so one sale can take stock from several locations. The form prefills the user's default stock location, a further line starts at the previous line's location, and picking a product its location doesn't stock clears the location for staff to choose. A package still takes all of its products from the one location chosen on the package.

**Edits preserve unchanged line pricing.** Original line references (`originalOrderId`/`originalItemId`) are validated against the locked invoice. Unchanged tailoring orders keep saved base, price and urgency charges; changes to material source/id, fabric quantity, design selections or urgency reprice that whole order using current pricing. Notes, measurements, locations and delivery changes do not reprice orders. New lines use the normal current pricing path. Retail/direct-material unit prices remain staff-editable. Do not let live catalog queries overwrite unchanged edit-form prices. Existing production/collection/adjustment restrictions and ledger safeguards still apply.

**Customer + measurements query** (`features/customers/repository.rs`): a single query does `LEFT JOIN measurements` grouped per customer, aggregating each customer's measurements with `COALESCE(json_agg(to_jsonb(m) ORDER BY m.measurement_date DESC, m.id DESC) FILTER (WHERE m.id IS NOT NULL), '[]')` — Postgres builds the nested JSON array directly, no app-side grouping. `Measurement` (`types.rs`) decodes that JSON via `#[serde(rename_all(serialize = "camelCase", deserialize = "snake_case"))]`: deserialize expects Postgres' raw column names (what `to_jsonb` produces), serialize emits camelCase for the frontend — one struct, two directions. `date` is the one field whose column name (`measurement_date`) doesn't match the Rust field name, so it has its own `#[serde(rename(deserialize = "measurement_date"))]` on top of the container-level rename. If you add a measurement column, no query changes are needed (`to_jsonb` picks it up automatically) — just add the matching field to `Measurement` with the same name as the column (or an explicit rename if they diverge, as with `date`).

## The printed invoice

`GET /invoices/:id/document` renders an invoice as a **self-contained bilingual HTML page** (RTL, Arabic + English, A4, with a TLV QR code). It is deliberately HTML and not a PDF: Arabic needs a real text shaper, which the pure-Rust PDF crates and `@react-pdf/renderer` don't have and a browser already is — so whatever displays the page prints it. Today that is the user's browser; the same markup can later be handed to headless Chromium to email invoices unattended, with no template rewrite. That is also why it renders **server-side rather than in the frontend**: a React print view can't be rendered without a logged-in browser.

- **`backend/templates/invoice.html` is the file to edit to restyle it** — minijinja, with the available context documented in a comment at the top. It is `include_str!`-embedded by default; set `INVOICE_TEMPLATE_DIR` to load from disk instead, and design changes need no rebuild.
- Keep it self-contained: inline `<style>`, inline SVG, `data:` URIs. It is printed from an iframe with no origin of its own, and a future PDF renderer may have no network.
- Money is pre-formatted in `document.rs` and handed to the template as the `amounts` map, so editing the design can't change how amounts are written. Template logic stays presentational — the customer dedup, the QR, and every number are computed in Rust.
- Company identity comes from `COMPANY_*` env vars (`config.rs`'s `InvoiceBranding`), never from the template.
- The QR payload is a base64 TLV of five fields (seller, VAT number, timestamp, total, VAT). The length byte is a **byte** count, which is what makes an Arabic seller name easy to get wrong. **Not validated against any tax authority's certification suite** — verify before relying on it for filings.
- `invoices.invoice_number` (identity) and `created_at` exist for this: a tax invoice needs a human-readable number and an issue time, and the uuidv7 key and bare `invoice_date` gave neither.

On the frontend, `features/invoices/lib/print-invoice.ts` fetches that HTML and writes it into a hidden iframe via `srcdoc`, then prints the frame. Two reasons it isn't a `<iframe src>` or a print route: the app shell (`__root.tsx` wraps _every_ route in the sidebar) never reaches the print output, and an ordinary `fetch` can carry an `Authorization` header once one exists. Reached from three places — the invoices table row action, the details sheet, and the invoice form's `Save & Export PDF`.

## Thob design catalog

The rotatable garment choices on an order (thobe type, collar, sleeve, front pocket, side pocket, patti, EMD) are a **staff-editable catalog**: one `design_options` row per option (`category`, `slug`, `label`, `image BYTEA`, `sort_order`, `is_active`), administered at `/design-options` — a file-for-file mirror of the `order_stages` feature. Adding or retiring an option takes effect on in-flight orders with no backfill and no redeploy. The slots themselves stay fixed `orders` columns; only the options are dynamic. `is_active` retires an option without disturbing the orders that already stored its slug.

- `slug` is the stored identity written onto `orders` as bare TEXT (no foreign key), so it is immutable once created — the edit form shows it read-only, and there is deliberately no `slug`/`category` on the PATCH input. A stored value that matches nothing (legacy free text like "Saudi") still prints as a text-only chip rather than disappearing, on both documents and the order sheet.
- Illustrations upload as SVG/WebP/PNG/JPEG data URLs (2 MB cap, magic bytes checked against the claimed type in `design_options/service.rs`) and are served publicly at `GET /design-options/:id/image` — an `<img>` can't carry a bearer token, so that one route is deliberately outside `require_auth` (see `public_router`, merged in `app.rs` without the auth layer). The list endpoint carries only `hasImage` + `imageUrl`, never the bytes, so the admin table and pickers stay small.
- The printed invoice/order sheet resolves every stored value in one batched query (`design_options::service::lookup_map`, the same batching pattern as `single_stock_locations`). Precedence per slot: DB row label + DB image → DB label + compiled-in picture (seeded rows carry no bytes yet) → raw value text-only. That fallback is why the original 92 illustrations still live compiled in: `backend/src/features/invoices/designs.rs` (generated, `DesignAsset { section, slug, label, bytes }` in one `DESIGNS` static) embeds `frontend/public/designs/<section>/*.webp` via `include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../frontend/public/designs/..."))` — so the backend build still depends on the frontend tree being present in the checkout, which the backend workflow's path filter (`frontend/public/designs/**`, `scripts/fabric-designs/**`) mirrors.
- The original extraction pipeline stays for reference: `scripts/fabric-designs/extract.py` (Desion.pdf — **not committed**, untracked at the repo root — pairs each illustration with its printed label and writes `source/<section>/<NN>-<slug>.png` plus `catalog.json` and a `review.html` contact sheet) and `assets.py` (caps rasters at 512px WebP and regenerates the webp tree + `designs.rs`). Re-running it today only refreshes the fallback pictures, not the staff catalog; `backend/seeds/design_options.sql` carries the initial catalog, including side pocket options; it is loaded separately from the schema baseline.
- Frontend: `features/design-options/hooks/use-design-options.ts` (`useDesignOptions` plus the pure `selectCategoryOptions`/`designOptionImageSrc` helpers, same per-feature-hook pattern with explicit 5-minute `staleTime` via `useListQuery`). The order form's seven pickers (`invoice-form/order-block.tsx`) and the tracking sheet's `DESIGN_SLOTS` (`orders/order-detail.tsx`) both read from it and render through `features/design-options/components/design-option-grid.tsx` (an image-per-choice radiogroup; options with no upload yet render a label tile). EMD is a catalog category like the rest — its old `emd-options.ts` string list and the `Select` are gone; the frontend `design-catalog.ts` module is gone too. The per-slot values reach the printed invoice via `InvoiceDetailLine.design_values` (`#[serde(skip)]`, so the REST payload keeps the pre-joined `detail` string and no base64 bloat). The free-text note prints separately from `line_notes`.

## Locations and capability flags

A location is a `branch` row with three independent capabilities: `receives_orders` for customer pickup, `holds_stock` for material stock, and `produces_orders` for production. Warehouses can hold stock without producing orders, and workshops can produce without holding stock. At least one capability is required; "none" is rejected in `locations/service.rs` and in `location-schema.ts`. `is_active` retires a location without disturbing the `material_stock` rows and invoices that still reference it.

`GET /locations` deliberately returns **every** location, inactive ones included, because the Locations page lists them behind a status filter. Consumers narrow the list client-side using the helpers in `frontend/src/features/locations/lib/location-filters.ts` — `orderReceivingLocations` (the invoice form's receiving branch, and a delivery stage's destination), `stockLocations` (the inventory stock-entry picker), and `productionLocations` (active locations explicitly marked `produces_orders`). New pickers should call those rather than reading the flags inline; that file is the single place the rules live. One deliberate exception: the inventory column facet in `inventory.tsx` stays unfiltered, since it filters materials by where stock already sits and a since-deactivated location should remain selectable there.

`PATCH /locations/:id` accepts any subset of the fields (`COALESCE` per column in the repository), so the list page's activate/deactivate action is one statement and doesn't need to round-trip the whole row.

## Tests

**Backend** — inline `#[cfg(test)] mod tests` blocks cover pure logic such as invoice totals, measurement comparison, validation, and order tracking. Database-backed cases may also live in inline test modules or feature test files: use `#[sqlx::test]` with `sqlx::PgPool` and the shared `crate::test_support` helpers. Set `DATABASE_URL` to a local PostgreSQL 18+ test database; SQLx creates isolated databases and applies the baseline migrations for each case. HTTP/provider tests use local mocks; never send test notifications to real customers. Build input DTOs with `serde_json::from_value(json!({...}))`.

**Frontend** — vitest + jsdom + `@testing-library/react`, configured under `test:` in `vite.config.ts`. **There is no `@testing-library/jest-dom`**, so assertions are `.toBeTruthy()` / `.toBeNull()`, never `.toBeInTheDocument()`. Component tests seed the cache with `client.setQueryData(['key'], fixture)` rather than mocking `fetch`, and mock `@tanstack/react-router` where a component uses `useNavigate`/`Link`. Schema tests build fixtures from the production `createEmptyXForm()` factory and assert on both the message (case-insensitive regex) and the issue `path`.

## CI

Both `backend.yml` and `frontend.yml` are path-filtered (only run when their directory or the workflow file changes) and gate on: backend — `sqlx migrate run` against a real Postgres service container, then `cargo sqlx prepare --check`, `cargo fmt --check`, `cargo check --all-targets`, `cargo test --all-targets`; frontend — `pnpm run check` (prettier), `pnpm run lint`, `vitest run --passWithNoTests`, `pnpm run build`.

## Role authorization

Read `docs/roles.md` for the policy and Zitadel setup. Protected endpoints must
have explicit entries in `frontend/src/lib/access-policy.json`; the backend
defaults to deny. Use `PermissionGuard`, `RoleGuard`, and per-item row-action
permissions for UI actions. Keep form lookup rights when restricting writes.
