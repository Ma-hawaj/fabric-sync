#!/usr/bin/env python3
"""Ingest the cloth storage count (``Storage(cloth ).csv``) into fabric-sync.

Reads the storage spreadsheet — one row per fabric colour (``c. no.``) with
its length in meters (``MATERS``), VAT-inclusive price, and code — and loads
it into the Postgres schema defined by ``backend/migrations/``:

  Storage(cloth ).csv  -> materials + material_stock

Mapping decisions worth knowing:

 * One material per sheet row (each ``c. no.`` colour is its own row):
   ``materials.name`` is ``"<Name> <c. no.>"`` (``Zabrjad 1``) and ``sku``
   is ``"<code>-<c. no.>"`` (``GS160-1``). A row without a colour keeps the
   bare Name and code (``BLACK INDONAISA`` / ``BLACK - IND``); a row
   without a code falls back to the name for the sku (``STC 541F-1``); a
   non-numeric colour the code already ends with is not appended twice
   (``SEMI BLACK`` + ``BLACK`` stays ``SEMI BLACK`` — numeric coincidences
   such as code ``801`` + colour ``1`` always append, giving ``801-1``).
 * Each colour joins a ``material_families`` row named after the
   whitespace-collapsed Name (``Zabrjad``), created when missing. The family
   carries the garment price; a colour stores its own price only when it
   differs from its family's (an override). ``unit`` is ``'meters'``.
   ``PRICE INC. VAT`` populates garment prices: ``normal_price`` and
   ``large_price`` use the sheet price, and ``junior_price`` is 70% of that
   price rounded up to whole BHD. A new family takes the price of the first
   colour imported into it.
   ``Yard`` is ignored (25 yards = 22.86 meters is already baked into the
   ``MATERS`` figure) and so are the two ``Stock`` piece-count columns —
   piece counts have no schema home; meters are what ``material_stock`` tracks.
 * No branch is named in the sheet. All stock lands on one branch:
   ``--branch`` if given (created when missing), else the first active
   ``holds_stock`` branch, else a created 'Main Warehouse'. Existing branches must
   be active and hold stock; new branches enable only stock holding. Production
   and pickup capabilities are not inferred from inventory.
 * Re-runs add again: ``materials`` has no UNIQUE key, so an existing
   (name, sku) row is reused but its stock grows a second time (its family
   is backfilled when missing, and its price when it has none to follow). Use ``--mode set`` to overwrite the
   branch quantity instead, or ingest once into a fresh database. The whole
   write happens in one transaction and rolls back on error.
 * Every stock change lands in the stock ledger (``stock_movements``, written
   by a trigger): a colour new at the branch as ``opening``, more stock on an
   existing row as ``receipt`` (``add``) or a corrected quantity as
   ``adjustment`` (``set``). New stock rows start with the default reorder
   level of 10.

Depends on ``python3 -m pip install psycopg2-binary`` (stdlib only beyond
that).

Run from the repository root, with DATABASE_URL exported (or --database-url):
  export DATABASE_URL=postgres://postgres:postgres@localhost:5432/fabric_sync
  python3 scripts/ingest_storage_csv.py --dry-run   # sheet only, no DB writes
  python3 scripts/ingest_storage_csv.py
  python3 scripts/ingest_storage_csv.py --branch "Main Warehouse"
  python3 scripts/ingest_storage_csv.py --mode set  # re-run overwrites stock
"""

from __future__ import annotations

import argparse
import json
import collections
import os
import re
import sys
from decimal import Decimal, ROUND_CEILING, ROUND_HALF_UP
from pathlib import Path

import psycopg2

from ingest_locations import require_branch, select_branch

ROOT = Path(__file__).resolve().parents[1]
STORAGE_CSV = ROOT / "Storage(cloth ).csv"
DEFAULT_BRANCH = "Main Warehouse"


