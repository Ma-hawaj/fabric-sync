#!/usr/bin/env python3
"""Export measurements recorded through the app in the last N days to CSV.

A measurement's creation time is read from its UUIDv7 id
(uuid_extract_timestamp, Postgres 18+). Rows written by the ingestion
script are excluded: the app always sets `type` (validate_measurement
refuses one without it), while ingest_xlsm.py never writes that column.

Run with DATABASE_URL exported (or --database-url):
  python scripts/export_recent_measurements.py                 # last 8 days -> stdout
  python scripts/export_recent_measurements.py --days 14 -o measurements.csv
"""

import argparse
import csv
import os
import sys

import psycopg2

QUERY = """
SELECT
    c.id                         AS customer_id,
    c.customer_number,
    c.name                       AS customer,
    uuid_extract_timestamp(m.id) AS created_at,
    m.*
FROM measurements m
JOIN customers c ON c.id = m.customer_id
WHERE uuid_extract_timestamp(m.id) >= now() - make_interval(days => %s)
  AND m.type IS NOT NULL
ORDER BY created_at DESC
"""


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--days", type=int, default=8, help="how far back to look (default 8)")
    parser.add_argument("-o", "--output", help="CSV file to write (default: stdout)")
    parser.add_argument("--database-url", default=None, help="defaults to $DATABASE_URL")
    args = parser.parse_args()

    url = args.database_url or os.environ.get("DATABASE_URL")
    if not url:
        print("DATABASE_URL must be set (or pass --database-url)", file=sys.stderr)
        return 2
    if args.days < 1:
        print("--days must be at least 1", file=sys.stderr)
        return 2

    with psycopg2.connect(url) as conn, conn.cursor() as cur:
        cur.execute(QUERY, (args.days,))
        header = [col.name for col in cur.description]
        rows = cur.fetchall()
    conn.close()

    out = open(args.output, "w", newline="", encoding="utf-8") if args.output else sys.stdout
    try:
        writer = csv.writer(out)
        writer.writerow(header)
        writer.writerows(rows)
    finally:
        if args.output:
            out.close()

    print(f"{len(rows)} measurement(s) from the last {args.days} day(s)"
          + (f" written to {args.output}" if args.output else ""), file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
