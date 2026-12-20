#!/usr/bin/env bash
# Dump a Postgres database running in a Docker container (Dokploy, or the
# local docker compose stack) to backups/ on this machine.
#
# pg_dump runs inside the database container itself, so its version always
# matches the server and nothing is installed anywhere. With --ssh the dump
# streams over SSH straight to this machine: no database port is opened and
# the copy ends up off the server.
#
#   scripts/pg_dump.sh --ssh root@my-server fabric-sync-db       # Dokploy
#   scripts/pg_dump.sh fabric-sync-postgres-1                    # local compose
#   scripts/pg_dump.sh --ssh root@my-server fabric-sync-db -t design_options --data-only --inserts -Fp
#
# The target is the database's Dokploy "App Name" (its swarm service), or a
# container name. Anything after it is passed to pg_dump.
#
# It connects as the container's own POSTGRES_USER to its POSTGRES_DB; set
# DB_NAME when the app database is another one (the local compose stack's is
# fabric_sync, next to Zitadel's). DOCKER="sudo docker" if the SSH user needs
# sudo; BACKUP_DIR to write elsewhere.
#
# Without -F the dump is pg_dump's custom format (.dump). Restore it into an
# empty database, e.g. through the same container:
#   docker exec -i <container> sh -c 'pg_restore -U "$POSTGRES_USER" --no-owner -d <db>' < file.dump
# -Fp gives SQL text (.sql). Dumps contain customer data: backups/ is
# git-ignored, keep them private.
set -euo pipefail

usage() {
  sed -n '2,/^set -euo/{/^set -euo/d;s/^# \{0,1\}//;p}' "$0" >&2
  exit 2
}

ssh_target=
if [[ "${1:-}" == "--ssh" ]]; then
  [[ $# -ge 2 ]] || usage
  ssh_target="$2"
  shift 2
fi
[[ $# -ge 1 && "$1" != -* ]] || usage
target="$1"
shift

docker_cmd="${DOCKER:-docker}"

# Run a command here or on the SSH host, keeping every argument intact.
remote() {
  if [[ -n "$ssh_target" ]]; then
    ssh -o BatchMode=yes "$ssh_target" "$(printf '%q ' "$@")"
  else
    "$@"
  fi
}

# Dokploy runs a database as a swarm service named after its App Name, so its
# container is <app>.1.<task id>; fall back to an exact container name.
# shellcheck disable=SC2086 # $docker_cmd may be "sudo docker"
container="$(remote $docker_cmd ps -q --filter "label=com.docker.swarm.service.name=$target" | head -n1)"
if [[ -z "$container" ]]; then
  # shellcheck disable=SC2086
  container="$(remote $docker_cmd ps -q --filter "name=^${target}\$" | head -n1)"
fi
if [[ -z "$container" ]]; then
  echo "pg_dump.sh: no running container for '$target'${ssh_target:+ on $ssh_target}" >&2
  exit 1
fi

ext=dump
format=(--format=custom)
for arg in "$@"; do
  case "$arg" in
    -Fp | -Fplain | --format=p | --format=plain) ext=sql; format=() ;;
    -Ft | -Ftar | --format=t | --format=tar) ext=tar; format=() ;;
    -Fc | -Fcustom | --format=c | --format=custom) format=() ;;
    -F | --format | -Fd* | --format=d*)
      echo "pg_dump.sh: use -Fc, -Fp or -Ft" >&2; exit 2 ;;
  esac
done

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out_dir="${BACKUP_DIR:-$root/backups}"
mkdir -p "$out_dir"
out="$out_dir/${DB_NAME:-$target}-$(date +%Y%m%d-%H%M%S).$ext"

# pg_dump connects over the container's local socket, which the official
# image trusts, so no password is needed. Arguments travel as positional
# parameters, never spliced into the shell string.
# shellcheck disable=SC2016,SC2086
if ! remote $docker_cmd exec -e "DUMP_DB=${DB_NAME:-}" "$container" \
  sh -c 'exec pg_dump -U "$POSTGRES_USER" --no-owner "$@" "${DUMP_DB:-$POSTGRES_DB}"' \
  pg_dump "${format[@]}" "$@" > "$out"; then
  rm -f "$out"
  exit 1
fi
echo "Wrote $out ($(du -h "$out" | cut -f1))"