class Report:
    def __init__(self) -> None:
        self.numeric = collections.Counter()
        self.samples = collections.Counter()

    def count(self, key: str, n: int = 1) -> None:
        self.numeric[key] += n

    def anomaly(self, key: str, sample: object) -> None:
        self.numeric[key] += 1
        if self.numeric[key] <= 10:
            self.samples[f"{key}: {sample!r}"] += 1

    def summary(self, header: str) -> str:
        lines = [f"== {header} =="]
        for key in sorted(self.numeric):
            lines.append(f"{key:44} {self.numeric[key]}")
        if self.samples:
            lines.append("-- first samples --")
            for key, n in self.samples.items():
                lines.append(f"   {n}x {key}")
        return "\n".join(lines)


def collapse(value: object) -> str | None:
    """Whitespace-collapsed string, or None when blank."""
    if value is None:
        return None
    s = re.sub(r"\s+", " ", str(value).strip())
    return s or None


def parse_meters(value: object) -> Decimal | None:
    if value is None:
        return None
    s = str(value).strip().replace(",", "")
    if not s:
        return None
    try:
        return Decimal(s).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    except Exception:
        return None


def parse_price(value: object) -> Decimal | None:
    if value is None:
        return None
    s = str(value).strip().replace(",", "")
    if not s:
        return None
    try:
        price = Decimal(s).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    except Exception:
        return None
    if price < 0:
        return None
    return price


def kids_price(normal_price: Decimal) -> Decimal:
    return (normal_price * Decimal("0.7")).to_integral_value(rounding=ROUND_CEILING)


def read_storage_rows(path: Path, report: Report) -> list[dict]:
    """Read the sheet into per-row dicts with name, code, meters, and prices.

    The file is decoded as UTF-8 with a cp1256 fallback — the sheet carries
    non-UTF-8 bytes (e.g. 0x85 in the ``STC Maroon`` colour cell). The first
    two rows are the title (``Materails ... Stock ... Date``) and the column
    header (``Name, c. no., Yard, MATERS, PRICE INC. VAT, code``); everything
    after is data followed by zero-filled padding rows, which are skipped like
    any other row without a name.
    """
    try:
        text = path.read_text(encoding="utf-8-sig")
    except UnicodeDecodeError:
        text = path.read_text(encoding="cp1256")
    lines = [line for line in text.splitlines() if line.strip()]
    if len(lines) < 3:
        report.count("storage: no data rows")
        return []
    rows = []
    for lineno, line in enumerate(lines[2:], start=3):
        cells = [c.strip() for c in line.split(",")]
        while len(cells) < 6:
            cells.append("")
        name = collapse(cells[0])
        colour = collapse(cells[1])
        meters = parse_meters(cells[3])
        normal_price = parse_price(cells[4])
        code = collapse(cells[5])
        if name is None:
            report.count("storage: padding/blank rows skipped")
            continue
        if meters is None or meters <= 0:
            report.anomaly("storage: row without meters skipped",
                           f"line {lineno} ({name}/{colour})")
            continue
        if normal_price is None:
            report.anomaly("storage: row without price skipped",
                           f"line {lineno} ({name}/{colour})")
            continue
        rows.append({
            "name": name,
            "colour": colour,
            "meters": meters,
            "junior_price": kids_price(normal_price),
            "normal_price": normal_price,
            "large_price": normal_price,
            "code": code,
            "lineno": lineno,
        })
    report.count("storage: data rows", len(rows))
    return rows


def material_name(name: str, colour: str | None) -> str:
    """Display name: the colour rides with the name (``Zabrjad 1``)."""
    return f"{name} {colour}" if colour else name


def material_sku(name: str, code: str | None, colour: str | None) -> str | None:
    """SKU: the colour rides with the code (``GS160-1``).

    No colour keeps the bare code; no code falls back to the name. A
    non-numeric colour the code already ends with is not appended twice
    (``SEMI BLACK``), nor is a colour the code already carries as a
    dash-suffix (``766 - 2``); numeric colours otherwise always append, since
    a code merely ending in the same digit (``801`` + ``1``) is coincidence,
    not identity.
    """
    if not colour:
        return code
    base = code if code else name
    if code:
        if not colour.isdigit() and code.casefold().endswith(colour.casefold()):
            return code
        if re.search(r"-\s*" + re.escape(colour) + r"$", code):
            return code
    return f"{base}-{colour}"


