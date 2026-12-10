# Panduan Instalasi dan Konfigurasi: Aplikasi 670Biz

Panduan ini untuk **aplikasi** 670Biz: backoffice, API, worker latar belakang, basis data, dan portal pelanggan.
Untuk **website resmi** (beranda, harga, estimator, checkout) serta cara memisahkannya ke domain sendiri, lihat
[INSTALASI_WEBSITE_RESMI.md](INSTALASI_WEBSITE_RESMI.md). Cara memakai fitur dijelaskan di
[PANDUAN_670BIZ.md](PANDUAN_670BIZ.md). Dokumen teknis lain: [DEPLOYMENT.md](DEPLOYMENT.md) (rincian server Ubuntu),
[VERIFICATION.md](VERIFICATION.md), [API.md](API.md).

## Daftar isi

1. [Komponen aplikasi](#1-komponen-aplikasi)
2. [Pilih jalur pemasangan](#2-pilih-jalur-pemasangan)
3. [Jalur A: lingkungan pengembangan (Windows, PowerShell)](#3-jalur-a-lingkungan-pengembangan-windows-powershell)
4. [Jalur B: server produksi (Ubuntu, Docker)](#4-jalur-b-server-produksi-ubuntu-docker)
5. [Referensi konfigurasi (`.env`)](#5-referensi-konfigurasi-env)
6. [Konfigurasi setelah masuk pertama kali](#6-konfigurasi-setelah-masuk-pertama-kali)
7. [Pemeliharaan](#7-pemeliharaan)
8. [Pemecahan masalah](#8-pemecahan-masalah)
9. [Daftar periksa go-live](#9-daftar-periksa-go-live)

---

## 1. Komponen aplikasi

| Komponen | Teknologi | Fungsi | Port |
|---|---|---|---|
| **web** | Next.js 16 (`apps/web`) | Tampilan: backoffice `/app`, Client Hub, portal pelanggan, login. Image yang sama juga melayani website resmi | 3000 |
| **api** | NestJS (`apps/api`) | REST API, autentikasi, hak akses, mesin jurnal, faktur, pembayaran, lisensi | 4000 |
| **worker** | Proses NestJS yang sama dengan perintah berbeda | Tugas latar belakang: email, PDF, faktur berulang, pengingat, webhook keluar | tanpa port |
| **postgres** | PostgreSQL 16 | Seluruh data bisnis. Jurnal akuntansi dijaga langsung oleh basis data | 5432 |
| **redis** | Redis 7 | Antrean BullMQ dan penghitung batas laju | 6379 |
| **nginx** | Nginx 1.27 | HTTPS, proxy balik, pembatas laju (hanya produksi) | 80, 443 |

Aplikasi dan website resmi **memakai web dan API yang sama**. Perbedaannya hanya pada alamat yang diakses
pengunjung (lihat dokumen website resmi bagian 1 dan 5).

Data penting tersimpan di empat volume Docker (produksi): `pgdata` (database), `redisdata` (antrean),
`app_storage` (PDF, unggahan, arsip rilis), dan `certbot_certs` (sertifikat).

## 2. Pilih jalur pemasangan

| Jalur | Untuk | Hasil |
|---|---|---|
| **A. Pengembangan** | Mencoba, mengembangkan, menguji di komputer sendiri | Web di `localhost`, API di `localhost:4000`, data contoh |
| **B. Produksi** | Dipakai bisnis sungguhan | Server Ubuntu, Docker Compose, HTTPS, backup, tanpa data contoh |

Untuk memisahkan website resmi dari aplikasi (dua domain), selesaikan Jalur B lalu ikuti
[INSTALASI_WEBSITE_RESMI.md](INSTALASI_WEBSITE_RESMI.md) bagian 5. Jalur A selalu satu alamat.

---

## 3. Jalur A: lingkungan pengembangan (Windows, PowerShell)

### 3.1 Prasyarat

| Perangkat | Versi | Catatan |
|---|---|---|
| Node.js | 22 atau lebih baru | `node -v` |
| pnpm | 12 (`packageManager: pnpm@12.18.0`) | `pnpm -v`; bila belum ada: `corepack enable` lalu `corepack prepare pnpm@12.18.0 --activate` |
| Docker Desktop | terbaru | Untuk PostgreSQL dan Redis |
| Git | terbaru | |

Periksa juga port 3000 (web), 4000 (API), 5432 (PostgreSQL), 6379 (Redis) tidak sedang dipakai program lain.
Bila terpakai, ubah seperti di langkah 3.4.

### 3.2 Ambil kode dan pasang dependensi

```powershell
git clone https://github.com/zovoranexia/670BIZ.git
cd 670BIZ
pnpm install
```

`pnpm install` juga membangun paket bersama `@670biz/shared` (skrip `postinstall`).

### 3.3 Buat berkas `.env`

```powershell
Copy-Item .env.example .env
```

Buat tiga rahasia yang **wajib** (API menolak berjalan bila kosong atau terlalu pendek):

```powershell
function New-Secret([int]$bytes) {
  $b = New-Object byte[] $bytes
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  [Convert]::ToBase64String($b)
}
"JWT_ACCESS_SECRET=$(New-Secret 48)"
"ENCRYPTION_KEY=$(New-Secret 32)"
"LICENSE_SIGNING_SECRET=$(New-Secret 48)"
```

Salin ketiga baris keluaran ke `.env` untuk menggantikan nilai yang ada. Jangan membagikannya dan jangan meng-commit `.env`
(sudah ada di `.gitignore`).

Lalu periksa nilai yang saling terkait:

| Variabel | Pastikan |
|---|---|
| `POSTGRES_PASSWORD` dan `DATABASE_URL` | Kata sandi di `DATABASE_URL` sama dengan `POSTGRES_PASSWORD` |
| `REDIS_PASSWORD` dan `REDIS_URL` | Sama |
| `APP_URL`, `CORS_ORIGINS` | Alamat web yang Anda buka (bawaan `http://localhost:3000`) |
| `COOKIE_SECURE` | `false` selama memakai HTTP lokal |
| `SMTP_*` | Bawaan menunjuk `localhost:1025`. Tanpa server email lokal, email tidak terkirim (tidak mengganggu pengembangan) |

### 3.4 Jika port sudah terpakai

| Yang bentrok | Ubah |
|---|---|
| PostgreSQL 5432 | `POSTGRES_PORT=55432` di `.env`, dan pakai port yang sama di `DATABASE_URL` |
| Redis 6379 | `REDIS_PORT=...` dan `REDIS_URL` |
| Web 3000 | Jalankan web dengan `$env:PORT=3100`, lalu ubah `APP_URL` dan `CORS_ORIGINS` agar cocok |
| API 4000 | `PORT=4010` untuk API, dan `API_INTERNAL_URL=http://localhost:4010` untuk web |

### 3.5 Jalankan basis data dan Redis

```powershell
pnpm docker:dev
```

Ini menjalankan PostgreSQL 16 dan Redis 7 yang hanya dapat diakses dari `127.0.0.1`.

### 3.6 Siapkan skema dan data awal

```powershell
pnpm db:generate     # membuat klien Prisma
pnpm db:deploy       # menerapkan migrasi, termasuk penjaga integritas jurnal
pnpm db:seed         # peran, hak akses, paket harga, organisasi platform, dan data demo
```

Seed bersifat idempoten. Data demo hanya dibuat bila organisasi demo belum ada; `SEED_DEMO_DATA=false` melewatinya.
Semua akun contoh memakai kata sandi dari `SEED_DEFAULT_PASSWORD` (bawaan `ChangeMe!670Biz`).

> `pnpm db:reset` **menghapus seluruh data** dan membuatnya ulang. Hanya untuk pengembangan.

### 3.7 Muat `.env` ke sesi PowerShell

API dan worker **tidak membaca `.env` sendiri**; mereka memakai variabel lingkungan proses (kode `main.ts` hanya memanggil
`loadEnv()` atas `process.env`). Seed membaca `.env` sendiri, tetapi API dan worker tidak. Muat dulu di setiap terminal
yang akan menjalankan API atau worker:

```powershell
Get-Content .env | Where-Object { $_ -match '^\s*[A-Za-z_][A-Za-z0-9_]*=' } | ForEach-Object {
  $k, $v = $_ -split '=', 2
  $v = ($v -replace '\s+#.*$', '').Trim().Trim('"')
  [Environment]::SetEnvironmentVariable($k.Trim(), $v, 'Process')
}
```

Skrip ini sudah diuji pada `.env.example` (membaca nilai, membuang komentar sebaris). Variabel hanya berlaku di
jendela terminal itu.

### 3.8 Jalankan API, worker, dan web

Gunakan tiga terminal (muat `.env` di terminal API dan worker, 3.7).

```powershell
# Terminal 1: API  (http://localhost:4000, Swagger: /api/docs)
pnpm api:build
pnpm api:start
```

```powershell
# Terminal 2: worker (email, PDF, faktur berulang, pengingat, webhook)
pnpm api:worker
```

```powershell
# Terminal 3: web  (http://localhost:3000)
pnpm --filter @670biz/web dev
```

Untuk lebih sederhana, Anda dapat melewati Terminal 2 dengan `$env:EMBED_WORKERS='true'` sebelum menjalankan API
(worker berjalan di dalam proses API; hanya untuk pengembangan).

Server pengembangan web meneruskan `/api/*` ke `API_INTERNAL_URL` (bawaan `http://localhost:4000`), sehingga browser
cukup membuka satu alamat.

### 3.9 Periksa

1. `http://localhost:4000/api/health` menjawab `ok`; `/api/health/ready` menunjukkan database dan Redis sehat.
2. Buka `http://localhost:3000`, lalu `/login`, dan masuk dengan `owner@demo.670biz.test` (kata sandi dari seed).
   Anda masuk ke `/app`. Akun `superadmin@670biz.test` melihat menu Platform.
3. Tekan **Ctrl+K**, cari sebuah pelanggan. Hasil muncul bila data demo ada.
4. Menjalankan seluruh uji API (menggunakan basis data dan Redis yang ada di `.env`, jadi jangan arahkan ke data penting):

```powershell
pnpm test:api
```

Pemeriksaan gabungan sebelum membagikan perubahan: `pnpm verify` (typecheck, paritas terjemahan, uji API, build web).

> Catatan: langkah 3.7 dan 3.8 (memuat `.env` lalu `pnpm api:start`) ditulis dari pembacaan kode dan skrip yang ada
> (pola yang sama dipakai skrip `docs:api`, yaitu `node --env-file=../../.env`). Perintah itu belum dijalankan penuh
> terhadap API untuk panduan ini. Jika Anda lebih suka tanpa memuat variabel manual:
> `pnpm --filter @670biz/api exec node --env-file=../../.env dist/main.js` (dan `dist/worker.js` untuk worker).

---

## 4. Jalur B: server produksi (Ubuntu, Docker)

Ringkasan langkah. Rincian tiap perintah (penguatan server, firewall, instalasi Docker, systemd, skrip cadangan)
ada di [DEPLOYMENT.md](DEPLOYMENT.md). Ikuti dokumen itu untuk instalasi pertama; bagian ini adalah peta dan
keputusan-keputusan konfigurasi.

> **Status verifikasi** (dari DEPLOYMENT.md): image, compose, skrip, migrasi, bootstrap, backup dan restore sudah diuji di
> mesin Windows dengan Docker. Langkah khusus Ubuntu (instalasi OS, systemd, sertifikat Let's Encrypt terhadap DNS
> sungguhan) **belum dijalankan di VPS baru**. Lakukan pertama kali di server percobaan, dengan `STAGING=1` untuk sertifikat.

### 4.1 Kebutuhan

| | Minimum | Nyaman |
|---|---|---|
| Server | Ubuntu 24.04 LTS (22.04 juga bisa), 2 vCPU, **4 GB RAM**, SSD 40 GB | 4 vCPU, 8 GB, 80 GB |
| Jaringan | IPv4 publik; port 22, 80, 443 terbuka | + IPv6 |
| Domain | Satu nama domain yang Anda kendalikan | |
| Email | Akun SMTP untuk faktur, reset kata sandi, undangan | SPF dan DKIM aktif |

Membangun image web membutuhkan sekitar 3 GB memori; dengan RAM 4 GB tambahkan swap atau bangun di mesin lain.

### 4.2 Langkah demi langkah

1. **DNS.** Buat rekaman A (dan AAAA) untuk domain Anda ke IP server. Untuk dua domain (website + aplikasi),
   siapkan juga `www` dan `app` (lihat dokumen website resmi bagian 5.2).
2. **Siapkan server** (pengguna non-root, SSH berkunci, firewall 22/80/443, waktu, swap, Docker Engine + plugin Compose):
   DEPLOYMENT.md bagian 4.
3. **Ambil kode:**
   ```sh
   sudo install -d -o deploy -g deploy /opt/670biz
   git clone https://github.com/zovoranexia/670BIZ.git /opt/670biz
   cd /opt/670biz
   git checkout main          # atau tag rilis, mis. v1.0.0
   ```
4. **Buat `.env` produksi** dengan rahasia yang dibangkitkan otomatis (tidak pernah dicetak, mode 600, menolak menimpa yang ada):
   ```sh
   DOMAIN=670biz.contoh.com ADMIN_EMAIL=anda@perusahaan.com sh infra/scripts/gen-env.sh
   nano .env
   ```
   Isi pengaturan SMTP (tanpa itu faktur dan reset kata sandi tidak terkirim):
   ```ini
   SMTP_HOST=smtp.penyedia-anda.com
   SMTP_PORT=587              # 587 + STARTTLS (SMTP_SECURE=false), atau 465 dengan SMTP_SECURE=true
   SMTP_USER=...
   SMTP_PASSWORD=...
   MAIL_FROM_ADDRESS=no-reply@670biz.contoh.com
   ```
   **Simpan salinan `.env` di luar server** (pengelola kata sandi atau drive terenkripsi). `ENCRYPTION_KEY` mengenkripsi
   brankas dan kredensial gateway; tanpanya, hasil restore tidak bisa didekripsi dan tidak dapat dipulihkan.
5. **Bangun dan nyalakan, dapatkan sertifikat:**
   ```sh
   docker compose build                                      # 5 sampai 10 menit pertama kali
   EMAIL=anda@perusahaan.com sh infra/scripts/bootstrap-ssl.sh
   ```
   Skrip membuat sertifikat sementara, menyalakan seluruh stack (migrasi berjalan otomatis sebelum API dan worker),
   lalu meminta sertifikat Let's Encrypt. Latihan tanpa batas laju: `STAGING=1 EMAIL=... sh infra/scripts/bootstrap-ssl.sh`.
   Untuk mencakup `www`: tambahkan `INCLUDE_WWW=1`.
6. **Buat administrator pertama dan data platform (tanpa data demo):**
   ```sh
   docker compose --profile bootstrap run --rm bootstrap
   ```
   Idempoten. Membuat mata uang, 9 peran sistem, 243 hak akses, organisasi platform, paket harga contoh, dan administrator
   `SEED_ADMIN_EMAIL`. Pada produksi, seed menolak kata sandi bawaan dan alamat `*.test` atau `*.example`.
7. **Masuk dan amankan:** buka `https://domain-anda/login`, masuk dengan `SEED_ADMIN_EMAIL` dan kata sandi dari `.env`
   (`grep SEED_DEFAULT_PASSWORD .env`), **ganti kata sandi**, lalu hapus baris `SEED_DEFAULT_PASSWORD` dari `.env`.
8. **Uji asap:**
   ```sh
   BASE_URL=https://domain-anda sh infra/scripts/smoke.sh
   ```
   Lalu kerjakan [VERIFICATION.md](VERIFICATION.md) sebelum pengguna sungguhan atau uang sungguhan masuk.
9. **Nyalakan cadangan dan perpanjangan sertifikat** (DEPLOYMENT.md bagian 10): timer systemd di `infra/systemd/`.
   Jalankan `sh infra/scripts/backup.sh` sekali secara manual dan lihat hasilnya, lalu uji pemulihan.

### 4.3 Dua domain: website resmi dan aplikasi

Bila website resmi dipisahkan dari aplikasi, ubah variabel di `.env` pada langkah 4 sebelum `docker compose build`, dan
terbitkan sertifikat untuk tiga nama. Rinciannya, termasuk berkas konfigurasi yang sudah disediakan
(`docker-compose.split.yml` dan `infra/nginx/split/`), ada di
[INSTALASI_WEBSITE_RESMI.md](INSTALASI_WEBSITE_RESMI.md) bagian 5.

---

## 5. Referensi konfigurasi (`.env`)

Berkas `.env.example` mendokumentasikan setiap variabel. Compose meneruskannya ke kontainer. Variabel bertanda
**build** tertanam di image web: setelah diubah jalankan `docker compose build web && docker compose up -d`.

### 5.1 Umum dan alamat

| Variabel | Wajib | Fungsi |
|---|---|---|
| `DOMAIN` | produksi | Nama host untuk Nginx dan sertifikat (**build** web bila berubah) |
| `APP_URL` | ya | Alamat publik web. Dipakai di tautan email (bayar, reset kata sandi, undangan, Client Hub) dan metadata situs (**build**) |
| `API_URL` | ya | Alamat publik API. Dipakai di tautan berhenti berlangganan email kampanye |
| `CORS_ORIGINS` | ya | Asal yang boleh memanggil API dari browser (pisahkan dengan koma) |
| `DEFAULT_LOCALE` / `DEFAULT_TIMEZONE` / `DEFAULT_CURRENCY` | tidak | Bawaan `en`, `Asia/Dili`, `USD` (**build**) |

### 5.2 Basis data dan Redis

| Variabel | Fungsi |
|---|---|
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Kredensial PostgreSQL. Di produksi gunakan karakter aman-URL (hasil `openssl rand -hex 24`) karena disisipkan ke URL koneksi |
| `DATABASE_URL` | String koneksi Prisma (di Compose dibentuk otomatis, hostnya `postgres`) |
| `REDIS_PASSWORD`, `REDIS_URL` | Redis. Dijalankan dengan `noeviction` agar antrean tidak hilang |
| `POSTGRES_PORT`, `REDIS_PORT` | Port yang dipublikasikan pada mode pengembangan saja |

> Kata sandi PostgreSQL **ditetapkan saat volume pertama dibuat**. Mengubahnya di `.env` kemudian tidak mengubah
> kata sandi di dalam basis data; ubah keduanya sekaligus (`ALTER USER`) atau pulihkan ke volume baru.

### 5.3 Autentikasi dan kriptografi

| Variabel | Syarat | Fungsi dan peringatan |
|---|---|---|
| `JWT_ACCESS_SECRET` | 32+ karakter | Menandatangani token akses. API menolak berjalan bila pendek |
| `JWT_ACCESS_TTL` / `JWT_REFRESH_TTL_DAYS` | `15m` / `30` | Umur token akses dan token penyegar |
| `PASSWORD_HASH_ROUNDS` | 8 sampai 15 (bawaan 12) | Biaya hash kata sandi |
| `ENCRYPTION_KEY` | base64 dari tepat 32 byte | Mengenkripsi brankas dan kredensial gateway (AES-256-GCM). **Tidak dapat dipulihkan; cadangkan** |
| `ENCRYPTION_KEY_VERSION` | angka | Versi kunci untuk rotasi |
| `LICENSE_SIGNING_SECRET` | 32+ karakter | Menandatangani kunci lisensi dan token bayar. **Mengubahnya membatalkan kunci yang sudah terbit** |
| `COOKIE_SECURE` | `true` di produksi | Cookie penyegar hanya lewat HTTPS. Pada HTTP biasa Anda tidak bisa tetap masuk |
| `PUBLIC_DEMO_ENABLED` | `false` (produksi) | Menyalakan demo publik baca-saja (tombol *Try demo*). Hanya untuk instalasi demo terpisah; lihat bagian demo publik di bawah |
| `DEMO_URL` | kosong, atau `https://demo.domainanda.com` | Hanya di instalasi **utama**: alamat instalasi demo terpisah. Tombol *Try demo* menjadi tautan ke sana. Tertanam saat build: ubah lalu `docker compose build web` |
| `COOKIE_DOMAIN` | kosong | Biarkan kosong (cookie khusus host). Isi `.domain` hanya bila web dan API berada di subdomain bersaudara dan Anda paham akibatnya |

### 5.4 Email

| Variabel | Fungsi |
|---|---|
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_SECURE` | Server email keluar. Port 587 + STARTTLS (`SMTP_SECURE=false`) atau 465 (`SMTP_SECURE=true`) |
| `MAIL_FROM_NAME`, `MAIL_FROM_ADDRESS` | Pengirim. Alamat harus diizinkan penyedia SMTP (SPF/DKIM) agar tidak masuk spam |

Cek hasil kirim di backoffice: *Settings > Logs > Emails*.

### 5.5 Penyimpanan, batas, dan saklar

| Variabel | Fungsi |
|---|---|
| `STORAGE_LOCAL_PATH`, `RELEASES_PATH` | Lokasi berkas (di Compose: volume `app_storage`). **Tidak ada driver S3**; hanya disk lokal |
| `THROTTLE_LIMIT`, `THROTTLE_TTL_SECONDS` | Batas permintaan global per IP (bawaan 120 per 60 detik) |
| `EMBED_WORKERS` | `true` menjalankan worker di dalam proses API. Pengembangan saja; produksi memakai layanan `worker` terpisah |
| `DISABLE_QUEUES` | Mematikan antrean (hanya untuk uji khusus) |
| `ALLOW_PRIVATE_WEBHOOK_TARGETS` | **Jangan `true` di produksi.** Mematikan perlindungan SSRF pada webhook keluar |
| `API_DOCS_ENABLED` | `false` di produksi (Swagger UI dan `/api/openapi.json` dimatikan; spesifikasi ada di `docs/openapi.json`) |
| `LOG_LEVEL` | `debug`, `info`, `warn`, `error` |

### 5.6 Khusus tahap bootstrap

| Variabel | Fungsi |
|---|---|
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_NAME` | Administrator platform pertama. Harus alamat sungguhan (reset kata sandi dikirim ke sana) |
| `SEED_DEFAULT_PASSWORD` | Kata sandi awal. **Hapus dari `.env` setelah masuk pertama** |
| `SEED_DEMO_DATA` | `false` di produksi |

### 5.7 Yang sengaja **bukan** variabel lingkungan

- **Kredensial gateway pembayaran** (Stripe, PayPal, detail bank/QR) dimasukkan per organisasi di aplikasi
  (*Settings > Gateways*) dan disimpan terenkripsi.
- Tidak ada variabel `STRIPE_*`, `PAYPAL_*`, `S3_*`, `SMS_*`, atau `SENTRY_DSN`: fitur itu belum ada atau tidak memakainya.

---

### 5.5 Demo publik (tombol *Try demo*)

Calon pelanggan bisa mencoba lebih dulu lewat tombol **Try demo** di website. Mereka masuk ke perusahaan contoh
(*Demo Company Lda*) dengan akun **baca-saja tanpa kata sandi**, tanpa membuat akun.

- **Hidup hanya bila** `PUBLIC_DEMO_ENABLED=true` di API. Bawaannya `false`; tanpa itu tombol tidak muncul dan
  `POST /api/auth/demo` menjawab 404.
- **Butuh data demo.** Jalankan seed dengan `SEED_DEMO_DATA=true` (membuat perusahaan contoh dan akun
  `viewer@demo.670biz.test`). Seed berikutnya tetap aman dijalankan ulang.
- **Baca-saja dijaga di server:** peran demo hanya memegang izin `:read` (tanpa pengguna, peran, API key, webhook,
  log, brankas, atau gateway), dan API menolak setiap `POST`/`PATCH`/`PUT`/`DELETE` dari akun itu dengan
  `DEMO_READ_ONLY`, termasuk ganti kata sandi dan keluar dari semua perangkat. Akun ini tidak punya kata sandi, jadi
  tidak bisa masuk lewat halaman login.
- **Sangat disarankan: instalasi demo terpisah** (misalnya `demo.domainanda.com`) dengan database sendiri, bukan
  instalasi produksi. Seed data demo membuat akun contoh lain (`owner@demo...`, dst.) dengan kata sandi bersama
  `SEED_DEFAULT_PASSWORD`. Di instalasi demo, isi kata sandi itu dengan nilai yang kuat. Seed menolak kata sandi bawaan
  di produksi.
- Karena demo baca-saja, datanya tidak berubah dan tidak perlu direset berkala. Untuk memperbarui tanggal contoh,
  buat ulang database demo.

#### Menghubungkan website utama ke instalasi demo terpisah

Website utama (`domainanda.com`) dan demo (`demo.domainanda.com`) adalah dua instalasi dengan database masing-masing.
Tombol *Try demo* di website utama mengarah ke demo lewat `DEMO_URL`:

| | Instalasi utama (produksi) | Instalasi demo |
|---|---|---|
| `DOMAIN` | `domainanda.com` | `demo.domainanda.com` |
| `APP_URL`, `API_URL` | `https://domainanda.com` | `https://demo.domainanda.com` |
| `PUBLIC_DEMO_ENABLED` | `false` | `true` |
| `DEMO_URL` | `https://demo.domainanda.com` | kosong |
| `SEED_DEFAULT_PASSWORD` | kata sandi admin produksi | kata sandi **lain** yang kuat |

1. Pasang instalasi demo seperti instalasi biasa (bagian 4), dengan `.env` kolom kanan. Isi data demo dengan
   `docker compose --profile bootstrap run --rm -e SEED_DEMO_DATA=true bootstrap` (layanan `bootstrap` bawaannya
   memaksa `SEED_DEMO_DATA=false`).
2. Pastikan tombol *Try demo* sudah muncul di `https://demo.domainanda.com` dan berfungsi.
3. Di instalasi utama, isi `DEMO_URL`, lalu `docker compose build web && docker compose up -d --no-build web`.

Tombol di website utama lalu membuka `https://demo.domainanda.com/<bahasa>?demo=1`, dan instalasi demo langsung
memasukkan pengunjung ke perusahaan contoh tanpa klik kedua. Parameter `?demo=1` hanya berlaku bila
`PUBLIC_DEMO_ENABLED=true` di instalasi itu; di instalasi lain diabaikan.

## 6. Konfigurasi setelah masuk pertama kali

Kerjakan berurutan sebagai administrator (peran Owner atau Super Admin).

1. **Ganti kata sandi administrator**, simpan di pengelola kata sandi.
2. **Organisasi** (*Settings > Organization*, tab Profile, Address, Locale and fiscal, Invoices, Branding): nama, nama hukum,
   ID pajak, alamat, zona waktu, **mata uang dasar**, bahasa bawaan, awal tahun fiskal, syarat pembayaran bawaan,
   catatan kaki dan syarat faktur, logo, warna merek (warna berkontras rendah ditolak), dan saklar **Enable the customer portal**.
   Mata uang dasar **tidak dapat diubah setelah ada jurnal**, jadi tetapkan dengan benar sebelum transaksi pertama.
3. **Modul** (*Settings > Modules*): nyalakan hanya yang dipakai. Perusahaan jasa dapat mematikan Persediaan dan POS.
4. **Pajak dan mata uang** (*Settings > Taxes*): ganti tarif contoh (`Sample Tax 10%`) dengan tarif yang berlaku.
   Dokumen hanya dapat diposting dalam mata uang dasar.
5. **Tim dan peran** (*Settings > Members* dan *Roles*): undang anggota, beri peran seminimal yang dibutuhkan, buat peran
   khusus bila perlu. Uji dengan mengirim undangan ke diri sendiri (sekaligus menguji SMTP).
6. **Gateway pembayaran** (*Settings > Gateways*): masukkan kredensial dalam **mode uji** terlebih dahulu. Stripe dan PayPal
   belum diuji terhadap layanan sungguhan selama pengembangan. Pindah ke mode sungguhan setelah
   [VERIFICATION.md](VERIFICATION.md) bagian D lulus.
7. **Bagan akun dan rekening bank** (*Accounting*): tinjau bagan akun bawaan, buat rekening bank/kas beserta saldo awal.
   Atur periode fiskal.
8. **Penomoran dan persyaratan dokumen**: periksa format nomor faktur dan catatan/syarat bawaan.
9. **Penggajian** (bila dipakai): ganti tarif pajak penghasilan dan jaminan sosial contoh (nonaktif secara bawaan, bukan
   nasihat pajak) dengan tarif hukum yang berlaku dan minta akuntan meninjau.
10. **Paket harga** (khusus organisasi platform, *Platform > Pricing*): ganti harga dan add-on contoh dengan harga Anda.
    Menu ini adalah sumber kebenaran: website dan checkout memakai daftar yang sama dan perubahan langsung berlaku. Paket
    terkelola wajib mengisi *Included users*; paket yang belum lengkap tidak dijual. Rinciannya di
    [INSTALASI_WEBSITE_RESMI.md](INSTALASI_WEBSITE_RESMI.md) bagian 4.2. Di sana juga cara mengisi halaman **syarat lisensi
    dan kebijakan privasi** (`/terms`, `/privacy`) yang saat ini berupa templat dan harus ditinjau penasihat hukum sebelum peluncuran.
11. **API dan webhook** bila ada integrasi: buat kunci API dengan hak seminimal mungkin dan tanggal kedaluwarsa;
    salin kuncinya saat itu juga (hanya tampil sekali).
12. **Impor data** (kontak CSV, produk CSV dengan *dry run*), lalu cek *Settings > Logs > System health*: database, Redis,
    antrean hijau dan worker punya aktivitas terbaru.

---

## 7. Pemeliharaan

| Tugas | Perintah / lokasi |
|---|---|
| Status layanan | `docker compose ps` |
| Log | `docker compose logs --since 10m api worker web nginx` |
| Cadangan | `sh infra/scripts/backup.sh` (juga lewat timer systemd). Berisi dump database terverifikasi, arsip berkas, checksum, retensi |
| Pemulihan penuh | `sh infra/scripts/restore.sh <dump> <arsip-berkas>`; menghentikan aplikasi, mengganti database dan berkas, lalu menyalakannya lagi |
| Latihan pemulihan (tidak menyentuh data aktif) | `TARGET_DB=biz670_drill sh infra/scripts/restore.sh /var/backups/670biz/db-<waktu>.dump`, lalu hapus database latihannya (DEPLOYMENT.md 10.1) |
| Perpanjang sertifikat | Otomatis lewat timer; manual `sh infra/scripts/renew-ssl.sh` |
| Pembaruan versi | `sh infra/scripts/update.sh` atau `sh infra/scripts/update.sh v1.1.0`. Mengambil cadangan lebih dulu, membangun ulang, menyinkronkan peran/hak akses, menjalankan migrasi, lalu uji asap. Menolak bila ada perubahan lokal pada berkas terlacak |
| Rollback | Bila hanya kode yang berubah: `update.sh <tag-sebelumnya>`. Bila migrasi sudah berjalan: checkout versi lama, `docker compose build`, lalu `restore.sh` dengan cadangan sebelum pembaruan |
| Skala worker | `docker compose up -d --scale worker=2` (DEPLOYMENT.md 10.6) |
| Ubah `NEXT_PUBLIC_*` atau `DOMAIN` | `docker compose build web && docker compose up -d` |

Jadwalkan pembaruan di luar jam kerja; ada jeda singkat saat kontainer diganti. Baca catatan rilis untuk variabel baru.

---

## 8. Pemecahan masalah

| Gejala | Penyebab dan solusi |
|---|---|
| API tidak mau berjalan: `Invalid environment configuration` | Variabel wajib kosong atau pendek: `JWT_ACCESS_SECRET`, `LICENSE_SIGNING_SECRET` minimal 32 karakter; `ENCRYPTION_KEY` harus base64 dari 32 byte. **Pada mode lokal, pastikan `.env` sudah dimuat ke sesi (3.7)** |
| `Can't reach database server` | PostgreSQL belum jalan (`pnpm docker:dev`) atau port/kata sandi di `DATABASE_URL` tidak cocok dengan `POSTGRES_*` |
| Port sudah dipakai | Lihat 3.4 |
| `502 Bad Gateway` setelah start | API masih memulai atau migrasi: `docker compose ps`, `docker compose logs migrate api` |
| `migrate` gagal | Baca `docker compose logs migrate`. Stack sengaja berhenti; perbaiki penyebabnya (disk penuh? `POSTGRES_PASSWORD` diubah pada volume yang sudah ada?) lalu `docker compose up -d` |
| Tidak bisa tetap masuk | HTTP dengan `COOKIE_SECURE=true`, atau `APP_URL`/`CORS_ORIGINS` tidak sama dengan alamat yang dibuka |
| Email tidak terkirim | `SMTP_*` salah: lihat *Logs > Emails*; pastikan `worker` berjalan (`docker compose ps worker`); cek SPF/DKIM |
| Faktur berulang dan pengingat tidak jalan | Worker mati: `docker compose logs worker` |
| nginx berulang restart | Sertifikat belum ada. Jalankan `bootstrap-ssl.sh` dulu; `docker compose logs nginx` menyebut berkas yang hilang |
| Permintaan sertifikat gagal | DNS belum mengarah ke server, atau port 80 diblokir (`curl -I http://domain/healthz` dari luar harus `ok`). Coba `STAGING=1` selagi memperbaiki |
| Disk penuh | `docker system df`; `docker image prune -f`; cadangan lama di `/var/backups/670biz`; pantau pertumbuhan database dan `app_storage` |
| `seed` menolak di produksi | `SEED_ADMIN_EMAIL` harus alamat nyata (bukan `*.test`/`*.example`) dan `SEED_DEFAULT_PASSWORD` bukan nilai bawaan |
| Halaman `/pt` tampil berbahasa Inggris setelah suntingan | Setiap layout/halaman harus memanggil `setRequestLocale(locale)` |

---

## 9. Daftar periksa go-live

**Server dan jaringan**
- [ ] SSH berkunci saja, login root dimatikan, `fail2ban` berjalan.
- [ ] Firewall hanya 22, 80, 443; `docker compose ps` tidak menunjukkan port terbuka selain milik nginx.
- [ ] HTTPS berfungsi, sertifikat memperbarui diri (cek timer), nilai SSL Labs A atau lebih.

**Rahasia dan akun**
- [ ] `.env` mode 600, tidak ada di git, **salinan di luar server**.
- [ ] `SEED_DEFAULT_PASSWORD` dihapus; kata sandi administrator diganti.
- [ ] Setiap pengguna punya akun sendiri dengan peran seminimal; kunci API bersifat sempit dan berkedaluwarsa.
- [ ] `API_DOCS_ENABLED=false` dan `ALLOW_PRIVATE_WEBHOOK_TARGETS=false`.

**Fungsi**
- [ ] SMTP berfungsi dan SPF/DKIM diatur.
- [ ] Data contoh diganti: harga, pajak, tarif penggajian, bagan akun.
- [ ] Halaman `/terms` dan `/privacy` sudah diisi dan ditinjau penasihat hukum (`draft: false`).
- [ ] Gateway pembayaran lulus uji di mode uji sebelum mode sungguhan.
- [ ] `smoke.sh` lulus dan [VERIFICATION.md](VERIFICATION.md) bagian A sampai J selesai dan ditandatangani.

**Ketahanan**
- [ ] Cadangan harian berjalan, salinannya keluar dari server, dan latihan pemulihan berhasil.
- [ ] Anda menerima batasan yang diketahui (satu server tanpa failover, tanpa autentikasi dua faktor, tanpa CSP di
      web, penyimpanan berkas lokal, mata uang dasar tunggal, tanpa SMS). Lihat [PANDUAN_670BIZ.md](PANDUAN_670BIZ.md) bagian 12.
