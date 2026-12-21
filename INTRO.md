# WasmOS — A Visual Desktop Environment for Managing Linux Servers

For decades, managing a Linux VPS meant living inside a terminal—memorizing flags, tailing log files, and switching between dozens of CLI tools just to see what is happening on your own machine.

**WasmOS** brings the clarity of a modern desktop operating system to Linux server administration—without sacrificing the power, security, and precision of the Linux kernel.

---

## Why WasmOS?

If you have ever felt like moving from MS-DOS to Windows 95 changed how you saw your computer, WasmOS is built to give you that same moment for your Linux servers:

- **See Everything at a Glance:** Spot the largest folders consuming disk space, inspect active services, monitor CPU/RAM/storage, and review running processes visually.
- **Zero-Clutter Adaptive Desktop:** Service panels such as **Nginx / Apache2**, **Fail2ban**, **Mail Server (Postfix / Dovecot)**, **Kubernetes (`kubectl`)**, and **Docker** appear automatically only when installed on the server and authorized for your user—keeping the workspace clean.
- **Built-in AI Assistant (MCP Agent):** Ask questions in plain language (*"List running Docker containers"*, *"Check Nginx config for errors"*, *"Inspect firewall blocks"*). Powered by **39 native MCP tools**, the AI agent inspects your server safely and returns clear, structured answers.

---

## Core Capabilities

### 1. Multi-VPS & Linux-Native User Isolation
- **Local Connection Manager:** Store and switch between multiple VPS connections in a local SQLite database before entering the desktop.
- **Real Linux Users & Groups:** Create and manage Linux users, groups, quotas, and `chmod` / `chown` / POSIX ACL permissions directly from the UI.
- **Role-Based Isolation:** Superusers can manage the full system and switch between users on the same host; restricted users only see their permitted directories and tools, backed by server-side enforcement.

### 2. Visual System & Service Management
- **File Explorer & Editor:** Browse directories, inspect folder sizes, edit config files, and manage permissions and ACLs visually.
- **System Monitor & Docker:** Track live CPU, memory, and disk usage, manage processes, and start/stop/restart/inspect Docker containers.
- **UFW Firewall & Fail2ban:** View active firewall rules, manage Fail2ban jails, ban/unban IPs, and mask sensitive IP octets for safe demos and screen recordings.
- **Web, Mail & Kubernetes:** Manage Nginx/Apache2 virtual hosts and configs, monitor Postfix/Dovecot queues and logs, and inspect Kubernetes nodes, deployments, pods, and pod logs.
- **Cron Job Manager:** Schedule, edit, toggle, and audit recurring cron jobs without memorizing crontab syntax.

### 3. Security & Productivity Built In
- **Guarded Terminal & Sudo Allowlist:** Run shell commands with built-in destructive-command protection and a configurable sudo allowlist in the Control Panel.
- **Scoped Web Browser & Office Access:** Open external web apps and browser-based office tools inside WasmOS with a strict domain/wildcard allowlist.
- **Full Audit Trail:** Track system, authentication, and AI/admin actions per user and server.

---

## Built for Both Sysadmins and Everyday Server Owners

Whether you manage a single VPS or a fleet of Linux servers, WasmOS turns complex CLI workflows into an intuitive, fast, and secure browser-based OS—so you stay in full control of your infrastructure.
