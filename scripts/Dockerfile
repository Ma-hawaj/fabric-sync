# Python tools image for scripts/: pg_dump.py and the ingest scripts.
#
# Python, the PostgreSQL 18 client (pg_dump, pg_restore, psql — from the
# PostgreSQL apt repository, since Debian's own repositories stop short of 18
# and an older pg_dump refuses to dump an 18 server) and the ingest scripts'
# packages. The repo is mounted at /work at run time rather than copied in,
# so script edits need no rebuild.
#
# Normally run through docker compose (the `scripts` service, profile `tools`):
#   docker compose run --rm scripts python scripts/pg_dump.py
FROM python:3.13-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
        -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
    && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt $(. /etc/os-release && echo "$VERSION_CODENAME")-pgdg main" \
        > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client-18 \
    && apt-get purge -y curl \
    && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir openpyxl psycopg2-binary

WORKDIR /work
