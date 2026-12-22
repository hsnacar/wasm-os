# WasmOS — A Visual Desktop Environment for Linux Servers (Work in Progress)

> **Status:** Active Development • Personal Daily Driver (Not Yet Released)  
> **Vision:** Free & Open Source  
> **Stack:** Go Backend • Rust / WebAssembly (Wasm) • Vanilla JS Desktop • SQLite • MCP (Model Context Protocol)

---

## Ready-to-Share LinkedIn Post

> For years, managing a Linux VPS meant living inside a terminal—memorizing flags, tailing logs, and juggling dozens of CLI tools just to see what was happening on my own server.
>
> Today, I want to share a side project I've been building and using daily to manage my own Linux servers: **WasmOS** — a browser-based desktop environment designed to become a **free and open-source** tool once it's ready.
>
> Seeing disk-hungry folders, active systemd services, cron jobs, Docker containers, firewall rules, and logs all in one visual desktop gave me the exact same feeling I had decades ago when moving from MS-DOS to Windows 95.
>
> **What WasmOS includes:**
> - **Multi-VPS & Real Linux User Isolation:** Local SQLite connection manager + real Linux users, groups, quotas, `chmod`/`chown`, and POSIX ACLs.
> - **Full Server & Service Management:** File Explorer (with dual-pane mode & in-browser Rust/Wasm hex/SHA-256 inspector), System Monitor, Docker, Cron, UFW Firewall, Nginx/Apache2, Fail2ban (with IP masking for demos), Mail Server (Postfix/Dovecot), Kubernetes (`kubectl`), and Database Explorer.
> - **Built-in AI Assistant (39 MCP Tools):** Ask in natural language (*"List running Docker containers"*, *"Check Nginx config for errors"*, *"Analyze firewall blocks"*) and let the MCP agent inspect your server safely.
> - **Adaptive, Zero-Clutter UI:** Service icons appear automatically only when installed on the server and authorized for your user.
> - **Security First:** Guarded terminal with destructive-command protection, configurable sudo allowlist, domain-scoped internal browser, and full audit logging.
>
> I'm still actively developing and refining it before making it publicly available, so there's no public release link yet—but using it every day on my own servers has already completely changed how I work. I'd love to hear your thoughts or what features you'd want in a browser-based Linux server OS!
>
> #Linux #DevOps #SysAdmin #WebAssembly #Rust #Golang #Docker #Kubernetes #MCP #AI #BuildInPublic

---

## Why WasmOS?

Traditional server panels often either hide the real Linux system behind rigid abstractions or force you back into SSH for everyday diagnostics. **WasmOS** takes a different approach: it respects Linux's native kernel model (real users, groups, permissions, services, and logs) while presenting everything inside a fast, familiar desktop OS in your browser.

---

## Architecture Overview

- **Lightweight Go Backend (`server`):** Single compiled binary (`server-linux` / `server-mac`) with zero runtime dependencies. Handles SSH tunneling, multi-VPS routing, Linux user/permission enforcement, service integrations, and the built-in MCP server.
- **Rust / WebAssembly In-Browser Engine:** Inspects file magic bytes, computes SHA-256 checksums, and renders hex dumps directly inside Wasm linear memory in the browser.
- **Modular Vanilla JS Desktop:** Window manager with snap/tile layouts, Dock, Control Center, system HUD, dual-theme support (Dark Glass & High-Contrast Monochrome for monochrome monitors), and full **English / Turkish** localization.
- **Local & Isolated SQLite Storage:** Connection profiles are stored in a local SQLite database (`wasmos.db`), while each server/user keeps isolated project shortcuts, DB profiles, and browser allowlists.

---

## Detailed Feature Breakdown

### 1. Multi-VPS & Linux-Native Security Isolation
- **Pre-Desktop Connection Screen:** Manage multiple VPS/local connections before entering the desktop; switch between Linux users on the same host when authorized.
- **Linux Users, Groups, Quotas & ACLs:** Create/remove Linux users, manage group memberships, configure disk/process limits, and edit `chmod` / `chown` (with recursive `-R`) and POSIX ACL rules from the UI.
- **Strict Role Separation:** Superusers (`root`/`sudo`) have full administrative access; restricted users only see their permitted directories and tools, enforced on both backend and frontend.

### 2. File Management & Rust/Wasm Inspector
- **File Explorer & Dual-Pane (NC) Mode:** Browse directories, upload/download files, zip/unzip archives, search recursively, and spot large folders with the **Disk Cleaner**.
- **Code Editor & Inspector:** Edit server configs with search/replace, live markdown/media preview, and Rust/Wasm hex & hash analysis.

### 3. System, Container & Schedule Monitoring
- **System Monitor:** Live CPU, RAM, disk/inode usage (`df -h` / `df -i`), top processes (`ps`), process termination (`kill`), listening ports, systemd services, and active SSH sessions.
- **Docker Management:** List running and exited containers, view container logs, and start, stop, restart, or remove containers directly from the Monitor window.
- **Cron Job Manager:** Visual schedule builder with human-readable descriptions, one-click test execution, enable/disable toggles, `/etc/cron.d` inspection, and cron logs.

### 4. Adaptive Infrastructure & Service Panels
*(Automatically shown only when installed on the target host and permitted for the active user)*
- **UFW Firewall:** Inspect active rules, add/delete port/IP rules safely (with SSH lockout warnings), toggle UFW, and inspect `/var/log/ufw.log`.
- **Fail2ban Protection:** Monitor active jails, view failed/banned counts, ban or unban IPs manually, inspect `/var/log/fail2ban.log`, and mask sensitive IP octets for safe screen sharing.
- **Nginx & Apache2 Manager:** Inspect virtual hosts, domains, and proxy routes; edit config files and run `nginx -t` / `apache2ctl -t` validation before saving and reloading.
- **Mail Server (Postfix / Dovecot):** Check mail service statuses (`postfix`, `dovecot`, `opendkim`, `rspamd`), inspect active/deferred mail queues, flush or delete queue entries, and tail `/var/log/mail.log`.
- **Kubernetes (`kubectl`):** Monitor cluster nodes, deployments, and pods; filter by namespace, view pod logs, scale deployments, rollout-restart, and delete pods.
- **Database Explorer:** Connect to databases, browse tables/collections, and run queries in table or JSON view.

### 5. Guarded Terminal, Scoped Browser & AI MCP Agent
- **Guarded Terminal & Sudo Allowlist:** Blocks destructive commands (e.g., wiping root filesystems) at both UI and backend levels, with a configurable sudo command allowlist in the Control Panel.
- **Scoped Internal Browser & Office Integration:** Access localhost services and browser-based office tools safely using a domain/wildcard allowlist (e.g., `*.google.com/*`).
- **AI Assistant (39 MCP Tools):** Connect any OpenAI-compatible or NVIDIA AI API key, keep persistent per-account chat history, and let the agent inspect files, Docker, Cron, UFW, Nginx, Fail2ban, Mail, Kubernetes, and audit logs.
