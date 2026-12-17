#!/usr/bin/env python3
"""Ingest the legacy order book (``2026 Orders.xlsm``) into fabric-sync.

Reads three sheets of the workbook (read-only, no macros executed) and loads
their data into the Postgres schema defined by ``backend/migrations/``:

  NEW          -> invoices + orders linked to shared measurement records
  Measurments  -> distinct measurement value sets + standalone customer history
  Repairing    -> order_repairs + a repair invoice each (rows dated 2026 only)

Everything else in the workbook (Search, M.Pepar, Invoice, Approvel BD,
Messages, Readymade, Desion, Gift Orders) is a historical/working sheet and is
ignored — old gift card coupons are deliberately not imported.

Mapping decisions worth knowing:

 * Excel human-readable numbers are kept: ``invoices.invoice_number`` is set
   to the workbook's receipt number (identity allows explicit values; the
   sequence is advanced past the max afterwards). Orders have no number of
   their own in the source; they are identified by their invoice number.
 * Customer names come from ``Measurments`` before the ``NEW`` receipts.
   The last retained measurement-sheet row for a customer supplies its name,
   including when saved same-person decisions combine name variations.
   A receipt referencing exactly one identifiable measurement customer uses
   that customer for the invoice as well as the orders, so receipt spelling
   variations do not create extra customers. Consistent exact references also
   link other receipts using the same contact name and phone, even without a
   Measurement No on those receipts. A named measurement row may use
   its linked receipt's phone when its own phone is missing. Receipts with
   no usable measurement customer, or several distinct measurement customers,
   keep their own contact identity; each order still uses its own measurement
   customer when identifiable. With no measured customer on a phone, contacts
   share one customer and a saved preferred name. With one measured customer,
   its name wins for all that phone's contacts. Multiple measured identities
   sharing a phone stay separate until explicitly reviewed as the same person.
   Unmeasured contacts use one of those measured customers through exact
   references or a saved selection; they never add another customer on that phone.
   Different measured names whose Measurement Nos are 1–5 apart are classified
   as different automatically; saved same-person decisions take precedence.
   Matching normalizes names and phones (Bahrain numbers get ``+973``; names
   ignore case and extra whitespace). Saved decisions apply to reviewed aliases
   and matched existing records without changing customer numbers or ownership.
 * A customer's highest ``Measurments`` Measurement No becomes their
   ``customers.customer_number`` (6216 prints as C-6216). Numbers belong
   to the measurement's customer, even when the receipt names someone else.
   When a measurement has no identifiable owner, its receipt customer is
   used only if all its receipts agree on that customer. Other customers get
   automatic numbers above the entire workbook's measurement-number range.
   Existing customer numbers are preserved on re-runs; future app-created
   customers continue above the reserved range.
 * Every saved measurement snapshot gets its own permanent per-customer
   increment from the database, e.g. C-6216-001, C-6216-002. This
   applies to each distinct stored value set. Identical sets within one customer
   share a record across history and orders, regardless of date. Consolidation
   retains the earliest permanent ID and the latest date, redirects order and
   repair links, and retires duplicate IDs without reusing their numbers.
 * Measurement No also serves as a lookup key for order measurements. One
   order row per measurement number listed on a receipt ('6216 & 9179' ->
   two orders), each backed by a distinct or reused measurement record owned by the
   referenced ``Measurments`` row's customer (measurement wins, always —
   falling back to the invoice's customer only when the sheet row names no
   identifiable customer), with values/design copied from that row. Price
   (Final Amount) is split evenly across those
   orders, with the remainder landing on the last one so
   sum(orders.price) == total_price. A thob count larger than the listed
   measurement numbers reuses the first record (a receipt can describe several
   thobs under one measurement). A number with no sheet row, or with no
   usable values, yields no order and is counted in the report.
   ``Measurments`` rows never referenced by a 2026 receipt are still imported
   as distinct value sets under their own sheet customer —
   unless the row holds no values at all (fully empty or design-only rows
   are skipped and counted: design travels on orders, which a standalone
    row never gets).
  * Materials: sheet material names are ignored. By default orders store a
    NULL material_id and material_source='unknown', without creating inventory.
    Pass --material NAME to explicitly use a placeholder material instead.
    Legacy fabric quantities are unknown: --material-amount supplies a positive
    placeholder quantity (default 1 metre), without deducting stock.
  * Invoice money is stored exactly as charged: total_price = Final Amount,
    discount = Discount. Order prices split the final amount across the
    invoice's orders, so they are VAT-inclusive gross figures — the app's
    saved tax basis extracts 10% VAT from Final Amount (already discounted),
    rounding the taxable amount to cents and storing VAT as the remainder.
    Discount is not subtracted again (see invoices/service.rs breakdown).
  * Every payment lands in invoice_payments: the advance as one row, and for
    done / pending-payment receipts the remainder as a second row, so the
    derived status comes out paid. Payment types map to
    benefit/cash/card/coupon; gift-card entries such as 'GIFT # 78' and the
    'coupen' spelling count as coupons, and other unrecognized strings map to
    NULL (unknown method, not a missing payment).
  * Cutter/Tailor/Finishing names become order_stage_assignments on the
    cutting/stitching/finishing stages (assignee_id is the name string — there is
    no user directory key for legacy staff, matching the schema's TEXT-not-FK
    choice). For done / ready / pending-payment receipts every active production
    stage is also marked done in order_stage_progress so the checklist reflects
    a completed garment; collected_at/delivery-date timing is used when present.
    For other statuses a filled staff column means that stage happened: every
    active stage up to the deepest filled one is marked done (earlier stages
    without a name included), stamped with the invoice date since the workbook
    records who worked, not when each stage completed. In particular the
    sheet's Delivery Date is the customer receiving date, not the date the
    garment moved branches, so it feeds orders.collected_at (and the invoice
    target date) and is only used as a best-effort completion timestamp for
    fully done/pending-payment imports.
 * No branch is named in the workbook. Every invoice uses one issuing/pickup branch:
   ``--branch`` if given (created when missing), else the first active
   ``receives_orders`` branch, else a created 'Main Branch'.
   Orders use the first active ``produces_orders`` branch (ordered by id), or
   ``--production-branch NAME`` to select/create a separate workshop. Missing
   production configuration is an error. Existing branches must be active and
   support the requested role; newly created branches enable only that role.
   Material stock origins remain unknown: no stock is deducted or allocated.
 * Measurement values are text in the workbook ('55 ½', '17  ¾'). Halves,
   quarters, and eighths (symbols or slash fractions) are parsed to NUMERIC
   with three decimal places; unparseable values
   (ranges, 'CANCEL', 'SHIRT', ...) discard the measurement and are counted in
   the report. The exceptions are Aram Hole, Sleeve Length, Sleeve Haff and
   Button (bottom), which the sheet writes as pairs, sums and ranges
   ('22-33', '26/26 ½', '7 - 17 ½', '30 + 5 ½'): they are kept as text.
    Every measurement column has a schema home; a column that ever loses
    its mapping lands in DROPPED_MEASUREMENT and is counted instead. Two
    headers are misspelled in the sheet — Button / Button Fold hold Bottom /
    Bottom Fold values and are imported onto those columns. The sheet has no
    type/fit columns, so imported snapshots predate them and keep NULL there
    (the app requires both only on new writes).
 * The '- 2' / '- 3' design variants describe additional thobs on one
   measurement row; the schema stores one design set per order, so only the
   '- 1' set is used (extras are counted in the report).
 * A standalone measurement row is only stored when its own customer is
   identifiable — unidentifiable orphans are skipped and counted. Order
   measurements prefer the sheet row's customer but never need it: a referenced
   row without a name/phone still contributes its values under the invoice's
   customer. A receipt is skipped only when neither its measurements nor its own contact
   identifies a customer.

Idempotent: existing invoice numbers and
repair keys already in the database are skipped, so a re-run does not
duplicate (customers upsert on the canonical (name, phone) key; identical
measurement values reuse one record within that customer; an explicitly
requested placeholder material is reused when present). The
whole write happens in one transaction and rolls back
on error.

Depends on ``python3 -m pip install openpyxl psycopg2-binary``.

Run from the repository root, with DATABASE_URL exported (or --database-url):
  export DATABASE_URL=postgres://postgres:postgres@localhost:5432/fabric_sync
  python3 scripts/ingest_xlsm.py
  python3 scripts/ingest_xlsm.py --dry-run      # workbook only, no DB writes
  python3 scripts/ingest_xlsm.py --branch "Thobx Main"
  python3 scripts/ingest_xlsm.py --production-branch "Central Workshop"

Run --dry-run to refresh --customer-decisions, then review_customers.py to choose
one name per unmeasured phone and verify measured identities sharing a phone.
Required name choices block import until answered; unresolved measured identities
stay separate. One name with several phones stays separate customers, and
receipt-vs-measurement mismatches resolve to the measurement's customer. The historical
``scripts/ingest_choices.json`` file (and the removed ``--choices-file`` /
``--non-interactive`` / ``--no-save`` flags) is ignored — it can be deleted.
"""

from __future__ import annotations

import argparse
import collections
import csv
import datetime as dt
import json
import hashlib
import os
import re
import sys
import tempfile
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

import openpyxl
import psycopg2
from psycopg2.extras import execute_values

from ingest_locations import require_branch, select_branch
from customer_identity import (CustomerIdentity, canon_key, canon_name, load_identity, norm_name,
                               norm_phone, save_decisions, save_review)

SCRIPT_DIR = Path(__file__).resolve().parent
ROOT = SCRIPT_DIR.parent
WORKBOOK = ROOT / "2026 Orders.xlsm"
# Beside the script rather than under ROOT / "scripts": the same place in the
# repository, and a copy run elsewhere (e.g. /data/ingest_xlsm.py) still
# writes into its own folder instead of a missing /scripts.
CUSTOMER_DECISIONS = SCRIPT_DIR / "customer-decisions.json"
PARSING_REPORT = SCRIPT_DIR / "parsing-issues.csv"
DEFAULT_MATERIAL = None
PLACEHOLDER_DATE = dt.datetime(2026, 1, 1, 0, 0, 0)
DEFAULT_BRANCH = "Main Branch"
LEGACY_VAT_RATE = Decimal("0.10")

VULGAR = {
    "⅛": Decimal("0.125"), "¼": Decimal("0.25"), "⅜": Decimal("0.375"),
    "½": Decimal("0.5"), "⅝": Decimal("0.625"), "¾": Decimal("0.75"),
    "⅞": Decimal("0.875"),
}
VULGAR_PATTERN = "[" + "".join(VULGAR) + "]"

