#!/usr/bin/env bash
# Deploys one release commit. Called by ssh-deploy-command (which checked the commit is on the
# release branch, unpacked it into /opt/lobby-bot/releases/<commit> and holds the deploy lock).
#
#   1. build image lobby-bot:<commit>        5. start the new version
#   2. start Postgres and Redis              6. wait for /healthz; roll back if unhealthy
#   3. back up the database                  7. register slash commands
#   4. migrations, hand-checked catalog      8. record it, prune old images and releases
set -Eeuo pipefail

sha="${1:?usage: deploy.sh <commit>}"
ROOT="${LOBBY_ROOT:-/opt/lobby-bot}"
CONFIG="${LOBBY_CONFIG_DIR:-/etc/lobby-bot}"
release="$ROOT/releases/$sha"
state="$ROOT/state"
image="lobby-bot:$sha"
started=$SECONDS

set -a
# shellcheck source=/dev/null
. "$CONFIG/ops.env"
set +a
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-120}"
DEPLOY_COMMANDS="${DEPLOY_COMMANDS:-true}"

step() { printf '\n==> [%3ss] %s\n' "$((SECONDS - started))" "$*"; }
fail() {
  printf '\nDEPLOY FAILED: %s\n' "$*" >&2
  exit 1
}

# docker compose for one release's compose file and image.
compose_for() {
  local dir="$1" img="$2"
  shift 2
  APP_IMAGE="$img" APP_ENV_FILE="$CONFIG/app.env" docker compose -p lobby \
    --env-file "$CONFIG/app.env" -f "$dir/deploy/docker-compose.prod.yml" "$@"
}
compose() { compose_for "$release" "$image" "$@"; }

app_container() { compose ps -q app 2>/dev/null | head -n 1; }

# Waits until the app container runs $1 and reports healthy. Returns 1 on timeout.
wait_healthy() {
  local want="$1" deadline=$((SECONDS + HEALTH_TIMEOUT)) id status running
  while ((SECONDS < deadline)); do
    id="$(app_container)"
    if [[ -n "$id" ]]; then
      running="$(docker inspect -f '{{.Config.Image}}' "$id" 2>/dev/null || true)"
      status="$(docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null || true)"
      if [[ "$running" == "$want" && "$status" == healthy ]]; then return 0; fi
    fi
    sleep 3
  done
  return 1
}

previous="$(cat "$state/current" 2>/dev/null || true)"
echo "Deploying $sha (previous: ${previous:-none})"

step "Checking settings"
for name in DISCORD_TOKEN DISCORD_APP_ID POSTGRES_PASSWORD; do
  grep -Eq "^$name=.+" "$CONFIG/app.env" || fail "$name is empty in $CONFIG/app.env. Set it with: sudo $ROOT/bin/set-secret app $name"
done
[[ -n "${AGE_RECIPIENT:-}" ]] || fail "AGE_RECIPIENT is empty in $CONFIG/ops.env, so backups can't be encrypted."

step "Building $image"
if docker image inspect "$image" >/dev/null 2>&1; then
  echo "Already built."
else
  docker build --pull --quiet -t "$image" "$release" >/dev/null || fail "image build failed"
  echo "Built."
fi

step "Starting Postgres and Redis"
compose up -d --wait postgres redis

step "Backing up the database"
backup_status=0
"$release/deploy/backup.sh" pre-deploy || backup_status=$?
case "$backup_status" in
  0) ;;
  3) echo "WARN: the backup is on this server, but the off-site upload failed." ;;
  *) fail "backup failed, so nothing was changed" ;;
esac

step "Applying migrations"
compose run --rm --no-deps tasks node dist/scripts/migrate.js || fail "migrations failed; the previous version is still running"

step "Hand-checked game list"
catalog_hash="$(sha256sum "$release/data/catalog/curated.csv" | cut -d' ' -f1)"
if [[ "$catalog_hash" == "$(cat "$state/catalog.sha256" 2>/dev/null || true)" ]]; then
  echo "Unchanged."
else
  compose run --rm --no-deps tasks node dist/scripts/catalog-curated.js || fail "loading the game list failed"
  echo "$catalog_hash" >"$state/catalog.sha256"
fi

step "Starting the new version"
compose up -d --no-deps app

step "Waiting up to ${HEALTH_TIMEOUT}s for the bot to be healthy"
if ! wait_healthy "$image"; then
  echo "The new version did not become healthy. Its last log lines:"
  compose logs --no-color --tail 60 app || true
  if [[ -n "$previous" && -d "$ROOT/releases/$previous" ]]; then
    step "Rolling back to $previous"
    compose_for "$ROOT/releases/$previous" "lobby-bot:$previous" up -d --no-deps app
    if wait_healthy "lobby-bot:$previous"; then
      fail "rolled back: $previous is running again and healthy"
    fi
    fail "rolled back to $previous, but it is not healthy either. See the runbook."
  fi
  compose stop app || true
  fail "first deploy is unhealthy and there is nothing to roll back to"
fi
echo "Healthy."

if [[ "$DEPLOY_COMMANDS" == true ]]; then
  step "Registering slash commands"
  compose run --rm --no-deps tasks node dist/scripts/deploy-commands.js --target prod ||
    echo "WARN: command registration failed; the bot runs, but new or changed commands may be missing"
fi

step "Recording the release"
if [[ "$previous" != "$sha" ]]; then
  [[ -n "$previous" ]] && echo "$previous" >"$state/previous"
  echo "$sha" >"$state/current"
fi
ln -sfn "$release" "$ROOT/current.tmp" && mv -T "$ROOT/current.tmp" "$ROOT/current"
printf '%s %s\n' "$(date -u +%FT%TZ)" "$sha" >>"$state/history"

step "Pruning old images and releases"
keep="$(cat "$state/current" "$state/previous" 2>/dev/null || true)"
# Keep the three newest images plus current and previous.
docker image ls lobby-bot --format '{{.Tag}}' | tail -n +4 | while read -r tag; do
  grep -qx "$tag" <<<"$keep" || docker image rm "lobby-bot:$tag" >/dev/null 2>&1 || true
done
# shellcheck disable=SC2012 # release folders are commit hashes
ls -1t "$ROOT/releases" | tail -n +6 | while read -r dir; do
  grep -qx "$dir" <<<"$keep" || rm -rf "${ROOT:?}/releases/$dir"
done
docker image prune -f >/dev/null
docker builder prune -f --filter until=168h >/dev/null 2>&1 || true

printf '\nDEPLOYED %s in %ss\n' "$sha" "$((SECONDS - started))"
