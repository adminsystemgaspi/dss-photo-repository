# DSS Photo Repository — Frontend

Halaman upload foto (HTML/CSS/JS murni, tanpa framework) yang di-hosting di GitHub Pages.
Backend: [dss-photo-repository-backend](https://github.com/adminsystemgaspi/dss-photo-repository-backend) (Google Apps Script).

```
index.html   Struktur halaman
style.css    Tampilan mobile-first
app.js       Login petugas, pilih jenis laporan, antrean, pratinjau, upload, retry
admin.html   Halaman superadmin (akun, jenis laporan, hapus foto)
admin.js     Logika halaman superadmin
common.js    Fungsi bersama: komunikasi backend, sesi login, toast, dialog
photo-processor.js  Timestamp + kompresi foto di perangkat sebelum upload
config.js    ⚙️  API_URL Apps Script + batas (tanpa rahasia)
.nojekyll    Sajikan file apa adanya di GitHub Pages
```

## Halaman & link

| Halaman | Link | Untuk |
|---|---|---|
| Upload | `https://adminsystemgaspi.github.io/dss-photo-repository/` | Petugas: login, pilih jenis laporan, upload |
| Upload + jenis laporan terpilih | `…/?category=DCS` (dst.) | Link QR per lokasi; jenis laporan langsung terpilih |
| Superadmin | `https://adminsystemgaspi.github.io/dss-photo-repository/admin.html` | Kelola akun, akses, jenis laporan, hapus foto |

Semua kolom password punya tombol mata untuk melihat isinya. Menu akun (klik nama di kanan atas) berisi
**Ganti password** (password lama → password baru; atau kode OTP ke email bila lupa password lama) dan **Keluar**. Lupa password: tautan **"Lupa password?"** di form
login → kode OTP dikirim ke email akun (diisi superadmin) → masukkan kode + password baru.

Jenis laporan bisa bercabang (diatur superadmin, maks. 3 tingkat). Dropdown dikelompokkan per jenis laporan dan
hanya berisi cabang paling ujung, misalnya grup **DCS** → "Area Produksi › Line 1".

Petugas login sekali (sesi 12 jam), lalu memilih jenis laporan dari dropdown yang hanya berisi jenis laporan yang
diizinkan untuk akunnya. Link QR lama (`?category=…`) tetap berfungsi. Semua pemeriksaan akses dilakukan di backend.

## Deployment GitHub Pages

1. Isi `API_URL` di `config.js` dengan Web App URL Apps Script (berakhiran `/exec`), commit ke `main`.
2. Repo → **Settings → Pages** → Source: **Deploy from a branch**, Branch: **main** / **(root)** → Save.
3. Tunggu ±1 menit, buka `https://adminsystemgaspi.github.io/dss-photo-repository/` — harus muncul form login.

## Nama PIC

Nama PIC = nama akun yang login (diatur superadmin). Nama ini tercetak di pita timestamp dan dicatat di Upload Log.

## Timestamp & kompresi foto

Sebelum dikirim, setiap foto diolah di HP:

- **Bagian timestamp terpisah** ditambahkan di **bawah** foto (pita gelap). Isi foto tidak tertutup apa pun.
  Isinya: nama kategori (mis. *Refilling*), waktu foto `DD-MM-YYYY HH:MM:SS WIB`, nama PIC, dan *DSS Photo Repository*.
- **Waktu foto** diambil dari data EXIF kamera (waktu pemotretan asli). Bila tidak ada, dipakai waktu file atau
  waktu saat upload.
- **Kompresi maks. 2 MB** (`MAX_OUTPUT_BYTES` di `config.js`). Resolusi dipertahankan; yang diturunkan lebih dulu
  adalah kualitas JPEG (0,92 → 0,74). Resolusi baru dikecilkan bertahap bila masih di atas 2 MB (sangat jarang untuk
  foto biasa). Hasil uji foto 12 MP: ±1,8 MB pada resolusi penuh, teks kecil tetap terbaca.
- Foto yang disimpan di Drive adalah hasil olahan ini (JPEG), bukan file asli.
- Bila browser tidak bisa membuka foto (mis. HEIC di Chrome Android), foto dikirim apa adanya **tanpa timestamp**
  dan statusnya tampil "Tersimpan (tanpa timestamp)".
- Foto diproses satu per satu agar hemat memori; upload tetap maks. 3 bersamaan.

## Fitur

- Tombol **Ambil Foto** (kamera belakang, `capture="environment"`) dan **Pilih dari Galeri** (banyak foto sekaligus).
- Pratinjau semua foto, hapus dari antrean, jumlah foto.
- Upload per foto, maks 3 bersamaan; progress keseluruhan + status per foto; retry otomatis 2× untuk error sementara.
- Tombol **Ulangi yang gagal** hanya mengirim foto gagal; foto yang sudah berhasil tidak dikirim ulang
  (Upload ID yang sama juga mencegah duplikasi di backend).
- Antrean disimpan di IndexedDB: bila halaman tertutup sebelum upload selesai, foto dipulihkan saat dibuka lagi.
- Validasi tipe (JPG/PNG/HEIC/HEIF/WEBP) dan ukuran foto asli (≤ 20 MB) di perangkat; diulang di backend.
- Notifikasi berupa toast/modal, bukan `alert()`.

## Menguji dari HP

**Android (Chrome)** dan **iPhone (Safari)**, ulangi untuk keduanya:

1. Scan QR (atau buka link) → login → jenis laporan terpilih sesuai QR (atau pilih dari dropdown).
2. **Ambil Foto** → kamera belakang terbuka → ambil 2–3 foto (tekan tombol lagi untuk tiap foto).
3. **Pilih dari Galeri** → pilih ±10 foto sekaligus → pratinjau muncul. Hapus satu foto dengan ×.
4. **Upload** → status per foto berubah "Mengirim…" → "✓ Tersimpan".
5. Uji gagal: aktifkan **mode pesawat** di tengah upload → foto yang sedang dikirim gagal → matikan mode pesawat →
   **Ulangi yang gagal** → semua tersimpan, tanpa duplikat di Drive.
6. Uji pemulihan: pilih foto, tutup tab sebelum upload, buka link lagi → foto muncul kembali di antrean.
7. Cek Drive: `Jenis/DD-MM-YYYY/HH.00/[Cabang 2]/` berisi foto dengan pita timestamp di bawahnya, ukuran ≤ 2 MB;
   cek Upload Log di spreadsheet.
8. Uji link salah: ubah `category=` menjadi nilai lain → muncul pesan error, tombol upload tidak ada.

Catatan iPhone: saat memilih dari galeri, iOS biasanya mengirim JPEG (konversi otomatis dari HEIC). Bila file HEIC
tetap terkirim, backend menyimpan aslinya dan membuat salinan JPEG untuk Claude.

## Uji otomatis

Lihat `tests/` di repo backend: uji browser Chromium dengan emulasi Pixel 7 & iPhone 13 terhadap server lokal yang
meniru Apps Script (redirect 302 + CORS, tanpa preflight). Safari/WebKit asli belum diuji otomatis — lakukan langkah di atas.