MEASUREMENT_NUMERIC = {
    "Length - FL": "front_height",
    "Length - BL": "back_height",
    "Chest": "chest",
    "Waist": "waist",
    "Hips": "hip",
    "Shoulder": "shoulder",
    "Neck": "neck_size",
    "Open Hand": "open_hand",
    "Chest Up": "chest_up",
    "Cuff Width": "cuff_width",
    "Cuffling": "cuff_size",
    "Neck Width": "neck_width",
    "Fo Width": "fo_width",
    "Fo": "fo",
    "Full Body": "full_body",
    # The sheet headers misspell Bottom Fold as Button Fold; the values are
    # hem folds, so they land on the bottom_fold column.
    "Button Fold": "bottom_fold",
    "Open Fold": "open_fold",
    "Frant Pocket Length": "front_pocket_length",
}
# Measurements the sheet writes as sums, pairs or ranges ('30 + 5 ½', '26/26 ½',
# '7 - 17 ½'), kept as text exactly as written. The headers misspell Bottom as
# Button; the values are hem widths.
MEASUREMENT_FREE_TEXT = {
    "Aram Hole": "armhole",
    "Sleeve Length": "sleeve_length",
    "Sleeve Haff": "sleeve_half",
    "Button": "bottom",
}
MEASUREMENT_TEXT = {
    "Farnt Pocket Length / Width": "front_pocket_length_by_width",
    "Mobile Pocket Length / Width": "mobile_pocket_length_by_width",
    # Sheet values are '7 * 7'-style length x width text, matching the
    # *_by_width TEXT column (the NUMERIC side_pocket sibling stays
    # NULL: the workbook never records a single side-pocket number).
    "Side Pocket": "side_pocket_length_by_width",
}
# Every workbook measurement column now has a schema home; the list stays as
# the mechanism that counts anything still without one.
DROPPED_MEASUREMENT: list[str] = []


def _is_placeholder(value: object) -> bool:
    """The bulk of measurement rows carry 2026-01-01; edits have real timestamps."""
    return isinstance(value, dt.datetime) and value == PLACEHOLDER_DATE


def parse_money(value: object) -> Decimal | None:
    """Parse finite money to two decimals; blank or invalid cells return None."""
    if value is None:
        return None
    s = str(value).strip()
    if not s:
        return None
    s = s.replace(",", "").replace(" ", "")
    try:
        parsed = Decimal(s)
        return parsed.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if parsed.is_finite() else None
    except Exception:
        return None


def parse_measurement(value: object) -> tuple[Decimal | None, bool]:
    """Parse decimal, half/quarter/eighth symbols, and slash fractions.

    Examples: '55 ½' / '17⅜' / '55 1/2' / 32 / '¼' / '1 ¼.1'.

    Returns (parsed, ok). ok=False when the cell held content that is not a
    single measurement (a range, 'CANCEL', 'SHIRT', ...) - that is reported.
    """
    if value is None:
        return None, True
    if isinstance(value, bool):
        return None, False
    if isinstance(value, (int, float, Decimal)):
        parsed = Decimal(str(value))
        return (parsed, True) if parsed.is_finite() else (None, False)
    s = re.sub(r"\s+", " ", str(value).strip())
    if not s:
        return None, True
    s = s.replace("⁄", "/")
    m = re.fullmatch(rf"(\d+(?:\.\d+)?)\s*({VULGAR_PATTERN})?", s)
    if m:
        total = Decimal(m.group(1))
        if m.group(2):
            total += VULGAR[m.group(2)]
        return total, True
    if s in VULGAR:
        return VULGAR[s], True
    m = re.fullmatch(r"(?:(\d+)\s+)?(\d+)\s*/\s*(\d+)", s)
    if m:
        whole, numerator, denominator = (int(part or 0) for part in m.groups())
        if denominator in (2, 4, 8) and 0 < numerator < denominator:
            return Decimal(whole) + Decimal(numerator) / Decimal(denominator), True
        return None, False
    # decimal written with a comma or a stray space: '18,5' / '7. 75'
    m = re.fullmatch(r"(\d+)[,.]\s*(\d+)", s)
    if m:
        return Decimal(f"{m.group(1)}.{m.group(2)}"), True
    # a value followed by a variant marker with a space: '15 ½ .1', '1 ½ .1'
    m = re.fullmatch(r"(.+?)\s*[.]\s*\d", s)
    if m:
        parsed, ok = parse_measurement(m.group(1))
        if ok and parsed is not None:
            return parsed, True
    # '24. ½' — decimal point used where the vulgar fraction belongs
    m = re.fullmatch(rf"(\d+)[.]\s*({VULGAR_PATTERN})", s)
    if m:
        return Decimal(m.group(1)) + VULGAR[m.group(2)], True
    m = re.fullmatch(rf"(\d+(?:\.\d+)?\s*(?:{VULGAR_PATTERN})?)\.\d", s)
    if m:
        return parse_measurement(m.group(1))[0], True
    return None, False


def identity_sources(workbook: dict) -> list[dict]:
    """Every measurement row that says who a customer is: the stored ones plus
    those discarded for a failed field. A discarded measurement is not
    imported, but its owner was measured, and customer choices (same person,
    preferred name) have to keep matching that person."""
    return workbook["measurements"] + workbook.get("discarded_measurements", [])


def overflows_measurement(value: Decimal) -> bool:
    """Whether a value does not fit NUMERIC(7, 3).

    PostgreSQL rounds before checking precision. The unrounded check comes
    first because round() raises on a figure with too many digits.
    """
    return abs(value) >= 10000 or abs(round(value, 3)) >= 10000


def identity_map(workbook: dict) -> dict:
    """Measurement No -> row, for deciding who owns a receipt. Never for
    storing: it includes the discarded rows."""
    return {m["measurement_no"]: m for m in identity_sources(workbook)}


def measured(measurement: dict) -> dict:
    """A measurement's values without the free-text notes, which say nothing
    about whose measurement it is or whether it holds any."""
    return {k: v for k, v in measurement.get("values", {}).items() if k != "notes"}


def customer_key(workbook, name, phone):
    """Resolve a workbook contact with its configured identity policy when available."""
    identity = workbook.get("customer_identity")
    return identity.key(name, phone) if identity else canon_key(name, phone)


def existing_customer_key(workbook, name, phone):
    """Apply automatic grouping only to database identities present in this workbook."""
    identity = workbook.get("customer_identity")
    if identity is None:
        return canon_key(name, phone)
    base = identity.base_key(name, phone)
    if base in workbook.get("customer_contact_keys", set()):
        return identity.key(name, phone)
    return base


def apply_customer_identity(workbook, identity, state=None):
    """Rebuild workbook identity evidence from source rows and existing measured customers."""
    # Rebuild from original names, not a previous automatic phone grouping.
    identity.phone_measured = None
    identity.phone_defaults = {}
    identity.measurement_links = {}
    identity.labels = {}
    workbook["customer_identity"] = identity
    workbook["customer_contact_keys"] = set()
    if "invoices" not in workbook or "measurements" not in workbook:
        return
    identity_measurements = identity_sources(workbook)
    for measurement in identity_measurements:
        measurement["key"] = identity.base_key(measurement["name"], measurement["phone"])
    sources = {m["measurement_no"]: m for m in identity_measurements}
    display, _ = customer_display(workbook, sources)
    workbook["customer_contact_keys"] = set(display) | {
        key for row in identity_measurements + workbook["invoices"]
        if (key := identity.base_key(row["name"], row["phone"])) is not None}
    records = []
    seen = set()

    def add_record(measurement, key):
        """Collect each source measurement once per resolved customer for identity review."""
        if key is None or (key, measurement["measurement_no"]) in seen:
            return
        seen.add((key, measurement["measurement_no"]))
        date = measurement.get("measurement_date")
        records.append({"name": display.get(key, (key[0], key[1]))[0], "phone": key[1],
                        "measurementNo": measurement["measurement_no"],
                        "date": date.isoformat() if hasattr(date, "isoformat") else str(date or ""),
                        "values": {k: str(v) for k, v in measured(measurement).items() if v is not None}})

    for measurement in identity_measurements:
        if any(v is not None for k, v in measured(measurement).items() if k != "notes"):
            add_record(measurement, measurement["key"])
    for invoice in workbook["invoices"]:
        for no in invoice["meas_nos"]:
            measurement = sources.get(no)
            if measurement and any(v is not None for k, v in measured(measurement).items() if k != "notes"):
                key = measurement_customer_key(workbook, measurement, invoice)
                add_record(measurement, key or invoice_customer_key(workbook, invoice, sources))
    # A measured person already in the database also protects a shared phone.
    if state:
        customers = {str(cid): (name, phone) for name, phone, cid in state["customer_rows"]}
        for cid, date, values in sorted(state.get("measurement_sigs", set()), key=lambda sig: (sig[0], sig[1], str(sig[2]))):
            if cid in customers:
                name, phone = customers[cid]
                records.append({"name": name, "phone": phone, "source": "database",
                                "customerId": cid, "date": date,
                                "values": {col: value for col, value in zip(MEASUREMENT_VALUE_COLS, values)
                                           if value not in {None, "NULL", "None"}}})
    # An exact receipt reference also identifies its name/phone on other receipts.
    # Conflicting or unusable references keep that contact unresolved.
    referenced_owners = collections.defaultdict(set)
    unresolved_contacts = set()
    for invoice in workbook["invoices"]:
        contact = identity.base_key(invoice["name"], invoice["phone"])
        if contact is None:
            continue
        for no in invoice["meas_nos"]:
            measurement = sources.get(no)
            if measurement and any(v is not None for k, v in measured(measurement).items() if k != "notes"):
                owner = measurement_customer_key(workbook, measurement, invoice)
                if owner:
                    referenced_owners[contact].add(owner)
                    continue
            unresolved_contacts.add(contact)
    reference_links = {contact: next(iter(owners)) for contact, owners in referenced_owners.items()
                       if len(owners) == 1 and contact not in unresolved_contacts}
    identity.configure_phones(list(display.values()), records, reference_links)
    for measurement in identity_measurements:
        measurement["key"] = identity.key(measurement["name"], measurement["phone"])


def measurement_customer_key(workbook, measurement, invoice=None):
    """Use the measurement's name; a linked receipt may supply a missing phone."""
    if measurement["key"] is not None:
        return measurement["key"]
    if invoice is not None and measurement.get("name"):
        return customer_key(workbook, measurement["name"],
                            measurement.get("phone") or invoice["phone"])
    return None


def invoice_customer_key(workbook, invoice, sources):
    """Use the sole referenced measurement owner, or resolve the receipt contact."""
    owners = {key for no in invoice["meas_nos"] if no in sources
              if any(v is not None for v in measured(sources[no]).values())
              if (key := measurement_customer_key(workbook, sources[no], invoice)) is not None}
    if len(owners) == 1:
        return next(iter(owners))
    # A family receipt can cover several people. Never choose one arbitrarily.
    return customer_key(workbook, invoice["name"], invoice["phone"])


def customer_display(workbook, sources):
    """The last retained measurement-sheet spelling wins for each customer."""
    display = {}
    linked = collections.defaultdict(list)
    for invoice in workbook["invoices"]:
        for no in invoice["meas_nos"]:
            linked[no].append(invoice)
    source_order = {no: index for index, no in enumerate(workbook.get("measurement_source_order", []))}
    measurements = sorted(identity_sources(workbook),
                          key=lambda m: source_order.get(m["measurement_no"], len(source_order)))
    for measurement in measurements:
        if measurement["key"]:
            display[measurement["key"]] = (measurement["name"], measurement["phone"])
        elif measurement.get("name"):
            for invoice in linked[measurement["measurement_no"]]:
                key = measurement_customer_key(workbook, measurement, invoice)
                if key:
                    display[key] = (measurement["name"], measurement.get("phone") or invoice["phone"])
    measurement_keys = set(display)
    for invoice in workbook["invoices"]:
        key = invoice_customer_key(workbook, invoice, sources)
        if key:
            display.setdefault(key, (invoice["name"], invoice["phone"]))
    identity = workbook.get("customer_identity")
    if identity:
        display = {key: (identity.display_name(key, name), phone)
                   for key, (name, phone) in display.items()}
        measurement_keys |= {key for key in display if key in identity.labels}
    return display, measurement_keys


