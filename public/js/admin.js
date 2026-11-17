const $ = (s) => document.querySelector(s);
const loginView = $('#login'), appView = $('#app'), flash = $('#flash'), editor = $('#editor');
let datasets = [];
let editSlug = null, editPage = 1, editTotal = 0, editLoaded = 0;

function say(msg, type = 'ok') {
  flash.innerHTML = `<div class="notice ${type}" role="${type === 'error' ? 'alert' : 'status'}">${esc(msg)}</div>`;
  flash.scrollIntoView({ block: 'nearest' });
}
function clearSay() { flash.innerHTML = ''; }

function logout() { localStorage.removeItem('adminToken'); render(); }

// Wrap authenticated calls so an expired session sends the admin back to login.
async function authed(path, opts = {}) {
  try { return await api(path, { ...opts, auth: true }); }
  catch (err) {
    if (err.status === 401) { logout(); $('#login-error').innerHTML = `<div class="notice error">${esc(err.message)}</div>`; }
    throw err;
  }
}

function render() {
  const loggedIn = !!localStorage.getItem('adminToken');
  loginView.hidden = loggedIn;
  appView.hidden = !loggedIn;
  $('#logout').hidden = !loggedIn;
  if (loggedIn) loadDatasets();
}

// ---- Login ----
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').innerHTML = '';
  try {
    const r = await api('/api/admin/login', { method: 'POST', json: { email: $('#email').value, password: $('#password').value } });
    localStorage.setItem('adminToken', r.token);
    $('#password').value = '';
    render();
  } catch (err) {
    $('#login-error').innerHTML = `<div class="notice error" role="alert">${esc(err.message)}</div>`;
  }
});
$('#logout').addEventListener('click', (e) => { e.preventDefault(); logout(); });

// ---- Tabs ----
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => x.setAttribute('aria-selected', x === t));
  ['datasets', 'new', 'storage'].forEach((n) => { $('#tab-' + n).hidden = n !== t.dataset.tab; });
  clearSay();
  if (t.dataset.tab === 'storage') loadStorage();
  if (t.dataset.tab === 'datasets') loadDatasets();
}));

// ---- Dataset list ----
async function loadDatasets() {
  try {
    const data = await api('/api/datasets?limit=100');
    datasets = data.items;
    $('#ds-rows').innerHTML = datasets.length ? datasets.map((d) => `
      <tr>
        <td><strong>${esc(d.title)}</strong></td>
        <td>${esc(d.category)}</td>
        <td>${d.image_count.toLocaleString()}</td>
        <td>${fmtBytes(d.total_bytes)}</td>
        <td>${d.downloads.toLocaleString()}</td>
        <td>${fmtDate(d.updated_at)}</td>
        <td class="actions">
          <a class="btn secondary small" href="/dataset.html?slug=${encodeURIComponent(d.slug)}" target="_blank" rel="noopener">View</a>
          <button class="btn secondary small" data-edit="${d.id}">Edit</button>
          <button class="btn danger small" data-del="${d.id}">Delete</button>
        </td>
      </tr>`).join('')
      : '<tr><td colspan="7" class="muted" style="padding:2rem;text-align:center">No datasets yet. Use "New dataset" to publish the first one.</td></tr>';
  } catch (err) { say('Could not load datasets. ' + err.message, 'error'); }
}

$('#ds-rows').addEventListener('click', async (e) => {
  const edit = e.target.closest('[data-edit]');
  const del = e.target.closest('[data-del]');
  if (edit) openEditor(datasets.find((d) => d.id === Number(edit.dataset.edit)));
  if (del) {
    const d = datasets.find((x) => x.id === Number(del.dataset.del));
    if (!confirm(`Delete "${d.title}" and its ${d.image_count} images?\nThe images are removed from Cloudinary and the database. This cannot be undone.`)) return;
    del.disabled = true;
    try {
      await authed('/api/admin/datasets/' + d.id, { method: 'DELETE' });
      say(`Deleted "${d.title}".`);
      loadDatasets();
    } catch (err) { say('Delete failed. ' + err.message, 'error'); del.disabled = false; }
  }
});

