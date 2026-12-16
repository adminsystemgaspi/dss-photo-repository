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
  var state = { token: null, user: null, users: [], categories: [], editingUser: null, editingCategory: null };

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
    if (name === 'categories') loadCategories();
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
    var names = state.categories.filter(function (c) { return codes.indexOf(c.code) >= 0; })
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
    state.categories.forEach(function (c) {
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
      role: $('fRole').value,
      password: $('fPassword').value,
      access: $('fRole').value === 'superadmin' ? '*' : access,
      active: $('fActive').checked
    };
    busy($('userSave'), true);
    var res = await admin('saveUser', data);
    busy($('userSave'), false);
    if (!res.ok) { $('userFormError').textContent = res.message; return; }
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
    renderCategories();
  }

  function renderCategories() {
    var list = $('categoryList');
    list.innerHTML = '';
    if (!state.categories.length) list.appendChild(el('li', 'row muted', 'Belum ada jenis laporan.'));
    state.categories.forEach(function (c) {
      var li = el('li', 'row');
      var main = el('div', 'row-main');
      main.appendChild(el('div', 'row-title', c.name));
      var badges = el('div', 'badges');
      badges.appendChild(el('span', 'badge', 'Kode ' + c.code));
      badges.appendChild(el('span', 'badge ' + (c.active ? 'badge-ok' : 'badge-off'), c.active ? 'Aktif' : 'Nonaktif'));
      main.appendChild(badges);
      var link = el('a', 'row-sub', 'Buka folder di Google Drive');
      link.href = 'https://drive.google.com/drive/folders/' + encodeURIComponent(c.folderId);
      link.target = '_blank';
      link.rel = 'noopener';
      main.appendChild(link);
      li.appendChild(main);
      var actions = el('div', 'row-actions');
      var edit = el('button', 'btn btn-ghost btn-sm', 'Ubah');
      edit.type = 'button';
      edit.onclick = function () { openCategoryForm(c); };
      var del = el('button', 'btn btn-ghost btn-sm danger', 'Hapus');
      del.type = 'button';
      del.onclick = function () { deleteCategory(c); };
      actions.appendChild(edit);
      actions.appendChild(del);
      li.appendChild(actions);
      list.appendChild(li);
    });
  }

  function openCategoryForm(c) {
    state.editingCategory = c || null;
    $('categoryFormTitle').textContent = c ? 'Ubah jenis laporan' : 'Tambah jenis laporan';
    $('cName').value = c ? c.name : '';
    $('cActive').checked = c ? c.active : true;
    $('categoryFormError').textContent = '';
    $('categoryModal').hidden = false;
    $('cName').focus();
  }

  async function saveCategory(ev) {
    ev.preventDefault();
    var c = state.editingCategory;
    var data = { name: $('cName').value.trim(), active: $('cActive').checked, originalName: c ? c.name : undefined };
    busy($('categorySave'), true, c ? 'Menyimpan…' : 'Membuat folder…');
    var res = await admin('saveCategory', data);
    busy($('categorySave'), false);
    if (!res.ok) { $('categoryFormError').textContent = res.message; return; }
    $('categoryModal').hidden = true;
    state.categories = res.categories;
    renderCategories();
    toast(c ? 'Jenis laporan disimpan.' : 'Jenis laporan "' + data.name + '" dibuat beserta foldernya di Drive.', 'ok');
  }

  async function deleteCategory(c) {
    var ok = await window.DSS.confirm('Hapus jenis laporan "' + c.name + '"?',
      'Jika foldernya masih kosong, jenis laporan dan foldernya dihapus. Jika sudah ada foto, jenis laporan hanya dinonaktifkan agar foto tetap aman.', 'Hapus');
    if (!ok) return;
    var res = await admin('deleteCategory', { name: c.name });
    if (!res.ok) { toast(res.message, 'bad'); return; }
    state.categories = res.categories;
    renderCategories();
    toast(res.message, 'ok');
  }

  // ---------------------------------------------------------------- init

  function init() {
    $('loginForm').addEventListener('submit', doLogin);
    $('logoutBtn').addEventListener('click', doLogout);
    document.querySelectorAll('.tab').forEach(function (t) { t.onclick = function () { switchTab(t.dataset.tab); }; });
    $('addUserBtn').onclick = function () { openUserForm(null); };
    $('userCancel').onclick = function () { $('userModal').hidden = true; };
    $('userForm').addEventListener('submit', saveUser);
    $('fRole').addEventListener('change', syncAccessVisibility);
    $('addCategoryBtn').onclick = function () { openCategoryForm(null); };
    $('categoryCancel').onclick = function () { $('categoryModal').hidden = true; };
    $('categoryForm').addEventListener('submit', saveCategory);

    state.token = window.DSS.session.load();
    if (!state.token) { showLogin(); return; }
    api({ action: 'me', token: state.token }).then(function (res) {
      if (res.ok) enter(res.user);
      else { window.DSS.session.clear(); showLogin(res.code === 'INVALID_SESSION' ? 'Sesi berakhir. Silakan login kembali.' : res.message); }
    });
  }

  init();
})();