def norm_payment_type(value: object) -> str | None:
    """Map a payment cell to benefit/cash/card/coupon, or NULL.

    Mixed strings ('card/benefit') take the first listed method; gift-card
    entries and the 'coupen' spelling count as coupons, and other unrecognized
    strings become NULL.
    """
    if value is None:
        return None
    s = re.sub(r"\s+", " ", str(value).strip().lower())
    if not s:
        return None
    for token in re.split(r"[/+&]", s):
        token = token.strip()
        if token in ("benefit", "card", "cash"):
            return token
        if token in ("coupon", "coupen") or token.startswith("gift"):
            return "coupon"
    return None


def parse_measurement_numbers(value: object) -> list[int]:
    if value is None:
        return []
    numbers: list[int] = []
    for match in re.finditer(r"(\d+)\s*[=\-]\s*(\d+)|(\d+)", str(value)):
        if match.group(1):
            numbers.extend([int(match.group(1))] * max(1, int(match.group(2))))
        else:
            numbers.append(int(match.group(3)))
    return numbers


# Workbook staff columns and the production stage each one records.
STAGE_COLUMNS = (
    ("cutting", "cutting_by"),
    ("stitching", "tailor_by"),
    ("finishing", "finishing_by"),
)


def stages_to_complete(active_stages, invoice: dict, finished: bool) -> list[tuple[str, bool]]:
    """Return the (stage_id, requires_delivery) pairs to mark done for one order.

    A finished receipt completes every active stage. Otherwise the deepest
    stage whose staff column holds a name marks how far the garment got, and
    every active stage up to it is done (a garment being stitched was cut, even
    when nobody wrote down who cut it); stages after it stay pending.
    """
    if finished:
        return [(stage_id, delivery) for stage_id, delivery, _ in active_stages]
    filled = {stage for stage, attr in STAGE_COLUMNS if invoice.get(attr)}
    deepest = max(
        (i for i, (_, _, name) in enumerate(active_stages) if name in filled),
        default=-1,
    )
    return [(stage_id, delivery) for stage_id, delivery, _ in active_stages[:deepest + 1]]


