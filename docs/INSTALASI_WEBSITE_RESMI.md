# Panduan Instalasi dan Konfigurasi: Website Resmi 670Biz

Panduan ini khusus untuk **website resmi** 670Biz: halaman publik yang dilihat calon pembeli (beranda, harga,
estimator, checkout, halaman bayar). Untuk **aplikasi** (backoffice, API, worker, basis data), lihat
[INSTALASI_APLIKASI.md](INSTALASI_APLIKASI.md). Cara memakai fitur dijelaskan di [PANDUAN_670BIZ.md](PANDUAN_670BIZ.md).

## Daftar isi

1. [Website resmi dan aplikasi: apa bedanya](#1-website-resmi-dan-aplikasi-apa-bedanya)
2. [Pilih mode pemasangan](#2-pilih-mode-pemasangan)
3. [Menjalankan website di komputer lokal](#3-menjalankan-website-di-komputer-lokal)
4. [Mengubah isi website](#4-mengubah-isi-website)
5. [Memisahkan website resmi dari aplikasi (dua domain)](#5-memisahkan-website-resmi-dari-aplikasi-dua-domain)
6. [Pengujian setelah dipasang](#6-pengujian-setelah-dipasang)
7. [Kembali ke satu domain](#7-kembali-ke-satu-domain)
8. [Pemecahan masalah](#8-pemecahan-masalah)
9. [Daftar periksa sebelum website dibuka untuk umum](#9-daftar-periksa-sebelum-website-dibuka-untuk-umum)

---

## 1. Website resmi dan aplikasi: apa bedanya

| | **Website resmi** | **Aplikasi** |
|---|---|---|
| Untuk siapa | Calon pembeli, pembayar faktur | Staf, pelanggan yang sudah punya akun |
| Alamat contoh | `https://670biz.com` | `https://app.670biz.com` |
| Halaman | `/` (beranda: modul, harga, FAQ), `/estimator`, `/checkout`, `/pay/<token>`, serta `/pt`, `/tet`, `/id` | `/login`, `/register`, `/forgot-password`, `/reset-password`, `/accept-invite`, `/link-account`, `/app/*` (backoffice), `/client-hub/*`, `/portal/<organisasi>/*` |
| Perlu login | Tidak | Ya |
| Dipakai mesin pencari | Ya, harus terindeks | Tidak (`noindex`) |
| Panggilan ke API | Hanya 4 kelompok endpoint publik (lihat bagian 1.2) | Seluruh API |
| Panduan pasang | Dokumen ini | [INSTALASI_APLIKASI.md](INSTALASI_APLIKASI.md) |

### 1.1 Satu kode, dua wajah

Yang perlu dipahami sebelum memisahkan: **website resmi dan aplikasi adalah satu program Next.js** (`apps/web`)
yang melayani semua halaman di atas. Keduanya dibangun menjadi **satu image Docker** (`web`) dan memakai **API
yang sama**. Karena itu "memisahkan" berarti memisahkan **alamat (domain) dan jalur akses** di Nginx, bukan
memasang dua program berbeda.

Akibatnya:

- Satu `docker compose` tetap menjalankan semuanya (web, API, worker, PostgreSQL, Redis, Nginx).
- Memperbarui versi memperbarui website dan aplikasi sekaligus.
- Pemisahan memberi manfaat nyata: alamat yang rapi untuk umum, aplikasi tidak muncul di Google, cookie sesi
  hanya ada di domain aplikasi, dan permukaan serangan di domain publik jauh lebih kecil (hanya empat kelompok
  endpoint API yang terbuka).
- Pemisahan **tidak** memberi isolasi proses atau server terpisah. Jika Anda butuh itu, diperlukan perubahan
  kode (membuat build web kedua); itu di luar panduan ini.

### 1.2 Yang dibutuhkan website resmi dari API

| Endpoint | Fungsi |
|---|---|
| `GET /api/public/plans` | Daftar harga hidup (paket, harga, add-on) untuk kartu harga, estimator, dan ringkasan checkout |
| `POST /api/public/quote-requests` | Mengirim permintaan penawaran dari estimator |
| `POST /api/public/orders` | Membuat pesanan, faktur, dan tautan bayar dari checkout |
| `GET /api/public/pay/<token>` (+ `/pdf`, `POST /<token>/pay`) | Halaman bayar faktur tanpa login |

**Website bergantung pada API untuk harga.** Kartu harga, estimator, dan checkout mengambil angkanya dari
`/api/public/plans`; tidak ada angka cadangan di dalam kode web. Jika API tidak terjangkau, bagian harga menampilkan
status "tidak tersedia" dengan tombol coba lagi, bukan harga lama. Bagian beranda lain tetap tampil.

---

## 2. Pilih mode pemasangan

| | **Mode A: satu domain** (bawaan) | **Mode B: dua domain** (disarankan untuk produksi publik) |
|---|---|---|
| Alamat | `https://670biz.com` untuk semuanya | `https://670biz.com` (website) dan `https://app.670biz.com` (aplikasi) |
| Konfigurasi tambahan | Tidak ada | `docker-compose.split.yml` + template Nginx + DNS dan sertifikat tambahan |
| Cookie sesi | Ada di domain yang sama dengan website | Hanya di `app.` |
| Indeks Google | Beranda terindeks; halaman login dan aplikasi menandai `noindex` sendiri | Domain aplikasi menambah header `X-Robots-Tag: noindex` dan `robots.txt` yang melarang semua |
| Cocok untuk | Percobaan, intranet, pemakaian internal | Situs pemasaran publik |

Jika Anda memakai Mode A, ikuti [INSTALASI_APLIKASI.md](INSTALASI_APLIKASI.md) saja. Website resmi sudah ikut
terpasang. Bagian 3 dan 4 dokumen ini tetap berlaku untuk mengubah isinya. Bagian 5 hanya untuk Mode B.

---

## 3. Menjalankan website di komputer lokal

Berguna untuk mengubah teks, tampilan, atau harga sebelum dipublikasikan.

**Prasyarat:** Node.js 22 atau lebih baru, pnpm (proyek ini memakai pnpm 12), dan Git.

```powershell
pnpm install
pnpm --filter @670biz/web dev
```

Website terbuka di `http://localhost:3000` (ubah dengan variabel `PORT` bila port itu terpakai).
Bahasa lain: `/pt`, `/tet`, `/id`.

Yang berjalan **tanpa** API: beranda (modul, FAQ, tampilan umum) dan seluruh teks.

Yang membutuhkan API berjalan: **harga** (kartu harga, estimator, ringkasan checkout), mengirim permintaan penawaran,
membuat pesanan, halaman `/pay/<token>` dan `/quote/<token>`, dan login.
Untuk menjalankannya lihat bagian "Jalur A: lingkungan pengembangan" di [INSTALASI_APLIKASI.md](INSTALASI_APLIKASI.md).
Server pengembangan Next.js meneruskan `/api/*` ke `API_INTERNAL_URL` (bawaan `http://localhost:4000`).

Pemeriksaan sebelum membagikan perubahan:

```powershell
pnpm --filter @670biz/web i18n:check     # memastikan semua kunci terjemahan dan placeholder sama di 4 bahasa
pnpm typecheck
pnpm --filter @670biz/web build          # build produksi (output standalone)
```

---

## 4. Mengubah isi website

### 4.1 Teks dan terjemahan

Semua teks website ada di `apps/web/messages/`:

| Berkas | Bahasa |
|---|---|
| `en.json` | Inggris (acuan; bawaan di `/`) |
| `pt.json` | Portugis (`/pt`) |
| `tet.json` | Tetun (`/tet`) |
| `id.json` | Indonesia (`/id`) |

Bagian penting di dalam berkas: `meta` (judul dan deskripsi untuk mesin pencari), `hero`, `modules`, `why`, `showcase`,
`pricing`, `estimator`, `checkout`, `faq`, `cta`, `footer`, `nav`, `auth`, `pay`.

Aturan:

1. Ubah **keempat berkas** dengan kunci yang sama. Kunci atau placeholder (`{name}`, `{amount}`) yang tidak sama
   akan digagalkan oleh `pnpm --filter @670biz/web i18n:check`.
2. Jangan menghapus placeholder di dalam kurung kurawal; teks sekitarnya boleh diubah.
3. Terjemahan Portugis, Tetun, dan Indonesia yang ada dibuat dengan bantuan AI. **Minta penutur asli
   meninjaunya sebelum peluncuran**, terutama Tetun.
4. Teks dasbor, modul backoffice, dan portal ada di folder lain (`apps/web/messages/bo/<modul>/`). Itu bagian aplikasi.

### 4.2 Paket, harga, dan add-on

> **Sumber kebenaran harga adalah menu *Platform > Pricing*** (backoffice). Kartu harga di website, estimator,
> permintaan penawaran, faktur checkout, dan perpanjangan lisensi semuanya dihitung dari data di sana. Mengubah harga
> **tidak** memerlukan perubahan kode maupun build ulang.

Untuk menurunkan atau mengubah harga:

1. Masuk sebagai administrator platform, buka *Platform > Pricing*, pada kartu paket klik **Prices**.
2. Pilih jenis harga (lisensi sekali bayar, biaya setup, hosting bulanan/tahunan, perpanjangan tahunan), isi jumlah
   dalam USD (lebih dari nol, maksimal 2 desimal), lalu **Save price**. Add-on diubah lewat tab *Add-ons*.
3. Selesai. Pengunjung website dan pesanan baru langsung memakai harga baru (tampilan website tersimpan sekitar satu menit).

Yang perlu diketahui:

- **Pesanan, faktur, dan langganan yang sudah ada tidak berubah.** Harga dikunci saat pesanan dibuat; hanya pesanan
  baru dan perpanjangan berikutnya yang memakai harga baru.
- Hanya harga **USD** yang dipakai website dan faktur.
- **Hosting managed ditagih di muka.** Faktur pertama (*Due up front*) berisi biaya setup, add-on sekali bayar, dan
  **periode hosting pertama** (termasuk pengguna tambahan). Faktur hosting berulang otomatis baru terbit satu periode
  setelah pesanan (sebulan atau setahun kemudian), jadi tidak ada tagihan ganda. *First-year total* di estimator sama
  dengan yang benar-benar ditagih dalam 12 bulan pertama.
- Paket baru bisa ditambahkan langsung di *Platform > Pricing > New plan*. Paket **tidak tampil dan tidak bisa dibeli**
  sebelum semua harga wajibnya terisi: lisensi sekali bayar untuk paket perpetual; biaya setup, hosting bulanan, dan
  hosting tahunan **serta jumlah pengguna yang termasuk** untuk paket managed. Kartu paket di backoffice menampilkan
  apa yang masih kurang.
- Nama, tagline, dan fitur paket bawaan (Standard, Enterprise, Business) memakai teks terjemahan di
  `messages/*.json` (bagian `pricing.plans.<kunci-paket>`). Paket baru memakai nama, tagline, dan fitur yang diisi di
  backoffice (terjemahan Portugis, Tetun, Indonesia bila diisi, selain itu teks aslinya).
- Add-on baru memakai satuan tetap: flat, per installation, per gateway, per day, atau per year. Jenis tagihan yang
  didukung: sekali bayar dan tahunan.
- Persentase biaya pengguna tambahan (`USER_BLOCK_SIZE`, `USER_BLOCK_SURCHARGE_PCT`) dan jumlah bulan yang ditagih
  untuk paket tahunan (`ANNUAL_MONTHS_BILLED`) masih konstanta di `packages/shared/src/pricing.ts`. Konstanta `PLANS`
  dan `ADDONS` di berkas itu hanya angka awal untuk basis data baru dan tidak mengubah harga instalasi yang berjalan.

Data harga awal adalah **contoh**. Ganti sebelum peluncuran.

> Jika Anda memperbarui dari versi yang belum memiliki kolom *Included users*, jalankan migrasi basis data
> (`update.sh` melakukannya otomatis; secara manual `pnpm db:deploy`). Migrasi mengisi nilai 25 dan 100 untuk dua paket
> terkelola contoh. Paket terkelola buatan Anda sendiri perlu diisi manual.

### 4.3 Merek dan tampilan

| Yang diubah | Lokasi |
|---|---|
| Logo | `apps/web/public/brand/` (`logo.svg`, `logo-reversed.svg`, `logo-compact*.svg`, `logo-icon.svg/.png`) |
| Ikon tab browser | `apps/web/src/app/icon.svg` dan `public/brand/logo-icon.*` |
| Warna, font, bayangan | `apps/web/tailwind.config.ts` dan `apps/web/src/styles/globals.css` (variabel CSS terang dan gelap) |
| Aturan desain | [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) |

Pertahankan rasio kontras warna agar tetap terbaca di tema terang dan gelap.

### 4.4 Bahasa bawaan

Bahasa yang tampil di alamat tanpa awalan (`/`) adalah **bahasa Inggris dan ditetapkan di kode**
(`DEFAULT_LOCALE` di `packages/shared/src/constants.ts`, dengan `localePrefix: 'as-needed'` di
`apps/web/src/i18n/routing.ts`). Variabel `DEFAULT_LOCALE` di `.env` tidak mengubah peta URL website;
ia hanya menjadi bahasa bawaan pengaturan organisasi. Mengganti bahasa utama website atau menambah bahasa kelima
membutuhkan perubahan kode dan berkas terjemahan baru; itu di luar panduan ini.

### 4.5 Halaman syarat, privasi, dan yang belum ada

**Syarat lisensi (`/terms`) dan kebijakan privasi (`/privacy`)** sudah tersedia, ditautkan dari footer dan dari halaman
checkout. Isinya adalah **templat** yang disusun dari cara produk bekerja (kunci lisensi dan ikatan domain, masa
pembaruan, hosting terkelola, tautan bayar, data yang dikumpulkan formulir publik). **Templat ini bukan nasihat hukum
dan belum ditinjau penasihat hukum.** Selama `draft` bernilai `true`, kedua halaman menampilkan catatan itu kepada pengunjung.

Sebelum peluncuran:

1. Buka `apps/web/src/lib/legal-config.ts` dan isi `contactEmail` serta `governingCountry`; periksa `companyName`.
2. Buka `apps/web/src/content/legal.ts`, selesaikan setiap butir bertanda `[kurung siku]` (batasan lisensi, tingkat layanan
   hosting, kebijakan pengembalian dana, garansi dan batas tanggung jawab, hukum yang berlaku, masa simpan data, daftar
   penyedia pihak ketiga), dan minta penasihat hukum meninjaunya.
3. Ubah `lastUpdated` setiap kali teks berubah. Setelah ditinjau, set `draft: false` untuk menghapus catatan.
4. Teks hukum disajikan **dalam bahasa Inggris di semua bahasa** (bagian kerangka halaman diterjemahkan). Tambahkan
   terjemahan hanya setelah ditinjau penasihat hukum.
5. Bangun ulang web: `docker compose build web && docker compose up -d`.

**Halaman publik penawaran `/quote/<token>`** sudah tersedia: pelanggan membaca penawaran dari tautan di email, lalu
menerima atau menolaknya (dengan konfirmasi) tanpa login. Halaman ini berada di **domain aplikasi** pada Mode B.

Masih **belum disediakan** kode:

- Halaman publik basis pengetahuan (API `/api/public/kb` ada, halaman web belum).
- `sitemap.xml` dan `robots.txt` untuk domain website, serta halaman kontak.

---

## 5. Memisahkan website resmi dari aplikasi (dua domain)

Bagian ini mengubah Mode A (satu domain) menjadi Mode B. Anda memerlukan stack yang sudah berjalan sesuai
[INSTALASI_APLIKASI.md](INSTALASI_APLIKASI.md) bagian produksi, atau mengerjakan keduanya berurutan.

### 5.1 Apa yang terjadi

```
Internet ──443──▶ nginx ─┬─ 670biz.com        → website resmi → web (halaman publik) + api (4 endpoint publik)
                         ├─ www.670biz.com    → dialihkan (301) ke 670biz.com
                         └─ app.670biz.com    → aplikasi      → web (login, backoffice, hub, portal) + api (semua)
```

Aturan yang dipasang Nginx:

| Permintaan | Di `670biz.com` | Di `app.670biz.com` |
|---|---|---|
| `/`, `/pt`, `/tet`, `/id`, `/estimator`, `/checkout` | Dilayani | Beranda dialihkan ke `/login` (bahasa dipertahankan); estimator dan checkout dialihkan ke website |
| `/login`, `/register`, `/forgot-password`, `/reset-password`, `/accept-invite`, `/link-account`, `/app/*`, `/client-hub/*`, `/portal/*`, `/quote/*` | **Dialihkan 301 ke `app.`** (path dan query dipertahankan) | Dilayani |
| `/pay/<token>` | Dilayani | Dilayani |
| `/api/public/plans`, `/api/public/quote-requests`, `/api/public/orders`, `/api/public/pay/*` | Diteruskan ke API | Diteruskan ke API |
| API lainnya (`/api/auth/*`, `/api/...`) | **404** | Diteruskan ke API |
| Header | HSTS dan header keamanan | Sama + `X-Robots-Tag: noindex, nofollow`, `/robots.txt` melarang semua |

Awalan bahasa (`/pt`, `/tet`, `/id`) ikut dikenali oleh semua aturan di atas.

### 5.2 Persiapan DNS

Buat tiga rekaman (A, dan AAAA bila server punya IPv6) yang semuanya menunjuk ke IP server:

| Nama | Contoh |
|---|---|
| `670biz.com` | A → IP server |
| `www.670biz.com` | A → IP server |
| `app.670biz.com` | A → IP server |

Periksa: `dig +short app.670biz.com`. Sertifikat tidak dapat diterbitkan sebelum ketiganya mengarah ke server.

### 5.3 Berkas yang sudah disediakan di repositori

| Berkas | Fungsi |
|---|---|
| [`docker-compose.split.yml`](../docker-compose.split.yml) | Override Compose: mengganti folder templat Nginx dengan versi dua domain |
| [`infra/nginx/split/670biz.conf.template`](../infra/nginx/split/670biz.conf.template) | Templat Nginx dua domain. Hanya memakai variabel `DOMAIN`; alamat aplikasi selalu `app.${DOMAIN}` |

Berkas bawaan (`docker-compose.yml`, `infra/nginx/templates/`) **tidak diubah**, sehingga `infra/scripts/update.sh`
tidak menganggap pohon kerja "kotor" dan kembali ke satu domain hanya butuh menghapus satu baris.

### 5.4 Konfigurasi `.env`

Isi `DOMAIN` dengan domain **website** (tanpa `www` dan tanpa `app`). Ubah variabel berikut:

```ini
DOMAIN=670biz.com
APP_URL=https://670biz.com
API_URL=https://app.670biz.com
CORS_ORIGINS=https://670biz.com,https://app.670biz.com
COOKIE_DOMAIN=
COOKIE_SECURE=true
COMPOSE_FILE=docker-compose.yml:docker-compose.split.yml
```

Penjelasan, karena nama `APP_URL` bisa menyesatkan:

| Variabel | Nilai di Mode B | Alasan |
|---|---|---|
| `APP_URL` | Alamat **website** | Dipakai untuk metadata situs (URL kanonis dan tautan hreflang antar bahasa dibangun darinya, dan nilainya tertanam saat build) serta tautan di email: tautan bayar `/pay/...`, `/reset-password`, `/accept-invite`, `/link-account`, `/client-hub`. Tautan yang butuh login otomatis dialihkan Nginx ke `app.`; tautan bayar langsung dilayani |
| `API_URL` | Alamat **aplikasi** | Dipakai untuk tautan berhenti berlangganan di email kampanye, yang harus sampai ke API |
| `CORS_ORIGINS` | Keduanya | Panggilan dari browser memang same-origin per domain, jadi ini hanya jaring pengaman |
| `COOKIE_DOMAIN` | **Kosong** | Cookie hanya berlaku untuk host yang menerbitkannya (`app.`). Jangan isi `.670biz.com`: website akan ikut menerima cookie sesi |
| `COMPOSE_FILE` | Dua berkas, dipisah titik dua (di Linux) | Mengaktifkan override untuk semua perintah `docker compose` dan skrip di `infra/scripts/` |

`APP_URL` dan `DOMAIN` tertanam di image web, jadi setelah mengubahnya **bangun ulang** (langkah 5.6).

### 5.5 Sertifikat TLS untuk tiga nama

Satu sertifikat harus mencakup `670biz.com`, `www.670biz.com`, dan `app.670biz.com`. Nginx membaca sertifikat dari
`/etc/letsencrypt/live/<DOMAIN>/` untuk ketiganya.

```sh
cd /opt/670biz
# 1. Terbitkan untuk domain dan www lewat skrip yang sudah ada (ia membuat sertifikat sementara dan memulai nginx)
INCLUDE_WWW=1 EMAIL=anda@perusahaan.com sh infra/scripts/bootstrap-ssl.sh

# 2. Perluas sertifikat yang sama agar mencakup app.
docker compose --profile ssl run --rm certbot certonly --webroot -w /var/www/certbot \
  -d 670biz.com -d www.670biz.com -d app.670biz.com --cert-name 670biz.com --expand \
  --email anda@perusahaan.com --agree-tos --no-eff-email --non-interactive
docker compose exec nginx nginx -s reload
```

Perpanjangan otomatis (`infra/scripts/renew-ssl.sh` atau timer systemd) memperpanjang ketiga nama sekaligus karena
mereka berada dalam satu sertifikat. Untuk latihan tanpa batas laju Let's Encrypt, tambahkan `--staging` pada
perintah certbot dan `STAGING=1` pada skrip, lalu ulangi tanpa itu.

### 5.6 Bangun ulang dan aktifkan

```sh
cd /opt/670biz
docker compose config --quiet && echo "konfigurasi valid"    # memeriksa override terbaca
docker compose build web
docker compose up -d
docker compose exec nginx nginx -t                           # harus: syntax is ok
docker compose logs --tail=20 nginx
```

Urutan yang aman bila stack baru dipasang dari nol: kerjakan [INSTALASI_APLIKASI.md](INSTALASI_APLIKASI.md)
sampai bagian bootstrap, tetapi **isi `.env` dengan nilai Mode B (5.4) sebelum `docker compose build`**, lalu lakukan
langkah 5.5.

### 5.7 Yang sudah diuji dan yang belum

Diuji pada saat panduan ini ditulis:

- `nginx -t` lolos dan templat dirender oleh image `nginx:1.27-alpine` dengan `envsubst` yang sama seperti di Compose.
- Perilaku routing diuji dengan backend tiruan (web dan API tiruan di jaringan Docker, sertifikat uji, termasuk `/api/public/plans`, `/terms`, `/privacy`, `/quote/*`): semua baris
  tabel di 5.1, termasuk pengalihan dengan query (`/reset-password?token=...`), awalan bahasa (`/pt/login`, `/pt/checkout`),
  404 untuk API non-publik di domain website, pengalihan HTTP→HTTPS per host, `www`→apex, header `noindex`, dan `robots.txt`.
- Override Compose digabung dengan benar: `docker compose config` menunjukkan mount templat berganti ke `infra/nginx/split`.

**Belum diuji:** alur lengkap dengan aplikasi sungguhan di balik Nginx (login, checkout sampai bayar), penerbitan
sertifikat tiga nama di server asli, dan variabel `COMPOSE_FILE` di Linux (di Windows pemisahnya `;`).
Satu risiko perilaku yang perlu Anda amati: tombol *Login* dan *Client Hub* di website adalah tautan Next.js. Saat
diklik, Next.js mencoba navigasi di sisi klien lebih dulu; karena tujuannya dialihkan ke domain lain, browser
semestinya jatuh kembali ke pemuatan halaman penuh, tetapi ini belum diamati. Jika klik pertama tidak berpindah,
laporkan; perbaikannya kecil di kode (tautan memakai alamat absolut ke domain aplikasi).
Lakukan semuanya di server percobaan dahulu dan jalankan daftar di bagian 6.

---

## 6. Pengujian setelah dipasang

Ganti `670biz.com` dengan domain Anda.

**Pengalihan dan akses**

```sh
curl -sI https://670biz.com/ | head -1                              # 200
curl -s https://670biz.com/api/public/plans | head -c 120          # JSON daftar harga
curl -s -o /dev/null -w '%{http_code}
' https://670biz.com/terms   # 200
curl -sI https://www.670biz.com/estimator | grep -i '^location'     # https://670biz.com/estimator
curl -sI https://670biz.com/login | grep -i '^location'            # https://app.670biz.com/login
curl -sI https://670biz.com/pt/app | grep -i '^location'           # https://app.670biz.com/pt/app
curl -s -o /dev/null -w '%{http_code}\n' https://670biz.com/api/auth/login   # 404
curl -sI https://app.670biz.com/ | grep -i '^location'             # /login
curl -sI https://app.670biz.com/login | grep -i 'x-robots-tag'     # noindex, nofollow
curl -s https://app.670biz.com/robots.txt                          # Disallow: /
curl -sI https://app.670biz.com/estimator | grep -i '^location'    # https://670biz.com/estimator
```

**Uji manual di browser (jendela pribadi)**

- [ ] Beranda `https://670biz.com` tampil, **kartu harga terisi** (bukan "tidak tersedia"), empat bahasa berfungsi, tema terang/gelap, tampilan ponsel (375 px).
- [ ] Footer: *Ketentuan lisensi* dan *Privasi* membuka `/terms` dan `/privacy` di domain website; catatan checkout menautkan keduanya.
- [ ] Kirim penawaran dari backoffice ke diri sendiri, buka tautan di email (dari domain website ia berpindah ke domain aplikasi), lalu terima atau tolak.
- [ ] Estimator: hitung, lalu **kirim permintaan penawaran**. Referensi muncul dan data masuk di
      *Platform > Quote requests* (aplikasi).
- [ ] Checkout: buat pesanan dengan data uji; Anda diarahkan ke `/pay/<token>` di **domain website**, jumlahnya benar.
- [ ] Tombol *Login* dan *Client Hub* di bilah atas membawa ke `app.670biz.com`.
- [ ] Dari `app.670biz.com/login` masuk sebagai administrator; cookie sesi hanya ada untuk `app.670biz.com`
      (periksa di alat pengembang browser, tab Application > Cookies).
- [ ] Kirim email undangan atau reset kata sandi ke diri sendiri: tautannya (`670biz.com/...`) berpindah otomatis ke
      `app.670biz.com` dan formulir terbuka dengan token utuh.
- [ ] Bayar faktur uji lewat tautan bayar; setelah Stripe/PayPal (mode uji) Anda kembali ke `670biz.com/pay/<token>`.
- [ ] Ganti bahasa di halaman bayar dan di aplikasi: tetap benar.

**Skrip asap `infra/scripts/smoke.sh`** (dibaca dari skripnya, belum dijalankan terhadap Mode B): jalankan terhadap
domain aplikasi, `BASE_URL=https://app.670biz.com sh infra/scripts/smoke.sh`. Satu pemeriksaan **diperkirakan gagal**:
"home page renders (200)", karena beranda domain aplikasi sengaja dialihkan ke `/login`. Pemeriksaan lain tidak terpengaruh.
Jangan arahkan skrip ke domain website: ia menguji `/api/health` dan login yang memang ditutup di sana.

---

## 7. Kembali ke satu domain

1. Hapus baris `COMPOSE_FILE=...` dari `.env`.
2. Kembalikan `APP_URL`, `API_URL`, dan `CORS_ORIGINS` ke `https://<domain>` yang sama.
3. `docker compose build web && docker compose up -d`.

Berkas `docker-compose.split.yml` dan `infra/nginx/split/` boleh dibiarkan; tanpa `COMPOSE_FILE` keduanya tidak dipakai.
Alamat `app.` lama tidak akan dilayani lagi; pasang pengalihan di DNS atau Nginx bila perlu.

---

## 8. Pemecahan masalah

| Gejala | Penyebab dan solusi |
|---|---|
| Peringatan sertifikat di `app.670biz.com` | Sertifikat belum diperluas ke `app.`. Ulangi langkah 5.5 bagian 2 |
| `nginx` berulang restart | Berkas sertifikat tidak ditemukan atau sintaks salah: `docker compose logs nginx` |
| Semua halaman tetap tampil seperti satu domain | `COMPOSE_FILE` tidak terbaca. Pastikan baris ada di `.env` (bukan hanya di shell), pemisahnya `:` di Linux, lalu `docker compose config | grep nginx/split` |
| Login berhasil tetapi langsung keluar | Anda mengakses lewat HTTP atau `COOKIE_SECURE`/`COOKIE_DOMAIN` salah. Biarkan `COOKIE_DOMAIN` kosong dan gunakan HTTPS |
| Checkout gagal "Cannot reach the server" | Domain website tidak meneruskan `/api/public/orders`: periksa `nginx -t` dan log; atau API belum sehat (`docker compose ps`) |
| `UNKNOWN_PLAN` atau `PLAN_NOT_PRICED` saat checkout | Paket tidak ada atau tidak aktif (`UNKNOWN_PLAN`), atau aktif tetapi harga wajib / jumlah pengguna termasuk belum lengkap (`PLAN_NOT_PRICED`) di *Platform > Pricing* (lihat 4.2). Aktifkan atau lengkapi |
| Bagian harga menampilkan "tidak tersedia" | Website tidak bisa memuat `/api/public/plans`: API belum sehat (`docker compose ps api`), atau, pada Mode B, Nginx domain website belum meneruskan endpoint itu (pakai templat `infra/nginx/split/` terbaru dan `nginx -t`) |
| Paket tidak muncul di website | Paket nonaktif, atau belum lengkap (paket terkelola wajib *Included users*; semua paket wajib harga USD yang diperlukan). Backoffice menampilkan "Still needed: ..." |
| Tautan penawaran di email membawa ke halaman 404 | Token salah/dihapus, atau pada Mode B domain `APP_URL` tidak meneruskan `/quote/*` ke domain aplikasi |
| Metadata/URL kanonis menunjuk domain yang salah | `APP_URL` tertanam saat build: ubah `.env`, lalu `docker compose build web` |
| Halaman beranda berbahasa Inggris di `/pt` | Setiap layout/halaman harus memanggil `setRequestLocale(locale)` (lihat [ARCHITECTURE.md](ARCHITECTURE.md)) |
| Perubahan teks tidak muncul | Teks tertanam saat build: `docker compose build web && docker compose up -d` |

---

## 9. Daftar periksa sebelum website dibuka untuk umum

- [ ] Harga, nama paket, dan add-on di *Platform > Pricing* bukan angka contoh dan semua paket yang ingin dijual lengkap (tidak ada "Still needed").
- [ ] `legal-config.ts` dan `content/legal.ts` diisi, ditinjau penasihat hukum, lalu `draft: false`.
- [ ] Terjemahan ditinjau penutur asli (Tetun, Portugis, Indonesia).
- [ ] Syarat lisensi dan kebijakan privasi diterbitkan dan ditautkan dari checkout dan footer.
- [ ] `meta.title` dan `meta.description` diisi untuk semua bahasa.
- [ ] Logo, ikon, dan warna merek benar.
- [ ] SMTP berfungsi: email konfirmasi pesanan, tautan bayar, dan reset kata sandi sampai di kotak masuk (cek SPF/DKIM).
- [ ] Gateway pembayaran diuji di **mode uji**, lalu dipindah ke mode sungguhan sesuai [VERIFICATION.md](VERIFICATION.md) bagian D.
- [ ] Mode B: DNS tiga nama, sertifikat tiga nama, dan seluruh uji di bagian 6 lulus.
- [ ] Domain aplikasi tidak muncul di hasil pencarian (`noindex`).
- [ ] Cadangan (backup) berjalan, termasuk salinan `.env` di luar server.
