# WasmOS Yapılacaklar Listesi (Roadmap)

## 1. [x] Otomatik Remote VPS Bağlantısı (SSH Deploy & Tünel)
- Denetim Masası → Hesaplar & VPS formuna **SSH Portu**, **Şifre / Private Key** alanları ve **"🚀 Kur & Tüneli Başlat"** butonu eklendi (`accounts.js`).
- Go backend (`golang.org/x/crypto/ssh`, `backend/ssh_deploy.go`) üzerinden yeni VPS'e bağlanıp `server` ikilisini ve `web/` paketini otomatik kopyalama, başlatma ve SSH tünelini arka planda yönetme eklendi.

## 2. [x] Database Explorer Uygulaması (PostgreSQL / MongoDB / Redis / SQLite)
- `backend/db.go` + `web/src/modules/database/database.js` ile PostgreSQL, MongoDB, Redis ve SQLite desteği, CodeMirror sorgu editörü, Tabulator sonuç tablosu ve CSV/JSON dışa aktarma eklendi.