def group_materials(rows: list[dict]) -> dict[tuple[str, str | None], dict]:
    """Key sheet rows by (name, sku), carrying family, meters, and prices.

    The sheet holds one row per colour, so this is normally 1:1 — the
    summing stays as a guard for a duplicated (Name, c. no.) pair. Prices
    come from the first row; conflicting duplicate prices are reported.
    """
    groups: dict[tuple[str, str | None], dict] = {}
    for row in rows:
        name = material_name(row["name"], row["colour"])
        sku = material_sku(row["name"], row["code"], row["colour"])
        key = (name, sku)
        group = groups.get(key)
        if group is None:
            group = {
                "name": name,
                "sku": sku,
                "family": row["name"],
                "meters": Decimal("0.00"),
                "junior_price": row["junior_price"],
                "normal_price": row["normal_price"],
                "large_price": row["large_price"],
                "rows": 0,
            }
            groups[key] = group
        elif (
            group["normal_price"] != row["normal_price"]
            or group["large_price"] != row["large_price"]
            or group["junior_price"] != row["junior_price"]
        ):
            raise ValueError(
                f"conflicting prices for {name} [{sku}] at line {row['lineno']}"
            )
        group["meters"] += row["meters"]
        group["rows"] += 1
    return groups


def sku_collisions(groups: dict) -> dict[str, list[str]]:
    """SKUs the sheet gives to more than one material name.

    ``materials.sku`` is UNIQUE (a scanned barcode must name one material), so
    two different fabrics sharing a code -- ``S220`` on both Alembiratur and
    Alsada Super 220 -- cannot both be imported with colour-suffixed codes
    that coincide (``S220-6``).
    """
    by_sku: dict[str, list[str]] = {}
    for name, sku in groups:
        if sku is not None:
            by_sku.setdefault(sku, []).append(name)
    return {s: n for s, n in by_sku.items() if len(n) > 1}


def db_sku_collisions(conn, groups: dict) -> list[tuple[str, str, str]]:
    """(sku, sheet name, existing name) where the DB holds the SKU under another name."""
    found = []
    with conn.cursor() as cur:
        for name, sku in groups:
            if sku is None:
                continue
            cur.execute("SELECT name FROM materials WHERE sku = %s AND name <> %s",
                        (sku, name))
            for (other,) in cur.fetchall():
                found.append((sku, name, other))
    return found


def choose_branch(conn, branch_arg: str | None,
                  report: Report) -> tuple[object, str]:
    return select_branch(conn, branch_arg, "holds_stock", DEFAULT_BRANCH, report)


PRICE_FIELDS = ("junior_price", "normal_price", "large_price")


def group_prices(group: dict) -> tuple | None:
    prices = tuple(group.get(field) for field in PRICE_FIELDS)
    return prices if all(p is not None for p in prices) else None


def ensure_family(cur, name: str, prices: tuple | None,
                  report: Report) -> tuple[object, tuple | None]:
    """Return (family id, family prices), creating the family when missing.

    A new family takes ``prices``; an existing unpriced family is given them.
    Family names match ignoring case, like the unique index on them.
    """
    cur.execute(
        "INSERT INTO material_families "
        "(name, junior_price, normal_price, large_price) "
        "VALUES (%s, %s, %s, %s) ON CONFLICT ((lower(name))) DO NOTHING RETURNING id",
        (name, *(prices or (None, None, None))),
    )
    if cur.fetchone() is not None:
        report.count("material families created")
    if prices is not None:
        cur.execute(
            "UPDATE material_families SET junior_price = %s, normal_price = %s, "
            "large_price = %s WHERE lower(name) = lower(%s) AND normal_price IS NULL",
            (*prices, name),
        )
    cur.execute(
        "SELECT id, junior_price, normal_price, large_price "
        "FROM material_families WHERE lower(name) = lower(%s)",
        (name,),
    )
    family_id, *family_prices = cur.fetchone()
    family_prices = tuple(family_prices)
    return family_id, (family_prices if family_prices[1] is not None else None)


