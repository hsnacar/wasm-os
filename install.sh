#!/usr/bin/env bash
set -euo pipefail

REPO="hsnacar/wasm-os"
OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) ARCH="amd64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;;
esac

BIN_NAME="wasmos-${OS}-${ARCH}"
INSTALL_DIR="${WASMOS_DIR:-$HOME/wasmos}"
mkdir -p "$INSTALL_DIR/web"

BASE_URL="https://github.com/${REPO}/releases/latest/download"
echo "Downloading ${BIN_NAME} and web bundle from ${BASE_URL}..."
curl -fsSL "${BASE_URL}/${BIN_NAME}" -o "${INSTALL_DIR}/server.new"
chmod +x "${INSTALL_DIR}/server.new"
mv "${INSTALL_DIR}/server.new" "${INSTALL_DIR}/server"
curl -fsSL "${BASE_URL}/wasmos-web.tar.gz" | tar -xz -C "${INSTALL_DIR}/web"

if [ "$OS" = "linux" ] && command -v systemctl >/dev/null 2>&1; then
  SUDO=""
  [ "$(id -u)" -ne 0 ] && SUDO="sudo"
  $SUDO tee /etc/systemd/system/wasmos.service >/dev/null <<EOF
[Unit]
Description=WasmOS Linux Explorer Server (SSH-Tunnel Only)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$(whoami)
WorkingDirectory=${INSTALL_DIR}
Environment=BIND_ADDR=127.0.0.1:18080
Environment=WORKSPACE_DIR=/
Environment=PROFILE_FILE=${INSTALL_DIR}/profile.json
Environment=WEB_DIR=${INSTALL_DIR}/web
ExecStart=${INSTALL_DIR}/server
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
  $SUDO systemctl daemon-reload
  $SUDO systemctl enable --now wasmos.service
  echo ""
  echo "WasmOS installed and running on 127.0.0.1:18080 (loopback only)."
  echo "Access from your local machine via SSH tunnel:"
  echo "  ssh -N -L 9090:127.0.0.1:18080 $(whoami)@<YOUR_VPS_IP>"
  echo "Then open: http://127.0.0.1:9090"
else
  echo ""
  echo "WasmOS installed in ${INSTALL_DIR}."
  echo "Run locally (loopback only):"
  echo "  BIND_ADDR=127.0.0.1:17420 WORKSPACE_DIR=\$HOME WEB_DIR=${INSTALL_DIR}/web ${INSTALL_DIR}/server"
fi
