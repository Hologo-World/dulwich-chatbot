#!/usr/bin/env bash
# Nightly MySQL backup of Compass (run by cron as root). Keeps 14 days.
set -euo pipefail
OUT=/var/backups/compass
mkdir -p "$OUT"
mysqldump --single-transaction --routines compass | gzip > "$OUT/compass-$(date +%F).sql.gz"
find "$OUT" -name 'compass-*.sql.gz' -mtime +14 -delete