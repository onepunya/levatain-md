# Laporan Maintenance Levatain-MD

Tanggal pemeriksaan: 15 Desember 2026

## Ringkasan

Maintenance berfokus pada keamanan dashboard dan jaringan, penggunaan RAM yang tidak terkendali, urutan pemrosesan pesan, penataan log, pairing code, dan progress AI. Kode serta plugin utama dipertahankan; file konfigurasi rahasia, riwayat Git, backup, dan artefak runtime tidak disertakan dalam paket bersih.

## Perubahan yang diterapkan

### Keamanan

- Dashboard hanya bind ke `127.0.0.1` secara default. Akses jaringan publik memerlukan `DASHBOARD_PUBLIC=true` dan `DASHBOARD_PASSWORD`.
- Semua endpoint dashboard dilindungi Basic Auth ketika password tersedia. Wildcard CORS dihapus dan response security headers ditambahkan.
- Tunnel Cloudflare tidak diaktifkan tanpa `DASHBOARD_PASSWORD`.
- Data nomor/JID di log dan dashboard disamarkan. Isi pesan tidak dicatat secara default (`LOG_CHAT_CONTENT=false`).
- Validasi URL web memblokir localhost, IP privat, rentang link-local, IPv4-mapped IPv6, URL dengan kredensial, dan redirect menuju alamat privat.
- Unduhan thumbnail dibatasi secara streaming agar ukuran maksimal diterapkan saat data diterima, bukan setelah seluruh file berada di RAM.
- Variabel Firecrawl diperbaiki: API key dibaca dari `FIRECRAWL_API_KEY`, sedangkan endpoint dari `FIRECRAWL_API_URL`.

### RAM dan stabilitas

- Cache pesan dibatasi hingga 2.000 entri dengan TTL 20 menit.
- Cache metadata grup dibatasi hingga 300 entri dengan TTL 5 menit.
- Cache cooldown, AI, duplicate message, praise gate, dan DNS diberi batas serta pembersihan kedaluwarsa.
- Antrean pesan memproses urutan pesan per chat secara berurutan, dengan batas antrean dan paralelisme lintas chat.
- Cache media interaktif dibatasi berdasarkan waktu dan ukuran. Unduhan media dibatasi 15 MB dan timeout 20 detik; cache thumbnail kartu juga diberi batas.
- Shutdown menangani penghentian koneksi, dashboard, tunnel, dan penyimpanan database. Timer keep-alive kosong yang tidak diperlukan dihapus.
- Kegagalan pengiriman captcha ditangani agar tidak menjadi unhandled rejection.

### Pairing, log, dan progress AI

- Tampilan pairing dapat diatur melalui `PAIRING_CODE_LABEL`, `PAIRING_CODE_SEPARATOR`, `PAIRING_CODE_GROUP_SIZE`, dan `PAIRING_CODE_DELAY_MS`.
- Kode pairing sebenarnya tetap dibuat oleh WhatsApp; yang dapat diubah hanya label, pemisah, pengelompokan digit, serta jeda tampil.
- Log terminal memakai warna per level, timestamp zona waktu, dan format command/chat yang lebih konsisten.
- File log berotasi pada 2 MB dengan maksimal tiga backup. Kode pairing hanya ditampilkan pada terminal dan tidak ditulis ke file log.
- Progress AI menggunakan satu pesan yang diperbarui selama proses berjalan, lalu menampilkan status selesai. Dapat dinonaktifkan lewat `AI_PROGRESS=false`.

### Dependensi dan kebersihan proyek

- Baileys diperbarui ke `7.2.2` untuk mengambil perbaikan keamanan upstream.
- Axios dinaikkan ke jalur `1.20.x` atau lebih baru dan Sharp ke `0.35.x` atau lebih baru.
- Batas Node.js ditetapkan `>=20.9.0`, sesuai kebutuhan Sharp yang dipilih.
- `package-lock.json` tidak disertakan karena lock lama tidak cocok dengan versi dependensi baru dan lockfile baru tidak dapat dibuat saat registry npm tidak dapat dijangkau. Jalankan `npm install` pada mesin deployment untuk membuat lockfile yang konsisten.
- `.env`, `.git`, `node_modules`, file `*.bak`, dan artefak cache/runtime dikecualikan dari paket distribusi. `.env.example` tetap disertakan.

