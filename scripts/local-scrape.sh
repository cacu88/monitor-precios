#!/bin/bash
# Manual fallback (or daily, if installed) from the owner's own computer (launchd: scripts/com.monitor-precios.scrape.plist).
# Why: El Revoltijo refuses GitHub IPs (GitHub Actions gets 403), but answers a normal home
# connection. Same polite client; only listings without an ok price today are checked, so after
# the 06:00 GitHub run this is just El Revoltijo (4 requests). Alerts go through the same outbox.
# Uses the production DB: .env.local (Telegram) first, .env.production.local last so it always wins.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
[ -f .env.production.local ] || { echo "missing .env.production.local"; exit 1; }
echo "=== $(date '+%Y-%m-%d %H:%M') ==="
SCRAPE_TRIGGER=local exec bun --env-file=.env.local --env-file=.env.production.local scripts/scrape.ts
