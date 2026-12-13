#!/usr/bin/env bash
# Give the release checks their own empty PostgreSQL 16 cluster.
set -euo pipefail
if ! command -v pg_ctl >/dev/null && command -v brew >/dev/null; then
  export PATH="$(brew --prefix postgresql@16)/bin:$PATH"
fi
pg_ctl --version | grep -Eq 'PostgreSQL\) 16\.' || { echo 'Put PostgreSQL 16 tools on PATH.' >&2; exit 1; }
root=$(mktemp -d "${TMPDIR:-/tmp}/release-db.XXXXXXXX")
cleanup() {
  if [[ -f "$root/data/postmaster.pid" ]]; then
    pg_ctl -D "$root/data" -w -m fast stop || { echo "Inspect the retained cluster at $root" >&2; return 1; }
  fi
  rm -rf -- "$root"
}
trap cleanup EXIT
export DB_HOST=127.0.0.1 DB_USER=postgres DB_DATABASE=package_test CONSUMER_PG_EXTERNAL=1
DB_PASSWORD=$(node -p "require('node:crypto').randomBytes(24).toString('hex')")
DB_PORT=$(node -e "const server = require('node:net').createServer(); server.listen(0,'127.0.0.1',()=>{console.log(server.address().port);server.close()})")
export DB_PASSWORD DB_PORT
printf '%s\n' "$DB_PASSWORD" > "$root/password"
initdb -D "$root/data" -U "$DB_USER" --no-locale -E UTF8 --auth=scram-sha-256 --pwfile="$root/password" > "$root/init.log"
pg_ctl -D "$root/data" -l "$root/postgres.log" -o "-p $DB_PORT -h $DB_HOST -c unix_socket_directories=" -w start
PGPASSWORD="$DB_PASSWORD" createdb -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" "$DB_DATABASE"
"$@"
