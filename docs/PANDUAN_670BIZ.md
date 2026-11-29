# Buku Panduan 670Biz

Panduan pengguna untuk **670Biz**, suite manajemen bisnis serba-ada sekaligus platform lisensi komersial.
Dokumen ini ditulis untuk pemilik usaha, staf, akuntan, dan administrator. Untuk instalasi server, API, dan
arsitektur teknis, lihat bagian [Dokumen terkait](#14-dokumen-terkait).

> **Catatan bahasa.** Menu di aplikasi tersedia dalam empat bahasa (Inggris, Portugis, Tetun, Indonesia).
> Nama menu dalam panduan ini ditulis dalam bahasa Inggris (sesuai tampilan bawaan) dengan terjemahan di
> dalam tanda kurung bila perlu. Terjemahan Portugis, Tetun, dan Indonesia dibuat dengan bantuan AI dan belum
> ditinjau penutur asli.

## Daftar isi

1. [Mengenal 670Biz](#1-mengenal-670biz)
2. [Dua cara memiliki 670Biz](#2-dua-cara-memiliki-670biz)
3. [Mulai menggunakan](#3-mulai-menggunakan)
4. [Peran dan hak akses](#4-peran-dan-hak-akses)
5. [Mengenal tampilan backoffice](#5-mengenal-tampilan-backoffice)
6. [Panduan per modul](#6-panduan-per-modul)
7. [Pengaturan organisasi](#7-pengaturan-organisasi)
8. [Portal klien dan Client Hub](#8-portal-klien-dan-client-hub)
9. [Membeli dan mengelola lisensi](#9-membeli-dan-mengelola-lisensi)
10. [Administrasi platform (khusus vendor)](#10-administrasi-platform-khusus-vendor)
11. [Praktik terbaik harian dan bulanan](#11-praktik-terbaik-harian-dan-bulanan)
12. [Keterbatasan yang perlu Anda ketahui](#12-keterbatasan-yang-perlu-anda-ketahui)
13. [Pemecahan masalah dan tanya jawab](#13-pemecahan-masalah-dan-tanya-jawab)
14. [Dokumen terkait](#14-dokumen-terkait)
15. [Glosarium](#15-glosarium)

---

## 1. Mengenal 670Biz

670Biz menggabungkan seluruh kebutuhan operasional usaha dalam satu aplikasi dan satu basis data:

| Area | Isi |
|---|---|
| **Akuntansi** | Bagan akun, jurnal berpasangan (double-entry), rekening bank/kas, transaksi, transfer, aset tetap, laporan keuangan |
| **Penjualan dan POS** | Penawaran, pesanan, faktur, faktur berulang, nota kredit, pembayaran, kasir (POS) |
| **Persediaan dan pembelian** | Produk dan jasa, banyak gudang, pergerakan stok, pesanan pembelian, tagihan pemasok |
| **CRM dan pemasaran** | Kontak, prospek (lead), riwayat interaksi, kampanye email, templat pesan |
| **Proyek dan kerja** | Proyek, tugas (daftar atau Kanban), lembar waktu, kalender, kontrak, brankas kredensial |
| **Dukungan** | Tiket, departemen, SLA, balasan siap pakai, basis pengetahuan |
| **SDM dan penggajian** | Karyawan, absensi, cuti, klaim biaya, rekrutmen, kebijakan, penggajian |
| **Lisensi dan hosting** | Paket harga, pesanan, kunci lisensi, rilis, langganan hosting (untuk vendor) |
| **Portal** | Portal klien bermerek sendiri (`/portal/<organisasi>`) dan Client Hub untuk pembeli lisensi |

Prinsip yang membuat 670Biz berbeda:

- **Satu data untuk semua.** Satu penjualan memperbarui stok, buku besar, dan riwayat pelanggan sekaligus.
- **Pembukuan yang tidak bisa diubah diam-diam.** Jurnal bersifat *append-only*: kesalahan dikoreksi dengan jurnal
  pembalik (reversal), bukan dengan mengedit atau menghapus. Basis data sendiri menolak jurnal yang tidak seimbang.
- **Modul bisa dinyalakan atau dimatikan** per organisasi. Perusahaan jasa yang tidak butuh stok cukup mematikan
  modul Persediaan.
- **Multi-organisasi.** Satu akun pengguna dapat menjadi anggota beberapa organisasi dengan peran berbeda di tiap
  organisasi.
- **Empat bahasa, tema terang dan gelap**, zona waktu Asia/Dili (UTC+9) untuk tanggal bisnis.

---

## 2. Dua cara memiliki 670Biz

| | **Lisensi perpetual self-hosted** | **Biaya setup + hosting terkelola** |
|---|---|---|
| Pembayaran | Sekali bayar | Setup sekali, lalu bulanan atau tahunan |
| Server | Anda yang menjalankan | Vendor yang memasang dan menjalankan |
| Kode sumber | Termasuk, dengan hak white-label | Tidak termasuk |
| Pembaruan dan dukungan | 12 bulan pertama, perpanjangan opsional per tahun | Termasuk selama berlangganan |
| Cocok untuk | Tim yang punya kemampuan teknis | Usaha yang ingin langsung jalan tanpa mengurus server |

Paket contoh dalam data awal (**angka ini contoh dalam USD dan dapat diubah vendor** di *Platform > Pricing*;
website dan checkout memakai daftar harga yang sama. Lihat [INSTALASI_WEBSITE_RESMI.md](INSTALASI_WEBSITE_RESMI.md)
bagian 4.2):

| Paket | Biaya | Isi utama |
|---|---|---|
| Perpetual Standard | 1.490 sekali bayar; perpanjangan 299/tahun | Kode sumber, white-label, pengguna tak terbatas, 1 instalasi produksi |
| Perpetual Enterprise | 2.990 sekali bayar; perpanjangan 599/tahun | Standard + REST API v2, webhook keluar, dukungan prioritas tahun pertama, 2 instalasi |
| Managed Business | Setup 490; hosting 149/bulan atau 1.490/tahun | Kustomisasi merek, migrasi data, integrasi gateway lokal, pelatihan, VPS terkelola, backup harian |
| Managed Enterprise | Setup 1.490; hosting 349/bulan atau 3.490/tahun | Business + sumber daya khusus, SLA prioritas, onboarding diperluas, API dan webhook |

Tambahan (add-on) yang tersedia: instalasi produksi tambahan, migrasi data, integrasi gateway pembayaran lokal,
pelatihan staf per hari, paket kustomisasi merek, dan peningkatan dukungan prioritas.

**Jika tidak membayar perpanjangan:** perangkat lunak tetap berjalan selamanya. Anda hanya berhenti menerima
rilis baru dan dukungan sampai memperpanjang.

### Memakai Estimator B2B

Halaman **/estimator** menghitung perkiraan investasi dalam tiga langkah:

1. **Plan**: pilih model pembelian, paket, dan interval hosting.
2. **Scope**: jumlah pengguna (1 sampai 5.000), modul yang diperlukan, dan add-on beserta jumlahnya.
3. **Contact**: nama perusahaan, kontak, email kerja, telepon/WhatsApp, negara, industri, dan persetujuan dihubungi.

Hasilnya menampilkan *due up front*, biaya berulang bulanan atau tahunan, dan total tahun pertama. Kirim sebagai
permintaan penawaran (balasan dijanjikan dalam satu hari kerja), atau pilih *Skip the quote and check out now*
untuk langsung membeli. Pengguna di atas jumlah yang disertakan ditagih per blok.

---

## 3. Mulai menggunakan

### 3.1 Alamat penting

| Alamat | Untuk siapa |
|---|---|
| `/` | Situs pemasaran (harga, estimator, FAQ) |
| `/login` | Masuk untuk semua pengguna |
| `/register` | Membuat akun pelanggan (untuk Client Hub) |
| `/app` | Backoffice staf |
| `/client-hub` | Pembeli lisensi dan hosting |
| `/portal/<slug-organisasi>` | Portal klien milik satu organisasi |
| `/pay/<token>` | Halaman bayar faktur publik (tanpa login) |

Bahasa: `/` (Inggris), `/pt` (Portugis), `/tet` (Tetun), `/id` (Indonesia). Pilihan bahasa dan tema tersimpan
untuk kunjungan berikutnya.

### 3.2 Masuk dan keluar

1. Buka `/login`, isi email dan kata sandi.
2. Setelah masuk, **staf diarahkan ke `/app`**, sedangkan **pelanggan diarahkan ke `/client-hub`** (atau ke portal
   organisasinya). Akun pelanggan yang membuka `/app` melihat pesan bahwa pelanggan memakai Client Hub.
3. Jika akun Anda anggota beberapa organisasi, ganti organisasi lewat **pemilih organisasi** di bilah samping.
   Setelah berpindah, seluruh data di layar dimuat ulang untuk organisasi yang baru.

**Aturan kata sandi:** minimal 10 karakter, berisi huruf dan setidaknya satu angka, dan tidak boleh kata sandi
yang terlalu umum.

**Penguncian:** lima kali salah kata sandi mengunci akun selama 15 menit. Pesan galatnya sengaja sama untuk
email yang tidak dikenal, supaya orang luar tidak bisa menebak email mana yang terdaftar.

**Lupa kata sandi:** pilih *Forgot password?*, masukkan email, lalu buka tautan di email. Tautan berlaku **1 jam**
dan hanya bisa dipakai sekali. Jika tertulis tidak valid atau kedaluwarsa, minta tautan baru.

**Sesi:** token akses berumur 15 menit dan diperbarui otomatis. Jika token penyegar (refresh) yang sudah dipakai
muncul lagi, sistem menganggapnya pencurian dan mencabut seluruh sesi tersebut. Anda perlu masuk ulang.

### 3.3 Menerima undangan tim

Admin mengundang Anda lewat **Settings > Members**. Buka tautan di email undangan (`/accept-invite`).
Jika Anda belum punya akun, Anda membuat kata sandi di sana. Jika sudah punya akun, menerima undangan **tidak
mengubah** kata sandi Anda.

### 3.4 Akun demo (data contoh)

Bila lingkungan Anda berisi data contoh, kata sandi bawaannya `ChangeMe!670Biz` (**segera ganti**):

| Email | Peran |
|---|---|
| `owner@demo.670biz.test` | Pemilik |
| `admin@demo.670biz.test` | Admin |
| `accountant@demo.670biz.test` | Akuntan |
| `sales@demo.670biz.test` | Penjualan dan CRM |
| `hr@demo.670biz.test` | Manajer SDM |
| `support@demo.670biz.test` | Agen dukungan |
| `staff@demo.670biz.test` | Staf |
| `portalclient@demo.670biz.test` | Pelanggan (portal) |
| `superadmin@670biz.test` | Administrator platform |

Pada lingkungan produksi akun demo tidak ada. Administrator pertama dibuat saat instalasi dengan email Anda sendiri.

### 3.5 Pintasan yang berguna di mana saja

| Tindakan | Cara |
|---|---|
| Pencarian dan navigasi cepat | **Ctrl+K** membuka command palette; ketik nama halaman, pelanggan, faktur, dll.; **Esc** menutup |
| Ganti bahasa atau tema | Pemilih di bilah atas |
| Menu di ponsel | Tampilan responsif; tabel dapat digeser horizontal |

Hasil pencarian hanya memuat data yang boleh Anda lihat sesuai peran.

---

## 4. Peran dan hak akses

Hak akses bekerja dengan format `sumber_daya:tindakan` (misalnya `invoice:send`). Peran adalah kumpulan hak,
dan peran melekat pada **keanggotaan**, sehingga satu orang dapat berperan berbeda di organisasi yang berbeda.

| Peran | Tujuan | Yang bisa dilakukan secara garis besar |
|---|---|---|
| **Owner** | Pemilik organisasi | Semua, termasuk menghapus organisasi dan mengatur modul |
| **Admin** | Pengelola harian | Hampir semua, kecuali menghapus organisasi dan mengubah peran |
| **Accountant** | Akuntan | Pembukuan, faktur, tagihan, pembayaran, laporan, persetujuan penggajian |
| **Sales/CRM** | Penjualan | Kontak, prospek, penawaran, pesanan, kampanye, POS |
| **HR Manager** | SDM | Karyawan, absensi, cuti, klaim, rekrutmen, penjalanan penggajian |
| **Support Agent** | Dukungan | Tiket, basis pengetahuan, konteks tagihan pelanggan (baca saja) |
| **Staff** | Karyawan | Tugas, waktu, cuti, absensi, klaim, dan slip gaji **milik sendiri** |
| **Client** | Pelanggan eksternal | Hanya data miliknya di portal atau Client Hub |
| **Super Admin** | Operator platform | Semua organisasi, lisensi, dan hosting (khusus vendor) |

Hal-hal yang perlu dipahami:

- **Menu mengikuti hak akses.** Item yang tidak boleh Anda akses tidak muncul. Jika Anda membuka alamatnya
  langsung, layar menampilkan *no access*. Ini hanya kemudahan tampilan: penjaga sebenarnya adalah API.
- **Modul yang mati menutup semua haknya.** Menu hilang dan API menjawab `MODULE_DISABLED`.
- **Batasan data milik sendiri.** Staff dan Client hanya melihat baris miliknya walaupun haknya "terbuka".
- **Gaji disamarkan.** Kolom kompensasi karyawan hanya tampil bagi pemegang hak `employee:read_compensation`.
- **Peran khusus.** Di **Settings > Roles** Anda dapat menggandakan peran sistem, menambah atau mencabut hak,
  lalu memberikannya ke anggota. Peran sistem tidak bisa diubah.
- **Pemilik terakhir** tidak dapat dihapus atau diturunkan perannya.

Matriks lengkap per hak tersedia di [RBAC.md](RBAC.md).

---

## 5. Mengenal tampilan backoffice

Bilah samping membagi menu dalam kelompok berikut (hanya yang diizinkan peran dan modul aktif yang terlihat):

| Kelompok | Isi |
|---|---|
| Overview | Dashboard |
| Sales | Invoices, Quotes, Credit notes, Recurring, Payments, POS |
| CRM | Contacts, Leads, Campaigns, Templates, Groups |
| Inventory | Products, Stock, Warehouses |
| Purchases | Suppliers, Purchase orders, Bills |
| Accounting | Accounts, Journal, Bank accounts, Transactions, Transfers, Fixed assets, Reports |
| Work | Projects, Tasks, Timesheets, Calendar, Contracts, Vault |
| Support | Tickets, Knowledge base, Canned replies, SLA policies, Departments |
| HR | Employees, My HR, Attendance, Leave, Expense claims, Payroll, Policies, Recruitment |
| Platform | Quote requests, Orders, Licenses, Releases, Hosting, Pricing (khusus vendor) |
| Settings | Organization, Members, Roles, Modules, API keys, Webhooks, Gateways, Taxes, dan Logs |

**Kebiasaan yang konsisten di semua modul:**

- Daftar memakai tabel dengan pencarian, pengurutan, dan paginasi dari server, serta status kosong dan galat yang jelas.
- Halaman detail selalu berada di `<alamat daftar>/<id>` (contoh: `/app/sales/invoices/<id>`).
- Aksi penting meminta konfirmasi; hasil tindakan muncul sebagai notifikasi (toast).
- Pratinjau total pada formulir hanyalah perkiraan; **angka final dihitung server** saat Anda menyimpan.
- Uang diproses dengan desimal eksak (tanpa pembulatan floating-point).

### Dashboard

Dashboard menampilkan angka per tanggal hari ini dalam mata uang dasar organisasi. Bagian yang muncul menyesuaikan
peran Anda. **Bagian yang tidak muncul berarti tidak diizinkan, bukan nol.**

| Kartu | Arti |
|---|---|
| Revenue / Expenses / Net profit bulan ini | Dihitung dari jurnal, dibandingkan bulan lalu |
| Cash and bank, Receivables, Payables | Saldo kas/bank, piutang, utang |
| Revenue / Profit tahun fiskal | Akumulasi sejak awal tahun fiskal |
| Grafik 12 bulan | Pendapatan dan beban per bulan |
| Invoices | Jumlah dan nilai faktur outstanding dan overdue |
| Top customers | Pelanggan dengan penagihan terbesar tahun fiskal ini |
| Sales pipeline | Prospek terbuka per tahap dan nilai terbobot |
| Support | Tiket terbuka, prioritas tinggi, SLA terlampaui, belum ditugaskan |
| Low stock | Produk di bawah atau sama dengan batas pemesanan ulang |
| Recent activity | Aktivitas terbaru (dengan nama pelaku) |

Angka dashboard berasal dari jurnal yang sama dengan laporan keuangan, sehingga keduanya selalu cocok.

---

## 6. Panduan per modul

### 6.1 Penjualan (Sales)

**Alur dari penawaran sampai uang masuk**

```
Quote ──▶ (Sales order) ──▶ Invoice ──▶ Kirim ke pelanggan ──▶ Pelanggan bayar ──▶ Jurnal otomatis
```

**Penawaran (Quotes)**

1. *Sales > Quotes > New quote*. Pilih pelanggan (ketik untuk mencari), tambahkan baris item dari katalog atau
   tulis bebas, atur diskon, pajak, dan catatan.
2. Kirim. Pelanggan membuka tautan di email (`/quote/<token>`, tanpa login), membaca penawaran, lalu **menerima atau
   menolaknya** setelah konfirmasi. Pelanggan yang punya akses portal juga dapat menerimanya di **portal klien** (*Quotes*).
   Pembukaan pertama mengubah status menjadi *Viewed*; penawaran yang lewat tanggal berlaku tampil *Expired* dan tidak bisa diterima.
3. Penawaran yang diterima dapat **dikonversi menjadi faktur** (atau pesanan penjualan) dengan satu klik.

Status penawaran: Draft, Sent, Viewed, Accepted, Declined, Expired, Converted.

**Faktur (Invoices)**

1. *Sales > Invoices > New invoice*. Isi pelanggan, tanggal terbit, jatuh tempo (bawaan mengikuti pengaturan
   organisasi), baris item, diskon, pajak, ongkos kirim, referensi (misalnya nomor PO pelanggan), serta catatan
   dan syarat yang tampil di faktur.
2. **Issue** atau **Send** untuk menerbitkan. Penerbitan memposting jurnal (piutang dan pendapatan) dan,
   untuk produk yang melacak stok, mengurangi stok.
3. Unduh PDF atau kirim lewat email. Email berisi **tautan bayar** `/pay/<token>` yang dapat dibuka pelanggan
   tanpa akun.

Status faktur: **Draft, Sent, Viewed, Partially paid, Paid, Overdue, Void**. Pada halaman detail Anda melihat
ringkasan saldo, riwayat pembayaran, nota kredit yang dipakai, dan jejak aktivitas (misalnya "pelanggan membuka
tautan bayar", "mengunduh PDF", "pembayaran online berhasil").

Sumber faktur dicatat: manual, dari penawaran, pesanan, jadwal berulang, POS, penagihan proyek, pesanan
lisensi, atau API.

**Pembayaran (Payments)**

- Catat pembayaran manual di faktur: tunai, transfer bank, kartu, QR lokal, dompet elektronik, cek, atau lainnya.
- Pembayaran sebagian diperbolehkan; status berpindah *Sent, Partially paid, Paid*.
- **Pembayaran berlebih ditolak.** Satu pintu yang sama dipakai untuk pembayaran manual, tautan bayar, dan
  webhook gateway, sehingga tidak ada pembayaran ganda: kunci idempoten mencegahnya.
- Setiap pembayaran memposting Dr Bank / Cr Piutang pada transaksi yang sama.
- Refund dan pembatalan pembayaran tersedia bagi yang berhak (`payment:refund`, `payment:void`).

**Nota kredit (Credit notes)**

Dipakai untuk retur atau koreksi harga. Nota kredit dapat dialokasikan ke satu atau beberapa faktur dan
langsung menurunkan saldo. Statusnya: Issued, Partially used, Fully used.

**Faktur berulang (Recurring)**

Atur pelanggan, isi faktur, dan frekuensi (mingguan, bulanan, kuartalan, 6 bulanan, tahunan). Penjadwal membuat
faktur otomatis setiap jam. Tombol **Run now** membuat satu faktur segera; menjalankan jadwal dua kali pada hari
yang sama **tidak menggandakan** faktur.

**Pengingat pembayaran:** faktur lewat jatuh tempo ditandai *Overdue* dan pengingat email terkirim sekali per
interval pengingat.

**Membatalkan faktur:** gunakan **Void**. Jurnalnya dibalik otomatis; faktur tidak dihapus.

### 6.2 Kasir (POS)

1. *Sales > POS*. Pilih **register** (setiap register punya laci kas dan shift sendiri). Manajer dapat membuat register.
2. **Buka shift** dengan memasukkan modal awal (opening float).
3. Cari produk atau pindai barcode, lalu tambahkan ke keranjang. Atur jumlah dan diskon per baris atau diskon keranjang.
4. Tekan **Pay**. Anda bisa memakai satu atau beberapa metode (tunai, kartu, QR, dompet elektronik, transfer, lainnya).
   Hanya tunai yang boleh melebihi total; kembaliannya ditampilkan.
5. Struk muncul dan dapat dicetak. Lanjut dengan *New sale*.
6. Di akhir hari, **tutup shift** dengan memasukkan jumlah kas yang dihitung. Selisih terhadap yang diharapkan
   ditampilkan dan diposting ke buku besar.

**Pintasan POS:** `F2` cari/pindai, `F4` bayar, `F9` parkir keranjang, `Esc` tutup dialog. Di kolom pencarian,
`Enter` menambahkan barcode atau SKU yang cocok persis.

**Yang terjadi di balik layar:** satu penjualan = satu transaksi, yang membuat faktur berstatus **Paid** (sumber POS),
mengurangi stok, memposting pendapatan, pajak, dan HPP (COGS), serta mencatat setiap pembayaran. Menekan Bayar dua
kali hanya menghasilkan satu penjualan. Jika Anda offline, keranjang tetap aman di perangkat dan pembayaran
dijeda sampai koneksi kembali. Menjual lebih dari stok ditolak dengan `INSUFFICIENT_STOCK`.

**Retur:** buat retur dari penjualan; hasilnya nota kredit, pengembalian dana, dan stok kembali.

### 6.3 CRM dan pemasaran

**Kontak.** Pelanggan, pemasok, perusahaan, dan perorangan adalah **satu tabel kontak** (dengan penanda peran),
sehingga pemasok yang juga pelanggan tetap satu catatan. Halaman detail menampilkan tampilan 360 derajat: faktur,
tiket, interaksi, catatan, dan alamat. Anda dapat mengimpor dan mengekspor CSV, memakai **customer group**, dan
menambah **kolom khusus** (custom fields).

**Prospek (Leads).** Papan Kanban per tahap. Pindahkan kartu dengan seret-lepas **atau** lewat menu kartu
(dapat dipakai dengan keyboard). Prospek yang berhasil dikonversi menjadi pelanggan.

**Kampanye (Campaigns) dan Templat.**

1. Buat templat pesan, lalu kampanye yang menargetkan grup tertentu.
2. Kontak yang berhenti berlangganan (opt-out) **tidak menerima** apa pun; tautan berhenti berlangganan di email
   bersifat bertanda tangan sehingga tautan palsu ditolak.
3. Kampanye yang sama tidak dapat dikirim dua kali.
4. Status: Draft, Scheduled, Sending, Sent, Paused, Cancelled.

> Kampanye **SMS diblokir** karena belum ada penyedia SMS (`SMS_NOT_CONFIGURED`), dan rangkaian drip belum tersedia.
> Gunakan email.

### 6.4 Persediaan (Inventory)

- **Produk dan jasa:** SKU, barcode, kategori, harga, pajak bawaan, batas pemesanan ulang. Produk jasa dapat
  dibuat tanpa pelacakan stok. Impor CSV menyediakan *dry run* yang melaporkan baris bermasalah sebelum
  disimpan; SKU ganda ditolak. Batas impor sekitar 600 sampai 1.000 baris per berkas.
- **Gudang:** mendukung banyak gudang dan transfer antargudang.
- **Stok:** penyesuaian masuk/keluar dengan alasan, riwayat pergerakan lengkap (saldo setelah setiap pergerakan),
  biaya rata-rata tertimbang. Stok **tidak pernah negatif**.

Semua perubahan stok (POS, faktur, penerimaan barang, tagihan, penyesuaian, transfer) melewati satu mekanisme
yang sama, sehingga riwayat selalu konsisten.

### 6.5 Pembelian (Purchases)

```
Purchase order ──▶ Approve ──▶ Send ──▶ Terima barang (sebagian/seluruhnya) ──▶ Bill ──▶ Post ──▶ Bayar
```

1. **Suppliers:** daftar pemasok.
2. **Purchase orders:** buat, setujui, kirim, lalu catat **penerimaan barang** (boleh bertahap; menerima lebih
   dari yang dipesan ditolak). Status: Draft, Sent, Approved, Partially received, Received, Billed, Closed, Cancelled.
3. **Bills:** buat dari PO atau langsung. Penerimaan barang menambah stok tetapi **belum** memposting ke buku
   besar. Persediaan dan utang diakui saat **tagihan diposting**. Tagihan tanpa PO ikut memasukkan barang
   berstok ke persediaan.
4. **Pembayaran pemasok** dapat dicicil. Status tagihan: Draft, Open, Partially paid, Paid, Overdue, Void.

### 6.6 Akuntansi (Accounting)

| Menu | Fungsi |
|---|---|
| **Accounts** | Bagan akun. Anda dapat menambah akun; akun sistem tidak dapat dihapus |
| **Bank accounts** | Rekening bank dan kas, termasuk saldo awal; detail per rekening |
| **Transactions** | Pemasukan dan pengeluaran di luar faktur/tagihan; membatalkan (void) membuat jurnal pembalik |
| **Transfers** | Pemindahan dana antar rekening |
| **Journal** | Jurnal manual dan seluruh jurnal otomatis dari dokumen |
| **Fixed assets** | Daftarkan aset, jalankan penyusutan bulanan, lepas (dispose) |
| **Reports** | Neraca saldo, laba rugi, neraca, arus kas, buku besar, dan mutasi akun; ekspor PDF atau CSV |

**Jurnal manual.** Total debit harus sama dengan total kredit; jurnal tidak seimbang tidak bisa dikirim.
Untuk **mengoreksi**, gunakan **Reverse**: sistem membuat jurnal berlawanan, dan sebuah jurnal hanya dapat dibalik
satu kali. Jurnal yang dihasilkan dokumen (faktur, tagihan, dll.) tidak bisa dibalik dengan tangan
(`ENTRY_OWNED_BY_DOCUMENT`); koreksi lewat dokumennya, misalnya Void pada faktur.

**Penyusutan.** Menjalankan penyusutan bulan yang sama dua kali tidak menambah apa pun pada kali kedua.

**Menutup periode fiskal.** Setelah ditutup, memposting ke periode itu ditolak dengan `PERIOD_CLOSED`.
Pastikan semua dokumen periode tersebut sudah terposting sebelum menutup.

**Mata uang.** Dokumen hanya dapat diposting dalam **mata uang dasar organisasi**. Mata uang lain ditolak
dengan `FX_NOT_ENABLED` sampai pembukuan kurs tersedia.

**Cara membaca laporan:** neraca saldo harus menunjukkan *balanced*; laba rugi dan neraca harus saling cocok;
laba rugi untuk rentang tertentu harus sama dengan angka dashboard untuk rentang yang sama. Ekspor CSV aman
dibuka di spreadsheet (rumus tidak dijalankan).

### 6.7 Proyek dan kerja (Work)

- **Projects:** status Planning, Active, On hold, Completed, Cancelled; anggota proyek dan milestone.
- **Tasks:** daftar atau papan Kanban dengan kolom Backlog, To do, In progress, Review, Done. Dapat digeser
  dengan mouse maupun keyboard; menyelesaikan tugas mengisi tanggal selesai.
- **Timesheets:** catat waktu manual atau dengan penghitung waktu (timer). Satu orang hanya boleh menjalankan
  **satu timer** sekaligus. Atasan menyetujui entri, lalu **Bill** membuat satu faktur draf dari waktu yang
  disetujui (menekan dua kali tidak membuat faktur kedua).
- **Calendar:** acara, tenggat tugas, dan milestone dalam satu kalender.
- **Contracts:** Draft, Sent, Signed, Active, Expired, Terminated.
- **Vault:** brankas kredensial tim, terenkripsi (AES-256-GCM). Daftar dan detail **tidak pernah** menampilkan
  rahasia; **Reveal** menampilkannya dan setiap pembukaan tercatat di log audit. Hanya pemilik item, orang yang
  diberi akses bersama, atau pemegang `vault:manage` yang dapat membukanya.

### 6.8 Dukungan (Support)

- **Tickets:** Status Open, Pending, In progress, On hold, Resolved, Closed. Agen dapat menugaskan, membalas
  secara publik, dan menambah **catatan internal** (pelanggan tidak pernah melihat catatan internal).
  Jika pelanggan membalas tiket *Resolved*, tiket terbuka kembali.
- **Departments:** kelompok agen.
- **SLA policies:** target waktu per prioritas. Tenggat berubah bila prioritas berubah dan pelanggaran ditandai.
  Pelanggaran SLA dihitung saat tiket dibaca ditambah sapuan berkala, bukan lewat penjadwal terpisah.
- **Canned replies:** balasan siap pakai.
- **Knowledge base:** artikel berstatus draf lalu **Publish**. Endpoint API publik (`/api/public/kb`) hanya
  mengembalikan artikel yang diterbitkan dan bersifat publik. Aplikasi web **belum memiliki halaman KB publik**;
  artikel dikelola dan dibaca di backoffice, atau ditampilkan lewat integrasi API Anda sendiri.

### 6.9 SDM dan penggajian (HR and Payroll)

**Staf (self-service, menu *My HR*):** absen masuk/keluar, ajukan cuti, ajukan klaim biaya, lihat slip gaji
sendiri. Mencoba membuka slip gaji orang lain menghasilkan 404.

**HR dan admin:**

| Menu | Fungsi |
|---|---|
| **Employees** | Data karyawan dan komponen gaji (gaji tampil hanya bagi yang berhak) |
| **Attendance** | Absensi; absen masuk dua kali pada hari yang sama ditolak |
| **Leave** | Permohonan, persetujuan, saldo; cuti yang tumpang tindih ditolak; menyetujui mengurangi saldo sekali |
| **Expense claims** | Draft, Submitted, Approved, Rejected, Paid; diposting ke buku besar sekali |
| **Recruitment** | Lowongan, pelamar, wawancara; "Hire" membuat tepat satu karyawan walau diklik dua kali |
| **Policies** | Kebijakan perusahaan dan pengakuan baca oleh karyawan |

**Menjalankan penggajian (Payroll):**

```
Draft ──▶ Calculated ──▶ Approved (tidak bisa diedit lagi) ──▶ Posted (1 jurnal seimbang) ──▶ Paid
```

1. *HR > Payroll > New run*, pilih periode, lalu **Calculate**.
2. Periksa slip gaji, idealnya dibandingkan dengan perhitungan manual untuk beberapa karyawan.
3. **Approve**. Setelah disetujui tidak ada perubahan lagi.
4. **Post** ke buku besar, lalu tandai **Paid**. Slip gaji dapat diunduh sebagai PDF.

> **Penting: tarif pajak penghasilan dan jaminan sosial bawaan hanyalah contoh**, dinonaktifkan secara bawaan,
> dan **bukan nasihat pajak**. Komponen gaji (persen atau tetap) adalah data yang dapat Anda atur sendiri. Ganti
> dengan tarif yang berlaku secara hukum dan minta akuntan Anda meninjaunya sebelum penggajian pertama.
> Penggajian diposting pada akhir periode; periode fiskal yang sudah ditutup menolak posting.

---

## 7. Pengaturan organisasi

Semua ada di menu **Settings** (perlu hak yang sesuai).

| Menu | Fungsi | Catatan |
|---|---|---|
| **Organization** | Profil, logo, warna merek | Warna dengan kontras rendah ditolak |
| **Members** | Undang dan kelola anggota tim | Pemilik terakhir terlindungi |
| **Roles** | Lihat peran sistem, buat peran khusus | Peran sistem hanya-baca |
| **Modules** | Nyalakan/matikan modul | Menu hilang, API menolak dengan `MODULE_DISABLED` |
| **API keys** | Kunci untuk integrasi | Lihat 7.1 |
| **Webhooks** | Notifikasi keluar ke sistem lain | Lihat 7.2 |
| **Gateways** | Metode pembayaran online | Lihat 7.3 |
| **Taxes** | Mata uang dan tarif pajak | Tarif awal hanya contoh |
| **Logs** | Activity, Emails, Jobs, System health | Lihat 7.4 |

### 7.1 Kunci API

1. *Settings > API keys > New API key*.
2. Beri nama, pilih **tepat** hak yang diperlukan integrasi (Anda hanya dapat memberi hak yang Anda miliki sendiri),
   dan opsional isi tanggal kedaluwarsa dan batas permintaan per menit.
3. **Salin kunci saat itu juga.** Kunci lengkap hanya ditampilkan **sekali**; sistem hanya menyimpan hash satu arah
   sehingga tidak bisa dipulihkan.
4. Untuk mencabut, pilih **Revoke**. Semua yang memakai kunci itu langsung berhenti bekerja dan tindakan ini tidak
   bisa dibatalkan.

Kunci yang melebihi batas permintaan per menit menerima `429 RATE_LIMITED`. Detail teknis ada di [API.md](API.md).

### 7.2 Webhook

Webhook mengirim permintaan HTTPS bertanda tangan ke alamat Anda saat peristiwa terpilih terjadi.
Pengiriman gagal dicoba ulang dengan jeda bertambah (sampai 8 kali), dan endpoint yang terus gagal
dinonaktifkan otomatis setelah 10 pengiriman habis. Verifikasi tanda tangan memakai header
`X-670Biz-Signature`. Contoh kode ada di [API.md](API.md).

### 7.3 Gateway pembayaran

Di *Settings > Gateways* aktifkan metode yang ingin diterima pelanggan:

- **Manual:** transfer bank, QR lokal, dompet elektronik, tunai.
- **Online:** Stripe (kartu) dan PayPal.

Kredensial gateway disimpan **per organisasi** dan dienkripsi. Sebelum memakai uang sungguhan, **uji dahulu dalam
mode uji** masing-masing penyedia: alur Stripe dan PayPal belum diuji terhadap layanan sungguhan selama pengembangan.

### 7.4 Log dan kesehatan sistem

| Log | Kegunaan |
|---|---|
| **Activity** | Jejak audit siapa melakukan apa dan kapan |
| **Emails** | Email keluar dan statusnya (cek bila pelanggan mengaku tidak menerima faktur) |
| **Jobs** | Hasil tugas latar belakang (faktur berulang, pengingat, PDF, email, webhook) |
| **System health** | Basis data, Redis, antrean, dan aktivitas worker |

Bila System health menunjukkan worker tidak aktif, faktur berulang dan email tidak akan terkirim.

---

## 8. Portal klien dan Client Hub

Ada dua tempat untuk pelanggan, jangan tertukar:

| | **Portal klien** `/portal/<slug>` | **Client Hub** `/client-hub` |
|---|---|---|
| Pemilik | Organisasi *Anda* (bermerek Anda) | Vendor 670Biz |
| Pengguna | **Pelanggan Anda** | **Pembeli lisensi/hosting 670Biz** |
| Isi | Faktur, penawaran, pernyataan (statement), tiket, profil | Lisensi, unduhan, hosting, faktur, tiket |

### 8.1 Portal klien (untuk pelanggan Anda)

- Pelanggan masuk di `/portal/<slug>/login`. Mereka **hanya melihat data miliknya**: faktur, penawaran,
  pernyataan, dan tiket. Draf dan catatan internal tidak pernah ditampilkan.
- Pelanggan dapat membayar faktur dari portal dan membuka tiket dukungan.
- Pelanggan dari organisasi lain **tidak bisa** masuk ke portal Anda; pesan galat untuk semua kegagalan sama.
- Untuk memberi akses, buat/aktifkan akses portal pada kontak pelanggan di CRM.

### 8.2 Halaman bayar publik

Setiap faktur punya tautan `/pay/<token>`. Siapa pun yang memegang tautan dapat melihat jumlah yang harus dibayar
dan membayar tanpa akun. Tautan dengan token salah hanya menampilkan "not found" umum.

---

## 9. Membeli dan mengelola lisensi

*Bagian ini untuk **pembeli** 670Biz.*

### 9.1 Alur pembelian

1. Pilih paket di halaman harga atau lewat estimator, lalu buka **Checkout**.
2. Isi nama perusahaan, nama lengkap, email, telepon, negara, ID pajak/Tax ID (opsional), dan domain produksi
   (opsional; dapat diikat belakangan di Client Hub).
3. Pilih metode bayar: **Card (Stripe)**, **PayPal**, **bank transfer**, **QR lokal**, atau **e-wallet**.
4. Setujui syarat lisensi dan kebijakan privasi, lalu **Place order**.
5. Anda menerima **faktur dengan tautan bayar** lewat email. Setelah dibayar, **kunci lisensi terbit otomatis**
   dan muncul di Client Hub. Untuk paket terkelola, vendor menghubungi Anda untuk jadwal setup dan onboarding.

Pembayaran lewat transfer bank/QR/e-wallet baru dianggap selesai setelah vendor mengonfirmasi dana masuk.

### 9.2 Client Hub

| Menu | Fungsi |
|---|---|
| **Overview** | Lisensi aktif, domain terikat, status hosting, faktur terbuka, rilis terbaru, aksi cepat |
| **Licenses** | Kunci lisensi, paket, tanggal terbit, masa pembaruan dan dukungan, **ikat domain** |
| **Downloads** | Unduh rilis (stabil atau beta) beserta checksum SHA-256 dan catatan rilis |
| **Managed hosting** | Status hosting terkelola |
| **Invoices** | Lihat dan bayar faktur |
| **Support** | Buka tiket dukungan |

**Membeli sebelum punya akun.** Pembelian tanpa login (tamu) menyimpan pesanan dan lisensi pada kontak dengan email
pembeli. Saat pembeli kemudian mendaftar dengan email yang **sama**, sistem mengirim email *Confirm your e-mail to see
your 670Biz orders*. Tautan di email itu (`/link-account`, berlaku 7 hari, sekali pakai) membuktikan bahwa pembeli
memegang kotak masuknya, lalu menghubungkan semua pesanan dengan email itu ke akunnya. **Tanpa konfirmasi ini
pesanan tidak muncul**, dan itu disengaja: mendaftar dengan email orang lain tidak boleh membuka lisensi atau unduhan
orang tersebut. Jika email hilang, buka *Licenses* di Client Hub (saat kosong) dan pilih
*E-mail me a confirmation link*. Pembeli yang mendaftar lebih dulu lalu membeli dengan email yang sama tidak
memerlukan langkah ini.

**Mengikat domain.** Di *Licenses*, masukkan **host saja** (contoh `erp.perusahaan.com`, tanpa `https://` atau jalur).
Domain yang sama tidak bisa diikat dua kali, dan jumlah instalasi dibatasi paket. Jika batas tercapai,
nonaktifkan domain lama atau beli instalasi tambahan. Hanya lisensi berstatus **Active** yang dapat mengikat domain.

**Status lisensi:** Pending, Active, Suspended, Expired, Revoked.

**Aturan unduhan.** Sebuah rilis dapat diunduh hanya jika **diterbitkan pada atau sebelum tanggal "updates until"**
lisensi Anda. Rilis yang lebih baru terkunci sampai Anda memperpanjang pembaruan dan dukungan. Versi yang sudah
Anda unduh tetap berfungsi selamanya.

**Perpanjangan.** Pilih *Renew updates and support* di halaman lisensi.

---

## 10. Administrasi platform (khusus vendor)

Menu **Platform** hanya aktif di organisasi vendor (platform owner) dan dipakai oleh Super Admin atau peran yang diberi hak.

| Menu | Fungsi |
|---|---|
| **Quote requests** | Permintaan penawaran dari estimator; tindak lanjuti dan ubah menjadi pesanan |
| **Orders** | Pesanan lisensi; tandai dibayar maka **lisensi terbit** |
| **Licenses** | Lihat, cabut (revoke), dan aktifkan kembali lisensi; pelanggan melihat perubahan di Client Hub |
| **Releases** | Terbitkan versi baru; hanya pelanggan yang berhak yang dapat mengunduh |
| **Hosting** | Langganan hosting dan status (Provisioning, Active, Past due, Suspended, Cancelled) |
| **Pricing** | Ubah paket, harga, dan add-on. Perubahan langsung dipakai website dan checkout. Paket yang belum lengkap (harga wajib, atau *Included users* pada paket terkelola) tidak dijual; lihat [INSTALASI_WEBSITE_RESMI.md](INSTALASI_WEBSITE_RESMI.md) bagian 4.2 |

Penagihan lisensi dan hosting memakai mesin faktur yang sama dengan modul Penjualan: vendor adalah organisasi biasa,
pembeli adalah kontak, dan hosting ditagih lewat faktur berulang. Tidak ada sistem penagihan kedua yang perlu
direkonsiliasi.

---

## 11. Praktik terbaik harian dan bulanan

**Harian**

- Tutup shift POS dengan menghitung kas fisik.
- Tinjau faktur *Overdue* dan tiket yang dekat atau melewati SLA di dashboard.
- Catat pembayaran yang masuk lewat transfer/QR agar faktur berstatus benar.

**Mingguan**

- Cek *Low stock* dan buat pesanan pembelian.
- Periksa *Logs > Jobs* dan *System health*.
- Tinjau *Logs > Emails* untuk email yang gagal.

**Bulanan**

1. Jalankan penyusutan aset tetap.
2. Selesaikan dan setujui lembar waktu, lalu tagihkan jam yang bisa ditagih.
3. Jalankan penggajian (hitung, tinjau, setujui, posting, bayar).
4. Cocokkan rekening bank dengan *Bank accounts*.
5. Tinjau neraca saldo (harus *balanced*), laba rugi, dan neraca.
6. **Tutup periode fiskal** setelah semuanya benar.

**Keamanan**

- Ganti semua kata sandi bawaan, berikan hak seminimal yang dibutuhkan, dan pakai peran khusus bila perlu.
- Batasi kunci API ke hak yang diperlukan dan beri tanggal kedaluwarsa.
- Nonaktifkan modul yang tidak dipakai.
- Pastikan **backup** berjalan (administrator server: lihat [DEPLOYMENT.md](DEPLOYMENT.md) bagian 10) dan uji pemulihan
  secara berkala.

---

## 12. Keterbatasan yang perlu Anda ketahui

Keterbatasan berikut diketahui dan didokumentasikan; baca sebelum go-live.

| Area | Keterbatasan |
|---|---|
| Mata uang | Dokumen hanya diposting dalam mata uang dasar; mata uang lain ditolak (`FX_NOT_ENABLED`) |
| SMS | Kampanye SMS diblokir; rangkaian drip belum ada |
| Keamanan | Belum ada autentikasi dua faktor dan Content-Security-Policy pada aplikasi web |
| Penyimpanan | Berkas disimpan di volume lokal (tanpa S3); satu server, tanpa failover otomatis |
| SLA | Pelanggaran dihitung saat tiket dibaca ditambah sapuan berkala |
| Vault | Belum ada hak `vault:reveal` terpisah; setiap pembukaan tercatat di audit |
| Pembayaran | Stripe dan PayPal harus diuji di mode uji sebelum dipakai |
| Pajak/penggajian | Tarif bawaan hanya contoh; wajib diganti dan ditinjau akuntan |
| Terjemahan | Portugis, Tetun, dan Indonesia dibuat AI; perlu ditinjau penutur asli |
| Antarmuka | Beberapa halaman detail belum ada (misalnya transaksi dan transfer); acara kalender belum punya warna atau pengulangan |
| Impor produk | Dibatasi sekitar 600 sampai 1.000 baris per impor |

---

## 13. Pemecahan masalah dan tanya jawab

| Gejala | Penyebab umum dan solusi |
|---|---|
| Tidak bisa masuk setelah beberapa kali mencoba | Akun terkunci 15 menit setelah 5 kali salah. Tunggu, lalu coba lagi atau reset kata sandi |
| Tautan reset/undangan "invalid or expired" | Reset berlaku 1 jam dan sekali pakai. Minta tautan baru |
| Menu tidak muncul / "no access" | Peran Anda tidak punya hak itu. Minta Admin menambah hak atau peran |
| Menu hilang untuk semua orang | Modul dimatikan di *Settings > Modules* |
| `MODULE_DISABLED` | Nyalakan kembali modulnya |
| `PERIOD_CLOSED` saat memposting | Periode fiskal sudah ditutup. Gunakan tanggal pada periode terbuka atau minta pemilik membuka periode |
| `ENTRY_OWNED_BY_DOCUMENT` | Jurnal berasal dari dokumen. Koreksi dokumennya (misalnya Void) |
| `INSUFFICIENT_STOCK` | Stok tidak cukup. Lakukan penerimaan atau penyesuaian stok dahulu |
| `FX_NOT_ENABLED` | Dokumen memakai mata uang selain mata uang dasar |
| `SMS_NOT_CONFIGURED` | Kampanye SMS belum didukung. Pakai email |
| `RATE_LIMITED` (429) | Terlalu banyak permintaan. Tunggu sesuai header `Retry-After` |
| Pembayaran ditolak "melebihi saldo" | Pembayaran tidak boleh melebihi sisa tagihan. Hanya tunai di POS yang boleh lebih |
| Pelanggan tidak menerima email faktur | Periksa *Logs > Emails* dan pengaturan SMTP server |
| Faktur berulang atau pengingat tidak jalan | Periksa *Logs > System health* dan *Jobs*; pastikan worker berjalan |
| Rilis tidak bisa diunduh | Rilis diterbitkan setelah tanggal "updates until" lisensi Anda. Perpanjang |
| Domain tidak bisa diikat | Lisensi belum Active, domain sudah dipakai, atau batas instalasi tercapai |
| Teks tampil sebagai kunci mentah (`bo.…`, `hub.…`) | Laporkan ke administrator; kunci terjemahan tidak lengkap |

**Daftar kode galat lengkap:** [ERROR_CODES.md](ERROR_CODES.md).

**Bisakah saya mengedit jurnal yang salah?** Tidak. Buat jurnal pembalik (atau Void dokumennya) lalu catat
yang benar. Ini disengaja agar jejak audit bersih.

**Bisakah satu orang bekerja di beberapa perusahaan?** Ya. Satu akun dapat menjadi anggota beberapa organisasi
dan berpindah lewat pemilih organisasi.

**Apakah pelanggan harus punya akun untuk membayar?** Tidak. Tautan bayar `/pay/<token>` dapat dipakai tanpa login.

**Apakah perangkat lunak berhenti bekerja bila lisensi tidak diperpanjang?** Tidak. Anda hanya berhenti menerima
rilis baru dan dukungan.

---

## 14. Dokumen terkait

| Dokumen | Isi |
|---|---|
| [INSTALASI_APLIKASI.md](INSTALASI_APLIKASI.md) | Memasang dan mengonfigurasi aplikasi: pengembangan lokal dan server produksi, referensi `.env`, konfigurasi awal |
| [INSTALASI_WEBSITE_RESMI.md](INSTALASI_WEBSITE_RESMI.md) | Website resmi: mengubah isi, harga, bahasa, dan memisahkannya ke domain sendiri dari aplikasi |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Memasang di server Ubuntu: Docker, Nginx, HTTPS, backup, pembaruan, rollback |
| [VERIFICATION.md](VERIFICATION.md) | Daftar periksa go-live end-to-end per peran |
| [API.md](API.md) | Panduan API: autentikasi, kunci API, galat, batas laju, webhook |
| [API_REFERENCE.md](API_REFERENCE.md), [openapi.json](openapi.json) | Referensi seluruh endpoint (dihasilkan otomatis) |
| [ERROR_CODES.md](ERROR_CODES.md) | Semua kode galat |
| [RBAC.md](RBAC.md) | Matriks hak akses lengkap |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Arsitektur, model data, keputusan desain |
| [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) | Token desain dan komponen |

---

## 15. Glosarium

| Istilah | Arti |
|---|---|
| **Tenant / organisasi** | Satu perusahaan di dalam 670Biz; datanya terpisah dari organisasi lain |
| **Double-entry** | Setiap transaksi dicatat sebagai debit dan kredit yang selalu seimbang |
| **Jurnal pembalik (reversal)** | Jurnal berlawanan yang membatalkan jurnal sebelumnya tanpa mengubahnya |
| **Periode fiskal** | Rentang pembukuan (bulan/tahun) yang dapat ditutup agar tidak bisa diubah |
| **AR / AP** | Piutang (Accounts Receivable) / Utang (Accounts Payable) |
| **COGS (HPP)** | Harga pokok penjualan |
| **Idempoten** | Mengulang permintaan yang sama tidak menghasilkan efek ganda |
| **Tautan bayar (pay link)** | Alamat publik per faktur untuk melihat dan membayar tanpa login |
| **Register / shift** | Mesin kasir dan sesi kerjanya pada POS |
| **Lead** | Calon pelanggan di dalam pipeline penjualan |
| **SLA** | Target waktu respons atau penyelesaian tiket |
| **Webhook** | Pesan otomatis dari sistem ke alamat Anda saat suatu peristiwa terjadi |
| **Kunci API** | Kredensial yang dipakai program lain untuk memanggil 670Biz |
| **White-label** | Hak mengganti merek 670Biz dengan merek Anda |
| **Self-hosted** | Dijalankan di server milik Anda sendiri |
| **Managed hosting** | Dijalankan dan dirawat oleh vendor |
| **Updates until** | Tanggal batas pembaruan; rilis setelahnya terkunci hingga perpanjangan |
| **Entitlement** | Hak mengunduh suatu rilis berdasarkan masa pembaruan lisensi |
