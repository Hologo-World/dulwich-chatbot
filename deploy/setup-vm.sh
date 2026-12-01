#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────
# One-time setup of a fresh Ubuntu 24.04 VM for Compass.
#   sudo bash deploy/setup-vm.sh compass.yourdomain.com
# Installs Node 22, MySQL 8, Caddy (automatic HTTPS), a firewall,
# the Compass service and nightly database backups.
# ─────────────────────────────────────────────────────────────
set -euo pipefail
DOMAIN="${1:?Usage: sudo bash deploy/setup-vm.sh dcbdemo.hologo.world}"
HERE="$(cd "$(dirname "$0")" && pwd)"
APP=/opt/compass/app

echo "▸ System packages"
apt-get update -qq
apt-get install -y -qq curl git ufw gnupg mysql-server debian-keyring debian-archive-keyring apt-transport-https

echo "▸ Node.js 22"
if ! node -v 2>/dev/null | grep -q '^v22'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -qq nodejs
fi

echo "▸ Caddy (HTTPS)"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq && apt-get install -y -qq caddy
fi

echo "▸ The compass user"
id compass >/dev/null 2>&1 || useradd --system --create-home --home-dir /opt/compass --shell /bin/bash compass
mkdir -p /etc/compass /var/backups/compass /var/log/caddy
# let the compass user restart its own service when deploying
echo 'compass ALL=(root) NOPASSWD: /usr/bin/systemctl restart compass, /usr/bin/systemctl status compass' > /etc/sudoers.d/compass
chmod 440 /etc/sudoers.d/compass

echo "▸ MySQL database"
if [ ! -f /etc/compass/compass.env ]; then
  DB_PASS="$(openssl rand -base64 30 | tr -dc 'A-Za-z0-9' | head -c 32)"
  mysql -e "CREATE DATABASE IF NOT EXISTS compass CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
            CREATE USER IF NOT EXISTS 'compass'@'localhost' IDENTIFIED BY '${DB_PASS}';
            CREATE USER IF NOT EXISTS 'compass'@'127.0.0.1' IDENTIFIED BY '${DB_PASS}';
            GRANT ALL ON compass.* TO 'compass'@'localhost';
            GRANT ALL ON compass.* TO 'compass'@'127.0.0.1';
            FLUSH PRIVILEGES;"
  mysql compass < "$HERE/schema.sql"
  cp "$HERE/compass.env.example" /etc/compass/compass.env
  sed -i "s|^DATABASE_URL=.*|DATABASE_URL=mysql://compass:${DB_PASS}@127.0.0.1:3306/compass|" /etc/compass/compass.env
  sed -i "s|^ALLOWED_ORIGINS=.*|ALLOWED_ORIGINS=https://${DOMAIN}|" /etc/compass/compass.env
  sed -i "s|^ADMIN_KEY=.*|ADMIN_KEY=$(openssl rand -hex 16)|" /etc/compass/compass.env
fi
chown root:compass /etc/compass/compass.env
chmod 640 /etc/compass/compass.env

echo "▸ Caddy site for ${DOMAIN}"
sed "s/compass.example.com/${DOMAIN}/" "$HERE/Caddyfile" > /etc/caddy/Caddyfile
systemctl reload caddy || systemctl restart caddy

echo "▸ Compass service"
cp "$HERE/compass.service" /etc/systemd/system/compass.service
systemctl daemon-reload
systemctl enable compass

echo "▸ Firewall: SSH, HTTP and HTTPS only"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

echo "▸ Nightly database backups (kept 14 days)"
install -m 755 "$HERE/backup.sh" /usr/local/bin/compass-backup
echo "30 2 * * * root /usr/local/bin/compass-backup" > /etc/cron.d/compass-backup

cat << NEXT

Done. Next:
  1. Edit /etc/compass/compass.env: add your OpenAI, Akema and Google keys
     (the database, allowed origin and admin key are already filled in).
  2. As the compass user, clone the repository into ${APP}:
       sudo -iu compass git clone <your-repo-url> ${APP}
  3. Deploy:   sudo -iu compass bash ${APP}/deploy/deploy.sh
  4. Open https://${DOMAIN}  (DNS for ${DOMAIN} must point at this VM)
NEXT