def split_price(total: Decimal, count: int) -> list[Decimal]:
    """Split a total evenly across orders; the remainder lands on the last."""
    if count <= 1:
        return [total]
    each = (total / Decimal(count)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    parts = [each] * (count - 1)
    parts.append((total - sum(parts)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))
    return parts


def load_sheet_rows(wb, name: str):
    """Read sheet data with original Excel row numbers and a normalized header index."""
    # Sheet names differ in letter case between copies of the workbook.
    matches = [title for title in wb.sheetnames if title.casefold() == name.casefold()]
    try:
        ws = wb[matches[0] if matches else name]
    except KeyError:
        raise SystemExit(
            f"Sheet {name!r} not found in the workbook. "
            f"Available sheets: {', '.join(wb.sheetnames)}"
        )
    it = ws.iter_rows(values_only=True)
    try:
        header = next(it)
    except StopIteration:
        return [], {}
    header = [str(h).strip() if h is not None else None for h in header]
    index = {}
    for i, h in enumerate(header):
        if h and h not in index:
            index[h] = i
    rows = [(number, r) for number, r in enumerate(it, start=2)
            if any(v is not None for v in r)]
    return rows, index


def get(row, index: dict, name: str, default=None):
    i = index.get(name)
    if i is None or i >= len(row):
        return default
    v = row[i]
    return default if v is None else v


class Report:
    def __init__(self) -> None:
        self.numeric = collections.Counter()
        self.samples = collections.Counter()
        self.parsing_issues = []
        self.measurement_failures = None

    def measurement_failure_summary(self) -> str:
        """Discarded measurements against the total, and which fields failed."""
        f = self.measurement_failures
        if f is None:
            return ""
        total, bad = f["total"], f["discarded"]
        pct = (100 * bad / total) if total else 0
        lines = ["== discarded measurements ==",
                 f"{bad} of {total} measurement rows discarded ({pct:.1f}%)",
                 f"  of which referenced by a 2026 receipt: {f['referenced']}"]
        if f["fields"]:
            lines.append("failed fields (a row can fail on several):")
            for field, n in f["fields"].most_common():
                lines.append(f"  {field:28} {n}")
        return "\n".join(lines)

    def count(self, key: str, n: int = 1) -> None:
        self.numeric[key] += n

    def anomaly(self, key: str, sample: object) -> None:
        self.numeric[key] += 1
        if self.numeric[key] <= 10:
            self.samples[f"{key}: {sample!r}"] += 1

    def parsing_issue(self, workbook, sheet, row_number, row, index, column, reason, action):
        """Keep every affected cell with its original Excel location and owner."""
        is_measurement = sheet == "Measurments"
        column_index = index.get(column)
        cell = (f"{openpyxl.utils.get_column_letter(column_index + 1)}{row_number}"
                if column_index is not None else "")
        self.parsing_issues.append({
            "workbook": str(Path(workbook).resolve()), "sheet": sheet,
            "row": row_number, "cell": cell, "column": column,
            "invoice_number": get(row, index, "Invoice"),
            "measurement_no": get(row, index, "Measurement No"),
            "customer_name": get(row, index, "Customer Name" if is_measurement else "Name"),
            "phone": get(row, index, "Customer Telephone" if is_measurement else "Telephone"),
            "raw_value": get(row, index, column), "issue": reason, "action": action,
        })
        self.count("parsing issues (see CSV)")

    def write_parsing_report(self, path):
        """Write an uncapped, Excel-readable CSV, replacing the old report atomically."""
        destination = Path(path)
        fields = ("workbook", "sheet", "row", "cell", "column", "invoice_number",
                  "measurement_no", "customer_name", "phone", "raw_value", "issue", "action")
        destination.parent.mkdir(parents=True, exist_ok=True)
        fd, temporary = tempfile.mkstemp(prefix=destination.name + ".", dir=destination.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8-sig", newline="") as output:
                writer = csv.DictWriter(output, fieldnames=fields)
                writer.writeheader()
                writer.writerows(self.parsing_issues)
            os.replace(temporary, destination)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)

    def summary(self, header: str) -> str:
        lines = [f"== {header} =="]
        for key in sorted(self.numeric):
            lines.append(f"{key:44} {self.numeric[key]}")
        if self.samples:
            lines.append("-- first samples --")
            for key, n in self.samples.items():
                lines.append(f"   {n}x {key}")
        return "\n".join(lines)


# Customer matching defaults to the canonical (name, phone) pair. Reviewed
# phone-scoped aliases are applied after reading, before numbering or writing.
# Historical ingest_choices.json decisions remain ignored.


def text_measurement(raw: object) -> str | None:
    """A free-text measurement: a lone number is written as the app shows it
    ('29 ¼'), anything else ('30 + 5 ½', '26/26 ½') exactly as the sheet has
    it, whitespace collapsed."""
    text = norm_name(raw)
    if text is None:
        return None
    parsed, ok = parse_measurement(text)
    if not ok or parsed is None:
        return text
    whole, fraction = divmod(abs(parsed), 1)
    sign = "-" if parsed < 0 else ""
    symbol = {v: k for k, v in VULGAR.items()}.get(fraction)
    if symbol is None:
        return format(parsed.normalize(), "f")
    return f"{sign}{symbol}" if whole == 0 else f"{sign}{whole} {symbol}"


FITTING_NOTES = {"fitting", "fiting"}


def clean_measurement_cell(src: str, raw: object) -> tuple[object, dict, list[str]]:
    """Resolve the sheet's known non-numeric conventions for one cell.

    Returns (raw to parse, {column: raw} for a second value the cell also
    carries, notes for the record's ``fit`` text):
    * Button / Aram Hole: a 'fitting' remark means no value yet -> ignored.
    * Button Fold / Open Fold: a trailing 'D' ('3 ½D') is dropped.
    * Neck Width: '1 in' / '1 INCH' parse as the number; 'DOWN' / 'NECK DOWN'
      is ignored and kept as the note 'Neck down'.
    * Cuffling: '9 ½*3' is cuff size * cuff width.
    * Shoulder: '18 (3)', '18 - 3', '18 * 3' are shoulder (shoulder drop).
    * Aram Hole: a letter O typed for a zero ('1O ¾', '2o - 24') is a zero.
    """
    if not isinstance(raw, str):
        return raw, {}, []
    s = re.sub(r"\s+", " ", raw.strip())
    low = s.casefold()
    if src in ("Button", "Aram Hole") and low in FITTING_NOTES:
        return None, {}, []
    if src in ("Button Fold", "Open Fold"):
        m = re.fullmatch(r"(.*\S)\s*d", low)
        if m:
            return s[:len(m.group(1))], {}, []
    if src == "Neck Width":
        if re.fullmatch(r"(?:neck )?down", low):
            return None, {}, ["Neck down"]
        m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(?:in|inch|inches)", low)
        if m:
            return m.group(1), {}, []
    if src == "Cuffling":
        m = re.fullmatch(r"(.+?)\s*\*\s*(.+)", s)
        if m:
            return m.group(1), {"cuff_width": m.group(2)}, []
    if src == "Shoulder":
        m = (re.fullmatch(r"(.+?)\s*\((.+)\)", s)
             or re.fullmatch(r"(.+?)\s*[-*_]\s*(\d.*)", s))
        if m:
            return m.group(1), {"shoulder_down": m.group(2)}, []
    if src == "Aram Hole":
        fixed = re.sub(r"(?<=\d)[Oo]", "0", s).rstrip(". ")
        if fixed != s:
            return fixed, {}, []
    return raw, {}, []


def read_workbook(path: Path, report: Report) -> dict:
    """Parse source sheets, recording invalid cells and retaining the chosen source rows."""
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)

    def issue(sheet, row_number, row, index, column, reason, action):
        report.parsing_issue(path, sheet, row_number, row, index, column, reason, action)

    def money(sheet, row_number, row, index, column, action):
        """Parse a money cell and report the fallback when its nonblank value is invalid."""
        raw = get(row, index, column)
        parsed = parse_money(raw)
        if parsed is None and raw is not None and str(raw).strip():
            issue(sheet, row_number, row, index, column, "Unparseable money value", action)
        return parsed

    def optional_date(sheet, row_number, row, index, column, action):
        """Parse an optional date and report invalid nonblank source values."""
        raw = get(row, index, column)
        if raw is not None and str(raw).strip() and not isinstance(raw, dt.datetime):
            issue(sheet, row_number, row, index, column, "Unparseable date", action)
        return raw

    def measurement_numbers(sheet, row_number, row, index):
        """Parse reference numbers while reporting invalid tokens with their source cells."""
        raw = get(row, index, "Measurement No")
        numbers = parse_measurement_numbers(raw)
        if not numbers and raw is not None and str(raw).strip():
            issue(sheet, row_number, row, index, "Measurement No",
                  "No measurement numbers found", "No measurement references imported")
        return numbers

    # ---- NEW: invoices + orders ---------------------------------------------
    rows, idx = load_sheet_rows(wb, "NEW")
    invoices = []
    for row_number, r in rows:
        date = get(r, idx, "Invoice Date")
        if not isinstance(date, dt.datetime):
            report.anomaly("NEW: undated row skipped (shell)", r[0])
            issue("NEW", row_number, r, idx, "Invoice Date", "Missing or unparseable invoice date", "Row skipped")
            continue
        status = str(get(r, idx, "Status") or "").strip().lower()
        if status == "cancel":
            report.count("NEW: cancelled rows skipped")
            continue
        invoice = {
            "invoice_number": get(r, idx, "Invoice"),
            "invoice_date": date.date(),
            "name": norm_name(get(r, idx, "Name")),
            "phone": norm_phone(get(r, idx, "Telephone")),
            "discount": money("NEW", row_number, r, idx, "Discount", "Discount defaults to 0") or Decimal("0"),
            "final": money("NEW", row_number, r, idx, "Final Amount", "Use INCL. VAT AMT, or 0 if unavailable"),
            "advance": money("NEW", row_number, r, idx, "Adavance", "Advance defaults to 0") or Decimal("0"),
            "pay1": norm_payment_type(get(r, idx, "Payment Type")),
            "pay2": norm_payment_type(get(r, idx, "Payment Type 2")),
            "meas_nos": measurement_numbers("NEW", row_number, r, idx),
            "thobs": get(r, idx, "Thobs No"),
            # The receipt's embroidery choice, kept verbatim (case included):
            # combos like '6,TV' are legacy free text, like any uncatalogued
            # design value the app prints as-is.
            "emd": norm_name(get(r, idx, "EMD")),
            # Sheet material names are ignored entirely (see module
            # docstring): fabric is unknown unless a placeholder is requested.
            "delivery": optional_date("NEW", row_number, r, idx, "Delivery Date", "Value ignored as a date"),
            "approval": optional_date("NEW", row_number, r, idx, "Approval By Mess Date", "Value ignored as a date"),
            "status": status,
            "cutting_by": norm_name(get(r, idx, "Cutting By")),
            "tailor_by": norm_name(get(r, idx, "Tailor By")),
            "finishing_by": norm_name(get(r, idx, "Finising By")),
        }
        if invoice["invoice_number"] is None:
            report.anomaly("NEW: dated row without invoice number", r[0])
            issue("NEW", row_number, r, idx, "Invoice", "Missing invoice number", "Row skipped")
            continue
        try:
            invoice["invoice_number"] = int(invoice["invoice_number"])
        except (TypeError, ValueError, OverflowError):
            report.anomaly("NEW: invalid invoice number skipped",
                           invoice["invoice_number"])
            issue("NEW", row_number, r, idx, "Invoice", "Invalid invoice number", "Row skipped")
            continue
        if invoice["final"] is None:
            invoice["final"] = money("NEW", row_number, r, idx, "INCL. VAT AMT", "Final amount defaults to 0") or Decimal("0")
        invoices.append(invoice)
    report.count("NEW: dated rows -> invoices", len(invoices))

    # Measurement numbers referenced by 2026 receipts also serve as lookup
    # keys: order measurements take their
    # values from the referenced sheet row, and repairs resolve through the
    # receipt(s) listing the number (see meas_to_invoices).
    referenced_numbers: set[int] = set()
    meas_to_invoices: dict[int, list[int]] = {}
    for inv in invoices:
        for no in inv["meas_nos"]:
            referenced_numbers.add(no)
            meas_to_invoices.setdefault(no, []).append(inv["invoice_number"])

    # ---- Measurments: customers + measurements ------------------------------
    rows, idx = load_sheet_rows(wb, "Measurments")
    kept: dict[int, tuple] = {}
    for row_number, r in rows:
        raw_no = get(r, idx, "Measurement No")
        try:
            no = int(raw_no)
        except (TypeError, ValueError, OverflowError):
            report.anomaly("Measurments: invalid measurement number skipped", raw_no)
            issue("Measurments", row_number, r, idx, "Measurement No", "Invalid measurement number", "Row skipped")
            continue
        if no not in kept:
            kept[no] = (row_number, r)
            continue
        _, existing = kept[no]
        new_date = get(r, idx, "Date")
        old_date = get(existing, idx, "Date")
        new_real = isinstance(new_date, dt.datetime) and not _is_placeholder(new_date)
        old_real = isinstance(old_date, dt.datetime) and not _is_placeholder(old_date)
        if new_real and (not old_real or new_date > old_date):
            kept[no] = (row_number, r)
            report.count("Measurments: edit kept over placeholder")
        else:
            report.count("Measurments: duplicate number dropped")
    report.count("Measurments: kept measurement rows", len(kept))

    measurements = []
    failed_fields = collections.Counter()
    failed_numbers: list[int] = []
    discarded: list[dict] = []
    for no, (row_number, r) in kept.items():
        row_failures: list[str] = []
        name = norm_name(get(r, idx, "Customer Name"))
        phone = norm_phone(get(r, idx, "Customer Telephone"))
        values = {}
        values["shoulder_down"] = None
        values["notes"] = None
        extras: dict[str, Decimal] = {}
        row_notes: list[str] = []
        for src, dst in MEASUREMENT_NUMERIC.items():
            cell = get(r, idx, src)
            cell, second_raw, notes = clean_measurement_cell(src, cell)
            if cell is not get(r, idx, src):
                report.count(f"Measurments: {src} cleaned by a known convention")
            row_notes.extend(notes)
            parsed, ok = parse_measurement(cell)
            if not ok:
                report.anomaly(f"Measurments: unparseable {src}", get(r, idx, src))
                issue("Measurments", row_number, r, idx, src, "Unparseable measurement", "Measurement discarded")
                row_failures.append(src)
            # NUMERIC(7, 3) tops out below 10 000; a larger figure is a
            # data-entry slip (e.g. hips 45436), not a real measurement.
            if parsed is not None and overflows_measurement(parsed):
                report.anomaly(f"Measurments: out of NUMERIC(7,3) range {src}",
                               get(r, idx, src))
                issue("Measurments", row_number, r, idx, src, "Outside NUMERIC(7,3) range", "Measurement discarded")
                row_failures.append(src)
                parsed = None
            values[dst] = parsed
            for extra_dst, extra_raw in second_raw.items():
                extra, extra_ok = parse_measurement(extra_raw)
                if not extra_ok or (extra is not None and overflows_measurement(extra)):
                    report.anomaly(f"Measurments: unparseable {src} (second value)", get(r, idx, src))
                    issue("Measurments", row_number, r, idx, src, "Unparseable measurement", "Measurement discarded")
                    row_failures.append(src)
                else:
                    extras[extra_dst] = extra
        if row_notes:
            values["notes"] = "; ".join(dict.fromkeys(row_notes))
        # A second value fills its column only when the sheet's own column for
        # it is empty; the sheet's explicit cell wins a disagreement.
        for dst, extra in extras.items():
            if values.get(dst) is None:
                values[dst] = extra
                report.count(f"Measurments: {dst} taken from a combined cell")
            elif values[dst] != extra:
                report.count(f"Measurments: {dst} cell kept over combined value")
        for src, dst in MEASUREMENT_FREE_TEXT.items():
            raw, _, _ = clean_measurement_cell(src, get(r, idx, src))
            if isinstance(raw, dt.datetime) or (
                    isinstance(raw, (int, float, Decimal)) and not isinstance(raw, bool)
                    and abs(raw) >= 10000):
                # Excel turned something like '9-18' into a date or a serial.
                report.anomaly(f"Measurments: unparseable {src}", get(r, idx, src))
                issue("Measurments", row_number, r, idx, src, "Date or out-of-range number", "Measurement discarded")
                row_failures.append(src)
                values[dst] = None
            else:
                values[dst] = text_measurement(raw)
        for src, dst in MEASUREMENT_TEXT.items():
            raw = get(r, idx, src)
            values[dst] = norm_name(raw) if raw is not None else None
        for src in DROPPED_MEASUREMENT:
            if get(r, idx, src) not in (None, "", 0):
                report.count(f"Measurments: dropped {src} (no schema home)")
        for suffix in ("2", "3"):
            for src in ("Thobe Type", "F.Pocket", "Collar", "Sleeve", "Patti",
                        "More Details"):
                if get(r, idx, f"{src} - {suffix}") not in (None, ""):
                    report.count(f"Measurments: ignored '- {suffix}' design variant")
        if row_failures:
            # A measurement with a bad field is not stored half-filled: a
            # garment cut to a partly blank record is worse than none.
            failed_numbers.append(no)
            failed_fields.update(set(row_failures))
        date = get(r, idx, "Date")
        if not isinstance(date, dt.datetime):
            optional_date("Measurments", row_number, r, idx, "Date", "Use placeholder date 2026-01-01")
            date = PLACEHOLDER_DATE
        entry = {
            "measurement_no": no,  # Also supplies the readable customer number.
            "name": name,
            "phone": phone,
            "key": canon_key(name, phone),
            "referenced": no in referenced_numbers,
            "measurement_date": date.date(),
            "values": values,
            "design": {
                "thobe_type": norm_name(get(r, idx, "Thobe Type - 1")),
                "f_pocket": norm_name(get(r, idx, "F.Pocket - 1")),
                "collar": norm_name(get(r, idx, "Collar - 1")),
                "sleeve": norm_name(get(r, idx, "Sleeve - 1")),
                "patti": norm_name(get(r, idx, "Patti - 1")),
                "more_details": norm_name(get(r, idx, "More Details - 1")),
            },
        }
        # A discarded measurement is never stored, but the person was still
        # measured: it keeps counting for who is who (see apply_customer_identity),
        # so a saved name choice does not stop matching because one cell failed.
        (discarded if row_failures else measurements).append(entry)
    report.measurement_failures = {
        "total": len(kept),
        "discarded": len(failed_numbers),
        "referenced": sum(1 for n in failed_numbers if n in referenced_numbers),
        "fields": failed_fields,
    }
    report.count("Measurments: storable measurement rows", len(measurements))
    report.count("Measurments: referenced by a 2026 receipt",
                 sum(1 for m in measurements if m["referenced"]))
    report.count("Measurments: unreferenced (standalone candidates)",
                 sum(1 for m in measurements if not m["referenced"]))
    report.count("Measurments: unreferenced without a customer (skipped later)",
                 sum(1 for m in measurements
                     if not m["referenced"] and m["key"] is None))

    # ---- customer verification (workbook side, no DB needed) --------------
    # One invoice = one customer, and identity is the (name, phone) pair with
    # before reviewed aliases: one phone with several names and one name with several
    # phones both stay separate customers. Everything ambiguous is reported
    # here so a human can confirm the script did not split or join wrongly.
    # Receipt-vs-measurement mismatches always resolve to the measurement's
    # customer (its phone is the one kept).
    phone_to_names: dict[str, set[str]] = {}
    name_to_phones: dict[str, set[str]] = {}
    source_by_no = {m["measurement_no"]: m for m in measurements}
    effective, _ = customer_display({"invoices": invoices, "measurements": measurements}, source_by_no)
    for name, phone in effective.values():
        phone_to_names.setdefault(phone, set()).add(name)
        name_to_phones.setdefault(name.casefold(), set()).add(phone)
    for phone, names in phone_to_names.items():
        if len(names) > 1:
            report.anomaly("customers: one phone, several names (review candidates)",
                            f"{phone} -> {sorted(names)[:4]}")
    for cname, phones in name_to_phones.items():
        if len(phones) > 1:
            report.anomaly("customers: one name, several phones (kept separate)",
                            f"{cname} -> {sorted(phones)[:4]}")
    inv_by_number = {inv["invoice_number"]: inv for inv in invoices}

    for no, inv_nos in meas_to_invoices.items():
        src = source_by_no.get(no)
        if src is None or src["key"] is None:
            continue
        for inv_no in inv_nos:
            inv = inv_by_number[inv_no]
            inv_key = canon_key(inv["name"], inv["phone"])
            if inv_key is None:
                continue
            if inv_key != src["key"]:
                report.anomaly(
                    "customers: receipt vs measurement mismatch (measurement wins)",
                    f"invoice {inv_no} ({inv['name']}/{inv['phone']})"
                    f" vs no {no} ({src['name']}/{src['phone']})",
                )

    # ---- Repairing (2026 only): order_repairs -------------------------------
    # Tolerate the misspelled sheet name ("Reparing") found in some copies of
    # the workbook; the canonical spelling wins when both exist.
    repair_sheet = "Repairing" if "Repairing" in wb.sheetnames else "Reparing"
    rows, idx = load_sheet_rows(wb, repair_sheet)
    repairs = []
    for row_number, r in rows:
        date = get(r, idx, "RECEIPT DATE")
        if not isinstance(date, dt.datetime):
            issue(repair_sheet, row_number, r, idx, "RECEIPT DATE", "Missing or unparseable receipt date", "Row skipped")
            continue
        if date.year != 2026:
            continue
        status = str(get(r, idx, "STUTES") or "").strip().lower()
        if status == "cancel":
            report.count("Repairing: cancelled rows skipped")
            continue
        repairs.append({
            "meas_nos": measurement_numbers(repair_sheet, row_number, r, idx),
            "reported_on": date.date(),
            "reason": norm_name(get(r, idx, "Problem")) or "Repair",
            "charge": money(repair_sheet, row_number, r, idx, "INCL. VAT AMT", "Repair charge defaults to 0") or Decimal("0"),
            "raw_status": status,
            "collected": optional_date(repair_sheet, row_number, r, idx, "RECEIVED     DATE", "Value ignored as a completion date"),
        })
    report.count("Repairing: 2026 rows -> repair candidates", len(repairs))

    # Gift Orders is deliberately ignored: old coupons are not imported.
    wb.close()
    return {
        "invoices": invoices,
        "measurements": measurements,
        "discarded_measurements": discarded,
        # Naming follows retained Excel row positions without reordering history.
        "measurement_source_order": [no for no, _ in sorted(kept.items(), key=lambda item: item[1][0])],
        "repairs": repairs,
        # Workbook lookup: measurement no -> receipt
        # numbers listing it. Orders and repairs resolve through it.
        "meas_to_invoices": meas_to_invoices,
    }


