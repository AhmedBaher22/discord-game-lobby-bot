#!/usr/bin/env bash
# Restores an encrypted backup made by backup.sh.
#   restore.sh drill   <file.dump.age> <key file | ->   restore into a scratch database, compare
#                                                       row counts with the live one, drop it
#   restore.sh replace <file.dump.age> <key file | ->   stop the bot, restore, swap it in as the
#                                                       live database, start the bot
# "-" as the key file asks for the age private key (AGE-SECRET-KEY-...) with hidden input.
# A file still in B2 can be fetched first; see docs/runbook.md.
set -Eeuo pipefail

mode="${1:-}"
file="${2:-}"
key="${3:-}"
# Absolute paths first, then run from / (sudo -u deploy from another user's home can't read it).
[[ -n "$file" ]] && file="$(realpath -m -- "$file")"
[[ -n "$key" && "$key" != - ]] && key="$(realpath -m -- "$key")"
cd /
[[ "$mode" =~ ^(drill|replace)$ && -f "$file" && -n "$key" ]] || {
  echo "Usage: $0 drill|replace <file.dump.age> <key file | ->" >&2
  exit 2
}

container() {
  docker ps -q --filter label=com.docker.compose.project=lobby --filter "label=com.docker.compose.service=$1" | head -n 1
}
postgres="$(container postgres)"
[[ -n "$postgres" ]] || {
  echo "Postgres is not running" >&2
  exit 1
}
psql() { docker exec -i "$postgres" psql -v ON_ERROR_STOP=1 -U lobby -d "${DB:-postgres}" -qAt "$@"; }

keyfile="$key"
if [[ "$key" == - ]]; then
  keyfile="$(mktemp)"
  chmod 600 "$keyfile"
  trap 'rm -f "$keyfile"' EXIT
  read -rsp "age private key (input hidden): " secret
  echo
  printf '%s\n' "${secret//$'\r'/}" >"$keyfile"
  unset secret
fi

target="lobby_restore"
[[ "$mode" == drill ]] && target="lobby_drill"

echo "==> Restoring $(basename "$file") into $target"
psql -c "DROP DATABASE IF EXISTS $target;"
psql -c "CREATE DATABASE $target OWNER lobby;"
age --decrypt --identity "$keyfile" "$file" |
  docker exec -i "$postgres" pg_restore -U lobby -d "$target" --no-owner --exit-on-error

counts() { # counts <database>: "table rows" for every table, sorted
  DB="$1" psql <<'SQL'
SELECT format('SELECT %L || '' '' || count(*) FROM %I.%I;', table_schema || '.' || table_name, table_schema, table_name)
FROM information_schema.tables
WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')
ORDER BY 1
\gexec
SQL
}

restored="$(counts "$target")"
echo "==> Restored: $(wc -l <<<"$restored") tables"

if [[ "$mode" == drill ]]; then
  live="$(counts lobby)"
  echo "==> Row counts, live vs restored:"
  join -a1 -a2 -e missing -o 0,1.2,2.2 <(sort <<<"$live") <(sort <<<"$restored") |
    awk '{ mark = ($2 == $3) ? "" : "  <- differs"; printf "    %-45s %10s %10s%s\n", $1, $2, $3, mark }'
  psql -c "DROP DATABASE $target;"
  if diff <(sort <<<"$live") <(sort <<<"$restored") >/dev/null; then
    echo "DRILL PASSED: every table matches."
  else
    echo "DRILL DONE with differences. Rows written since the backup explain small differences."
  fi
  exit 0
fi

stamp="$(date -u +%Y%m%d%H%M%S)"
app="$(container app)"
echo "==> Stopping the bot"
[[ -n "$app" ]] && docker stop -t 30 "$app" >/dev/null
echo "==> Swapping databases (the current one is kept as lobby_before_$stamp)"
psql <<SQL
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('lobby', '$target') AND pid <> pg_backend_pid();
ALTER DATABASE lobby RENAME TO lobby_before_$stamp;
ALTER DATABASE $target RENAME TO lobby;
SQL
echo "==> Starting the bot"
[[ -n "$app" ]] && docker start "$app" >/dev/null
echo "RESTORED. When you're sure, drop the old copy:"
echo "  docker exec $postgres psql -U lobby -d postgres -c 'DROP DATABASE lobby_before_$stamp;'"
