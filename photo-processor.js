/**
 * Pengolah foto di perangkat, dijalankan sebelum upload:
 *  1. Menambahkan BAGIAN TIMESTAMP di bawah foto (pita terpisah; isi foto tidak ditimpa)
 *     berisi nama kategori + waktu foto + nama PIC + "DSS Photo Repository".
 *  2. Mengompres menjadi JPEG berukuran maks. CFG.MAX_OUTPUT_BYTES (default 2 MB)
 *     dengan mempertahankan resolusi: kualitas JPEG diturunkan bertahap lebih dulu,
 *     resolusi baru dikecilkan bila kualitas minimum belum cukup.
 *
 * Waktu foto: EXIF DateTimeOriginal (JPEG) bila ada → lastModified file → waktu sekarang.
 * Bila browser tidak bisa membuka foto (mis. HEIC di Chrome Android), foto dikirim apa
 * adanya tanpa timestamp (backend tetap membuat salinan JPEG untuk Claude).
 */
(function () {
  'use strict';

  var CFG = window.DSS_CONFIG;
  var MAX_OUTPUT = CFG.MAX_OUTPUT_BYTES || 2000000;
  var QUALITY_STEPS = [0.92, 0.86, 0.8, 0.74];
  var SCALE_STEP = 0.85;
  // Batas area canvas di iOS Safari ±16,7 juta piksel (termasuk pita timestamp).
  var MAX_CANVAS_PIXELS = 16000000;
  var FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif';

  // ---------- waktu foto ----------
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function formatJakarta(date) {
    try {
      var parts = {};
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
      }).formatToParts(date).forEach(function (p) { parts[p.type] = p.value; });
      var hour = parts.hour === '24' ? '00' : parts.hour;
      return parts.day + '-' + parts.month + '-' + parts.year + ' ' + hour + ':' + parts.minute + ':' + parts.second;
    } catch (e) {
      return pad(date.getDate()) + '-' + pad(date.getMonth() + 1) + '-' + date.getFullYear() + ' ' +
        pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
    }
  }

  /** Baca DateTimeOriginal dari EXIF JPEG → "DD-MM-YYYY HH:MM:SS" atau null. */
  function readExifDate(blob) {
    return blob.slice(0, 256 * 1024).arrayBuffer().then(function (buf) {
      var v = new DataView(buf);
      if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null;
      var off = 2;
      while (off + 10 < v.byteLength) {
        var marker = v.getUint16(off);
        if ((marker & 0xff00) !== 0xff00) return null;
        var len = v.getUint16(off + 2);
        if (marker === 0xffe1 && v.getUint32(off + 4) === 0x45786966) return parseTiffDate(v, off + 10);
        off += 2 + len;
      }
      return null;
    }).catch(function () { return null; });
  }

  function parseTiffDate(v, start) {
    try {
      var le = v.getUint16(start) === 0x4949;
      var u16 = function (o) { return v.getUint16(start + o, le); };
      var u32 = function (o) { return v.getUint32(start + o, le); };
      var readIfd = function (ifdOff) {
        var n = u16(ifdOff), entries = {};
        for (var i = 0; i < n; i++) {
          var e = ifdOff + 2 + i * 12;
          entries[u16(e)] = { count: u32(e + 4), valOff: e + 8 };
        }
        return entries;
      };
      var str = function (ent) {
        var o = ent.count > 4 ? u32(ent.valOff) : ent.valOff;
        var s = '';
        for (var i = 0; i < ent.count - 1; i++) s += String.fromCharCode(v.getUint8(start + o + i));
        return s;
      };
      var ifd0 = readIfd(u32(4));
      var dt = null;
      if (ifd0[0x8769]) {
        var exif = readIfd(u32(ifd0[0x8769].valOff));
        if (exif[0x9003]) dt = str(exif[0x9003]);
      }
      if (!dt && ifd0[0x0132]) dt = str(ifd0[0x0132]);
      var m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(dt || '');
      return m ? m[3] + '-' + m[2] + '-' + m[1] + ' ' + m[4] + ':' + m[5] + ':' + m[6] : null;
    } catch (e) {
      return null;
    }
  }

  function photoTime(blob, lastModified) {
    return readExifDate(blob).then(function (exif) {
      if (exif) return exif;
      var t = Number(lastModified);
      return formatJakarta(t > 0 ? new Date(t) : new Date());
    });
  }

  // ---------- gambar ----------
  function loadImage(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Format foto tidak bisa dibuka browser')); };
      img.src = url; // browser modern otomatis memutar sesuai orientasi EXIF
    });
  }

  function toJpeg(canvas, quality) {
    return new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', quality); });
  }

  function drawStamped(img, scale, category, pic, timeText) {
    var w = Math.max(1, Math.round(img.naturalWidth * scale));
    var h = Math.max(1, Math.round(img.naturalHeight * scale));
    var band = Math.max(64, Math.round(Math.min(w, h) * 0.08));
    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h + band;
    var ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);

    // Pita timestamp di BAWAH foto (bukan menimpa foto).
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, h, w, band);
    var padX = Math.round(band * 0.28);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 ' + Math.round(band * 0.34) + 'px ' + FONT;
    ctx.fillText(category, padX, h + band * 0.46, w * 0.6);
    ctx.font = '400 ' + Math.round(band * 0.25) + 'px ' + FONT;
    ctx.fillText(timeText + ' WIB', padX, h + band * 0.82, w * 0.6);
    ctx.textAlign = 'right';
    if (pic) {
      ctx.fillStyle = '#ffffff';
      ctx.font = '600 ' + Math.round(band * 0.25) + 'px ' + FONT;
      ctx.fillText('PIC: ' + pic, w - padX, h + band * 0.46, w * 0.36);
    }
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '500 ' + Math.round(band * 0.22) + 'px ' + FONT;
    ctx.fillText('DSS Photo Repository', w - padX, h + band * 0.82, w * 0.36);
    return canvas;
  }

  /**
   * Hasil: { blob, mime, stamped, timeText, width, height, scale }.
   * Melempar error hanya bila foto tidak bisa dibuka (pemanggil memakai file asli).
   */
  async function processPhoto(blob, opts) {
    var timeText = await photoTime(blob, opts.lastModified);
    var img = await loadImage(blob);
    var area = img.naturalWidth * img.naturalHeight * 1.1;
    var scale = Math.min(1, Math.sqrt(MAX_CANVAS_PIXELS / area));
    var best = null;
    for (var round = 0; round < 6; round++) {
      var canvas = drawStamped(img, scale, opts.category, opts.pic, timeText);
      for (var i = 0; i < QUALITY_STEPS.length; i++) {
        var out = await toJpeg(canvas, QUALITY_STEPS[i]);
        if (!out) break;
        best = { blob: out, mime: 'image/jpeg', stamped: true, timeText: timeText,
          width: canvas.width, height: canvas.height, scale: scale, quality: QUALITY_STEPS[i] };
        if (out.size <= MAX_OUTPUT) break;
      }
      canvas.width = canvas.height = 0; // bebaskan memori (penting di iPhone)
      if (best && best.blob.size <= MAX_OUTPUT) return best;
      scale *= SCALE_STEP;
    }
    if (!best) throw new Error('Browser gagal mengompres foto');
    return best; // sangat jarang: tetap di atas batas setelah 6 putaran
  }

  // Proses satu foto dalam satu waktu (hemat memori di HP).
  var chain = Promise.resolve();
  function processSequential(blob, opts) {
    var p = chain.then(function () { return processPhoto(blob, opts); });
    chain = p.catch(function () {});
    return p;
  }

  window.DSSPhoto = { process: processSequential, formatJakarta: formatJakarta, readExifDate: readExifDate };
})();
