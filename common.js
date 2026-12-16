/**
 * Fungsi bersama halaman upload (index.html) dan halaman superadmin (admin.html):
 * komunikasi ke backend, notifikasi toast, dialog konfirmasi, dan sesi login.
 *
 * Komunikasi ke Apps Script: POST dengan Content-Type text/plain (simple request, tanpa
 * CORS preflight yang tidak didukung Apps Script). Apps Script membalas 302 ke
 * googleusercontent yang mengirim header CORS; fetch() mengikuti redirect otomatis.
 */
(function () {
  'use strict';

  var CFG = window.DSS_CONFIG;
  var SESSION_KEY = 'dss_session';

  function $(id) { return document.getElementById(id); }

  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* mode privat */ } },
    remove: function (k) { try { localStorage.removeItem(k); } catch (e) { /* abaikan */ } }
  };

  /** Kirim aksi ke backend. Selalu resolve: { ok:true, … } atau { ok:false, code, message, retryable }. */
  function api(body, timeoutMs) {
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, timeoutMs || CFG.REQUEST_TIMEOUT_MS);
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

  function toast(message, kind) {
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = message;
    $('toasts').appendChild(el);
    setTimeout(function () { el.remove(); }, kind === 'bad' ? 6000 : 3500);
  }

  /** Dialog Ya/Batal memakai elemen #modal di halaman. */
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

  // Sesi login disimpan di perangkat (dipakai bersama oleh halaman upload & superadmin).
  var session = {
    load: function () {
      try {
        var s = JSON.parse(store.get(SESSION_KEY) || 'null');
        if (s && s.token && s.expiresAt > Date.now()) return s.token;
      } catch (e) { /* abaikan */ }
      return null;
    },
    save: function (token, expiresAt) { store.set(SESSION_KEY, JSON.stringify({ token: token, expiresAt: expiresAt })); },
    clear: function () { store.remove(SESSION_KEY); }
  };

  // ---------------------------------------------------------------- tombol lihat password

  var EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  var EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7c1.9 0 3.6-.6 5-1.4"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';

  /** Tambahkan tombol mata pada setiap kolom password agar isinya bisa dilihat. */
  function enhancePasswordInputs(root) {
    (root || document).querySelectorAll('input[type=password]:not([data-eye])').forEach(function (input) {
      input.setAttribute('data-eye', '1');
      var wrap = document.createElement('span');
      wrap.className = 'pw-wrap';
      input.parentNode.insertBefore(wrap, input);
      wrap.appendChild(input);
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pw-toggle';
      btn.setAttribute('aria-label', 'Tampilkan password');
      btn.setAttribute('aria-pressed', 'false');
      btn.innerHTML = EYE;
      btn.onclick = function () {
        var show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.innerHTML = show ? EYE_OFF : EYE;
        btn.setAttribute('aria-label', show ? 'Sembunyikan password' : 'Tampilkan password');
        btn.setAttribute('aria-pressed', String(show));
        input.focus();
      };
      wrap.appendChild(btn);
    });
  }

  /** Sembunyikan lagi isi semua kolom password (dipakai setelah form dikirim/ditutup). */
  function hidePasswords(root) {
    (root || document).querySelectorAll('input[data-eye]').forEach(function (input) {
      if (input.type !== 'password') input.nextSibling.click();
    });
  }

  // ---------------------------------------------------------------- lupa password (OTP email)

  /**
   * Menambahkan tautan "Lupa password?" di bawah form login dan kartu reset 2 langkah:
   *  1) username/email → kode OTP dikirim ke email akun (dari email pengembang),
   *  2) kode OTP + password baru.
   */
  function initForgotPassword() {
    var loginCard = $('loginCard');
    if (!loginCard) return;
    var link = document.createElement('button');
    link.type = 'button';
    link.className = 'link-btn forgot-link';
    link.id = 'forgotLink';
    link.textContent = 'Lupa password?';
    $('loginForm').appendChild(link);

    var card = document.createElement('section');
    card.className = 'card login-card';
    card.id = 'resetCard';
    card.hidden = true;
    card.innerHTML =
      '<h1>Lupa password</h1>' +
      '<form class="form" id="resetStep1">' +
      '  <p class="hint">Masukkan username atau email akun Anda. Kode OTP 6 digit akan dikirim ke email yang terdaftar di akun.</p>' +
      '  <label>Username atau email<input type="text" id="rIdentity" autocapitalize="none" spellcheck="false" autocomplete="username" required></label>' +
      '  <button type="submit" class="btn btn-primary" id="rSend">Kirim kode OTP</button>' +
      '  <p class="form-error" id="rError1" role="alert"></p>' +
      '</form>' +
      '<form class="form" id="resetStep2" hidden>' +
      '  <p class="notice" id="rInfo"></p>' +
      '  <label>Kode OTP<input type="text" id="rOtp" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="one-time-code" required></label>' +
      '  <label>Password baru<input type="password" id="rNew" autocomplete="new-password" minlength="6" required></label>' +
      '  <label>Ulangi password baru<input type="password" id="rNew2" autocomplete="new-password" minlength="6" required></label>' +
      '  <button type="submit" class="btn btn-primary" id="rSave">Simpan password baru</button>' +
      '  <button type="button" class="link-btn" id="rResend">Kirim ulang kode</button>' +
      '  <p class="form-error" id="rError2" role="alert"></p>' +
      '</form>' +
      '<p class="hint">Tidak punya email terdaftar? Minta superadmin mereset password Anda.</p>' +
      '<button type="button" class="link-btn" id="rBack">&larr; Kembali ke login</button>';
    loginCard.parentNode.insertBefore(card, loginCard.nextSibling);
    enhancePasswordInputs(card);

    var identity = '';
    var resendTimer = null;

    function show(step) {
      loginCard.hidden = step !== 0;
      card.hidden = step === 0;
      $('resetStep1').hidden = step !== 1;
      $('resetStep2').hidden = step !== 2;
      $('rError1').textContent = $('rError2').textContent = '';
    }
    function busy(btn, on, label) {
      btn.disabled = on;
      if (on) { btn.dataset.label = btn.textContent; btn.textContent = label; } else if (btn.dataset.label) btn.textContent = btn.dataset.label;
    }
    function cooldown() {
      var left = 60;
      var b = $('rResend');
      b.disabled = true;
      clearInterval(resendTimer);
      resendTimer = setInterval(function () {
        left--;
        b.textContent = left > 0 ? 'Kirim ulang kode (' + left + ' dtk)' : 'Kirim ulang kode';
        if (left <= 0) { b.disabled = false; clearInterval(resendTimer); }
      }, 1000);
    }
    async function send(ev) {
      if (ev) ev.preventDefault();
      identity = $('rIdentity').value.trim();
      if (!identity) return;
      var btn = ev ? $('rSend') : $('rResend');
      busy(btn, true, 'Mengirim…');
      var res = await api({ action: 'requestReset', identity: identity });
      busy(btn, false);
      if (!res.ok) { (ev ? $('rError1') : $('rError2')).textContent = res.message; return; }
      $('rInfo').textContent = res.message;
      show(2);
      $('rOtp').value = '';
      $('rOtp').focus();
      cooldown();
    }
    async function save(ev) {
      ev.preventDefault();
      var p1 = $('rNew').value, p2 = $('rNew2').value;
      if (p1.length < 6) { $('rError2').textContent = 'Password baru minimal 6 karakter.'; return; }
      if (p1 !== p2) { $('rError2').textContent = 'Kedua password baru tidak sama.'; return; }
      busy($('rSave'), true, 'Menyimpan…');
      var res = await api({ action: 'resetPassword', identity: identity, otp: $('rOtp').value.trim(), newPassword: p1 });
      busy($('rSave'), false);
      if (!res.ok) { $('rError2').textContent = res.message; return; }
      $('rNew').value = $('rNew2').value = $('rOtp').value = '';
      hidePasswords(card);
      show(0);
      $('loginUser').value = res.username;
      $('loginPass').value = '';
      $('loginPass').focus();
      toast(res.message, 'ok');
    }
    link.onclick = function () { $('rIdentity').value = $('loginUser').value.trim(); show(1); $('rIdentity').focus(); };
    $('rBack').onclick = function () { show(0); };
    $('resetStep1').addEventListener('submit', send);
    $('resetStep2').addEventListener('submit', save);
    $('rResend').onclick = function () { send(null); };
  }

  // ---------------------------------------------------------------- menu akun & ganti password

  function initAccountMenu() {
    var btn = $('accountBtn'), menu = $('accountMenu');
    if (!btn || !menu) return;
    function close() { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); }
    btn.onclick = function (e) {
      e.stopPropagation();
      menu.hidden = !menu.hidden;
      btn.setAttribute('aria-expanded', String(!menu.hidden));
    };
    menu.addEventListener('click', close);
    document.addEventListener('click', function (e) { if (!menu.contains(e.target) && e.target !== btn) close(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
  }

  /**
   * Form "Ganti password" untuk pengguna yang sedang login:
   * - cara utama: password lama + password baru;
   * - bila lupa password lama: kode OTP dikirim ke email akun.
   * Halaman memberi tahu akun aktif lewat DSS.user, dan menerima token baru lewat DSS.onTokenChange.
   */
  function initChangePassword() {
    if (!$('changePwBtn')) return;
    var modal = document.createElement('div');
    modal.className = 'modal';
    modal.id = 'pwModal';
    modal.hidden = true;
    modal.innerHTML =
      '<form class="modal-box form" id="pwForm" role="dialog" aria-modal="true" aria-labelledby="pwTitle">' +
      '  <h3 id="pwTitle">Ganti password</h3>' +
      '  <div class="form" id="pwModeOld"><label>Password lama<input type="password" id="pwOld" autocomplete="current-password"></label></div>' +
      '  <div class="form" id="pwModeOtp" hidden><p class="notice" id="pwOtpInfo"></p>' +
      '    <label>Kode OTP<input type="text" id="pwOtp" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="one-time-code"></label></div>' +
      '  <label>Password baru<input type="password" id="pwNew" autocomplete="new-password"></label>' +
      '  <label>Ulangi password baru<input type="password" id="pwNew2" autocomplete="new-password"></label>' +
      '  <button type="button" class="link-btn forgot-link" id="pwUseOtp">Lupa password lama? Kirim kode OTP ke email</button>' +
      '  <p class="form-error" id="pwError" role="alert"></p>' +
      '  <div class="modal-actions">' +
      '    <button type="button" class="btn btn-ghost" id="pwCancel">Batal</button>' +
      '    <button type="submit" class="btn btn-primary" id="pwSave">Simpan</button>' +
      '  </div>' +
      '</form>';
    document.body.appendChild(modal);
    enhancePasswordInputs(modal);
    var useOtp = false;

    function open() {
      useOtp = false;
      ['pwOld', 'pwNew', 'pwNew2', 'pwOtp'].forEach(function (id) { $(id).value = ''; });
      hidePasswords(modal);
      $('pwModeOld').hidden = false;
      $('pwModeOtp').hidden = true;
      $('pwUseOtp').hidden = false;
      $('pwError').textContent = '';
      modal.hidden = false;
      $('pwOld').focus();
    }
    function close() { hidePasswords(modal); modal.hidden = true; }

    async function sendOtp() {
      if (!window.DSS.user) return;
      var b = $('pwUseOtp');
      b.disabled = true;
      var res = await api({ action: 'requestReset', identity: window.DSS.user.username });
      b.disabled = false;
      if (!res.ok) { $('pwError').textContent = res.message; return; }
      useOtp = true;
      $('pwModeOld').hidden = true;
      $('pwModeOtp').hidden = false;
      $('pwUseOtp').hidden = true;
      $('pwError').textContent = '';
      $('pwOtpInfo').textContent = res.message + ' Bila email akun belum diisi, minta superadmin mengisinya.';
      $('pwOtp').focus();
    }

    async function save(ev) {
      ev.preventDefault();
      var p1 = $('pwNew').value, p2 = $('pwNew2').value;
      if (!useOtp && !$('pwOld').value) { $('pwError').textContent = 'Isi password lama.'; return; }
      if (useOtp && !$('pwOtp').value.trim()) { $('pwError').textContent = 'Isi kode OTP dari email.'; return; }
      if (p1.length < 6) { $('pwError').textContent = 'Password baru minimal 6 karakter.'; return; }
      if (p1 !== p2) { $('pwError').textContent = 'Kedua password baru tidak sama.'; return; }
      var btn = $('pwSave');
      btn.disabled = true; btn.textContent = 'Menyimpan…';
      var res;
      if (useOtp) {
        res = await api({ action: 'resetPassword', identity: window.DSS.user.username, otp: $('pwOtp').value.trim(), newPassword: p1 });
        // Reset via OTP membatalkan semua sesi → login ulang otomatis dengan password baru.
        if (res.ok) res = await api({ action: 'login', username: window.DSS.user.username, password: p1 });
      } else {
        res = await api({ action: 'changePassword', token: session.load(), oldPassword: $('pwOld').value, newPassword: p1 });
      }
      btn.disabled = false; btn.textContent = 'Simpan';
      if (!res.ok) {
        $('pwError').textContent = res.message;
        if (res.code === 'INVALID_SESSION') { close(); session.clear(); location.reload(); }
        return;
      }
      session.save(res.token, res.expiresAt);
      if (window.DSS.onTokenChange) window.DSS.onTokenChange(res.token);
      close();
      toast('Password berhasil diganti. Sesi di perangkat lain otomatis keluar.', 'ok');
    }

    $('changePwBtn').addEventListener('click', open);
    $('pwCancel').onclick = close;
    $('pwUseOtp').onclick = sendOtp;
    $('pwForm').addEventListener('submit', save);
  }

  window.DSS = { $: $, store: store, api: api, toast: toast, confirm: confirmModal, session: session,
    enhancePasswordInputs: enhancePasswordInputs, hidePasswords: hidePasswords,
    user: null,             // diisi halaman setelah login: { username, name, role }
    onTokenChange: null };  // diisi halaman: dipanggil saat token sesi diganti

  // Skrip dimuat di akhir <body>, jadi elemen halaman sudah ada.
  enhancePasswordInputs();
  initForgotPassword();
  initAccountMenu();
  initChangePassword();
})();
