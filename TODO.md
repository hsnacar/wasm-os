# WasmOS Yapılacaklar Listesi (Roadmap)

## 1. Otomatik Remote VPS Bağlantısı (SSH Deploy & Tünel)
- Denetim Masası → Hesaplar & VPS formuna **SSH Portu**, **Şifre / Private Key** alanları ve **"Otomatik Kur & Tüneli Başlat"** butonu eklenmesi.
- Go backend (`golang.org/x/crypto/ssh`) üzerinden yeni VPS'e bağlanıp `server` ikilisini otomatik kopyalama, başlatma ve SSH tünelini arka planda yönetme.

## 2. Database Explorer Uygulaması (PostgreSQL / MySQL / SQLite / Redis)
- Sunucudaki veya uzak bağlantıdaki veritabanlarına bağlanıp tablo/şema tarama, SQL sorgu çalıştırma, veri düzenleme ve dışa aktarma (CSV/JSON).
