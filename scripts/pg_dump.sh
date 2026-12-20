#!/bin/sh
# Dump the Fabric Sync database to backups/.
#
# Runs inside the stock Postgres image (the compose `pg-dump` service uses
# POSTGRES_IMAGE), whose pg_dump always matches the server: nothing to
# install, no image to build.
#
#   docker compose run --rm pg-dump                       # whole database
#   docker compose run --rm pg-dump -t design_options     # one table
#   docker compose run --rm pg-dump -t design_options --data-only --inserts -Fp
#
# Every argument is passed to pg_dump. DATABASE_URL picks the database (the
# service points it at the compose postgres); override it to dump another
# server:
#   docker compose run --rm -e DATABASE_URL=postgres://user:pass@host/fabric_sync pg-dump
#
# Without -F the dump is pg_dump's custom format (.dump); restore it into an
# empty database with `pg_restore --no-owner -d fabric_sync <file>`. -Fp gives
# SQL text (.sql). Dumps contain customer data: backups/ is git-ignored.
set -eu

: "${DATABASE_URL:?set DATABASE_URL}"
out_dir="${BACKUP_DIR:-/work/backups}"

ext=dump
format=--format=custom
for arg in "$@"; do
  case "$arg" in
    -Fp | -Fplain | --format=p | --format=plain) ext=sql; format= ;;
    -Ft | -Ftar | --format=t | --format=tar) ext=tar; format= ;;
    -Fc | -Fcustom | --format=c | --format=custom) format= ;;
    -F | --format | -Fd* | --format=d*)
      echo "pg_dump.sh: use -Fc, -Fp or -Ft" >&2; exit 2 ;;
  esac
done

# Database name for the file name: the URL path, without the query string.
rest="${DATABASE_URL%%\?*}"
rest="${rest#*://}"
case "$rest" in
  */*) db_name="${rest##*/}" ;;
  *) db_name= ;;
esac
mkdir -p "$out_dir"
out="$out_dir/${db_name:-postgres}-$(date +%Y%m%d-%H%M%S).$ext"

# shellcheck disable=SC2086 # $format is empty or a single word
if ! pg_dump $format --no-owner --file "$out" "$@" "$DATABASE_URL"; then
  rm -f "$out"
  exit 1
fi
echo "Wrote $out ($(du -h "$out" | cut -f1))"
