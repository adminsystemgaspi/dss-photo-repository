/**
 * DSS Photo Repository — frontend.
 *
 * Alur: pilih foto → antrean + pratinjau → upload per foto (maks CONCURRENCY bersamaan)
 * → status per foto → retry hanya yang gagal.
 *
 * Catatan teknis komunikasi ke Apps Script:
 * - POST dengan Content-Type text/plain agar menjadi "simple request" (tanpa preflight
 *   OPTIONS, yang tidak didukung Apps Script). Apps Script membalas 302 → googleusercontent
 *   yang mengirim header CORS; fetch() mengikuti redirect secara otomatis.
 * - XMLHttpRequest dengan listener upload.onprogress akan memicu preflight sehingga GAGAL ke
 *   Apps Script. Karena itu progress per foto ditampilkan per tahap (membaca → mengirim →
 *   tersimpan), sedangkan progress keseluruhan dihitung dari jumlah foto selesai.
 * - Setiap foto punya Upload ID unik (idempotency key) yang dipakai ulang saat retry,
 *   sehingga backend tidak pernah menyimpan foto yang sama dua kali.
 * - Antrean disimpan di IndexedDB sampai foto berhasil, jadi foto tidak hilang bila
 *   halaman tertutup/ter-reload sebelum upload selesai.
 */
