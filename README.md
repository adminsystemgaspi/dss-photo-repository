# DSS Photo Repository — Frontend

Halaman upload foto (HTML/CSS/JS murni, tanpa framework) yang di-hosting di GitHub Pages.
Backend: [dss-photo-repository-backend](https://github.com/adminsystemgaspi/dss-photo-repository-backend) (Google Apps Script).

```
index.html   Struktur halaman
style.css    Tampilan mobile-first
app.js       Antrean, pratinjau, upload, retry, notifikasi
config.js    ⚙️  API_URL Apps Script + batas (tanpa rahasia)
.nojekyll    Sajikan file apa adanya di GitHub Pages
```

## Satu aplikasi, empat link QR

Kategori diambil dari parameter `category`; access key dari parameter `key` (dibuat oleh `setup()` di backend):

```
https://adminsystemgaspi.github.io/dss-photo-repository/?category=DCS&key=KEY
https://adminsystemgaspi.github.io/dss-photo-repository/?category=Refilling&key=KEY
https://adminsystemgaspi.github.io/dss-photo-repository/?category=QA-QC%20Report&key=KEY
https://adminsystemgaspi.github.io/dss-photo-repository/?category=Logistic%20Report&key=KEY
```

Jalankan `showQrLinks()` di editor Apps Script untuk mendapatkan link lengkap. Setelah dibuka, key disimpan di
perangkat dan dihapus dari address bar. Kategori divalidasi ulang di backend (whitelist); parameter URL bukan autentikasi.

## Deployment GitHub Pages

1. Isi `API_URL` di `config.js` dengan Web App URL Apps Script (berakhiran `/exec`), commit ke `main`.
2. Repo → **Settings → Pages** → Source: **Deploy from a branch**, Branch: **main** / **(root)** → Save.
3. Tunggu ±1 menit, buka `https://adminsystemgaspi.github.io/dss-photo-repository/?category=DCS` — harus muncul
   pesan "Link tidak lengkap" (normal tanpa key). Buka dengan link QR lengkap untuk upload.

## Fitur

- Tombol **Ambil Foto** (kamera belakang, `capture="environment"`) dan **Pilih dari Galeri** (banyak foto sekaligus).
- Pratinjau semua foto, hapus dari antrean, jumlah foto.
- Upload per foto, maks 3 bersamaan; progress keseluruhan + status per foto; retry otomatis 2× untuk error sementara.
- Tombol **Ulangi yang gagal** hanya mengirim foto gagal; foto yang sudah berhasil tidak dikirim ulang
  (Upload ID yang sama juga mencegah duplikasi di backend).
- Antrean disimpan di IndexedDB: bila halaman tertutup sebelum upload selesai, foto dipulihkan saat dibuka lagi.
- Validasi tipe (JPG/PNG/HEIC/HEIF/WEBP) dan ukuran (≤ 20 MB) di perangkat; diulang di backend.
- Notifikasi berupa toast/modal, bukan `alert()`.

## Menguji dari HP

**Android (Chrome)** dan **iPhone (Safari)**, ulangi untuk keduanya:

1. Scan QR (atau buka link) → nama kategori tampil besar, key hilang dari address bar.
2. **Ambil Foto** → kamera belakang terbuka → ambil 2–3 foto (tekan tombol lagi untuk tiap foto).
3. **Pilih dari Galeri** → pilih ±10 foto sekaligus → pratinjau muncul. Hapus satu foto dengan ×.
4. **Upload** → status per foto berubah "Mengirim…" → "✓ Tersimpan".
5. Uji gagal: aktifkan **mode pesawat** di tengah upload → foto yang sedang dikirim gagal → matikan mode pesawat →
   **Ulangi yang gagal** → semua tersimpan, tanpa duplikat di Drive.
6. Uji pemulihan: pilih foto, tutup tab sebelum upload, buka link lagi → foto muncul kembali di antrean.
7. Cek Drive: `Kategori/DD-MM-YYYY/HH.00/Photos/` berisi foto; cek Upload Log di spreadsheet.
8. Uji link salah: ubah `category=` menjadi nilai lain → muncul pesan error, tombol upload tidak ada.

Catatan iPhone: saat memilih dari galeri, iOS biasanya mengirim JPEG (konversi otomatis dari HEIC). Bila file HEIC
tetap terkirim, backend menyimpan aslinya dan membuat salinan JPEG untuk Claude.

## Uji otomatis

Lihat `tests/` di repo backend: uji browser Chromium dengan emulasi Pixel 7 & iPhone 13 terhadap server lokal yang
meniru Apps Script (redirect 302 + CORS, tanpa preflight). Safari/WebKit asli belum diuji otomatis — lakukan langkah di atas.