MEASUREMENT_VALUE_COLS = (
    "front_height", "back_height", "chest", "waist", "hip", "shoulder",
    "sleeve_length", "neck_size", "open_hand", "chest_up", "cuff_width",
    "cuff_size", "neck_width", "armhole", "fo_width", "fo", "full_body",
    "sleeve_half", "bottom", "bottom_fold", "open_fold",
    "front_pocket_length",
    "front_pocket_length_by_width",
    "mobile_pocket_length_by_width",
    "side_pocket_length_by_width",
    "shoulder_down",
)


MEASUREMENT_TEXT_COLS = frozenset({
    "armhole",
    "sleeve_length",
    "sleeve_half",
    "bottom",
    "front_pocket_length_by_width",
    "mobile_pocket_length_by_width",
    "side_pocket_length_by_width",
})

# Include fields absent from the legacy workbook so app-created measurements
# with extra body details, type or fit are never mistaken for an exact match.
MEASUREMENT_MATCH_COLS = (*MEASUREMENT_VALUE_COLS, "side_pocket", "type", "fit")
MEASUREMENT_MATCH_TEXT_COLS = MEASUREMENT_TEXT_COLS | {"type", "fit"}


def _canon_num(value: object) -> str:
    """Scale-insensitive numeric key for measurement signatures.

    NUMERIC(7, 3) storage normalizes scale (Decimal('32') comes back as
    Decimal('32.000')) and rounds past three decimals, so compare what Postgres
    keeps: quantized to 3dp (half away from zero, as NUMERIC does), then
    scale-free.
    """
    if value is None:
        return "NULL"
    try:
        d = Decimal(str(value)).quantize(Decimal("0.001"), rounding=ROUND_HALF_UP)
    except Exception:
        return str(value)
    d = d.normalize()
    if d == 0:
        return "0"
    return format(d, "f")


def measurement_signature(customer_id: str, measurement_date, values: dict) -> tuple:
    """Customer, date and stored values, retained for identity review context."""
    return (
        customer_id,
        measurement_date.isoformat() if hasattr(measurement_date, "isoformat") else str(measurement_date),
        measurement_values_signature(customer_id, values)[1],
    )


def measurement_values_signature(customer_id: str, values: dict) -> tuple:
    """An exact stored measurement set for one customer, independent of date."""
    return (customer_id, tuple(
        _canon_num(values.get(col)) if col not in MEASUREMENT_MATCH_TEXT_COLS else
        None if values.get(col) is None else str(values[col])
        for col in MEASUREMENT_MATCH_COLS))


def load_db_state(conn) -> dict:
    """Index existing customers, imports and exact measurements for an idempotent run."""
    with conn.cursor() as cur:
        # Receipt numbers are the sales series; repair invoices count separately.
        cur.execute("SELECT invoice_number FROM invoices WHERE kind = 'sale'")
        invoice_numbers = {row[0] for row in cur.fetchall()}
        cur.execute("SELECT name, mobile_no, id FROM customers")
        customer_rows = [(str(n), str(m), str(i)) for n, m, i in cur.fetchall()]
        cur.execute("SELECT order_id, reported_on, reason FROM order_repairs")
        repairs = {(str(a), b, c) for a, b, c in cur.fetchall()}
        cur.execute("SELECT name, id FROM order_stages")
        stages = {str(name): str(id_) for name, id_ in cur.fetchall()}
        cur.execute(
            "SELECT id, requires_delivery, name FROM order_stages "
            "WHERE is_active ORDER BY sort_order, name"
        )
        active_stages = [(str(row[0]), bool(row[1]), str(row[2])) for row in cur.fetchall()]
        cur.execute(
            """
            SELECT id, customer_id, measurement_date,
                front_height, back_height, chest, waist, hip, shoulder,
                sleeve_length, neck_size, open_hand, chest_up, cuff_width,
                cuff_size, neck_width, armhole, fo_width, fo, full_body,
                sleeve_half, bottom, bottom_fold, open_fold,
                front_pocket_length,
                front_pocket_length_by_width,
                mobile_pocket_length_by_width,
                side_pocket_length_by_width,
                shoulder_down, side_pocket, type, fit
            FROM measurements
            ORDER BY customer_id, measurement_number, id
            """
        )
        measurement_sigs = set()
        measurement_ids = {}
        measurement_duplicates = []
        measurement_dates = {}
        measurement_date_updates = {}
        for row in cur.fetchall():
            mid, cid, mdate = str(row[0]), str(row[1]), row[2]
            vals = dict(zip(MEASUREMENT_MATCH_COLS, row[3:]))
            measurement_sigs.add(measurement_signature(cid, mdate, vals))
            key = measurement_values_signature(cid, vals)
            if key in measurement_ids:
                measurement_duplicates.append((mid, measurement_ids[key]))
                if mdate.isoformat() > measurement_dates[key]:
                    measurement_dates[key] = mdate.isoformat()
                    measurement_date_updates[measurement_ids[key]] = mdate.isoformat()
            else:
                measurement_ids[key] = mid
                measurement_dates[key] = mdate.isoformat()
        cur.execute(
            """
            SELECT i.invoice_number, o.id
            FROM orders o JOIN invoices i ON i.id = o.invoice_id
            """
        )
        orders_by_invoice: dict[int, list[str]] = collections.defaultdict(list)
        for inv_no, order_id in cur.fetchall():
            orders_by_invoice[int(inv_no)].append(str(order_id))
    return {
        "invoice_numbers": invoice_numbers,
        "customer_rows": customer_rows,
        "repairs": repairs,
        "stages": stages,
        "active_stages": active_stages,
        "measurement_sigs": measurement_sigs,
        "measurement_ids": measurement_ids,
        "measurement_duplicates": measurement_duplicates,
        "measurement_dates": measurement_dates,
        "measurement_date_updates": measurement_date_updates,
        "orders_by_invoice": orders_by_invoice,
    }


def consolidate_existing_measurements(cur, state, report):
    """Retain the earliest permanent ID and redirect exact duplicate references."""
    duplicates = state.get("measurement_duplicates", [])
    if not duplicates:
        return
    expected = {mid: key for key, mid in state["measurement_ids"].items()}
    for duplicate, keeper in duplicates:
        expected[duplicate] = expected[keeper]
    ids = [(mid,) for mid in sorted({mid for pair in duplicates for mid in pair})]
    # Lock before rewriting references, including ON DELETE SET NULL repair links.
    # Refuse a stale comparison instead of deleting a measurement edited meanwhile.
    rows = execute_values(cur, f"""
        SELECT target.id, target.customer_id, target.measurement_date,
               {', '.join('target.' + column for column in MEASUREMENT_MATCH_COLS)},
               target.notes
        FROM measurements AS target JOIN (VALUES %s) AS wanted(id) ON target.id = wanted.id
        ORDER BY target.id FOR UPDATE OF target
    """, ids, template="(%s::uuid)", page_size=1000, fetch=True)
    if {str(row[0]) for row in rows} != {mid for (mid,) in ids}:
        raise ValueError("Measurements changed during consolidation; rerun the import")
    notes_by_id = {str(row[0]): row[-1] for row in rows}
    for row in rows:
        mid, cid, date = str(row[0]), str(row[1]), row[2]
        key = measurement_values_signature(cid, dict(zip(MEASUREMENT_MATCH_COLS, row[3:-1])))
        if key != expected[mid]:
            raise ValueError("Measurements changed during consolidation; rerun the import")
        note_measurement_date(state, key, state["measurement_ids"][key], date)
    # The duplicates are about to be deleted: their remarks go to the keeper.
    for duplicate, keeper in duplicates:
        merged = merge_notes(notes_by_id.get(keeper), notes_by_id.get(duplicate))
        if merged != notes_by_id.get(keeper):
            cur.execute("UPDATE measurements SET notes = %s WHERE id = %s", (merged, keeper))
            notes_by_id[keeper] = merged
    for table, column in (("orders", "measurement_id"),
                          ("order_repairs", "fixed_measurement_id")):
        execute_values(cur, f"""
            UPDATE {table} AS target SET {column} = matches.keep_id
            FROM (VALUES %s) AS matches(duplicate_id, keep_id)
            WHERE target.{column} = matches.duplicate_id
        """, duplicates, template="(%s::uuid, %s::uuid)", page_size=1000)
    deleted = execute_values(cur, """
        DELETE FROM measurements AS target
        USING (VALUES %s) AS matches(duplicate_id, keep_id)
        WHERE target.id = matches.duplicate_id
        RETURNING target.id
    """, duplicates, template="(%s::uuid, %s::uuid)", page_size=1000, fetch=True)
    report.count("measurements existing duplicates consolidated", len(deleted))


def merge_notes(*notes: str | None) -> str | None:
    """Join remarks without repeating one that is already there."""
    parts: list[str] = []
    for note in notes:
        for part in (note or "").split("; "):
            part = part.strip()
            if part and part not in parts:
                parts.append(part)
    return "; ".join(parts) or None