(function () {
  'use strict';

  var CFG = window.DSS_CONFIG;
  var MAX_BYTES = CFG.MAX_FILE_MB * 1024 * 1024;
  var MIME_BY_EXT = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', heif: 'image/heif', webp: 'image/webp' };
  var ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/heic', 'image/heif', 'image/webp'];
  var FATAL_CODES = ['INVALID_CATEGORY'];
  var REPORT_AFTER_FAILED_RUNS = 2;

  var state = {
    category: null,
    pic: '',
    pics: null,
    deviceId: null,
    items: [],
    running: false,
    abort: false,
    run: { total: 0, finished: 0 }
  };
  var elements = {}; // item.id → <li>

  function $(id) { return document.getElementById(id); }

  // ---------- util ----------
  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* mode privat */ } }
  };

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  function getDeviceId() {
    var id = store.get('dss_device_id');
    if (!id) { id = 'dev-' + uuid(); store.set('dss_device_id', id); }
    return id;
  }

  function detectMime(file) {
    var type = (file.type || '').toLowerCase();
    if (type === 'image/jpg') type = 'image/jpeg';
    if (ALLOWED_MIME.indexOf(type) >= 0) return type;
    var ext = (file.name || '').split('.').pop().toLowerCase();
    return MIME_BY_EXT[ext] || null;
  }

  function formatSize(bytes) {
    return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function readBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var s = String(reader.result);
        resolve(s.slice(s.indexOf(',') + 1));
      };
      reader.onerror = function () { reject(new Error('Foto tidak dapat dibaca dari perangkat.')); };
      reader.readAsDataURL(blob);
    });
  }

  // ---------- UI helpers ----------
  function toast(message, kind) {
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = message;
    $('toasts').appendChild(el);
    setTimeout(function () { el.remove(); }, kind === 'bad' ? 6000 : 3500);
  }

  function confirmModal(title, text, okLabel) {
    return new Promise(function (resolve) {
      $('modalTitle').textContent = title;
      $('modalText').textContent = text;
      $('modalOk').textContent = okLabel || 'Ya';
      $('modal').hidden = false;
      function done(v) {
        $('modal').hidden = true;
        $('modalOk').onclick = $('modalCancel').onclick = null;
        resolve(v);
      }
      $('modalOk').onclick = function () { done(true); };
      $('modalCancel').onclick = function () { done(false); };
    });
  }

  function showError(title, text) {
    $('errorTitle').textContent = title;
    $('errorText').textContent = text;
    $('errorCard').hidden = false;
    $('uploader').hidden = true;
    $('actionbar').hidden = true;
    $('instruction').hidden = true;
  }

  // ---------- IndexedDB (antrean tahan reload) ----------
  var db = (function () {
    var dbPromise = null;
    function open() {
      if (!window.indexedDB) return Promise.reject(new Error('IndexedDB tidak tersedia'));
      if (!dbPromise) {
        dbPromise = new Promise(function (resolve, reject) {
          var req = indexedDB.open('dss-photo-queue', 1);
          req.onupgradeneeded = function () { req.result.createObjectStore('items', { keyPath: 'id' }); };
          req.onsuccess = function () { resolve(req.result); };
          req.onerror = function () { reject(req.error); };
        });
      }
      return dbPromise;
    }
    function tx(mode, fn) {
      return open().then(function (d) {
        return new Promise(function (resolve, reject) {
          var t = d.transaction('items', mode);
          var result = fn(t.objectStore('items'));
          t.oncomplete = function () { resolve(result && result.result); };
          t.onerror = function () { reject(t.error); };
        });
      });
    }
    return {
      put: function (rec) { return tx('readwrite', function (s) { s.put(rec); }).catch(function () {}); },
      del: function (id) { return tx('readwrite', function (s) { s.delete(id); }).catch(function () {}); },
      all: function () { return tx('readonly', function (s) { return s.getAll(); }).catch(function () { return []; }); }
    };
  })();

  // ---------- antrean ----------
  function addFiles(fileList) {
    var rejected = [];
    var added = 0;
    Array.prototype.forEach.call(fileList, function (file) {
      var mime = detectMime(file);
      if (!mime) { rejected.push(file.name + ' (format tidak didukung)'); return; }
      if (!file.size) { rejected.push(file.name + ' (file kosong)'); return; }
      if (file.size > MAX_BYTES) { rejected.push(file.name + ' (lebih dari ' + CFG.MAX_FILE_MB + ' MB)'); return; }
      var dup = state.items.some(function (it) {
        return it.name === file.name && it.size === file.size && it.lastModified === file.lastModified && it.status !== 'done';
      });
      if (dup) return;
      var item = {
        id: uuid(), blob: file, name: file.name || 'foto.jpg', mime: mime, size: file.size,
        lastModified: file.lastModified, status: 'queued', stage: 'Menunggu', error: '', failedRuns: 0, reported: false
      };
      state.items.push(item);
      db.put({ id: item.id, category: state.category, blob: file, name: item.name, mime: mime, size: item.size, lastModified: item.lastModified, addedAt: Date.now() });
      added++;
    });
    if (rejected.length) toast('Tidak ditambahkan: ' + rejected.join(', '), 'bad');
    if (added) $('resultCard').hidden = true;
    renderAll();
  }

  function removeItem(item) {
    if (item.status === 'uploading') return;
    state.items = state.items.filter(function (it) { return it !== item; });
    var el = elements[item.id];
    if (el) { if (el._url) URL.revokeObjectURL(el._url); el.remove(); delete elements[item.id]; }
    db.del(item.id);
    renderAll();
  }

  function itemElement(item) {
    var li = elements[item.id];
    if (li) return li;
    li = document.createElement('li');
    li.className = 'item';
    var img = document.createElement('img');
    img.alt = item.name;
    img.loading = 'lazy';
    img.decoding = 'async';
    li._url = URL.createObjectURL(item.blob);
    img.onerror = function () {
      img.remove();
      var ph = document.createElement('div');
      ph.className = 'placeholder';
      ph.textContent = item.name + ' · ' + formatSize(item.size);
      li.insertBefore(ph, li.firstChild);
    };
    img.src = li._url;
    var rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'remove';
    rm.setAttribute('aria-label', 'Hapus ' + item.name + ' dari antrean');
    rm.textContent = '×';
    rm.onclick = function () { removeItem(item); };
    var status = document.createElement('div');
    status.className = 'status';
    var bar = document.createElement('div');
    bar.className = 'bar';
    li.appendChild(img); li.appendChild(rm); li.appendChild(status); li.appendChild(bar);
    elements[item.id] = li;
    $('grid').appendChild(li);
    return li;
  }

  function renderItem(item) {
    var li = itemElement(item);
    li.className = 'item ' + item.status;
    var label = item.status === 'done' ? (item.stampedOk === false ? '✓ Tersimpan (tanpa timestamp)' : '✓ Tersimpan')
      : item.status === 'failed' ? '✕ ' + (item.error || 'Gagal')
      : item.status === 'uploading' ? item.stage
      : formatSize(item.size);
    li.querySelector('.status').textContent = label;
    li.querySelector('.status').title = item.error || '';
    li.querySelector('.remove').hidden = item.status === 'uploading' || item.status === 'done';
  }

  function counts() {
    var c = { queued: 0, uploading: 0, done: 0, failed: 0 };
    state.items.forEach(function (it) { c[it.status]++; });
    return c;
  }

  function renderAll() {
    state.items.forEach(renderItem);
    var c = counts();
    var pending = c.queued + c.failed;
    $('queueCount').textContent = state.items.length
      ? (pending + c.uploading ? (pending + c.uploading) + ' foto akan di-upload' + (c.done ? ' · ' : '') : '') + (c.done ? c.done + ' tersimpan' : '')
      : 'Belum ada foto';
    $('clearBtn').hidden = !state.items.length || state.running;
    var btn = $('uploadBtn');
    btn.disabled = state.running || pending === 0 || !state.pic;
    $('picSelect').disabled = state.running || !state.pics || !state.pics.length;
    if (state.running) {
      btn.innerHTML = '<span class="spinner" aria-hidden="true"></span> Mengupload…';
    } else {
      btn.textContent = pending ? 'Upload ' + pending + ' Foto' : 'Upload Foto';
    }
    updateProgress();
  }

  function updateProgress() {
    var run = state.run;
    var pct = run.total ? Math.round(run.finished / run.total * 100) : 0;
    $('overallBar').style.width = (state.running || run.total ? pct : 0) + '%';
    var c = counts();
    if (state.running) {
      $('progressText').textContent = run.finished + ' / ' + run.total + ' selesai (' + pct + '%)';
    } else if (state.items.length && !state.pic) {
      $('progressText').textContent = 'Pilih nama PIC terlebih dahulu';
    } else if (run.total) {
      $('progressText').textContent = c.failed ? c.failed + ' foto gagal' : 'Semua foto tersimpan';
    } else {
      $('progressText').textContent = state.items.length ? 'Siap di-upload' : 'Pilih foto terlebih dahulu';
    }
  }

  function showResults() {
    var c = counts();
    $('okCount').textContent = c.done;
    $('failCount').textContent = c.failed;
    $('retryBtn').hidden = c.failed === 0;
    $('doneBtn').hidden = c.done === 0 || c.failed > 0 || c.queued > 0;
    $('resultCard').hidden = false;
    $('resultCard').scrollIntoView({ block: 'center' });
    if (c.failed) toast(c.failed + ' foto gagal di-upload. Tekan "Ulangi yang gagal".', 'bad');
    else if (c.done) toast('Semua foto berhasil di-upload.', 'ok');
  }

  // ---------- komunikasi backend ----------
  function postJson(body) {
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, CFG.REQUEST_TIMEOUT_MS);
    return fetch(CFG.API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
      redirect: 'follow',
      credentials: 'omit',
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (r) {
      return r.text().then(function (text) {
        try { return JSON.parse(text); } catch (e) {
          return { ok: false, code: 'BAD_RESPONSE', retryable: true, message: 'Respons server tidak valid (HTTP ' + r.status + ')' };
        }
      });
    }).catch(function (e) {
      var timeout = e && e.name === 'AbortError';
      return { ok: false, code: timeout ? 'TIMEOUT' : 'NETWORK', retryable: true,
        message: timeout ? 'Waktu habis — koneksi lambat' : 'Koneksi terputus' };
    }).then(function (res) { clearTimeout(timer); return res; });
  }

  function setPicHint(text, withRetry) {
    var hint = $('picHint');
    hint.textContent = text || '';
    if (withRetry) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'link-btn';
      b.style.color = 'var(--primary)';
      b.textContent = ' Coba lagi';
      b.onclick = function () { setPicHint('Memuat…'); ping(); };
      hint.appendChild(b);
    }
  }

  function fillPicSelect(names) {
    var sel = $('picSelect');
    var saved = store.get('dss_pic:' + state.category);
    var current = state.pic || saved;
    sel.innerHTML = '';
    var placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = names.length ? '— Pilih nama Anda —' : 'Belum ada nama untuk kategori ini';
    sel.appendChild(placeholder);
    names.forEach(function (n) {
      var o = document.createElement('option');
      o.value = n; o.textContent = n;
      sel.appendChild(o);
    });
    state.pics = names;
    state.pic = names.indexOf(current) >= 0 ? current : '';
    sel.value = state.pic;
    setPicHint(names.length ? '' : 'Belum ada nama PIC untuk kategori ini. Hubungi admin.');
    renderAll();
  }

  function ping() {
    var url = CFG.API_URL + '?action=ping&category=' + encodeURIComponent(state.category);
    return fetch(url, { credentials: 'omit', redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (!res.categoryValid) { showError('Kategori tidak valid', 'Kategori "' + state.category + '" tidak dikenali server.'); return; }
        fillPicSelect(res.pics || []);
      })
      .catch(function () {
        $('picSelect').innerHTML = '<option value="">Daftar nama gagal dimuat</option>';
        setPicHint('Periksa koneksi internet. Foto tetap aman di antrean.', true);
      });
  }

  function onPicChange() {
    state.pic = $('picSelect').value;
    store.set('dss_pic:' + state.category, state.pic);
    $('picSelect').parentNode.classList.remove('attention');
    // Foto yang belum terkirim diproses ulang agar nama PIC di pita timestamp ikut berubah.
    state.items.forEach(function (it) { if (it.status !== 'done') it.prepared = null; });
    renderAll();
  }

  async function uploadOne(item) {
    item.status = 'uploading';
    item.error = '';
    var last = null;
    // Tambah timestamp + kompres (sekali per foto; hasil dipakai ulang saat retry).
    if (!item.prepared) {
      item.stage = 'Menyiapkan…';
      renderAll();
      try {
        item.prepared = await window.DSSPhoto.process(item.blob, { category: state.category, pic: state.pic, lastModified: item.lastModified });
      } catch (e) {
        item.prepared = { blob: item.blob, mime: item.mime, stamped: false };
      }
    }
    var payload = item.prepared;
    for (var attempt = 0; attempt <= CFG.AUTO_RETRIES; attempt++) {
      if (state.abort) break;
      if (attempt > 0) {
        item.stage = 'Mencoba lagi (' + attempt + ')…';
        renderAll();
        await sleep(1500 * attempt * attempt + Math.random() * 1000);
      }
      item.stage = 'Membaca…';
      renderAll();
      var data;
      try {
        data = await readBase64(payload.blob);
      } catch (e) {
        last = { code: 'READ_ERROR', message: e.message, retryable: false };
        break;
      }
      item.stage = 'Mengirim…';
      renderAll();
      var res = await postJson({
        action: 'upload', category: state.category, pic: state.pic, uploadId: item.id,
        deviceId: state.deviceId, fileName: item.name, mimeType: payload.mime, size: payload.blob.size, data: data
      });
      data = null;
      if (res.ok) {
        item.status = 'done';
        item.fileId = res.fileId;
        item.stampedOk = payload.stamped;
        item.prepared = null; // bebaskan memori
        db.del(item.id);
        renderAll();
        return;
      }
      last = res;
      if (FATAL_CODES.indexOf(res.code) >= 0) { state.abort = 'fatal'; break; }
      if (res.code === 'INVALID_PIC') { state.abort = 'pic'; break; }
      if (!res.retryable) break;
    }
    item.status = 'failed';
    item.error = (last && last.message) || 'Gagal';
    item.failedRuns++;
    renderAll();
    if (last && FATAL_CODES.indexOf(last.code) >= 0) {
      showError('Kategori tidak valid', last.message || 'Scan ulang QR Code resmi.');
      return;
    }
    if (item.failedRuns >= REPORT_AFTER_FAILED_RUNS && !item.reported && last && last.code !== 'INVALID_PIC') {
      item.reported = true;
      postJson({
        action: 'reportFailure', category: state.category, pic: state.pic, uploadId: item.id,
        deviceId: state.deviceId, fileName: item.name,
        attempts: item.failedRuns * (CFG.AUTO_RETRIES + 1), error: item.error
      });
    }
  }

  async function startUpload(onlyFailed) {
    if (state.running) return;
    var targets = state.items.filter(function (it) {
      return onlyFailed ? it.status === 'failed' : (it.status === 'queued' || it.status === 'failed');
    });
    if (!targets.length) return;
    if (!state.pic) {
      toast('Pilih nama PIC terlebih dahulu.', 'bad');
      $('picSelect').parentNode.classList.add('attention');
      $('picSelect').focus();
      return;
    }
    if (!navigator.onLine) toast('Perangkat sedang offline. Upload tetap dicoba.', 'bad');
    targets.forEach(function (it) { it.status = 'queued'; it.error = ''; it.stage = 'Menunggu'; });
    state.running = true;
    state.abort = false;
    state.run = { total: targets.length, finished: 0 };
    $('resultCard').hidden = true;
    $('restoredNotice').hidden = true;
    $('toasts').innerHTML = '';
    renderAll();
    var queue = targets.slice();
    var workers = [];
    for (var w = 0; w < Math.min(CFG.CONCURRENCY, queue.length); w++) {
      workers.push((async function () {
        while (queue.length && !state.abort) {
          var item = queue.shift();
          if (state.items.indexOf(item) < 0) continue; // dihapus pengguna
          await uploadOne(item);
          state.run.finished++;
          updateProgress();
        }
      })());
    }
    await Promise.all(workers);
    state.running = false;
    renderAll();
    if (state.abort === 'pic') {
      toast('Nama PIC "' + state.pic + '" tidak lagi terdaftar. Pilih nama lagi lalu ulangi.', 'bad');
      state.pic = '';
      await ping();
      showResults();
      return;
    }
    if (!state.abort) showResults();
  }

  async function restoreQueue() {
    var records = await db.all();
    var mine = (records || []).filter(function (r) { return r.category === state.category && r.blob; });
    if (!mine.length) return;
    mine.sort(function (a, b) { return a.addedAt - b.addedAt; });
    mine.forEach(function (r) {
      state.items.push({
        id: r.id, blob: r.blob, name: r.name, mime: r.mime, size: r.size, lastModified: r.lastModified,
        status: 'queued', stage: 'Menunggu', error: '', failedRuns: 0, reported: false
      });
    });
    $('restoredNotice').textContent = mine.length + ' foto dari sesi sebelumnya belum ter-upload dan sudah dipulihkan ke antrean. Tekan Upload untuk melanjutkan.';
    $('restoredNotice').hidden = false;
    renderAll();
  }

  // ---------- init ----------
  function init() {
    var params = new URLSearchParams(location.search);
    var category = params.get('category');
    if (!category || CFG.CATEGORIES.indexOf(category) < 0) {
      $('categoryName').textContent = '—';
      showError('Kategori tidak valid', 'Link tidak memiliki kategori yang benar. Scan ulang QR Code resmi.');
      return;
    }
    state.category = category;
    $('categoryName').textContent = category;
    document.title = category + ' · DSS Photo Repository';

    if (!CFG.API_URL || CFG.API_URL.indexOf('PASTE_') === 0) {
      showError('Belum dikonfigurasi', 'URL backend belum diisi di config.js. Hubungi admin.');
      return;
    }
    state.deviceId = getDeviceId();
    $('uploader').hidden = false;
    $('actionbar').hidden = false;

    $('cameraInput').addEventListener('change', function (e) { addFiles(e.target.files); e.target.value = ''; });
    $('galleryInput').addEventListener('change', function (e) { addFiles(e.target.files); e.target.value = ''; });
    $('uploadBtn').addEventListener('click', function () { startUpload(false); });
    $('picSelect').addEventListener('change', onPicChange);
    $('retryBtn').addEventListener('click', function () { startUpload(true); });
    $('doneBtn').addEventListener('click', function () {
      state.items.filter(function (it) { return it.status === 'done'; }).forEach(removeItem);
      state.run = { total: 0, finished: 0 };
      $('resultCard').hidden = true;
      $('restoredNotice').hidden = true;
      renderAll();
    });
    $('clearBtn').addEventListener('click', async function () {
      var c = counts();
      if (c.queued + c.failed > 0) {
        var ok = await confirmModal('Hapus semua foto?', (c.queued + c.failed) + ' foto belum ter-upload akan dihapus dari antrean. Foto di galeri tidak terpengaruh.', 'Hapus');
        if (!ok) return;
      }
      state.items.slice().forEach(removeItem);
      state.run = { total: 0, finished: 0 };
      $('resultCard').hidden = true;
      $('restoredNotice').hidden = true;
      renderAll();
    });
    window.addEventListener('beforeunload', function (e) {
      var c = counts();
      if (state.running || c.queued + c.failed > 0) { e.preventDefault(); e.returnValue = ''; }
    });

    renderAll();
    restoreQueue();
    ping();
  }

  init();
})();
