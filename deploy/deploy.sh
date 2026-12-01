#!/usr/bin/env bash
# Deploy the latest code. Run as the compass user:
#   sudo -iu compass bash /opt/compass/app/deploy/deploy.sh
set -euo pipefail
cd /opt/compass/app
echo "▸ Fetching the latest code"
git pull --ff-only
echo "▸ Installing packages"
npm ci --no-audit --no-fund
echo "▸ Building the site"
set -a; . /etc/compass/compass.env; set +a   # VITE_ settings are built into the site
npm run build
echo "▸ Restarting Compass"
sudo /usr/bin/systemctl restart compass
sleep 2
sudo /usr/bin/systemctl status compass --no-pager --lines=5