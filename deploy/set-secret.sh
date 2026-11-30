#!/usr/bin/env bash
# Sets one value in /etc/lobby-bot/app.env or ops.env without it showing on screen or in history.
#   sudo /opt/lobby-bot/bin/set-secret app DISCORD_TOKEN
#   sudo /opt/lobby-bot/bin/set-secret ops B2_APPLICATION_KEY
# Typing an empty value clears the setting.
set -euo pipefail

CONFIG_DIR="${LOBBY_CONFIG_DIR:-/etc/lobby-bot}"

usage() {
  echo "Usage: sudo $0 app|ops NAME" >&2
  exit 2
}

[[ $# -eq 2 ]] || usage
case "$1" in
  app | ops) file="$CONFIG_DIR/$1.env" ;;
  *) usage ;;
esac
name="$2"
[[ "$name" =~ ^[A-Z][A-Z0-9_]*$ ]] || {
  echo "NAME must be like DISCORD_TOKEN" >&2
  exit 2
}
[[ -w "$file" ]] || {
  echo "Can't write $file. Run with sudo." >&2
  exit 1
}

if [[ -t 0 ]]; then
  read -rsp "Value for $name (input hidden, Enter when done): " value
  echo
else
  IFS= read -r value || true
fi
# Pasted values often carry a stray carriage return or spaces.
value="${value//$'\r'/}"
value="${value#"${value%%[![:space:]]*}"}"
value="${value%"${value##*[![:space:]]}"}"
if [[ "$value" == *$'\n'* || "$value" == *'"'* || "$value" == *"'"* || "$value" == *'$'* ]]; then
  echo "The value contains a quote, \$ or a line break, which isn't supported." >&2
  exit 1
fi

tmp="$(mktemp "$file.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
found=0
while IFS= read -r line || [[ -n "$line" ]]; do
  if [[ "$line" == "$name="* ]]; then
    printf '%s=%s\n' "$name" "$value" >>"$tmp"
    found=1
  else
    printf '%s\n' "$line" >>"$tmp"
  fi
done <"$file"
((found)) || printf '%s=%s\n' "$name" "$value" >>"$tmp"

chown --reference="$file" "$tmp"
chmod --reference="$file" "$tmp"
mv "$tmp" "$file"
trap - EXIT

if [[ -z "$value" ]]; then
  echo "$name cleared in $file."
else
  echo "$name set in $file (${#value} characters)."
fi
