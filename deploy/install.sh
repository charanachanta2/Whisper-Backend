#!/usr/bin/env bash
# Installs Hush on an Oracle Cloud Ubuntu server, without Docker.
#   sudo git clone -b hush-2 https://github.com/charanachanta2/Whisper-Backend.git /opt/hush
#   sudo bash /opt/hush/deploy/install.sh
# Safe to run again: it keeps the settings you already entered.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run it with sudo."; exit 1; }
APP=/opt/hush; CONF=/etc/hush/hush.env
[ -f "$APP/server/package.json" ] || { echo "Hush isn't in $APP. Clone it there first."; exit 1; }
say() { printf '\n== %s\n' "$*"; }

mkdir -p /etc/hush; touch "$CONF"; chmod 600 "$CONF"
have() { grep -q "^$1=" "$CONF"; }
value() { sed -n "s/^$1=\"\(.*\)\"$/\1/p" "$CONF" | sed 's/\\\(["\\]\)/\1/g'; }
save() { local v; v=$(printf %s "$2" | sed 's/["\\]/\\&/g'); { grep -v "^$1=" "$CONF" || true; printf '%s="%s"\n' "$1" "$v"; } > "$CONF.new"; chmod 600 "$CONF.new"; mv "$CONF.new" "$CONF"; }
ask() { # name, question, [secret], [optional]
  have "$1" && return 0; local v=""
  while :; do
    if [ "${3:-}" = secret ]; then read -rsp "$2: " v </dev/tty; echo; else read -rp "$2: " v </dev/tty; fi
    # Some browser terminals wrap pasted text in invisible codes: remove those, and spaces at the ends.
    v=$(printf %s "$v" | sed -E $'s/(\x1b|\\^\\[)?\\[20[01]~//g' | tr -d '\000-\037\177' | sed -E 's/^ +| +$//g; s/~$//')
    [ -n "$v" ] || [ "${4:-}" = optional ] && break; echo "  This one is needed."
  done; save "$1" "$v"; }
say "Settings (typed secrets stay hidden)"
ask DOMAIN "Your address, without https (for example myhush.duckdns.org)"
ask MONGODB_URI "MongoDB address (MONGODB_URI, starts with mongodb)" secret
for k in ADMIN_SESSION_SECRET INVITE_SECRET; do have $k || save $k "$(openssl rand -hex 32)"; done
ask ADMIN_EMAIL "Email that gets the admin link"
ask SMTP_USER "Gmail address that sends the invitations"
ask SMTP_PASS "Gmail APP password (16 letters, not your normal password)" secret
ask R2_ACCOUNT_ID "Cloudflare R2_ACCOUNT_ID (press Enter if you don't use R2)" "" optional
if [ -n "$(value R2_ACCOUNT_ID)" ]; then ask R2_ACCESS_KEY_ID "R2_ACCESS_KEY_ID"; ask R2_SECRET_ACCESS_KEY "R2_SECRET_ACCESS_KEY" secret; ask R2_BUCKET "R2_BUCKET"; ask R2_PUBLIC_URL "R2_PUBLIC_URL"; fi
ask JAMENDO_CLIENT_ID "JAMENDO_CLIENT_ID for full-length songs (press Enter to skip)" "" optional
DOMAIN=$(value DOMAIN); DOMAIN=${DOMAIN#https://}; DOMAIN=${DOMAIN%/}
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || { sed -i '/^DOMAIN=/d' "$CONF"; echo "That address doesn't look right. Run this again."; exit 1; }
have MONGODB_DB || save MONGODB_DB hush; # a new, empty database: version 1 data in "music_chat" is not touched
 have TURN_SECRET || save TURN_SECRET "$(openssl rand -hex 32)"
save DOMAIN "$DOMAIN"; save PUBLIC_URL "https://$DOMAIN"; save TURN_HOST "$DOMAIN"; save HOST 127.0.0.1; save PORT 3000; save NODE_ENV production; save DATA_DIR /var/lib/hush; save WEB_DIR $APP/web/dist

# On the small 1 GB server: one job at a time and 720p videos, so chat stays quick while a video is being made smaller.
if [ "$(free -m | awk '/Mem/{print $2}')" -lt 1800 ]; then for kv in VIDEO_MAX_PX=1280 VIDEO_PRESET=superfast VIDEO_THREADS=1 SHARP_THREADS=1; do have "${kv%%=*}" || save "${kv%%=*}" "${kv#*=}"; done; fi

say "Installing programs"
export DEBIAN_FRONTEND=noninteractive
echo 'iptables-persistent iptables-persistent/autosave_v4 boolean true' | debconf-set-selections; echo 'iptables-persistent iptables-persistent/autosave_v6 boolean true' | debconf-set-selections
apt-get update -q; apt-get install -yq git curl xz-utils ffmpeg caddy coturn iptables-persistent
if ! node -e 'process.exit(+process.versions.node.split(".")[0]>=22?0:1)' 2>/dev/null; then
  case "$(uname -m)" in aarch64) A=arm64;; x86_64) A=x64;; *) echo "Unsupported processor."; exit 1;; esac
  T=$(mktemp -d); cd "$T"; B=https://nodejs.org/dist/latest-v22.x; curl -fsSO $B/SHASUMS256.txt
  F=$(grep -o "node-v[0-9.]*-linux-$A.tar.xz" SHASUMS256.txt | head -1); curl -fsSO "$B/$F"; grep " $F\$" SHASUMS256.txt | sha256sum -c -
  tar -xJf "$F" -C /usr/local --strip-components=1 --exclude='*.md' --exclude=LICENSE; cd /; rm -rf "$T"