// ---- New dataset ----
$('#n-files').addEventListener('change', (e) => {
  const files = [...e.target.files];
  const bytes = files.reduce((s, f) => s + f.size, 0);
  $('#n-count').textContent = files.length ? `${plural(files.length, 'image')} selected, ${fmtBytes(bytes)}` : '';
});

$('#new-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#n-submit');
  btn.disabled = true; btn.textContent = 'Uploading, please wait…';
  clearSay();
  try {
    const r = await authed('/api/admin/datasets', { method: 'POST', body: new FormData(e.target) });
    let msg = `Published "${r.dataset.title}" with ${plural(r.added, 'image')}.`;
    if (r.failed.length) msg += ` ${r.failed.length} failed: ${r.failed.slice(0, 5).join(', ')}.`;
    e.target.reset(); $('#n-count').textContent = '';
    document.querySelector('[data-tab=datasets]').click();
    say(msg, r.failed.length ? 'error' : 'ok');
  } catch (err) { say('Could not publish. ' + err.message, 'error'); }
  finally { btn.disabled = false; btn.textContent = 'Publish dataset'; }
});

// ---- Edit dataset ----
function openEditor(d) {
  editSlug = d.slug; editPage = 1; editLoaded = 0;
  $('#e-id').value = d.id;
  $('#e-title').value = d.title;
  $('#e-desc').value = d.description;
  $('#e-cat').value = d.category;
  $('#e-lic').value = d.license;
  $('#e-thumbs').innerHTML = '';
  $('#e-msg').innerHTML = '';
  $('#e-files').value = '';
  editor.showModal();
  loadEditThumbs();
}

async function loadEditThumbs() {
  const data = await api(`/api/datasets/${encodeURIComponent(editSlug)}/images?page=${editPage}&limit=60`);
  editTotal = data.total;
  editLoaded += data.items.length;
  $('#e-thumbs').insertAdjacentHTML('beforeend', data.items.map((i) => `
    <div class="edit-thumb" data-img="${i.id}">
      <img src="${esc(i.thumb_url)}" alt="${esc(i.filename)}" loading="lazy" title="${esc(i.filename)}">
      <button type="button" data-rm="${i.id}">Remove</button>
    </div>`).join(''));
  $('#e-count').textContent = `(${editTotal.toLocaleString()})`;
  $('#e-more').hidden = editLoaded >= editTotal;
}

$('#e-more').addEventListener('click', () => { editPage++; loadEditThumbs(); });

$('#e-thumbs').addEventListener('click', async (e) => {
  const rm = e.target.closest('[data-rm]');
  if (!rm) return;
  if (!confirm('Remove this image from the dataset? It is deleted from Cloudinary too.')) return;
  rm.disabled = true;
  try {
    await authed('/api/admin/images/' + rm.dataset.rm, { method: 'DELETE' });
    rm.closest('.edit-thumb').remove();
    editTotal--; editLoaded--;
    $('#e-count').textContent = `(${editTotal.toLocaleString()})`;
  } catch (err) { $('#e-msg').innerHTML = `<div class="notice error">${esc(err.message)}</div>`; rm.disabled = false; }
});

$('#e-upload').addEventListener('click', async () => {
  const files = $('#e-files').files;
  if (!files.length) { $('#e-msg').innerHTML = '<div class="notice error">Choose at least one image first.</div>'; return; }
  const fd = new FormData();
  [...files].forEach((f) => fd.append('images', f));
  const btn = $('#e-upload');
  btn.disabled = true; btn.textContent = 'Uploading…';
  try {
    const r = await authed(`/api/admin/datasets/${$('#e-id').value}/images`, { method: 'POST', body: fd });
    $('#e-msg').innerHTML = `<div class="notice ${r.failed.length ? 'error' : 'ok'}">Added ${plural(r.added, 'image')}.${r.failed.length ? ' Failed: ' + esc(r.failed.join(', ')) : ''}</div>`;
    $('#e-files').value = '';
    $('#e-thumbs').innerHTML = ''; editPage = 1; editLoaded = 0;
    loadEditThumbs();
  } catch (err) { $('#e-msg').innerHTML = `<div class="notice error">${esc(err.message)}</div>`; }
  finally { btn.disabled = false; btn.textContent = 'Upload selected images'; }
});

