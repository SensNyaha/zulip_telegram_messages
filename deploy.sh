#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
for file in secrets/master_key secrets/telegram_bot_token; do
  test -s "$file" || { echo "Missing required secret file: $file" >&2; exit 1; }
done
docker compose config --quiet
docker compose build
docker run --rm --network none zulip-telegram-bridge:local npm test
# Check the actual runtime user can read both mounted secrets without exposing values.
docker compose run --rm --no-deps --entrypoint node bot -e "require('./helpers/runtime/crypto').key();if(!require('./helpers/runtime/secrets').read('TG_BOT_KEY'))process.exit(1)"
docker compose up -d --wait --wait-timeout 120