def keep_notes(cur, measurement_id, measurement) -> None:
    """A reused snapshot keeps the remarks of every row that shares it."""
    notes = measurement["values"].get("notes")
    if not notes:
        return
    cur.execute("SELECT notes FROM measurements WHERE id = %s", (measurement_id,))
    stored = cur.fetchone()[0]
    merged = merge_notes(stored, notes)
    if merged != stored:
        cur.execute("UPDATE measurements SET notes = %s WHERE id = %s", (merged, measurement_id))


def reuse_or_insert_measurement(cur, customer_id, measurement, state, report):
    """Reuse an exact customer snapshot or insert it, tracking its latest source date."""
    key = measurement_values_signature(customer_id, measurement["values"])
    measurement_ids = state.setdefault("measurement_ids", {})
    if key in measurement_ids:
        note_measurement_date(state, key, measurement_ids[key], measurement["measurement_date"])
        keep_notes(cur, measurement_ids[key], measurement)
        report.count("measurements identical reused")
        return measurement_ids[key]
    cur.execute(f"INSERT INTO measurements {MEASUREMENT_COLUMNS} "
                f"VALUES {MEASUREMENT_PLACEHOLDERS} RETURNING id",
                measurement_params(customer_id, measurement))
    measurement_id = str(cur.fetchone()[0])
    measurement_ids[key] = measurement_id
    state.setdefault("measurement_dates", {})[key] = measurement["measurement_date"].isoformat()
    state["measurement_sigs"].add(measurement_signature(
        customer_id, measurement["measurement_date"], measurement["values"]))
    report.count("measurements for orders created")
    return measurement_id


def note_measurement_date(state, key, measurement_id, date):
    """Queue only a later date for a reused measurement snapshot."""
    date = date.isoformat()
    dates = state.setdefault("measurement_dates", {})
    if key not in dates or date > dates[key]:
        dates[key] = date
        state.setdefault("measurement_date_updates", {})[measurement_id] = date


def advance_measurement_dates(cur, state, report):
    """Apply queued latest dates without moving a measurement backward in time."""
    updates = list(state.get("measurement_date_updates", {}).items())
    if not updates:
        return
    changed = execute_values(cur, """
        UPDATE measurements AS target SET measurement_date = matches.latest_date
        FROM (VALUES %s) AS matches(measurement_id, latest_date)
        WHERE target.id = matches.measurement_id AND target.measurement_date < matches.latest_date
        RETURNING target.id
    """, updates, template="(%s::uuid, %s::date)", page_size=1000, fetch=True)
    report.count("measurement dates advanced", len(changed))


def choose_branch(conn, branch_arg: str | None, report: Report) -> tuple[object, str]:
    return select_branch(conn, branch_arg, "receives_orders", DEFAULT_BRANCH, report)


MEASUREMENT_COLUMNS = """(
                customer_id, measurement_date,
                front_height, back_height, chest, waist, hip, shoulder,
                sleeve_length, neck_size, open_hand, chest_up, cuff_width,
                cuff_size, neck_width, armhole, fo_width, fo, full_body,
                sleeve_half, bottom, bottom_fold, open_fold,
                front_pocket_length,
                front_pocket_length_by_width,
                mobile_pocket_length_by_width,
                side_pocket_length_by_width,
                shoulder_down, notes
            )"""
MEASUREMENT_PLACEHOLDERS = """(
                %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s
            )"""


def measurement_params(customer_id: str, m: dict) -> tuple:
    """Values tuple matching MEASUREMENT_COLUMNS order."""
    v = m["values"]
    return (
        customer_id,
        m["measurement_date"],
        v["front_height"],
        v["back_height"],
        v["chest"],
        v["waist"],
        v["hip"],
        v["shoulder"],
        v["sleeve_length"],
        v["neck_size"],
        v["open_hand"],
        v["chest_up"],
        v["cuff_width"],
        v["cuff_size"],
        v["neck_width"],
        v["armhole"],
        v["fo_width"],
        v["fo"],
        v["full_body"],
        v["sleeve_half"],
        v["bottom"],
        v["bottom_fold"],
        v["open_fold"],
        v["front_pocket_length"],
        v["front_pocket_length_by_width"],
        v["mobile_pocket_length_by_width"],
        v["side_pocket_length_by_width"],
        v.get("shoulder_down"),
        v.get("notes"),
    )


def has_usable_values(m: dict) -> bool:
    """Whether a sheet row contributes a measurement or design to an order."""
    if any(v is not None for k, v in m["values"].items() if k != "notes"):
        return True
    return any(v is not None for v in m["design"].values())


def has_stored_values(m: dict) -> bool:
    """Whether a sheet row carries anything the measurements table can hold.

    Design-only rows count as empty for standalone purposes: design travels
    on orders, which a standalone row never gets, so importing one would
    store a customer + date with every value NULL.
    """
    return any(v is not None for k, v in m["values"].items() if k != "notes")


def report_measurement_consolidation(workbook, report):
    """Preview distinct stored sets without connecting to the database."""
    signatures = set()
    candidates = 0

    def include(owner, measurement):
        """Count exact snapshot reuse for one resolved owner without writing to the database."""
        nonlocal candidates
        if owner:
            candidates += 1
            signatures.add(measurement_values_signature(owner, measurement["values"]))

    for measurement in workbook["measurements"]:
        if not measurement["referenced"] and has_stored_values(measurement):
            include(measurement["key"], measurement)
    sources = {m["measurement_no"]: m for m in workbook["measurements"]}
    owners = identity_map(workbook)
    invoices_seen = set()
    for invoice in workbook["invoices"]:
        if invoice["invoice_number"] in invoices_seen:
            continue
        invoices_seen.add(invoice["invoice_number"])
        owner = invoice_customer_key(workbook, invoice, owners)
        if not owner:
            continue
        for number in invoice["meas_nos"]:
            measurement = sources.get(number)
            if measurement and has_usable_values(measurement):
                include(measurement_customer_key(workbook, measurement, invoice) or owner, measurement)
    report.count("measurement sets after consolidation", len(signatures))
    report.count("duplicate measurement records consolidated", candidates - len(signatures))


def legacy_customer_numbers(workbook: dict, report: Report) -> tuple[dict, int]:
    """Highest legacy Measurement No per canonical customer, plus reserved max.

    Reserve every valid source/reference number, including unused, orphaned,
    and older measurements, before allocating numbers to unmapped customers.
    """
    if "customer_identity" not in workbook:
        apply_customer_identity(workbook, CustomerIdentity([], canon_key))
    sources = identity_map(workbook)
    receipt_owners: dict[int, set[tuple[str, str]]] = collections.defaultdict(set)
    reserved = set()
    for inv in workbook["invoices"]:
        key = invoice_customer_key(workbook, inv, sources)
        for no in inv["meas_nos"]:
            if 0 < no < 9223372036854775807:
                reserved.add(no)
                if key:
                    receipt_owners[no].add(key)

    candidates: dict[tuple[str, str], set[int]] = collections.defaultdict(set)
    for measurement in identity_sources(workbook):
        no = measurement["measurement_no"]
        if not 0 < no < 9223372036854775807:
            report.anomaly("customers: invalid legacy number (automatic ID used)", no)
            continue
        reserved.add(no)
        key = measurement["key"]
        if key is None:
            owners = receipt_owners[no]
            if len(owners) != 1:
                if owners:
                    report.anomaly("customers: shared ownerless measurement (automatic IDs used)", no)
                continue
            key = next(iter(owners))
        candidates[key].add(no)

    identity = workbook.get("customer_identity") or CustomerIdentity([], canon_key)
    explicit = getattr(identity, "customer_numbers", {})
    numbers = {}
    for key, values in candidates.items():
        if key in explicit:
            chosen = explicit[key]
            if chosen not in reserved:
                report.anomaly("customers: explicit measurement number not in workbook (automatic ID used)",
                               f"{key} -> {chosen}")
            else:
                numbers[key] = chosen
                if chosen != max(values):
                    report.anomaly("customers: explicit measurement number selected",
                                   f"{key}: {sorted(values)} -> C-{chosen}")
                continue
        numbers[key] = max(values)
        if len(values) > 1:
            report.anomaly("customers: highest measurement number selected",
                           f"{key}: {sorted(values)} -> C-{numbers[key]}")
    report.count("customers with legacy measurement numbers", len(numbers))
    return numbers, max(reserved, default=0)