$('#edit-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#e-save');
  btn.disabled = true;
  try {
    await authed('/api/admin/datasets/' + $('#e-id').value, {
      method: 'PUT',
      json: { title: $('#e-title').value, description: $('#e-desc').value, category: $('#e-cat').value, license: $('#e-lic').value },
    });
    editor.close();
    say('Changes saved.');
    loadDatasets();
  } catch (err) { $('#e-msg').innerHTML = `<div class="notice error">${esc(err.message)}</div>`; }
  finally { btn.disabled = false; }
});
$('#e-cancel').addEventListener('click', () => { editor.close(); loadDatasets(); });

// ---- Storage report ----
async function loadStorage() {
  const box = $('#storage');
  box.innerHTML = '<p class="muted">Loading storage report…</p>';
  try {
    const s = await authed('/api/admin/storage');
    const c = s.cloudinary, db = s.database;
    box.innerHTML = `
      <div class="cards3">
        <div class="panel">
          <h3>Database (PostgreSQL)</h3>
          <p class="muted" style="margin-top:0">Stores dataset details, image records and the admin login. It does not hold the image files.</p>
          <dl class="kv">
            <dt>Host</dt><dd>${esc(db.host)}</dd>
            <dt>Database</dt><dd>${esc(db.name)}</dd>
            <dt>Size</dt><dd>${fmtBytes(db.size_bytes)}</dd>
            <dt>Table: datasets</dt><dd>${db.tables.datasets.toLocaleString()} rows</dd>
            <dt>Table: images</dt><dd>${db.tables.images.toLocaleString()} rows</dd>
            <dt>Table: admins</dt><dd>${db.tables.admins.toLocaleString()} rows</dd>
          </dl>
        </div>
        <div class="panel">
          <h3>Image files (Cloudinary)</h3>
          <p class="muted" style="margin-top:0">Stores the actual image files. The database keeps each image's link and public ID.</p>
          <dl class="kv">
            <dt>Cloud name</dt><dd>${esc(c.cloud_name)}</dd>
            <dt>Folder</dt><dd>${esc(c.folder)}&lt;dataset-slug&gt;</dd>
            <dt>Images in this app</dt><dd>${fmtBytes(c.image_bytes_in_db)}</dd>
            <dt>Whole account</dt><dd>${c.account_storage_bytes == null ? 'Not available' : fmtBytes(c.account_storage_bytes)}</dd>
          </dl>
        </div>
      </div>

      <h3 style="margin-bottom:.6rem">Storage by dataset</h3>
      <div class="table-wrap" style="margin-bottom:1.75rem">
        <table>
          <thead><tr><th>Dataset</th><th>Cloudinary folder</th><th>Images</th><th>Size</th></tr></thead>
          <tbody>${s.datasets.length ? s.datasets.map((d) => `
            <tr><td>${esc(d.title)}</td><td><code>agri-datahub/${esc(d.slug)}</code></td><td>${d.image_count.toLocaleString()}</td><td>${fmtBytes(d.bytes)}</td></tr>`).join('')
            : '<tr><td colspan="4" class="muted" style="text-align:center;padding:1.5rem">Nothing stored yet.</td></tr>'}
          </tbody>
        </table>
      </div>

      <h3 style="margin-bottom:.6rem">Latest images: database record to Cloudinary file</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th></th><th>File</th><th>Dataset</th><th>Cloudinary public ID</th></tr></thead>
          <tbody>${s.recent_images.length ? s.recent_images.map((i) => `
            <tr>
              <td><img src="${esc(i.thumb_url)}" alt="" width="64" height="48" style="border-radius:4px;object-fit:cover"></td>
              <td>${esc(i.filename)}</td><td>${esc(i.dataset)}</td><td><code>${esc(i.cloudinary_public_id)}</code></td>
            </tr>`).join('') : '<tr><td colspan="4" class="muted" style="text-align:center;padding:1.5rem">No images yet.</td></tr>'}
          </tbody>
        </table>
      </div>`;
  } catch (err) { box.innerHTML = `<div class="notice error">Could not load the storage report. ${esc(err.message)}</div>`; }
}

render();
