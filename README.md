# WasmOS

**A free, open-source visual desktop environment for managing Linux servers over SSH tunnels.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**WasmOS** brings a clean, browser-based desktop OS to Linux server administration without hiding or replacing the Linux kernel's native user, group, permission, and service model.

---

## Security Model: SSH-Tunnel Only

By design, WasmOS **binds strictly to loopback (`127.0.0.1`)** by default and is **never meant to be exposed directly to the public internet**.

- **Local Machine:** Runs on `127.0.0.1:17420`.
- **Remote VPS:** Runs as a `systemd` service (`wasmos.service`) bound to `127.0.0.1:18080`.
- **Access:** Always connect through an encrypted **SSH tunnel** (either using WasmOS's built-in SSH deploy & in-memory tunnel or `ssh -N -L 9090:127.0.0.1:18080 user@vps`).

---

## Quick Start (Step-by-Step)

### Option A — Recommended: Run on Your Workstation & Auto-Deploy to Any VPS

#### Step 1: Install & Start WasmOS on Your Local Machine (Mac / Linux / Windows)
- **Mac / Linux:**
  ```bash
  curl -fsSL https://raw.githubusercontent.com/hsnacar/wasm-os/dev/install.sh | bash
  BIND_ADDR=127.0.0.1:17420 WORKSPACE_DIR=$HOME WEB_DIR=$HOME/wasmos/web $HOME/wasmos/server
  ```
- **Windows:** Download `wasmos-windows-amd64.exe` and `wasmos-web.tar.gz` from [Releases](../../releases/latest), extract `web/` next to the `.exe`, and run:
  ```powershell
  $env:BIND_ADDR="127.0.0.1:17420"; $env:WORKSPACE_DIR=$HOME; $env:WEB_DIR=".\web"; .\wasmos-windows-amd64.exe
  ```
Open **`http://127.0.0.1:17420`** in your browser.

#### Step 2: Connect & Auto-Deploy to Your VPS
1. On the **WasmOS — Select Connection** screen, click **`+ Add`** (`+ Ekle`).
2. Enter your **VPS IP / Host**, **SSH Port** (`22`), **SSH User** (`ubuntu`, `root`, etc.), and your **SSH Password** or **Private Key** *(leave blank if `~/.ssh/id_ed25519` is already authorized)*.
3. Click **Deploy & Connect** — WasmOS automatically:
   - Uploads the single Go agent to your VPS over SSH
   - Configures `wasmos.service` (`systemd`, bound strictly to `127.0.0.1:18080`)
   - Opens an encrypted SSH tunnel and launches your VPS desktop.

#### Step 3: Manage Multiple Servers & Users
- Use the top-right user menu to switch between Linux users on the same VPS (when superuser), or **Logout** to return to the connection screen and switch to another VPS.

---

### Option B — Manual VPS Install + SSH Tunnel
If you prefer installing the agent directly on your VPS first:
```bash
# 1. On your VPS:
curl -fsSL https://raw.githubusercontent.com/hsnacar/wasm-os/dev/install.sh | bash

# 2. On your local machine (SSH tunnel):
ssh -N -L 9090:127.0.0.1:18080 user@YOUR_VPS_IP
# Open http://127.0.0.1:9090
```

### Option C — Try Locally with Docker
```bash
docker compose up --build
# Open http://127.0.0.1:17420
```

### Option D — Build from Source
Requirements: **Go 1.26+**
```bash
cd backend
go build -o server .
BIND_ADDR=127.0.0.1:17420 WORKSPACE_DIR=$HOME WEB_DIR=../web ./server
```

---

## Features

- **Multi-VPS & Linux-Native Isolation:** Pre-desktop connection manager backed by local SQLite (`wasmos.db`), real Linux user/group management (`sudo` & `wheel` aware), quotas, `chmod` / `chown`, and POSIX ACLs.
- **File Explorer & Rust/WebAssembly Inspector:** Dual-pane (NC) mode, zip/unzip, recursive search, Disk Cleaner, code editor, and in-browser Wasm hex/SHA-256 inspection.
- **System Monitor & Docker:** Live CPU/RAM/disk/inode metrics, process manager, systemd services, and Docker container lifecycle & logs.
- **Adaptive Service Panels:** Automatically shown when installed & authorized:
  - **UFW Firewall** (rules + IP-masked logs)
  - **Fail2ban** (jails, ban/unban, IP masking, 1-click install & `jail.local` wizard)
  - **Nginx & Apache2 / `httpd`** (sites, config editor with `nginx -t` / `apache2ctl -t` / `httpd -t` validation)
  - **Mail Server** (`postfix` / `dovecot` queue & logs)
  - **Kubernetes** (`kubectl` nodes, deployments, pods, namespace filter, logs, scale/restart)
  - **Apps / Package Manager** (`apt`, `dnf`, `pacman`, `apk`)
- **Cron Manager & Guarded Terminal:** Visual crontab manager and shell terminal with destructive-command blocking and a configurable sudo allowlist.
- **Git / GitHub Window:** Auto-detected repositories, colored diff viewer, stage & commit, branch switcher, commit history, GitHub PR/Issue summary, and `git clone`.
- **Office & Online Tools:** Launch full visual **LibreOffice** inside a local Docker container (`lscr.io/linuxserver/libreoffice`) or open 20 categorized browser-based editors (Figma, Penpot, Photopea, Excalidraw, Draw.io, VS Code Web, Hoppscotch, etc.) via a domain-allowlisted internal browser.
- **AI Assistant (42 MCP Tools):** Connect any OpenAI-compatible or NVIDIA AI API key with persistent per-account chat history and 42 native MCP tools.
- **Themes & Localization:** Dark Glass & High-Contrast Monochrome themes; full **English / Turkish** UI.

---

## Supported Distributions

Tested on **Ubuntu**, **Debian**, **Fedora**, **Arch / Manjaro**, and **Alpine Linux** (and macOS as a local workstation).

---

## Testing

```bash
# Go unit & handler tests
cd backend && go test -v ./...

# JS syntax check
find web/src -name "*.js" -print0 | xargs -0 -n1 node --check
```

---

## License

Released under the [MIT License](LICENSE).