def perform_insert(conn, workbook: dict, branch_id: str, report: Report,
                   material_name: str | None = DEFAULT_MATERIAL,
                   material_amount: Decimal = Decimal("1"),
                   production_branch_id: object | None = None) -> None:
    """Import reviewed customers, measurements and invoices in the caller's transaction."""
    if (not material_amount.is_finite() or material_amount <= 0
            or material_amount > Decimal("99999999.99")
            or material_amount != material_amount.quantize(Decimal("0.01"))):
        raise ValueError("material amount must be positive with at most two decimal places")
    state = load_db_state(conn)
    identity = workbook.get("customer_identity") or CustomerIdentity([], canon_key)
    apply_customer_identity(workbook, identity, state)
    if identity.name_questions:
        raise ValueError("Choose a customer name for each unmeasured phone group using review_customers.py before importing")
    # Never silently choose between existing records after adding an alias.
    existing = {}
    for name, phone, customer_id in state["customer_rows"]:
        key = existing_customer_key(workbook, name, phone)
        if key and key in existing and existing[key] != customer_id:
            raise ValueError(
                f"Multiple existing customers resolve to {key}; reconcile those records before importing")
        if key:
            existing[key] = customer_id
    _, issuing_branch_name = require_branch(conn, branch_id, "receives_orders")
    if production_branch_id is None:
        production_branch_id, _ = select_branch(conn, None, "produces_orders", None, report)
    else:
        require_branch(conn, production_branch_id, "produces_orders")
    legacy_numbers, reserved_max = legacy_customer_numbers(workbook, report)
    with conn.cursor() as cur:
        # The app takes the customer number counter first in any transaction
        # that may create a customer, then locks sale invoices (by id) before
        # measurement counters, repair rows and the repair number counter.
        # Taking them all first, in that order, makes a booking made during an
        # import wait instead of deadlocking.
        cur.execute("SELECT 1 FROM customer_number_counter FOR UPDATE")
        cur.execute(
            "SELECT id FROM invoices WHERE kind = 'sale' ORDER BY id FOR UPDATE"
        )
        consolidate_existing_measurements(cur, state, report)
        measurement_ids = state.setdefault("measurement_ids", {})
        # Legacy fabric is unknown by default; a placeholder is opt-in.
        placeholder_material_id = None
        if material_name is not None:
            cur.execute("SELECT id FROM materials WHERE name = %s LIMIT 1",
                        (material_name,))
            row = cur.fetchone()
            if row is None:
                cur.execute(
                    "INSERT INTO materials (name, unit) VALUES (%s, 'meters') RETURNING id",
                    (material_name,),
                )
                placeholder_material_id = str(cur.fetchone()[0])
                report.count(f"materials created: {material_name}")
            else:
                placeholder_material_id = str(row[0])
                report.count(f"materials reused: {material_name}")

        # Measurement-sheet names take precedence over linked receipt names.
        source_by_no = {m["measurement_no"]: m for m in workbook["measurements"]}
        owner_sources = identity_map(workbook)
        display, measurement_keys = customer_display(workbook, owner_sources)
        db_customers: dict[tuple[str, str], str] = {}
        for name, mobile, id_ in state["customer_rows"]:
            key = existing_customer_key(workbook, name, mobile)
            if key is None:
                continue
            if key not in db_customers:
                db_customers[key] = id_
            else:
                report.count("customers already merged in DB (same canonical key)")
        new_customers = {k: v for k, v in display.items() if k not in db_customers}
        existing_names = {customer_id: name for name, _, customer_id in state["customer_rows"]}
        for key in sorted(measurement_keys & db_customers.keys()):
            name, _ = display[key]
            customer_id = db_customers[key]
            if existing_names[customer_id] != name:
                cur.execute("UPDATE customers SET name=%s WHERE id=%s", (name, customer_id))
                report.count("customer names updated from measurement sheet")
        # Move above all workbook numbers before automatic inserts. Never
        # rewind a counter already advanced by an earlier import/app write.
        cur.execute(
            "UPDATE customer_number_counter SET last_number = GREATEST(last_number, %s)",
            (reserved_max,),
        )
        cur.execute("SELECT customer_number FROM customers")
        taken_numbers = {row[0] for row in cur.fetchall()}
        for key, (name, phone) in new_customers.items():
            number = legacy_numbers.get(key)
            if number is not None and number in taken_numbers:
                report.anomaly("customers: legacy number already in use (automatic ID used)",
                               f"{key} -> {number}")
                number = None
            if number is None:
                cur.execute(
                    # NOT EXISTS rather than ON CONFLICT alone: the numbering
                    # trigger fires before a conflict is found, so a skipped
                    # row would still use up a number.
                    "INSERT INTO customers (name, mobile_no) SELECT %s, %s "
                    "WHERE NOT EXISTS (SELECT 1 FROM customers WHERE name=%s AND mobile_no=%s) "
                    "ON CONFLICT (name, mobile_no) DO NOTHING",
                    (name, phone, name, phone),
                )
                report.count("customers assigned automatic numbers")
            else:
                cur.execute(
                    "INSERT INTO customers (name, mobile_no, customer_number) "
                    "VALUES (%s, %s, %s) "
                    "ON CONFLICT (name, mobile_no) DO NOTHING",
                    (name, phone, number),
                )
                taken_numbers.add(number)
                report.count("customers assigned legacy measurement numbers")
        report.count("customers created", len(new_customers))
        cur.execute("SELECT name, mobile_no, id FROM customers")
        customer_ids: dict[tuple[str, str], str] = {}
        for n, m, id_ in cur.fetchall():
            key = existing_customer_key(workbook, str(n), str(m))
            if key and key not in customer_ids:
                customer_ids[key] = str(id_)

        # ---- measurements ---------------------------------------------------
        # Standalone history and order references share the same exact-value index.
        standalone_to_add = {}
        for m in workbook["measurements"]:
            if m["referenced"]:
                continue
            if not has_stored_values(m):
                report.count("measurements empty skipped (no values to store)")
                continue
            if m["key"] is None:
                report.count("measurements orphan skipped (no customer, unreferenced)")
                continue
            akey = m["key"]
            if akey not in customer_ids:
                report.anomaly("measurements orphan skipped (no customer, unreferenced)",
                               m["measurement_no"])
                continue
            key = measurement_values_signature(customer_ids[akey], m["values"])
            if key in measurement_ids:
                note_measurement_date(state, key, measurement_ids[key], m["measurement_date"])
                keep_notes(cur, measurement_ids[key], m)
                report.count("measurements identical reused")
                continue
            parameters = measurement_params(customer_ids[akey], m)
            if key in standalone_to_add:
                report.count("measurements identical reused")
                merged = merge_notes(standalone_to_add[key][-1], parameters[-1])
                if parameters[1] > standalone_to_add[key][1]:
                    standalone_to_add[key] = parameters
                standalone_to_add[key] = (*standalone_to_add[key][:-1], merged)
            else:
                standalone_to_add[key] = parameters
        if standalone_to_add:
            rows = execute_values(cur,
                f"INSERT INTO measurements {MEASUREMENT_COLUMNS} VALUES %s "
                f"RETURNING id, customer_id, measurement_date, {', '.join(MEASUREMENT_VALUE_COLS)}",
                list(standalone_to_add.values()), page_size=1000, fetch=True)
            for row in rows:
                mid, cid, date = str(row[0]), str(row[1]), row[2]
                values = dict(zip(MEASUREMENT_VALUE_COLS, row[3:]))
                key = measurement_values_signature(cid, values)
                measurement_ids[key] = mid
                state.setdefault("measurement_dates", {})[key] = date.isoformat()
                state["measurement_sigs"].add(measurement_signature(cid, date, values))
        report.count("measurements standalone created", len(standalone_to_add))

        # ---- invoices + orders ----------------------------------------------
        stage_ids = state["stages"]

        # Orders resolve through receipts, so this also serves repairs on a
        # re-run: number -> receipt(s) -> orders, all without a stored key.
        order_by_invoice: dict[int, list[str]] = collections.defaultdict(list)
        for inv_no, order_ids in state["orders_by_invoice"].items():
            order_by_invoice[inv_no].extend(order_ids)
        # ---- repairs, interleaved with the sales by date ---------------------
        # Repairs still use the workbook lookup: number -> receipt(s) listing
        # it in this workbook -> orders on those receipts (created in this run
        # or already in the DB). They are inserted in date order alongside the
        # sales, each as soon as its order exists, so repair invoice numbers
        # and row order follow time instead of trailing every sale.
        meas_to_invoices = workbook["meas_to_invoices"]
        repair_status = {"done": "completed", "ready": "in_progress"}
        pending_repairs = sorted(workbook["repairs"], key=lambda r: r["reported_on"])

        def insert_repair(order_id, reason, reported_on, charge, status, completed_at, paid):
            taxable = (charge / (1 + LEGACY_VAT_RATE)).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP)
            issued = dt.datetime.combine(reported_on, dt.time())
            cur.execute(
                """
                INSERT INTO invoices (
                    kind, created_at, invoice_date, total_price, branch_id,
                    issuing_branch_id, issuing_branch_name, collection_method,
                    customer_id, vat_rate, taxable_amount, vat_amount
                )
                SELECT 'repair', %s, %s, %s, i.branch_id, i.issuing_branch_id,
                       i.issuing_branch_name, i.collection_method,
                       m.customer_id, %s, %s, %s
                FROM orders o
                JOIN invoices i ON i.id = o.invoice_id
                JOIN measurements m ON m.id = o.measurement_id
                WHERE o.id = %s
                RETURNING id
                """,
                (issued, issued, charge, LEGACY_VAT_RATE, taxable,
                 charge - taxable, order_id),
            )
            repair_invoice_id = cur.fetchone()[0]
            cur.execute(
                """
                INSERT INTO invoice_items
                    (invoice_id, kind, description, quantity, unit_price, line_total)
                VALUES (%s, 'repair', %s, 1, %s, %s)
                RETURNING id
                """,
                (repair_invoice_id, f"Repair — {reason}", charge, charge),
            )
            repair_item_id = cur.fetchone()[0]
            if paid and charge > 0:
                cur.execute(
                    """
                    INSERT INTO invoice_payments (invoice_id, order_id, amount, payment_type)
                    VALUES (%s, NULL, %s, NULL)
                    """,
                    (repair_invoice_id, charge),
                )
            cur.execute(
                """
                INSERT INTO order_repairs
                    (order_id, invoice_id, invoice_item_id, reason, reported_on,
                     status, completed_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                """,
                (order_id, repair_invoice_id, repair_item_id, reason, reported_on,
                 status, completed_at),
            )

            report.count("repairs created")

        reached_invoices: set[int] = set()  # receipts the loop below has finished with
        repairs_attached: list[int] = []

        def flush_repairs(up_to, final=False):
            nonlocal pending_repairs
            still = []
            for rep in pending_repairs:
                if not final and rep["reported_on"] > up_to:
                    still.append(rep)
                    continue
                if not rep["meas_nos"]:
                    report.count("repairs skipped (no measurement no)")
                    continue
                # The repair goes to the first listed receipt that has orders.
                # An earlier listed receipt not reached yet could still gain
                # orders, so wait for it: otherwise a rerun (when every order
                # exists) would pick a different order and insert it twice.
                order_id = None
                waiting = False
                for inv_no in meas_to_invoices.get(rep["meas_nos"][0], []):
                    if order_by_invoice.get(inv_no):
                        order_id = order_by_invoice[inv_no][0]
                        break
                    if not final and inv_no not in reached_invoices:
                        waiting = True
                        break
                if waiting:
                    still.append(rep)
                    continue
                if order_id is None:
                    report.count("repairs skipped (measurement has no order)")
                    continue
                repairs_attached.append(rep["meas_nos"][0])
                if (order_id, rep["reported_on"], rep["reason"]) in state["repairs"]:
                    report.count("repairs already present (skipped)")
                    continue
                completed_at = rep["collected"] if isinstance(rep["collected"], dt.datetime) else None
                insert_repair(order_id, rep["reason"], rep["reported_on"], rep["charge"],
                              repair_status.get(rep["raw_status"], "open"), completed_at,
                              rep["raw_status"] == "done")
            pending_repairs = still

        steps = 0
        previous_invoice = None
        for inv in workbook["invoices"]:
            if previous_invoice is not None:
                reached_invoices.add(previous_invoice)
            previous_invoice = inv["invoice_number"]
            flush_repairs(inv["invoice_date"])
            if inv["invoice_number"] in state["invoice_numbers"]:
                report.count("invoices already present (skipped)")
                continue
            inv_key = invoice_customer_key(workbook, inv, owner_sources)
            if inv_key is None or inv_key not in customer_ids:
                report.anomaly("invoices skipped (no identifiable customer)",
                               inv["invoice_number"])
                continue
            total = inv["final"]
            # Final Amount is the VAT-inclusive amount already charged.
            taxable_amount = (total / (1 + LEGACY_VAT_RATE)).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP)
            vat_amount = total - taxable_amount
            delivery = inv["delivery"]
            target_date = (
                delivery.date()
                if isinstance(delivery, dt.datetime)
                else delivery
                if isinstance(delivery, dt.date)
                else inv["invoice_date"]
            )
            cur.execute(
                """
                INSERT INTO invoices (
                    invoice_number, created_at, total_price, invoice_date, target_date, branch_id,
                    discount, discount_unit, customer_id, gift_card_redeemed,
                    issuing_branch_id, issuing_branch_name, vat_rate, taxable_amount, vat_amount
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, 'amount', %s, 0, %s, %s, %s, %s, %s)
                RETURNING id
                """,
                (
                    inv["invoice_number"],
                    dt.datetime.combine(inv["invoice_date"], dt.time()),
                    total,
                    inv["invoice_date"],
                    target_date,
                    branch_id,
                    inv["discount"],
                    customer_ids[inv_key],
                    branch_id,
                    issuing_branch_name,
                    LEGACY_VAT_RATE,
                    taxable_amount,
                    vat_amount,
                ),
            )
            invoice_id = cur.fetchone()[0]
            state["invoice_numbers"].add(inv["invoice_number"])
            report.count("invoices created")

            # The ledger is the source of truth for payment status: the
            # advance as one row, and for done/pending-payment receipts the
            # remainder as a second row so the invoice derives as paid. Methods
            # may be NULL (unknown), which the schema allows. Cap advance at
            # total so overpayments do not create refund due.
            advance = min(inv["advance"] or Decimal("0"), total)
            if advance > 0:
                cur.execute(
                    """
                    INSERT INTO invoice_payments (invoice_id, order_id, amount, payment_type)
                    VALUES (%s, NULL, %s, %s)
                    """,
                    (invoice_id, advance, inv["pay1"]),
                )
            if inv["status"] in ("done", "pending payment") or inv.get("pay2"):
                remainder = total - advance
                if remainder > 0:
                    cur.execute(
                        """
                        INSERT INTO invoice_payments (invoice_id, order_id, amount, payment_type)
                        VALUES (%s, NULL, %s, %s)
                        """,
                        (invoice_id, remainder, inv["pay2"] or inv["pay1"]),
                    )

            if not inv["meas_nos"]:
                report.count("invoices left without orders (no measurement)")
                continue
            # Every listed number still produces an order. Identical value sets
            # reuse a snapshot owned by the measurement row's customer.
            # Only a referenced row without an identifiable customer falls
            # back to the receipt owner (its values still contribute).
            copies: list[tuple] = []  # (measurement_id, source row)
            for no in inv["meas_nos"]:
                src = source_by_no.get(no)
                if src is None:
                    report.anomaly(
                        "orders skipped (measurement no has no sheet row)", no)
                    continue
                if not has_usable_values(src):
                    report.anomaly(
                        "orders created with empty measurement row (no usable values)", no)
                owner_key = inv_key
                src_key = measurement_customer_key(workbook, src, inv)
                if src_key is not None and src_key in customer_ids:
                    owner_key = src_key
                    report.count("orders owned by measurement customer")
                else:
                    report.anomaly(
                        "orders kept receipt owner (measurement owner unknown)",
                        no)
                measurement_id = reuse_or_insert_measurement(cur, customer_ids[owner_key], src, state, report)
                copies.append((measurement_id, src))
            if not copies:
                report.count("invoices left without orders (no usable measurements)")
                continue
            thobs = inv["thobs"]
            # Extra garments are counted against the receipt's listed numbers,
            # not the ones that survived: a rejected measurement must not be
            # replaced by a copy of the first valid one.
            if isinstance(thobs, (int, float)) and int(thobs) > len(inv["meas_nos"]):
                fills = int(thobs) - len(inv["meas_nos"])
                copies.extend([copies[0]] * fills)
                report.count("orders reusing first measurement (thobs > nos)", fills)
            prices = split_price(total, len(copies))
            collected_at = None
            is_done = inv["status"] in ("done", "pending payment", "pending", "payment", "repairing")
            is_ready = inv["status"] == "ready"
            is_not_pay = inv["status"] == "not pay"
            is_urgent = inv["status"] == "urgent"
            if is_done or is_ready or is_not_pay or is_urgent:
                for d in (inv["delivery"], inv["approval"]):
                    if isinstance(d, dt.datetime):
                        collected_at = d
                        break
            for k, (measurement_id, src) in enumerate(copies):
                design = src["design"]
                material_id = placeholder_material_id
                cur.execute(
                    """
                    INSERT INTO orders (
                        measurement_id, material_id, material_amount, invoice_id, price, material_source,
                        thobe_type, f_pocket, collar, sleeve, patti, emd, more_details,
                        status, collected_at, ready_at, ready_location_id, is_urgent, urgent_charge,
                        production_branch_id, material_stock_branch_id
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NULL)
                    RETURNING id
                    """,
                    (
                        measurement_id,
                        material_id,
                        material_amount,
                        invoice_id,
                        prices[k],
                        "shop" if material_id is not None else "unknown",
                        design.get("thobe_type"),
                        design.get("f_pocket"),
                        design.get("collar"),
                        design.get("sleeve"),
                        design.get("patti"),
                        inv["emd"],
                        design.get("more_details"),
                        "collected" if is_done or is_not_pay else "ready" if is_ready else "pending",
                        collected_at,
                        collected_at if is_ready or is_done else None,
                        branch_id if is_ready else None,
                        is_urgent,
                        Decimal("0.01") if is_urgent else Decimal("0"),
                        production_branch_id,
                    ),
                )
                order_id = cur.fetchone()[0]
                order_by_invoice[inv["invoice_number"]].append(str(order_id))
                report.count("orders created")

                # Staff assignment on the cutting/stitching/finishing stages.
                for stage_name, attr in STAGE_COLUMNS:
                    stage_id = stage_ids.get(stage_name)
                    person = inv[attr]
                    if stage_id and person:
                        cur.execute(
                            """
                            INSERT INTO order_stage_assignments
                                (order_id, stage_id, assignee_id, assignee_name)
                            VALUES (%s, %s, %s, %s)
                            ON CONFLICT (order_id, stage_id) DO NOTHING
                            """,
                            (order_id, stage_id, person, person),
                        )
                finished = is_done or is_ready or is_not_pay
                completed = stages_to_complete(state.get("active_stages", []), inv, finished)
                # The workbook has no stage dates: a finished garment uses its
                # collection timing, an in-progress one its invoice date.
                completed_at = collected_at if finished else dt.datetime.combine(
                    inv["invoice_date"], dt.time(), tzinfo=dt.timezone.utc
                )
                if completed and not finished:
                    report.count("orders in progress with stages from staff columns")
                for stage_id, requires_delivery in completed:
                    cur.execute(
                        """
                        INSERT INTO order_stage_progress
                            (order_id, stage_id, status, completed_at, location_id)
                        SELECT %s, %s, 'done', COALESCE(%s, now()),
                               CASE WHEN %s THEN %s::uuid ELSE NULL END
                        WHERE NOT EXISTS (
                            SELECT 1 FROM order_stage_progress p
                            WHERE p.order_id = %s AND p.stage_id = %s
                        )
                        """,
                        (
                            order_id, stage_id, completed_at, requires_delivery, str(branch_id),
                            order_id, stage_id,
                        ),
                    )
                if is_ready:
                    ready_at = collected_at or dt.datetime.combine(
                        inv["invoice_date"], dt.time(), tzinfo=dt.timezone.utc
                    )
                    cur.execute(
                        """
                        UPDATE orders
                        SET status = 'ready',
                            ready_at = %s,
                            ready_location_id = %s,
                            readiness_version = readiness_version + 1
                        WHERE id = %s
                        """,
                        (ready_at, str(branch_id), order_id),
                    )
                # The sheet's Delivery Date is the receiving date, not a stage
                # completion date (see module docstring): it already feeds
                # collected_at above. Finished receipts mark the full production
                # checklist complete; others, the stages their staff columns reach.
                steps += 1
        report.count("invoices+orders roundtrips", steps)
        advance_measurement_dates(cur, state, report)

        # Repairs whose order never appeared (or that no sale preceded) go last.
        flush_repairs(None, final=True)
        for meas_no in repairs_attached:
            with_orders = [n for n in meas_to_invoices.get(meas_no, []) if order_by_invoice.get(n)]
            if len(with_orders) > 1:
                report.anomaly("repairs ambiguous (several receipts, first taken)", meas_no)


