/**
 * Halaman superadmin: kelola akun (tambah, ubah, reset password, nonaktifkan, hapus, atur akses)
 * dan jenis laporan (tambah → folder Drive dibuat otomatis, ubah nama, nonaktifkan, hapus).
 * Semua perubahan divalidasi ulang di backend (Admin.gs); halaman ini hanya tampilan.
 */
(function () {
  'use strict';

  var $ = window.DSS.$;
  var api = window.DSS.api;
  var toast = window.DSS.toast;
  var state = { token: null, user: null, users: [], categories: [], editingUser: null, editingCategory: null, categoryParent: null, maxDepth: 3 };

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function busy(btn, on, label) {
    btn.disabled = on;
    if (on) { btn.dataset.label = btn.textContent; btn.textContent = label || 'Menyimpan…'; }
    else if (btn.dataset.label) btn.textContent = btn.dataset.label;
  }

  /** Panggil API admin; tangani sesi berakhir di satu tempat. */
  function admin(op, data) {
    return api({ action: 'admin', token: state.token, op: op, data: data || {} }).then(function (res) {
      if (!res.ok && (res.code === 'INVALID_SESSION' || res.code === 'FORBIDDEN')) {
        window.DSS.session.clear();
        showLogin(res.message);
      }
      return res;
    });
  }

  // ---------------------------------------------------------------- login

  function showLogin(message) {
    $('loginCard').hidden = false;
    $('panel').hidden = true;
    $('userBox').hidden = true;
    $('loginError').textContent = message || '';
  }

  function enter(user) {
    if (user.role !== 'superadmin') {
      window.DSS.session.clear();
      showLogin('Akun ini bukan superadmin.');
      return;
    }
    state.user = user;
    window.DSS.user = user;
    $('loginCard').hidden = true;
    $('panel').hidden = false;
    $('userBox').hidden = false;
    $('userName').textContent = user.name;
    loadUsers();
  }

  async function doLogin(ev) {
    ev.preventDefault();
    busy($('loginBtn'), true, 'Memeriksa…');
    var res = await api({ action: 'login', username: $('loginUser').value.trim(), password: $('loginPass').value });
    busy($('loginBtn'), false);
    if (!res.ok) { $('loginError').textContent = res.message || 'Login gagal.'; return; }
    $('loginPass').value = '';
    state.token = res.token;
    window.DSS.session.save(res.token, res.expiresAt);
    enter(res.user);
  }

  async function doLogout() {
    if (!(await window.DSS.confirm('Keluar dari akun?', 'Anda perlu login lagi untuk membuka halaman ini.', 'Keluar'))) return;
    window.DSS.session.clear();
    state.token = null;
    showLogin();
  }

  // ---------------------------------------------------------------- tab

  function switchTab(name) {
    document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('active', t.dataset.tab === name); });
    $('tab-users').hidden = name !== 'users';
    $('tab-categories').hidden = name !== 'categories';
    $('tab-photos').hidden = name !== 'photos';
    if (name === 'categories') loadCategories();
    if (name === 'photos') preparePhotoTab();
  }

  // ---------------------------------------------------------------- akun

  async function loadUsers() {
    $('userList').innerHTML = '<li class="row muted">Memuat…</li>';
    var res = await admin('listUsers');
    if (!res.ok) { $('userList').innerHTML = ''; toast(res.message, 'bad'); return; }
    state.users = res.users;
    state.categories = res.categories;
    renderUsers();
  }

  function accessText(u) {
    if (u.role === 'superadmin' || u.access === '*') return 'Semua jenis laporan';
    var codes = u.access.split(',');
    var names = state.categories.filter(function (c) { return c.depth === 1 && codes.indexOf(c.code) >= 0; })
      .map(function (c) { return c.name + (c.active ? '' : ' (nonaktif)'); });
    return names.join(', ') || '—';
  }

  function renderUsers() {
    var list = $('userList');
    list.innerHTML = '';
    if (!state.users.length) list.appendChild(el('li', 'row muted', 'Belum ada akun.'));
    state.users.forEach(function (u) {
      var li = el('li', 'row');
      var main = el('div', 'row-main');
      var title = el('div', 'row-title', u.name);
      title.appendChild(el('span', 'row-sub', ' @' + u.username));
      main.appendChild(title);
      var badges = el('div', 'badges');
      badges.appendChild(el('span', 'badge' + (u.role === 'superadmin' ? ' badge-strong' : ''), u.role === 'superadmin' ? 'Superadmin' : 'Petugas'));
      badges.appendChild(el('span', 'badge ' + (u.active ? 'badge-ok' : 'badge-off'), u.active ? 'Aktif' : 'Nonaktif'));
      main.appendChild(badges);
      main.appendChild(el('div', 'row-sub', 'Akses: ' + accessText(u)));
      main.appendChild(el('div', 'row-sub' + (u.email ? '' : ' warn'), u.email ? 'Email: ' + u.email : 'Email belum diisi — tidak bisa memakai lupa password'));
      li.appendChild(main);
      var actions = el('div', 'row-actions');
      var edit = el('button', 'btn btn-ghost btn-sm', 'Ubah');
      edit.type = 'button';
      edit.onclick = function () { openUserForm(u); };
      actions.appendChild(edit);
      if (u.username !== state.user.username) {
        var del = el('button', 'btn btn-ghost btn-sm danger', 'Hapus');
        del.type = 'button';
        del.onclick = function () { deleteUser(u); };
        actions.appendChild(del);
      }
      li.appendChild(actions);
      list.appendChild(li);
    });
  }

  function openUserForm(u) {
    state.editingUser = u || null;
    var isNew = !u;
    $('userFormTitle').textContent = isNew ? 'Tambah akun' : 'Ubah akun ' + u.username;
    $('fUsername').value = isNew ? '' : u.username;
    $('fUsername').disabled = !isNew;
    $('fName').value = isNew ? '' : u.name;
    $('fEmail').value = isNew ? '' : (u.email || '');
    $('fRole').value = isNew ? 'user' : u.role;
    $('fPassword').value = '';
    $('fPassword').required = isNew;
    $('fPassword').placeholder = isNew ? 'Minimal 6 karakter' : 'Kosongkan bila tidak diganti';
    $('fPasswordLabel').textContent = isNew ? 'Password' : 'Reset password (opsional)';
    $('fActive').checked = isNew ? true : u.active;
    var all = isNew || u.access === '*';
    document.querySelector('input[name=accessMode][value=' + (all ? 'all' : 'some') + ']').checked = true;
    var codes = all ? [] : u.access.split(',');
    var box = $('fCategoryChecks');
    box.innerHTML = '';
    state.categories.filter(function (c) { return c.depth === 1; }).forEach(function (c) {
      var label = el('label', 'check');
      var cb = el('input');
      cb.type = 'checkbox';
      cb.value = c.code;
      cb.checked = codes.indexOf(c.code) >= 0;
      cb.onchange = function () { if (cb.checked) document.querySelector('input[name=accessMode][value=some]').checked = true; };
      label.appendChild(cb);
      label.appendChild(document.createTextNode(' ' + c.name + (c.active ? '' : ' (nonaktif)')));
      box.appendChild(label);
    });
    syncAccessVisibility();
    $('userFormError').textContent = '';
    $('userModal').hidden = false;
    (isNew ? $('fUsername') : $('fName')).focus();
  }

  function syncAccessVisibility() {
    var isAdmin = $('fRole').value === 'superadmin';
    $('fAccess').hidden = isAdmin; // superadmin selalu bisa semua jenis laporan
  }

  async function saveUser(ev) {
    ev.preventDefault();
    var mode = document.querySelector('input[name=accessMode]:checked').value;
    var access = mode === 'all' ? '*' : Array.prototype.map.call(
      $('fCategoryChecks').querySelectorAll('input:checked'), function (cb) { return cb.value; });
    var data = {
      isNew: !state.editingUser,
      username: $('fUsername').value.trim().toLowerCase(),
      name: $('fName').value.trim(),
      email: $('fEmail').value.trim(),
      role: $('fRole').value,
      password: $('fPassword').value,
      access: $('fRole').value === 'superadmin' ? '*' : access,
      active: $('fActive').checked
    };
    busy($('userSave'), true);
    var res = await admin('saveUser', data);
    busy($('userSave'), false);
    if (!res.ok) { $('userFormError').textContent = res.message; return; }
    window.DSS.hidePasswords($('userForm'));
    $('userModal').hidden = true;
    state.users = res.users;
    state.categories = res.categories;
    renderUsers();
    toast(data.isNew ? 'Akun ' + data.username + ' dibuat.' : 'Akun ' + data.username + ' disimpan.', 'ok');
  }

  async function deleteUser(u) {
    var ok = await window.DSS.confirm('Hapus akun ' + u.username + '?',
      'Akun tidak bisa login lagi. Riwayat foto yang pernah di-upload tetap tersimpan. Bila hanya ingin menonaktifkan sementara, gunakan Ubah → hilangkan centang "Akun aktif".', 'Hapus');
    if (!ok) return;
    var res = await admin('deleteUser', { username: u.username });
    if (!res.ok) { toast(res.message, 'bad'); return; }
    state.users = res.users;
    renderUsers();
    toast('Akun ' + u.username + ' dihapus.', 'ok');
  }

  // ---------------------------------------------------------------- jenis laporan

  async function loadCategories() {
    $('categoryList').innerHTML = '<li class="row muted">Memuat…</li>';
    var res = await admin('listCategories');
    if (!res.ok) { $('categoryList').innerHTML = ''; toast(res.message, 'bad'); return; }
    state.categories = res.categories;
    state.maxDepth = res.maxDepth || 3;
    renderCategories();
  }

  function renderCategories() {
    var list = $('categoryList');
    list.innerHTML = '';
    if (!state.categories.length) list.appendChild(el('li', 'row muted', 'Belum ada jenis laporan.'));
    // Daftar sudah terurut per jalur, jadi cabang tampil tepat di bawah induknya (menjorok).
    state.categories.forEach(function (c) {
      var li = el('li', 'row depth-' + c.depth);
      var main = el('div', 'row-main');
      main.appendChild(el('div', 'row-title', (c.depth > 1 ? '↳ ' : '') + c.name));
      if (c.depth > 1) main.appendChild(el('div', 'row-sub', c.path.split('/').join(' › ')));
      var badges = el('div', 'badges');
      badges.appendChild(el('span', 'badge', c.depth === 1 ? 'Jenis laporan' : (c.depth === 2 ? 'Bagian' : 'Sub-bagian')));
      badges.appendChild(el('span', 'badge ' + (c.active ? 'badge-ok' : 'badge-off'),
        c.active ? 'Aktif' : (c.ownActive ? 'Nonaktif (induk nonaktif)' : 'Nonaktif')));
      if (c.uploadable) badges.appendChild(el('span', 'badge badge-strong', 'Bisa dipilih petugas'));
      main.appendChild(badges);
      if (c.depth === 1) {
        main.appendChild(el('div', 'row-sub', fillText(c) + ' · ' + (c.storeAs === 'file' ? 'cukup di nama file' : 'jadi folder')));
        var link = el('a', 'row-sub', 'Buka folder di Google Drive');
        link.href = 'https://drive.google.com/drive/folders/' + encodeURIComponent(c.folderId);
        link.target = '_blank';
        link.rel = 'noopener';
        main.appendChild(link);
      }
      li.appendChild(main);
      var actions = el('div', 'row-actions');
      if (c.depth < state.maxDepth && c.fillBy === 'superadmin') {
        var addSub = el('button', 'btn btn-ghost btn-sm', c.depth === 1 ? '+ Bagian' : '+ Sub-bagian');
        addSub.type = 'button';
        addSub.onclick = function () { openCategoryForm(null, c); };
        actions.appendChild(addSub);
      }
      var edit = el('button', 'btn btn-ghost btn-sm', 'Ubah');
      edit.type = 'button';
      edit.onclick = function () { openCategoryForm(c, null); };
      var del = el('button', 'btn btn-ghost btn-sm danger', 'Hapus');
      del.type = 'button';
      del.onclick = function () { deleteCategory(c); };
      actions.appendChild(edit);
      actions.appendChild(del);
      li.appendChild(actions);
      list.appendChild(li);
    });
  }

  function fillText(c) {
    var l2 = c.label2 || 'bagian', l3 = c.label3 || 'sub-bagian';
    if (c.fillBy === 'petugas') return 'Petugas mengetik ' + l2;
    if (c.fillBy === 'petugas2') return 'Petugas mengetik ' + l2 + ' & ' + l3;
    return 'Bagian dipilih dari daftar';
  }

  /** Contoh lokasi & nama file sesuai pilihan di form, supaya superadmin langsung paham hasilnya. */
  function updateCategoryExample() {
    var fill = getRadio('cFillBy');
    var typed = fill !== 'superadmin';
    $('cLabels').hidden = !typed;
    $('cLabel3Wrap').hidden = fill !== 'petugas2';
    var top = $('cName').value.trim() || 'Jenis';
    var l2 = (typed && $('cLabel2').value.trim()) || 'Bagian';
    var l3 = (typed && $('cLabel3').value.trim()) || 'Sub-bagian';
    var hasL3 = fill !== 'petugas';
    // Nama bagian ditulis dalam ‹…› agar jelas itu isian petugas/daftar, bukan teks tetap.
    var file = [top.replace(/\s+/g, '-'), '‹' + l2 + '›'].concat(hasL3 ? ['‹' + l3 + '›'] : []).join('_') + '_20261218_091500.jpg';
    var folder = [top, '18-12-2026', '09.00'].concat(getRadio('cStoreAs') === 'folder' ? ['‹' + l2 + '›'] : []).join(' › ');
    $('cExample').innerHTML = '';
    $('cExample').appendChild(document.createTextNode('Contoh hasil: '));
    var b = document.createElement('b'); b.textContent = folder + ' › ' + file;
    $('cExample').appendChild(b);
  }

  function setRadio(name, value) {
    document.querySelectorAll('input[name="' + name + '"]').forEach(function (r) { r.checked = r.value === value; });
  }
  function getRadio(name) {
    var r = document.querySelector('input[name="' + name + '"]:checked');
    return r ? r.value : '';
  }

  /** c = jenis/cabang yang diubah; parent = induk untuk cabang baru (null = jenis laporan utama). */
  function openCategoryForm(c, parent) {
    state.editingCategory = c || null;
    state.categoryParent = parent || null;
    $('categoryFormTitle').textContent = c ? 'Ubah ' + c.path.split('/').join(' › ')
      : (parent ? 'Tambah ' + (parent.depth === 1 ? 'bagian' : 'sub-bagian') + ' di ' + parent.path.split('/').join(' › ') : 'Tambah jenis laporan');
    var isTop = !(parent || (c && c.depth > 1));
    $('cNameLabel').textContent = isTop ? 'Nama jenis laporan (juga nama folder di Drive)'
      : (parent ? (parent.depth === 1 ? 'Nama bagian' : 'Nama sub-bagian') : (c.depth === 2 ? 'Nama bagian' : 'Nama sub-bagian'));
    $('cSettings').hidden = !isTop;
    setRadio('cFillBy', c && c.fillBy ? c.fillBy : 'superadmin');
    setRadio('cStoreAs', c && c.storeAs === 'file' ? 'file' : 'folder');
    $('cLabel2').value = c ? c.label2 || '' : '';
    $('cLabel3').value = c ? c.label3 || '' : '';
    $('cName').value = c ? c.name : '';
    $('cActive').checked = c ? c.ownActive : true;
    updateCategoryExample();
    $('categoryFormError').textContent = '';
    $('categoryModal').hidden = false;
    $('cName').focus();
  }

  async function saveCategory(ev) {
    ev.preventDefault();
    var c = state.editingCategory, parent = state.categoryParent;
    var data = { name: $('cName').value.trim(), active: $('cActive').checked,
      originalPath: c ? c.path : undefined, parentPath: parent ? parent.path : undefined,
      fillBy: getRadio('cFillBy'), storeAs: getRadio('cStoreAs'), label2: $('cLabel2').value, label3: $('cLabel3').value };
    busy($('categorySave'), true, c ? 'Menyimpan…' : 'Membuat folder…');
    var res = await admin('saveCategory', data);
    busy($('categorySave'), false);
    if (!res.ok) { $('categoryFormError').textContent = res.message; return; }
    $('categoryModal').hidden = true;
    state.categories = res.categories;
    renderCategories();
    toast(c ? 'Perubahan disimpan.' : '"' + data.name + '" dibuat beserta foldernya di Drive.', 'ok');
  }

  async function deleteCategory(c) {
    var ok = await window.DSS.confirm('Hapus "' + c.path.split('/').join(' › ') + '"?',
      'Bagian di dalamnya ikut terhapus. Jika foldernya masih kosong, semuanya dihapus beserta folder Drive-nya. ' +
      'Jika sudah ada foto, hanya dinonaktifkan agar foto tetap aman.', 'Hapus');
    if (!ok) return;
    var res = await admin('deleteCategory', { path: c.path });
    if (!res.ok) { toast(res.message, 'bad'); return; }
    state.categories = res.categories;
    renderCategories();
    toast(res.message, 'ok');
  }

  // ---------------------------------------------------------------- hapus foto

  var lastPreview = null; // filter yang terakhir dicek; hapus hanya boleh untuk filter ini

  async function preparePhotoTab() {
    if (!state.categories.length) {
      var res = await admin('listCategories');
      if (res.ok) state.categories = res.categories;
    }
    var sel = $('dCategory');
    var current = sel.value;
    sel.innerHTML = '';
    sel.appendChild(new Option('Semua jenis laporan', '*'));
    state.categories.forEach(function (c) {
      var indent = c.depth > 1 ? new Array(c.depth).join('\u00a0\u00a0\u00a0') + '↳ ' : '';
      sel.appendChild(new Option(indent + c.name + (c.active ? '' : ' (nonaktif)'), c.path));
    });
    sel.value = current || '*';
    if (!$('dTo').value) {
      var d = new Date();
      $('dTo').value = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
    }
  }

  function deleteFilter() {
    return { category: $('dCategory').value, from: $('dFrom').value, to: $('dTo').value, includeUnprocessed: $('dUnprocessed').checked };
  }

  function resetPreview() {
    lastPreview = null;
    $('deleteResult').hidden = true;
  }

  function fmtDate(iso) { var p = iso.split('-'); return p[2] + '-' + p[1] + '-' + p[0]; }

  async function previewDelete(ev) {
    ev.preventDefault();
    $('deleteError').textContent = '';
    var f = deleteFilter();
    busy($('dPreview'), true, 'Menghitung…');
    var res = await admin('previewDelete', f);
    busy($('dPreview'), false);
    if (!res.ok) { $('deleteError').textContent = res.message; resetPreview(); return; }
    lastPreview = f;
    f.total = res.deletable;
    var label = (f.category === '*' ? 'semua jenis laporan' : f.category.split('/').join(' › ')) + ', ' + fmtDate(f.from) + ' s.d. ' + fmtDate(f.to);
    $('dSummary').textContent = 'Ditemukan ' + res.matched + ' foto (' + label + ').';
    var list = $('dByStatus');
    list.innerHTML = '';
    [['Processed', 'sudah dianalisis Claude'], ['Pending', 'belum masuk antrean analisis'],
      ['Processing', 'sedang menunggu analisis'], ['Failed', 'gagal dianalisis']].forEach(function (s) {
      if (res.byStatus[s[0]]) list.appendChild(el('li', null, res.byStatus[s[0]] + ' foto ' + s[1]));
    });
    var skipped = res.matched - res.deletable;
    $('dNote').textContent = skipped ? skipped + ' foto yang belum dianalisis tidak ikut dihapus (centang opsi di atas bila ingin ikut dihapus).' : '';
    $('dDelete').textContent = 'Hapus ' + res.deletable + ' foto permanen (' + (res.deletableBytes / 1048576).toFixed(1) + ' MB)';
    $('dDelete').disabled = res.deletable === 0;
    $('dDelete').hidden = false;
    $('dProgressWrap').hidden = true;
    $('dProgress').style.width = '0';
    $('dProgressText').textContent = '';
    $('deleteResult').classList.remove('done');
    $('deleteResult').hidden = false;
  }

  async function runDelete() {
    if (!lastPreview) return;
    var f = lastPreview;
    var total = f.total;
    var ok = await window.DSS.confirm('Hapus ' + total + ' foto permanen?',
      'Foto dihapus dari Google Drive dan TIDAK BISA dikembalikan. Pastikan laporan yang membutuhkan foto ini sudah selesai.', 'Hapus permanen');
    if (!ok) return;
    $('dDelete').disabled = true;
    $('dPreview').disabled = true;
    $('dProgressWrap').hidden = false;
    var done = 0, failed = 0, res;
    do {
      $('dProgressText').textContent = 'Menghapus… ' + done + ' / ' + total;
      $('dProgress').style.width = (total ? Math.round(done / total * 100) : 0) + '%';
      res = await admin('deletePhotos', f);
      if (!res.ok) break;
      done += res.deleted;
      failed += res.failed;
    } while (res.remaining > 0 && res.deleted > 0);
    // Selesai: sembunyikan progres & tombol hapus, tampilkan hasil akhir yang jelas.
    $('dPreview').disabled = false;
    $('dProgressWrap').hidden = true;
    $('dDelete').hidden = true;
    $('dByStatus').innerHTML = '';
    $('dNote').textContent = '';
    if (!res.ok) {
      $('dSummary').textContent = 'Penghapusan terhenti: ' + res.message;
      $('dProgressText').textContent = done + ' foto sempat terhapus. Tekan "Cek jumlah foto" untuk melihat sisanya, lalu coba lagi.';
      toast(res.message, 'bad');
    } else {
      $('deleteResult').classList.add('done');
      $('dSummary').textContent = '✓ Penghapusan selesai: ' + done + ' foto terhapus permanen' +
        (failed ? ', ' + failed + ' foto gagal dihapus (lihat kolom Error Message di Upload Log).' : '.');
      $('dProgressText').textContent = 'Tercatat di Cleanup Log. Untuk menghapus foto lain, ubah filter lalu tekan "Cek jumlah foto".';
      toast(done + ' foto terhapus.', failed ? 'bad' : 'ok');
    }
    lastPreview = null;
  }

  // ---------------------------------------------------------------- init

  function init() {
    window.DSS.onTokenChange = function (token) { state.token = token; };
    $('loginForm').addEventListener('submit', doLogin);
    $('logoutBtn').addEventListener('click', doLogout);
    document.querySelectorAll('.tab').forEach(function (t) { t.onclick = function () { switchTab(t.dataset.tab); }; });
    $('addUserBtn').onclick = function () { openUserForm(null); };
    $('userCancel').onclick = function () { window.DSS.hidePasswords($('userForm')); $('userModal').hidden = true; };
    $('userForm').addEventListener('submit', saveUser);
    $('fRole').addEventListener('change', syncAccessVisibility);
    $('addCategoryBtn').onclick = function () { openCategoryForm(null, null); };
    $('categoryCancel').onclick = function () { $('categoryModal').hidden = true; };
    $('categoryForm').addEventListener('submit', saveCategory);
    $('categoryForm').addEventListener('input', updateCategoryExample);
    $('categoryForm').addEventListener('change', updateCategoryExample);
    $('deleteForm').addEventListener('submit', previewDelete);
    ['dCategory', 'dFrom', 'dTo', 'dUnprocessed'].forEach(function (id) { $(id).addEventListener('change', resetPreview); });
    $('dDelete').addEventListener('click', runDelete);

    state.token = window.DSS.session.load();
    if (!state.token) { showLogin(); return; }
    api({ action: 'me', token: state.token }).then(function (res) {
      if (res.ok) enter(res.user);
      else { window.DSS.session.clear(); showLogin(res.code === 'INVALID_SESSION' ? 'Sesi berakhir. Silakan login kembali.' : res.message); }
    });
  }

  init();
})();