## Pemeriksaan yang berhasil

- Semua file JavaScript: `node --check` — lulus.
- `node scripts/check-imports.js` — lulus, 548 impor.
- Uji alamat IP dan URL: loopback, private IPv4, link-local, IPv6 private, IPv4-mapped IPv6, URL kredensial, skema non-HTTP, dan DNS yang mengarah ke IP privat — lulus.
- Validasi sintaks `package.json` — lulus.

## Batasan pemeriksaan

Uji runtime end-to-end, `npm audit`, dan tes plugin belum dijalankan. Folder `node_modules` yang tersedia di workspace tidak cocok dengan `package.json` yang diperbarui dan beberapa dependensi tidak tersedia. Upaya memperbarui dependensi/lockfile tidak berhasil karena registry npm gagal diakses (`EAI_AGAIN`). Karena itu, hasil ini adalah audit statis dan uji terarah, bukan klaim bahwa koneksi WhatsApp, seluruh plugin, browser Chromium, dan layanan API sudah diuji langsung.

## Risiko yang masih perlu diperhatikan

1. Plugin shell/eval pemilik memang memberi hak eksekusi perintah sistem. Fitur ini sengaja dipertahankan, tetapi akun WhatsApp pemilik dan file sesi harus diamankan seperti kredensial administrator server. Jangan membagikan sesi atau memberi akses pemilik ke orang lain.
2. Pengecekan DNS SSRF dilakukan sebelum `fetch`; karena resolusi DNS untuk koneksi aktual dilakukan lagi oleh runtime, risiko DNS rebinding belum sepenuhnya dihilangkan. Untuk lingkungan berisiko tinggi, gunakan egress firewall/proxy yang memblokir jaringan privat.
3. Dashboard publik langsung (`DASHBOARD_PUBLIC=true`) sebaiknya hanya digunakan di belakang HTTPS, firewall, dan password kuat. Cara yang lebih aman adalah dashboard localhost melalui tunnel terproteksi.
4. Chromium/Puppeteer belum dinaikkan major karena pasangan versi lebih baru memiliki persyaratan runtime Node yang lebih tinggi. Uji jalur browser pada Node target sebelum melakukan migrasi terpisah.
5. Besaran penurunan RAM belum dapat dinyatakan dalam persentase tanpa benchmark pada beban dan perangkat yang sama. Perubahan di atas membatasi cache, antrean, dan pembacaan media agar penggunaan memori lebih terkendali.

## Langkah setelah ekstrak

Gunakan Node.js 20.9.0 atau lebih baru, lalu jalankan:

```bash
cp .env.example .env
# Isi PAIRING_NUMBER, OWNER_NUMBER, GEMINI_COOKIE, dan kredensial layanan yang dibutuhkan.
npm install
npm run check:imports
npm start
```

Sebelum mengaktifkan dashboard/tunnel, isi `DASHBOARD_PASSWORD` dengan password acak yang kuat. Jangan commit `.env`.

**Penting:** arsip sumber yang dikirim berisi file `.env`. Karena file itu pernah dibagikan, cabut atau rotasi token/API key/cookie di dalamnya, terutama sesi Gemini dan token layanan eksternal, lalu buat `.env` baru dari `.env.example`.


## Pembaruan tampilan aktivitas AI (15 Desember 2026)

- `src/ai/loop.js`: setiap langkah tool kini menyimpan keterangan yang aman dan relevan, seperti path file yang dibaca/diedit/dibuat/dihapus serta paket yang diminta pada perintah instalasi. Keterangan instalasi menyebut berhasil/gagal berdasarkan hasil eksekusi tool, bukan sekadar karena perintah dipanggil.
- `src/ai/index.js`: tampilan progres WhatsApp kini memakai ikon berbeda untuk jenis tool, ikon status hijau hanya untuk langkah yang berhasil, merah untuk gagal, dan kuning untuk proses yang masih berjalan. Ringkasan juga menghitung jumlah berhasil/gagal.
- Tool yang bukan operasi file atau instalasi tetap menampilkan nama tool dan tidak mengarang detail yang tidak tersedia.