def main() -> int:
    """Validate options, write portable review reports and run a dry run or database import."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workbook", default=str(WORKBOOK),
                        help="path to the workbook (default: repo root)")
    parser.add_argument("--database-url", default=None, help="defaults to $DATABASE_URL")
    parser.add_argument("--branch", default=None,
                        help="issuing/pickup branch name (must receive orders; created if missing)")
    parser.add_argument("--production-branch", default=None,
                        help="production branch name (created if missing; "
                             "default: first active branch that produces orders)")
    parser.add_argument("--material", default=DEFAULT_MATERIAL,
                        help="optional placeholder material (default: NULL/unknown; sheet names ignored)")
    parser.add_argument("--material-amount", type=Decimal, default=Decimal("1"),
                        help="positive placeholder metres per legacy order (default: 1)")
    parser.add_argument("--dry-run", action="store_true",
                        help="read the workbook only; no database access (review output is allowed)")
    parser.add_argument("--customer-decisions", default=str(CUSTOMER_DECISIONS),
                        help="saved JSON decisions (default: customer-decisions.json beside this script; "
                             "created/refreshed by dry-run, required for import)")
    parser.add_argument("--customer-review", help="write customer questions and automatic separation evidence as JSON")
    parser.add_argument("--parsing-report", default=str(PARSING_REPORT),
                        help="CSV of every parsing issue with Excel locations (default: parsing-issues.csv beside this script)")
    args = parser.parse_args()
    protected_paths = [args.workbook, args.customer_decisions, args.customer_review]
    if any(Path(args.parsing_report).resolve() == Path(path).resolve()
           for path in protected_paths if path):
        parser.error("Parsing report must differ from the workbook and customer decision/review files")
    if (args.customer_decisions and args.customer_review
            and Path(args.customer_decisions).resolve() == Path(args.customer_review).resolve()):
        parser.error("Customer review output must differ from the decisions file")
    try:
        decisions_path = Path(args.customer_decisions)
        if not decisions_path.exists() and not args.dry_run:
            parser.error("Customer decisions file missing; run --dry-run locally and copy "
                         "the reviewed file to production, or pass --customer-decisions")
        identity = load_identity(decisions_path if decisions_path.exists() else None, canon_key)
    except (ValueError, OSError) as exc:
        parser.error(str(exc))

    report = Report()
    workbook = read_workbook(Path(args.workbook), report)
    report.write_parsing_report(args.parsing_report)
    print(report.measurement_failure_summary())
    affected_rows = {(row["sheet"], row["row"]) for row in report.parsing_issues}
    print(f"Parsing report: {Path(args.parsing_report).resolve()} "
          f"({len(report.parsing_issues)} issues in {len(affected_rows)} rows)")
    apply_customer_identity(workbook, identity)
    identities = list(customer_display(workbook, identity_map(workbook))[0].values())
    if args.dry_run:
        save_review(decisions_path, identity, identities)
    digest = hashlib.sha256(decisions_path.read_bytes()).hexdigest()
    print(f"Customer decisions: {decisions_path.resolve()} (SHA-256: {digest})")
    if args.customer_review:
        save_decisions(args.customer_review, identity.review(identities))
    if args.dry_run:
        legacy_customer_numbers(workbook, report)
        report_measurement_consolidation(workbook, report)
    questions = identity.review(identities)
    report.count("customer names to choose", len(identity.name_questions))
    report.count("measured customer pairs to verify", sum(row["decision"] == "pending" for row in questions))
    report.count("measured pairs automatically different", sum(row["decision"] == "different" for row in questions))
    report.count("receipt contacts linked by Measurement No", len(identity.measurement_links))
    print(report.summary("workbook"))

    if args.dry_run:
        print("Dry-run complete — no database writes performed.")
        return 0

    url = args.database_url or os.environ.get("DATABASE_URL")
    if not url:
        print("DATABASE_URL must be set (or pass --database-url)", file=sys.stderr)
        return 2

    conn = psycopg2.connect(url)
    conn.autocommit = False
    try:
        state = load_db_state(conn)
        apply_customer_identity(workbook, identity, state)
        if args.customer_review:
            identities.extend((n, p) for n, p, _ in state["customer_rows"])
            save_decisions(args.customer_review, identity.review(identities))
        if identity.name_questions:
            print("Choose the pending customer names with scripts/review_customers.py before importing.", file=sys.stderr)
            conn.rollback()
            return 2
        branch_id, branch_label = choose_branch(conn, args.branch, report)
        production_id, production_label = select_branch(
            conn, args.production_branch, "produces_orders", None, report)
        print(f"Issuing/pickup branch: {branch_label}")
        print(f"Production branch: {production_label}")
        perform_insert(conn, workbook, branch_id, report,
                       material_name=args.material, material_amount=args.material_amount,
                       production_branch_id=production_id)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    print(report.summary("committed"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
