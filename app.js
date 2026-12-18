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
  var REPORT_AFTER_FAILED_RUNS = 2;

  var state = {
    token: null,
    user: null,          // { username, name, role }
    categories: [],      // jenis laporan yang boleh dipilih akun ini
    category: '',        // jenis laporan terpilih
    deviceId: null,
    items: [],
    running: false,
    abort: false,
    run: { total: 0, finished: 0 }
  };
  var elements = {}; // item.id → <li>

  var $ = window.DSS.$;

  // ---------- util ----------
  var store = window.DSS.store;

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
  var toast = window.DSS.toast;
  var confirmModal = window.DSS.confirm;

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
    btn.disabled = state.running || pending === 0 || !state.category;
    $('categorySelect').disabled = state.running || !state.categories.length;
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
    } else if (state.items.length && !state.category) {
      $('progressText').textContent = 'Pilih jenis laporan terlebih dahulu';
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
  var postJson = window.DSS.api;

  // ---------- sesi login ----------
  function saveSession(token, expiresAt) {
    state.token = token;
    window.DSS.session.save(token, expiresAt);
  }

  function clearSession() {
    state.token = null;
    state.user = null;
    window.DSS.session.clear();
  }

  function showLogin(message) {
    $('loginCard').hidden = false;
    $('uploader').hidden = true;
    $('actionbar').hidden = true;
    $('userBox').hidden = true;
    $('loginError').textContent = message || '';
    setTimeout(function () { $('loginUser').focus(); }, 50);
  }

  /** Tampilkan halaman upload untuk akun yang sudah login. */
  function applySession(res) {
    state.user = res.user;
    window.DSS.user = res.user;
    state.categories = res.categories || [];
    $('loginCard').hidden = true;
    $('errorCard').hidden = true;
    $('uploader').hidden = false;
    $('actionbar').hidden = false;
    $('userBox').hidden = false;
    $('userName').textContent = res.user.name;
    $('adminLink').hidden = res.user.role !== 'superadmin';
    fillCategorySelect();
  }

  function fillCategorySelect() {
    var sel = $('categorySelect');
    var fromUrl = new URLSearchParams(location.search).get('category');
    var last = store.get('dss_last_category');
    var wanted = state.category || fromUrl || last;
    sel.innerHTML = '';
    var placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = state.categories.length ? '— Pilih jenis laporan —' : 'Belum ada jenis laporan untuk akun ini';
    sel.appendChild(placeholder);
    // Dikelompokkan per jenis laporan utama. Nilai = jalur ("DCS/Area Produksi/Line 1").
    var groups = {};
    state.categories.forEach(function (path) {
      var parts = path.split('/');
      var o = document.createElement('option');
      o.value = path;
      if (parts.length === 1) { o.textContent = path; sel.appendChild(o); return; }
      o.textContent = parts.slice(1).join(' › ');
      if (!groups[parts[0]]) {
        groups[parts[0]] = document.createElement('optgroup');
        groups[parts[0]].label = parts[0];
        sel.appendChild(groups[parts[0]]);
      }
      groups[parts[0]].appendChild(o);
    });
    if (state.categories.length === 1) wanted = state.categories[0];
    state.category = state.categories.indexOf(wanted) >= 0 ? wanted : '';
    sel.value = state.category;
    $('categoryHint').textContent = state.categories.length ? '' : 'Hubungi superadmin untuk mendapatkan akses jenis laporan.';
    document.title = (state.category ? displayCategory(state.category) + ' · ' : '') + 'DSS Photo Repository';
    renderAll();
  }

  /** "DCS/Area Produksi/Line 1" → "DCS › Area Produksi › Line 1" */
  function displayCategory(path) { return String(path || '').split('/').join(' › '); }

  function onCategoryChange() {
    state.category = $('categorySelect').value;
    store.set('dss_last_category', state.category);
    $('categorySelect').parentNode.classList.remove('attention');
    document.title = (state.category ? displayCategory(state.category) + ' · ' : '') + 'DSS Photo Repository';
    // Foto yang belum terkirim diproses ulang agar jenis laporan di pita timestamp ikut berubah.
    state.items.forEach(function (it) { if (it.status !== 'done') it.prepared = null; });
    renderAll();
  }

  /** Muat ulang profil & daftar jenis laporan dari server (dipakai saat buka halaman). */
  function refreshMe() {
    return postJson({ action: 'me', token: state.token }).then(function (res) {
      if (res.ok) { applySession(res); return true; }
      if (res.code === 'INVALID_SESSION') {
        clearSession();
        showLogin('Sesi berakhir. Silakan login kembali.');
        return false;
      }
      $('loginCard').hidden = true;
      showError('Server belum terjangkau', 'Periksa koneksi internet lalu muat ulang halaman. Foto di antrean tetap aman.');
      return false;
    });
  }

  async function doLogin(ev) {
    ev.preventDefault();
    var username = $('loginUser').value.trim();
    var password = $('loginPass').value;
    if (!username || !password) { $('loginError').textContent = 'Isi username dan password.'; return; }
    $('loginBtn').disabled = true;
    $('loginBtn').textContent = 'Memeriksa…';
    $('loginError').textContent = '';
    var res = await postJson({ action: 'login', username: username, password: password });
    $('loginBtn').disabled = false;
    $('loginBtn').textContent = 'Masuk';
    if (!res.ok) { $('loginError').textContent = res.message || 'Login gagal.'; return; }
    $('loginPass').value = '';
    saveSession(res.token, res.expiresAt);
    applySession(res);
    if (counts().queued + counts().failed > 0) toast('Login berhasil. Foto di antrean siap di-upload.', 'ok');
  }

  async function doLogout() {
    if (state.running) { toast('Tunggu upload selesai sebelum keluar.', 'bad'); return; }
    var pending = counts().queued + counts().failed;
    var ok = await confirmModal('Keluar dari akun?',
      pending ? pending + ' foto yang belum ter-upload tetap tersimpan di perangkat ini dan bisa dikirim setelah login lagi.' : 'Anda perlu login lagi untuk upload foto.',
      'Keluar');
    if (!ok) return;
    clearSession();
    state.category = '';
    showLogin();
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
        item.prepared = await window.DSSPhoto.process(item.blob, { category: displayCategory(state.category), pic: state.user.name, lastModified: item.lastModified });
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
        action: 'upload', token: state.token, category: state.category, uploadId: item.id,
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
      if (res.code === 'INVALID_SESSION') { state.abort = 'session'; break; }
      if (res.code === 'NO_ACCESS') { state.abort = 'access'; break; }
      if (!res.retryable) break;
    }
    item.status = 'failed';
    item.error = (last && last.message) || 'Gagal';
    item.failedRuns++;
    renderAll();
    if (item.failedRuns >= REPORT_AFTER_FAILED_RUNS && !item.reported && last && !state.abort) {
      item.reported = true;
      postJson({
        action: 'reportFailure', token: state.token, category: state.category, uploadId: item.id,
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
    if (!state.category) {
      toast('Pilih jenis laporan terlebih dahulu.', 'bad');
      $('categorySelect').parentNode.classList.add('attention');
      $('categorySelect').focus();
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
    if (state.abort === 'session') {
      clearSession();
      showLogin('Sesi berakhir. Login kembali, lalu tekan Upload untuk melanjutkan. Foto di antrean tetap aman.');
      return;
    }
    if (state.abort === 'access') {
      toast('Jenis laporan "' + displayCategory(state.category) + '" tidak lagi tersedia untuk akun ini. Pilih jenis laporan lain lalu ulangi.', 'bad');
      state.category = '';
      await refreshMe();
      showResults();
      return;
    }
    showResults();
  }

  async function restoreQueue() {
    var records = await db.all();
    var mine = (records || []).filter(function (r) { return r.blob; });
    if (!mine.length) return;
    mine.sort(function (a, b) { return a.addedAt - b.addedAt; });
    mine.forEach(function (r) {
      state.items.push({
        id: r.id, blob: r.blob, name: r.name, mime: r.mime, size: r.size, lastModified: r.lastModified,
        status: 'queued', stage: 'Menunggu', error: '', failedRuns: 0, reported: false
      });
    });
    $('restoredNotice').textContent = mine.length + ' foto dari sesi sebelumnya belum ter-upload dan sudah dipulihkan ke antrean. Pastikan jenis laporannya benar, lalu tekan Upload.';
    $('restoredNotice').hidden = false;
    renderAll();
  }

  // ---------- init ----------
  window.DSS.onTokenChange = function (token) { state.token = token; };

  function init() {
    if (!CFG.API_URL || CFG.API_URL.indexOf('PASTE_') === 0) {
      showError('Belum dikonfigurasi', 'URL backend belum diisi di config.js. Hubungi admin.');
      return;
    }
    state.deviceId = getDeviceId();
    $('loginForm').addEventListener('submit', doLogin);
    $('logoutBtn').addEventListener('click', doLogout);
    $('categorySelect').addEventListener('change', onCategoryChange);
    $('cameraInput').addEventListener('change', function (e) { addFiles(e.target.files); e.target.value = ''; });
    $('galleryInput').addEventListener('change', function (e) { addFiles(e.target.files); e.target.value = ''; });
    $('uploadBtn').addEventListener('click', function () { startUpload(false); });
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
    state.token = window.DSS.session.load();
    if (state.token) refreshMe();
    else showLogin();
  }

  init();
})();
