#!/usr/bin/env python3
"""Dump the Fabric Sync database to ``backups/``.

Meant to run in the ``scripts`` container (``scripts/Dockerfile``), which has
Python and a PostgreSQL 18 ``pg_dump`` — the client must be at least the
server's major version, and Debian's own repositories don't carry 18:

    docker compose run --rm scripts python scripts/pg_dump.py
    docker compose run --rm scripts python scripts/pg_dump.py -t design_options
    docker compose run --rm scripts python scripts/pg_dump.py \\
        -t design_options --data-only --inserts -Fp

Any option it doesn't know itself is passed to pg_dump unchanged. It reads
the database from ``DATABASE_URL`` (the compose service points it at the
``postgres`` service); override it to dump another server:

    docker compose run --rm -e DATABASE_URL=postgres://user:pass@host/fabric_sync \\
        scripts python scripts/pg_dump.py

Without ``-F``/``--format`` the dump is pg_dump's custom format (``.dump``),
which restores into an empty database with:

    pg_restore --no-owner -d fabric_sync backups/<file>.dump

A plain-format dump (``-Fp``) is SQL text (``.sql``). Dumps contain customer
data: ``backups/`` is git-ignored, keep them private. Stdlib only.
"""
from __future__ import annotations

import argparse
import datetime as dt
import os
import shutil
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent


def output_format(pg_args: list[str]) -> str | None:
    """The format letter the caller chose with -F/--format, if any."""
    for i, arg in enumerate(pg_args):
        if arg in ("-F", "--format") and i + 1 < len(pg_args):
            return pg_args[i + 1][:1].lower()
        if arg.startswith("--format="):
            return arg.split("=", 1)[1][:1].lower()
        if arg.startswith("-F") and len(arg) > 2:
            return arg[2:3].lower()
    return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__.split("\n\n")[0],
        epilog="Unrecognised options are passed through to pg_dump.",
    )
    parser.add_argument(
        "--database-url",
        default=os.environ.get("DATABASE_URL"),
        help="database to dump (default: $DATABASE_URL)",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=Path(os.environ.get("BACKUP_DIR", ROOT / "backups")),
        help="where to write the dump (default: backups/ in the repo)",
    )
    args, pg_args = parser.parse_known_args(argv)

    if not args.database_url:
        parser.error("set DATABASE_URL or pass --database-url")
    if shutil.which("pg_dump") is None:
        parser.error(
            "pg_dump is not installed; run this in the scripts container "
            "(docker compose run --rm scripts python scripts/pg_dump.py)"
        )

    fmt = output_format(pg_args)
    if fmt is None:
        pg_args = ["--format=custom", *pg_args]
        fmt = "c"
    if fmt == "d":
        parser.error("directory format is not supported; use -Fc or -Fp")
    ext = {"p": "sql", "t": "tar"}.get(fmt, "dump")

    db_name = urlsplit(args.database_url).path.lstrip("/") or "postgres"
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    args.out_dir.mkdir(parents=True, exist_ok=True)
    out = args.out_dir / f"{db_name}-{stamp}.{ext}"

    command = ["pg_dump", "--no-owner", "--file", str(out), *pg_args, args.database_url]
    result = subprocess.run(command)
    if result.returncode != 0:
        out.unlink(missing_ok=True)
        return result.returncode

    size = out.stat().st_size
    print(f"Wrote {out} ({size / 1024 / 1024:.1f} MB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