def stock_reason(mode: str, existed: bool) -> str:
    """The stock ledger reason for one imported row.

    A colour new at the branch is its first known balance (``opening``). An
    existing row grows in ``add`` mode (``receipt``) and is overwritten in
    ``set`` mode (``adjustment``) -- a re-run's correction, not an opening.
    """
    if not existed:
        return "opening"
    return "adjustment" if mode == "set" else "receipt"


def attribute_stock(cur, reason: str, note: str) -> None:
    """Tell the stock ledger trigger (0003_readiness_and_revisions.sql) why the next stock
    write happens. The setting is transaction-local, so it is set again before
    every write rather than once per import."""
    cur.execute(
        "SELECT set_config('fabric_sync.stock_context', %s, true)",
        (json.dumps({"reason": reason, "note": note}),),
    )


def perform_insert(conn, groups: dict, branch_id: object, branch_label: str,
                   report: Report, mode: str) -> None:
    require_branch(conn, branch_id, "holds_stock")
    with conn.cursor() as cur:
        for (name, sku), group in sorted(groups.items(),
                                         key=lambda kv: (kv[0][0], kv[0][1] or "")):
            prices = group_prices(group)
            # materials.name is not unique, so match with LIMIT 1 rather
            # than ON CONFLICT (same precedent as ingest_xlsm.py).
            cur.execute(
                "SELECT m.id, m.family_id, f.name, "
                "m.junior_price, m.normal_price, m.large_price "
                "FROM materials m LEFT JOIN material_families f ON f.id = m.family_id "
                "WHERE m.name = %s AND m.sku IS NOT DISTINCT FROM %s LIMIT 1",
                (name, sku),
            )
            row = cur.fetchone()
            # The sheet's family is only created or priced for a colour that
            # will belong to it: a new one, an ungrouped one joining it, or one
            # already in it. A colour kept in another family leaves no stray
            # (or newly priced) family behind.
            joins_sheet_family = (
                row is None or row[1] is None
                or row[2].lower() == group["family"].lower()
            )
            family_id = family_prices = None
            if joins_sheet_family:
                family_id, family_prices = ensure_family(
                    cur, group["family"], prices, report)
            if row is None:
                # A colour priced like its family follows the family; only a
                # different price is stored on the colour, as an override.
                own = prices if prices is not None and prices != family_prices else None
                cur.execute(
                    "INSERT INTO materials "
                    "(name, sku, unit, family_id, junior_price, normal_price, large_price) "
                    "VALUES (%s, %s, 'meters', %s, %s, %s, %s) RETURNING id",
                    (name, sku, family_id, *(own or (None, None, None))),
                )
                material_id = cur.fetchone()[0]
                report.count("materials created")
            else:
                material_id, existing_family, _, *existing_prices = row
                if existing_family is None:
                    # Joining the family: a copy of the family's own price is
                    # dropped so the colour follows it, as a new colour would.
                    follows = (family_prices is not None
                               and tuple(existing_prices) == family_prices)
                    cur.execute(
                        "UPDATE materials SET family_id = %s"
                        + (", junior_price = NULL, normal_price = NULL, "
                           "large_price = NULL" if follows else "")
                        + " WHERE id = %s",
                        (family_id, material_id),
                    )
                    report.count("materials backfilled with family")
                # Only a colour with no price at all — none of its own and no
                # price from the family it actually keeps — is given the
                # sheet's. That family may not be the sheet's, so the sheet
                # price is offered whole and the query decides.
                if prices is not None:
                    cur.execute(
                        "UPDATE materials m SET "
                        "junior_price = %s, normal_price = %s, large_price = %s "
                        "WHERE m.id = %s AND m.normal_price IS NULL "
                        "AND NOT EXISTS (SELECT 1 FROM material_families f "
                        "WHERE f.id = m.family_id AND f.normal_price IS NOT NULL)",
                        (*prices, material_id),
                    )
                    if cur.rowcount:
                        report.count("materials backfilled with prices")
                report.count("materials reused")
            note = f"Imported from the storage sheet ({mode})"
            # Insert first, labelled as the colour's opening balance. Only if
            # the row already exists (DO NOTHING returns no id) is it updated,
            # labelled by mode -- so the label follows the write that actually
            # happened, even if another session created the row meanwhile.
            attribute_stock(cur, stock_reason(mode, existed=False), note)
            cur.execute(
                "INSERT INTO material_stock (material_id, branch_id, quantity) "
                "VALUES (%s, %s, %s) "
                "ON CONFLICT (material_id, branch_id) DO NOTHING RETURNING id",
                (material_id, branch_id, group["meters"]),
            )
            if cur.fetchone() is None:
                attribute_stock(cur, stock_reason(mode, existed=True), note)
                cur.execute(
                    "UPDATE material_stock SET quantity = %s "
                    "WHERE material_id = %s AND branch_id = %s"
                    if mode == "set" else
                    "UPDATE material_stock SET quantity = quantity + %s "
                    "WHERE material_id = %s AND branch_id = %s",
                    (group["meters"], material_id, branch_id),
                )
            report.count("material_stock rows upserted")
    report.count(f"meters into {branch_label}",
                 sum(g["meters"] for g in groups.values()))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--csv", default=str(STORAGE_CSV),
                        help="path to the storage sheet (default: repo root)")
    parser.add_argument("--database-url", default=None,
                        help="defaults to $DATABASE_URL")
    parser.add_argument("--branch", default=None,
                        help="branch name for all stock (created if missing; "
                             "default: first active stock-holding branch)")
    parser.add_argument("--mode", choices=("add", "set"), default="add",
                        help="'add' sums onto existing branch stock "
                             "(default); 'set' overwrites it, so re-runs "
                             "converge instead of double-counting")
    parser.add_argument("--dry-run", action="store_true",
                        help="read the sheet only; write nothing")
    args = parser.parse_args()

    report = Report()
    rows = read_storage_rows(Path(args.csv), report)
    groups = group_materials(rows)
    report.count("storage: materials (name, sku)", len(groups))
    report.count("storage: families", len({g["family"] for g in groups.values()}))
    print(report.summary("sheet"))
    print(f"Materials: {len(groups)} from {len(rows)} colour rows; "
          f"total {sum(g['meters'] for g in groups.values()):.2f} meters.")
    for (name, sku), group in sorted(groups.items(),
                                     key=lambda kv: (kv[1]["family"], kv[0][0])):
        sku_label = sku if sku is not None else "(no sku)"
        print(f"  {group['meters']:9.2f} m  {name}  [{sku_label}]")
    clashes = sku_collisions(groups)
    if clashes:
        print("\nSKU collisions inside the sheet (materials.sku must be unique):",
              file=sys.stderr)
        for sku, names in sorted(clashes.items()):
            print(f"  {sku}: {', '.join(sorted(names))}", file=sys.stderr)
    if args.dry_run:
        if clashes:
            return 1
        print("Dry-run complete — no database writes performed.")
        return 0

    url = args.database_url or os.environ.get("DATABASE_URL")
    if not url:
        print("DATABASE_URL must be set (or pass --database-url)", file=sys.stderr)
        return 2

    conn = psycopg2.connect(url)
    conn.autocommit = False
    try:
        db_clashes = db_sku_collisions(conn, groups)
        if db_clashes:
            print("\nSKUs already used by a different material in the database:",
                  file=sys.stderr)
            for sku, name, other in db_clashes:
                print(f"  {sku}: sheet '{name}' vs existing '{other}'", file=sys.stderr)
        if clashes or db_clashes:
            print("Nothing written. Fix the codes in the sheet (or the existing "
                  "materials) so each SKU names one material, then re-run.",
                  file=sys.stderr)
            return 1
        branch_id, branch_label = choose_branch(conn, args.branch, report)
        print(f"Stock branch: {branch_label} (mode={args.mode})")
        perform_insert(conn, groups, branch_id, branch_label, report, args.mode)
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