fi
if [ "$(free -m | awk '/Mem/{print $2}')" -lt 1800 ] && [ ! -f /swapfile ]; then fallocate -l 2G /swapfile; chmod 600 /swapfile; mkswap /swapfile >/dev/null; swapon /swapfile; echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi

say "Opening the server's own firewall"
PRIV=$(ip -4 route get 1.1.1.1 | grep -oP 'src \K\S+'); PUB=$(curl -4fsS https://api.ipify.org || getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}')
rule() { iptables -C INPUT "$@" -j ACCEPT 2>/dev/null || iptables -I INPUT 1 "$@" -j ACCEPT; }
rule -p tcp -m multiport --dports 80,443,3478; rule -p udp -m multiport --dports 443,3478; rule -p udp --dport 49160:49200
# Two people who both need the relay reach each other through this same server.
iptables -t nat -C OUTPUT -d "$PUB" -p udp --dport 49160:49200 -j DNAT --to-destination "$PRIV" 2>/dev/null || iptables -t nat -A OUTPUT -d "$PUB" -p udp --dport 49160:49200 -j DNAT --to-destination "$PRIV"
netfilter-persistent save >/dev/null

say "Call relay (for people whose network blocks direct calls)"
cat > /etc/turnserver.conf <<T
listening-port=3478
listening-ip=$PRIV
relay-ip=$PRIV
external-ip=$PUB/$PRIV
min-port=49160
max-port=49200
use-auth-secret
static-auth-secret=$(value TURN_SECRET)
realm=$DOMAIN
fingerprint
no-tls
no-dtls
no-cli
no-multicast-peers
total-quota=40
user-quota=8
# Never let the relay reach this server's private network or the cloud's internal address.
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
T
chown root:turnserver /etc/turnserver.conf; chmod 640 /etc/turnserver.conf
echo TURNSERVER_ENABLED=1 > /etc/default/coturn; systemctl enable -q coturn; systemctl restart coturn

say "Setting up Hush"
id hush >/dev/null 2>&1 || useradd --system --home-dir /var/lib/hush --shell /usr/sbin/nologin hush
mkdir -p /var/lib/hush; chown -R hush:hush /var/lib/hush "$APP"
cat > /etc/systemd/system/hush.service <<'T'
[Unit]
Description=Hush
After=network-online.target
Wants=network-online.target
[Service]
User=hush
WorkingDirectory=/opt/hush/server
EnvironmentFile=/etc/hush/hush.env
ExecStart=/usr/local/bin/node src/index.js
Restart=always
RestartSec=3
TimeoutStopSec=30
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=/var/lib/hush
[Install]
WantedBy=multi-user.target
T
[ -x /usr/local/bin/node ] || sed -i "s#/usr/local/bin/node#$(command -v node)#" /etc/systemd/system/hush.service
# Other sites may live on this server too: keep theirs, and add Hush only if it isn't there yet.
CF=/etc/caddy/Caddyfile; BLOCK=$(printf '%s {\n\treverse_proxy 127.0.0.1:3000\n}' "$DOMAIN")
if ! grep -qF "$DOMAIN" "$CF" 2>/dev/null; then
  if grep -q '/usr/share/caddy' "$CF" 2>/dev/null || [ ! -s "$CF" ]; then printf '%s\n' "$BLOCK" > "$CF"; else cp "$CF" "$CF.before-hush"; printf '\n%s\n' "$BLOCK" >> "$CF"; fi
fi
install -m 755 "$APP/deploy/hush" /usr/local/bin/hush
systemctl daemon-reload; systemctl enable -q hush caddy
hush build; systemctl restart hush; systemctl restart caddy
sleep 6
if curl -fsS http://127.0.0.1:3000/health; then printf '\n\nHush is running. Open https://%s\n' "$DOMAIN"; echo "If the page doesn't open, check that your address points to $PUB and that the ports are open in the Oracle website."
else echo; echo "Hush didn't start. The reason is below:"; journalctl -u hush -n 20 --no-pager; exit 1; fi
