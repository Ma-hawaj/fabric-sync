#!/usr/bin/env bash
# Dump the Fabric Sync database to backups/.
#
# Usage (from anywhere in the repo):
#   scripts/pg_dump.sh                      # whole database, custom format
#   scripts/pg_dump.sh -t design_options    # one table (any pg_dump option works)
#   scripts/pg_dump.sh -t design_options --data-only --inserts -Fp
#                                           # that table as plain INSERT statements
#
# By default it runs pg_dump inside the docker compose `postgres` service, so
# the client always matches the server's major version (18+; a host pg_dump
# older than the server refuses to run). Set DATABASE_URL to dump another
# server with the host's pg_dump instead, e.g. production:
#   DATABASE_URL=postgres://user:pass@host:5432/fabric_sync scripts/pg_dump.sh
#
# Restore a custom-format dump into an empty database with:
#   pg_restore --no-owner -d fabric_sync backups/<file>.dump
#
# Dumps contain customer data: backups/ is git-ignored, keep them private.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
db_name="${DB_NAME:-fabric_sync}"
out_dir="${BACKUP_DIR:-$root/backups}"
mkdir -p "$out_dir"

# Plain-format dumps (-Fp / --format=plain) are SQL text; everything else is
# the custom format, which pg_restore can restore selectively.
ext=dump
format=(--format=custom)
for arg in "$@"; do
  case "$arg" in
    -Fp | --format=plain | --format=p) ext=sql; format=() ;;
  esac
done

out="$out_dir/${db_name}-$(date +%Y%m%d-%H%M%S).$ext"

if [[ -n "${DATABASE_URL:-}" ]]; then
  pg_dump "${format[@]}" --no-owner "$@" "$DATABASE_URL" > "$out"
else
  user="$(grep -E '^POSTGRES_ADMIN_USER=' "$root/.env" 2>/dev/null | cut -d= -f2- || true)"
  docker compose --project-directory "$root" exec -T postgres \
    pg_dump -U "${user:-postgres}" "${format[@]}" --no-owner "$@" "$db_name" > "$out"
fi

echo "Wrote $out ($(du -h "$out" | cut -f1))"
