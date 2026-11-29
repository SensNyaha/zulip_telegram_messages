#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

legacy=""
if [[ $# -ne 0 ]]; then
  if [[ $# -ne 2 || "$1" != "--import-legacy" ]]; then
    echo "Usage: bash deploy.sh [--import-legacy /path/to/legacy-snapshot.sqlite3]" >&2
    exit 2
  fi
  legacy="$(realpath -e -- "$2")"
  test -f "$legacy" && test -s "$legacy" || { echo "Legacy database snapshot not found" >&2; exit 1; }
  if [[ -e "$legacy-wal" || -e "$legacy-journal" ]]; then
    echo "Use a standalone SQLite backup snapshot, not a live database" >&2
    exit 1
  fi
fi
for file in secrets/master_key secrets/telegram_bot_token; do
  test -s "$file" || { echo "Missing required secret file: $file" >&2; exit 1; }
done
docker compose config --quiet
docker compose build
docker run --rm --network none zulip-telegram-bridge:local npm test
docker compose run --rm --no-deps --entrypoint node bot -e "require('./helpers/runtime/crypto').key();if(!require('./helpers/runtime/secrets').read('TG_BOT_KEY'))process.exit(1)"
if [[ -n "$legacy" ]]; then
  # The legacy service must already be stopped. Back up the destination before import.
  docker compose stop bot
  docker compose run --rm --no-deps -v "$legacy:/legacy/sqlite3.db:ro" --entrypoint node bot app.js --import-legacy /legacy/sqlite3.db
fi
docker compose up -d --wait --wait-timeout 120
