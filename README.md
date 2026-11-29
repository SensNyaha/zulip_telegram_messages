# Zulip Telegram Bridge v1.1.0

Telegram bot for unread Zulip notifications, quick replies/reactions, language settings and account-deactivation alerts.

## Minimal deployment (one container)

Docker Desktop or Docker Engine + Compose v2. Copy `.env.example` to `.env`. Set the allowed HTTPS Zulip realm(s) separated by commas. Store the Telegram token in `secrets/telegram_bot_token` and the stable 32-byte master key (64 hex characters) in `secrets/master_key`. Do not put secret values in the Compose environment.

Generate the key locally, then keep it in a password manager or secret store:
```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Restrict access to .env and the secret files; never commit them. The master key must remain the same across restarts. Losing it prevents recovery of encrypted data. See Security hardening below for permissions and migration.

```bash
docker compose up -d --build --wait
docker compose logs -f bot
curl http://127.0.0.1:18081/healthz
```

SQLite is persisted in the named volume bridge_data. Do not use docker compose down -v. Only one bot instance should use this database and Telegram token. No Redis server or npm client is needed. The image runs as a non-root user and uses a read-only root filesystem.

## Sessions and message protection

Registration is durable and resumes after restart, including after entering the API key and email. SESSION_TTL_SEC=0 disables expiration; positive values specify seconds. /cancel clears a dialog. AES-256-GCM protects keys, sessions and short-lived unread snapshots; per-user context separates snapshots. Snapshots expire after 10 minutes and are refreshed from Zulip, never treated as authority when offline. Telegram receives plaintext when notifications are sent; Telegram bot chats do not provide end-to-end encryption. SQLite metadata and historical plaintext backups are not encrypted by this feature.

## Upgrade from 1.0

1. Stop the old service before copying the existing database and importing sessions. Back up the entire SQLite database consistently (including WAL if applicable) and keep the original version and .env safely.
2. On the old host, install dependencies with npm ci. Configure the new master key and realm allowlist in .env.
3. Set SQLITE_PATH to the path of the copied database and LEGACY_REDIS_CONTAINER to the old Redis container (usually redis-zulip-msg). Run `node tools/legacy-redis/import-sessions.js`. It reads legacy telegraf:* session keys using redis-cli inside that container. It imports only active private-chat dialogs, does not overwrite existing sessions, and does not delete anything from Redis. For non-default authentication/connection settings adapt the migration CLI before running.
4. Verify the migration counts and preserve the source Redis until successful end-to-end testing. Import the migrated SQLite file into the new Docker volume before launching the new bot; ensure ownership UID 1000 and permissions 0600. Do not start two bots with the same Telegram token.
5. The startup migration encrypts old API keys and creates a unique notification index. Existing duplicate IDs are queued for cleanup. Keep the pre-upgrade backup; an old executable cannot read encrypted credentials or the new session storage.

## Development and verification

```bash
npm ci
npm test
npm audit --omit=dev
docker build -t zulip-telegram-bridge:local .
docker run --rm --network none zulip-telegram-bridge:local npm test
```

Health: /healthz; Prometheus text metrics: /metrics (bound to localhost on the host). The default scheduler limits parallel requests and backs off on transient Zulip errors. Direct API calls have request timeouts. Unknown delivery outcomes are held as uncertain instead of automatically sending duplicates. Operators must reconcile uncertain deliveries; Telegram has no universal idempotency key. A capped unread scan and status confirmation protect against false deletions. The initial account-deactivation scan establishes a baseline and does not announce pre-existing inactive accounts.

GitLab CI runs tests and npm audit; the manual Docker build job requires a Docker-enabled runner. Production rollout is not automatic. The old systemd/cron examples are legacy only; do not combine them with Compose. For migration failure, stop the new service and restore the pre-upgrade database and old deployment with its old Redis. Messages sent after the backup may require reconciliation.

## Diagnostics and custom replies

Select Diagnostics (/diagnostics), then enter a local time such as 09:00 Europe/Samara. The timezone is optional; the default is DIAGNOSTIC_TIMEZONE. The schedule and last delivered day are persisted in SQLite. Current status (/diagnosticsnow) returns an immediate report; /diagnosticsoff disables the subscription. Only verified registered Zulip users are eligible. Set DIAGNOSTIC_USER_IDS to a comma-separated list of Telegram user IDs to restrict server diagnostics to administrators.

Samples are collected approximately every 30 seconds; five-minute RSS/heap samples are retained for seven days. The report includes uptime, current/peak RSS, same-process 24h RSS change when available, V8 heap, external memory, memory limit, CPU, event-loop p99, free disk space, SQLite size, registered/verified user counts, active API requests, polling cycles and delivery/error counts. Counters are since process start. Warnings require two matching samples: 85% container memory, 80% V8 heap, event-loop p99 above 500ms, disk usage at least 90% or less than 256 MiB free, polling over 300s, 24h RSS growth of at least 128 MiB, API error rate at least 50% in a sample with at least five requests, or delivery issues. Lag, poll stall and RSS growth thresholds are configurable. Alerts are sent on state changes, with recovery and restart notices. Scheduled reports are retried after failure; a late report is sent if the bot resumes on the same local calendar day. Telegram delivery cannot be guaranteed during a complete crash, network failure or abrupt OOM; restart notices are sent after the bot comes back. An ambiguous Telegram send may cause a repeated report.

The default OK-hand reaction is replaced by Reply, while the quick text OK reply and thumbs-up reaction remain. Tap Reply on a notification, enter text in the bot's forced-reply prompt and send. The target and prompt are persisted in the encrypted session; the draft is valid for 15 minutes and only an explicit Telegram reply to the prompt or original notification is accepted. /cancel abandons the draft. The reply is sent to the original Zulip conversation/topic with a quote. Only after confirmed submission does the bot mark the original message read. It removes the user's Telegram reply, the bot prompt and the original notification where Telegram permits deletion. If marking read or deletion fails, a durable job retries cleanup without resending the reply. A rejected reply stays unread and the draft remains open. Ambiguous submissions are not automatically resent; check Zulip before any manual action. Old notifications retain their existing inline buttons until replaced; newly delivered notifications have the new layout.

The Compose deployment defaults to a 512 MiB memory limit and a 384 MiB V8 old-generation heap cap; adjust BOT_MEMORY_LIMIT and BOT_HEAP_MB together for the actual workload. Docker JSON logs rotate at 10 MB, keeping three files. A Docker memory limit does not fix a leak; observe RSS trends and tune after a soak test. Fatal process events are logged without raw API errors or credentials. Telegram API calls have a 20-second deadline (75 seconds for long polling); Zulip calls have a 15-second deadline.

## Security hardening (selected audit findings)

### Deployment secrets (SEC-05)

Compose mounts `secrets/master_key` and `secrets/telegram_bot_token` as read-only files under /run/secrets. They are excluded from Git and the image build context. Create the files on the deployment host, not in GitLab. For an existing installation **reuse the exact existing master key**; do not generate a replacement. Back up the database and existing master key before migration. Copy the existing token into the other file and remove both values from .env. Do not copy secret files into a Docker image or paste their contents into logs.

Example for a normal Linux Docker Engine without user namespace remapping (container UID 1000):

```bash
mkdir -p secrets
chmod 700 secrets
# Fresh database only: generate the master key without printing it.
# For an existing database, populate the file using the existing key instead.
umask 077
# node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))" > secrets/master_key
# Populate telegram_bot_token securely using your password manager or a local editor.
sudo chown 1000:1000 secrets/master_key secrets/telegram_bot_token
sudo chmod 400 secrets/master_key secrets/telegram_bot_token
./deploy.sh
```

With rootless Docker/user namespace remapping, adjust host UID ownership to the effective mapped UID. With Docker Desktop on Windows, restrict NTFS access to your account and ensure the mounted files are readable by the container; Linux chmod commands are not applicable directly on NTFS. Compose file secrets are bind-mounted files, not Swarm encrypted secret storage. Host/Docker administrators can still access them. The deploy script validates readability without printing secret contents. For direct Node execution or the legacy import utility use CREDENTIALS_MASTER_KEY_FILE and TG_BOT_KEY_FILE pointing to accessible files; environment values remain supported as a non-Compose fallback, but setting both a file and a nonempty direct value is rejected. Keep the master key backup separate from database backups.

### Selected safeguards

- SEC-01: replies must explicitly reference the active prompt or original notification and the notification must still belong to the same user/account. A reply draft is valid for 15 minutes. Registration retention is unchanged.
- SEC-02: no unbounded per-user work queue. One active handler per user; at most 16 concurrent user handlers, 20 incoming updates/minute per user, 300/minute globally by default. Verification defaults to 5/10 minutes, current diagnostics to 3/minute and replies to 15/minute. Overflow is rejected with bounded feedback; clients may retry. The Zulip HTTP client accepts at most 8 concurrent requests. Rate counters are in memory and reset on process restart.
- SEC-03: HTTP response body cap defaults to 4 MiB (including streamed responses); one unread page of 100 messages at a time; max 20 notifications per user per cycle. The per-user cursor is persisted and cycles through older pages. The encrypted unread snapshot contains the currently processed page, not an unlimited archive. There is no immediate decrypt/reparse of the saved page.
- SEC-04: ZULIP_ALLOWED_REALMS must be a nonempty comma-separated list of exact HTTPS origins; invalid configuration aborts production startup. HTTP and redirects are rejected.
- SEC-10: custom replies, quick replies, reactions and read actions share durable jobs; only configured callback actions are accepted (including the legacy OK-hand action). After a confirmed write, cleanup retries do not repeat the write. Unknown outcomes are not replayed automatically.
- SEC-11: unregister removes the user, credentials, language, subscriptions, cursor, cached messages and dialog, and queues known Telegram message IDs for deletion. Telegram may refuse deletion of messages older than 48 hours; already untracked messages and historical backups cannot be erased by the bot.
- SEC-13: maintenance processes queued Telegram cleanup for up to 48 hours, retains completed/definitely failed reply records for up to 7 days and at most 200 per state/user, clears failed/uncertain reply payloads, and reconciles failed/uncertain delivery tombstones only after positive read confirmation. Unresolved unread tombstones remain (to avoid duplicates); per-user tracking is capped at MAX_TRACKED_PER_USER (default 10000) and new notifications stop at that limit until reconciliation frees capacity. Member events expire after 30 days; abandoned realms with no registered account are pruned. Diagnostic reports show cleanup and tracking-limit indicators. No blind resend of ambiguous operations.
- SEC-15: the existing diagnostics includes background job stalls/failures, stale Telegram polling, lack of successful Zulip polling, rejected updates and cleanup counts. /healthz reflects the same subsystem checks; a remote outage is not a reason to blindly restart the process.

The selected exclusions from the audit are unchanged: Telegram credential entry, diagnostic access policy, credential encryption format, key rotation, registration retention and realm-wide deactivation notifications. The short reply-specific deadline is part of SEC-01, not a global session TTL.
