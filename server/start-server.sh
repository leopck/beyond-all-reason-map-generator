#!/usr/bin/env bash
# Installs and starts a private Beyond All Reason server on Linux. It keeps running after you log out
# and starts again with the computer. Run it again to update the server with the files next to it.
#
#   ./start-server.sh                    asks for your player name the first time
#   ./start-server.sh --owner <name>     does not ask
set -euo pipefail

INSTALL_DIR=/opt/bar-server
SERVICE=bar-server
KIT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

if [ "$(id -u)" -ne 0 ]; then
  echo 'This installs software, so it needs your administrator password.'
  exec sudo bash "${BASH_SOURCE[0]}" "$@"
fi

if [ "$(uname -m)" != x86_64 ]; then
  echo 'The game only has server programs for 64-bit Intel and AMD processors (x86_64).' >&2
  exit 1
fi

install_packages() {
  if command -v apt-get > /dev/null; then
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq perl libffi-platypus-perl libio-socket-ssl-perl \
      libanyevent-perl libdbd-sqlite3-perl libjson-pp-perl ca-certificates iproute2
  elif command -v dnf > /dev/null; then
    dnf install -y -q perl-core perl-FFI-Platypus perl-IO-Socket-SSL perl-AnyEvent perl-DBD-SQLite iproute
  else
    echo 'This needs Debian, Ubuntu or Fedora.' >&2
    exit 1
  fi
}

copy_kit() {
  id "$SERVICE" > /dev/null 2>&1 || useradd --system --home-dir "$INSTALL_DIR" --shell /usr/sbin/nologin "$SERVICE"
  mkdir -p "$INSTALL_DIR"
  if [ "$KIT_DIR" != "$INSTALL_DIR" ]; then
    cp -r "$KIT_DIR"/{bar-server.pl,start-server.sh,lib,plugins,maps} "$INSTALL_DIR"/
  fi
  chown -R "$SERVICE:$SERVICE" "$INSTALL_DIR"
}

run_server_program() {
  runuser -u "$SERVICE" -- env -i HOME="$INSTALL_DIR" PATH=/usr/local/bin:/usr/bin:/bin LC_ALL=C.UTF-8 perl "$INSTALL_DIR/bar-server.pl" "$@"
}

open_firewall() {
  if command -v ufw > /dev/null && ufw status | grep -q '^Status: active'; then
    ufw allow 8200:8201/tcp > /dev/null
    ufw allow 8452/udp > /dev/null
  elif command -v firewall-cmd > /dev/null && firewall-cmd --state > /dev/null 2>&1; then
    firewall-cmd -q --permanent --add-port=8200-8201/tcp --add-port=8452/udp
    firewall-cmd -q --reload
  fi
}

start_service() {
  cat > "/etc/systemd/system/$SERVICE.service" << END
[Unit]
Description=Private Beyond All Reason server
After=network-online.target
Wants=network-online.target

[Service]
User=$SERVICE
WorkingDirectory=$INSTALL_DIR
Environment=HOME=$INSTALL_DIR LC_ALL=C.UTF-8
ExecStart=/usr/bin/perl $INSTALL_DIR/bar-server.pl
Restart=always
RestartSec=10
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$INSTALL_DIR

[Install]
WantedBy=multi-user.target
END
  systemctl daemon-reload
  systemctl enable -q "$SERVICE"
  systemctl restart "$SERVICE"
}

cd /
echo 'Installing what the server needs.'
install_packages
if [ -d /run/systemd/system ]; then systemctl stop "$SERVICE" 2> /dev/null || true; fi
copy_kit
run_server_program --setup "$@"
open_firewall
if [ -d /run/systemd/system ]; then
  start_service
  run_server_program --links
  echo 'The server runs in the background. It is ready in a minute or two.'
  echo "  Show what it does:  journalctl -fu $SERVICE"
  echo "  Stop it:            sudo systemctl disable --now $SERVICE"
else
  run_server_program
fi
