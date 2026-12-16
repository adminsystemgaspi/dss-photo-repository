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

  window.DSS = { $: $, store: store, api: api, toast: toast, confirm: confirmModal, session: session };
})();
