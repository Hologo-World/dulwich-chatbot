#!/usr/bin/env bash
# Rebuild the Lion's knowledge in MySQL from knowledge/sources/ and DCB's website.
#   sudo -iu compass bash /opt/compass/app/deploy/build-knowledge.sh [--no-web] [--include-drafts]
set -euo pipefail
cd /opt/compass/app
node --env-file=/etc/compass/compass.env scripts/build-knowledge.mjs "$@"