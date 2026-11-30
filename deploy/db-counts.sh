#!/usr/bin/env bash
# Prints the exact row count of every table in the live database, one "table count" per line.
# Used to compare two servers when moving the bot (docs/hosting/switching.md).
#   sudo /opt/lobby-bot/current/deploy/db-counts.sh
set -Eeuo pipefail
# Run from / so tools like find work when started with sudo -u deploy from another user's home.
cd /

postgres="$(docker ps -q --filter label=com.docker.compose.project=lobby --filter label=com.docker.compose.service=postgres | head -n 1)"
[[ -n "$postgres" ]] || {
  echo "Postgres is not running" >&2
  exit 1
}
docker exec -i "$postgres" psql -v ON_ERROR_STOP=1 -U lobby -d lobby -qAt -F ' ' <<'SQL'
SELECT table_name,
       (xpath('/row/c/text()',
              query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name),
                           false, true, '')))[1]::text
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
ORDER BY 1;
SQL
