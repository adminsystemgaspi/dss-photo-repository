/**
 * Konfigurasi frontend DSS Photo Repository.
 * TIDAK berisi rahasia. Kategori ditentukan oleh link QR (?category=...).
 */
window.DSS_CONFIG = {
  // URL Web App Apps Script (berakhiran /exec). Ganti setelah deploy backend.
  API_URL: 'https://script.google.com/macros/s/AKfycbyBItZAL7_so6__ytpHE69B6HfzTGHMi40VF6JpvfFRcgUg_1Kdo_HCGjR3MZPNIDwedw/exec',

  // Whitelist kategori — harus sama dengan CATEGORIES di backend Config.gs.
  CATEGORIES: ['DCS', 'Refilling', 'QA-QC Report', 'Logistic Report'],

  // Batas ukuran foto ASLI yang boleh dipilih (MB) — samakan dengan MAX_FILE_MB di backend.
  MAX_FILE_MB: 20,

  // Ukuran maksimal foto setelah diberi timestamp & dikompres (byte). 2.000.000 = 2 MB.
  MAX_OUTPUT_BYTES: 2000000,

  // Jumlah upload bersamaan per perangkat.
  CONCURRENCY: 3,

  // Percobaan otomatis per foto sebelum ditandai gagal (untuk error sementara).
  AUTO_RETRIES: 2,

  // Batas waktu satu request upload (ms).
  REQUEST_TIMEOUT_MS: 180000
};
