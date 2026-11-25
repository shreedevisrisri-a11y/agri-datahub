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
  ['datasets', 'new', 'images', 'storage'].forEach((n) => { $('#tab-' + n).hidden = n !== t.dataset.tab; });
  clearSay();
  if (t.dataset.tab === 'storage') loadStorage();
  if (t.dataset.tab === 'images') openImagesTab();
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

// ---- Uploading: files or a whole folder, in small safe batches ----
const MAX_BYTES = 10 * 1024 * 1024;
const CHUNK = 5; // images per request, keeps the server's memory use small
const RETRY_DELAYS = window.UPLOAD_RETRY_DELAYS || [3000, 8000, 15000];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pickImages(list) {
  const ok = [], skipped = [], big = [];
  for (const f of list) {
    if (!f.type || !f.type.startsWith('image/')) skipped.push(f.name);
    else if (f.size > MAX_BYTES) big.push(f.name);
    else ok.push(f);
  }
  return { ok, skipped, big };
}

function extSummary(names) {
  const c = {};
  names.forEach((n) => { const m = /\.[^.\/]+$/.exec(n); const e = m ? m[0].toLowerCase() : '(no extension)'; c[e] = (c[e] || 0) + 1; });
  return Object.keys(c).slice(0, 4).map((k) => `${c[k]} x ${k}`).join(', ');
}

function hasDuplicateNames(files) {
  const seen = new Set();
  for (const f of files) { if (seen.has(f.name)) return true; seen.add(f.name); }
  return false;
}

// When a folder holds the same file name twice (different sub-folders), names alone are not enough.
const keyOf = (name, size, useSize) => (useSize ? `${name}|${size}` : name);

function collect(filesSel, folderSel) {
  return pickImages([...($(filesSel).files || []), ...($(folderSel).files || [])]);
}

function leftOut(r) {
  let t = '';
  if (r.skipped.length) t += ` Not images, left out: ${r.skipped.length} (${extSummary(r.skipped)}).`;
  if (r.big.length) t += ` Over 10 MB, left out: ${r.big.length}.`;
  return t;
}

function showCount(filesSel, folderSel, el) {
  const r = collect(filesSel, folderSel);
  const bytes = r.ok.reduce((s, f) => s + f.size, 0);
  el.textContent = ((r.ok.length ? `${r.ok.length} image(s) ready, ${fmtBytes(bytes)}.` : '') + leftOut(r)).trim();
}

// Every image already stored in a dataset: [{name, size}]
async function existingItems(slug) {
  const items = [];
  let total = 0, page = 1, d;
  do {
    d = await api(`/api/datasets/${encodeURIComponent(slug)}/images?limit=100&page=${page}`);
    total = d.total;
    d.items.forEach((i) => items.push({ name: i.filename, size: Math.round(i.size_bytes) }));
    page++;
  } while (items.length < total && d.items.length);
  return items;
}

const haveSet = (items, useSize) => new Set(items.map((i) => keyOf(i.name, i.size, useSize)));

function postBatch(url, batch, fields) {
  const fd = new FormData();
  if (fields) Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
  batch.forEach((f) => fd.append('images', f, f.name));
  return authed(url, { method: 'POST', body: fd });
}

// opts: files, out, onProgress, createFields (new dataset) OR datasetId + slug (existing dataset), useSize
async function runUpload(opts) {
  const { files, out } = opts;
  const total = files.length;
  let i = 0, strikes = 0, lastErr = null;

  if (opts.createFields) {
    // The request that creates the dataset is tried once only (a blind retry could create two datasets).
    const first = files.slice(0, CHUNK);
    const r = await postBatch('/api/admin/datasets', first, opts.createFields);
    out.dataset = r.dataset; out.added += r.added; out.failed.push(...r.failed);
    opts.datasetId = r.dataset.id; opts.slug = r.dataset.slug;
    i = CHUNK;
    if (opts.onProgress) opts.onProgress(Math.min(i, total), total);
  }

  const url = `/api/admin/datasets/${opts.datasetId}/images`;
  for (; i < total; i += CHUNK) {
    let batch = files.slice(i, i + CHUNK);
    let ok = false;
    for (let attempt = 0; attempt <= RETRY_DELAYS.length && !ok; attempt++) {
      try {
        if (attempt > 0) {
          await sleep(RETRY_DELAYS[attempt - 1]);
          // an earlier try may have partly arrived: send only what is still missing
          const have = haveSet(await existingItems(opts.slug), opts.useSize);
          const before = batch.length;
          batch = batch.filter((f) => !have.has(keyOf(f.name, f.size, opts.useSize)));
          out.added += before - batch.length;
        }
        if (batch.length) {
          const r = await postBatch(url, batch, null);
          out.added += r.added; out.failed.push(...r.failed);
        }
        ok = true;
      } catch (err) {
        if (err.status === 401) throw err;
        lastErr = err;
      }
    }
    if (!ok) {
      batch.forEach((f) => out.failed.push(f.name));
      strikes++;
      if (strikes >= 3) {
        // server looks down: stop and list everything that was not sent
        files.slice(i + CHUNK).forEach((f) => out.failed.push(f.name));
        out.stopped = lastErr ? lastErr.message : 'server not responding';
        break;
      }
    } else { strikes = 0; }
    if (opts.onProgress) opts.onProgress(Math.min(i + CHUNK, total), total);
  }
}

function summary(out, total) {
  let t = `${out.added} of ${total} image(s) uploaded.`;
  if (out.failed.length) {
    t += ` ${out.failed.length} did not upload (${out.failed.slice(0, 4).join(', ')}${out.failed.length > 4 ? ', …' : ''}).` +
      ' Open the dataset with Edit, choose the same folder again and press Upload: images already there are skipped automatically.';
  }
  if (out.stopped) t += ` The server stopped responding (${out.stopped}).`;
  return t;
}

// ---- New dataset ----
$('#n-files').addEventListener('change', () => showCount('#n-files', '#n-folder', $('#n-count')));
$('#n-folder').addEventListener('change', () => showCount('#n-files', '#n-folder', $('#n-count')));

$('#new-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target, btn = $('#n-submit'), f = form.elements;
  const fields = { title: f.title.value, description: f.description.value, category: f.category.value, license: f.license.value };
  const files = collect('#n-files', '#n-folder').ok;
  const out = { dataset: null, added: 0, failed: [], stopped: null };
  btn.disabled = true; btn.textContent = 'Uploading, please wait…';
  clearSay();
  try {
    await runUpload({
      files, out, createFields: fields, useSize: hasDuplicateNames(files),
      onProgress: (done, total) => { btn.textContent = `Uploaded ${done} of ${total}…`; },
    });
    const msg = `Dataset "${out.dataset.title}": ${summary(out, files.length)}`;
    form.reset(); $('#n-count').textContent = '';
    document.querySelector('[data-tab=datasets]').click();
    say(msg, out.failed.length ? 'error' : 'ok');
  } catch (err) {
    if (out.dataset) {
      say(`Dataset "${out.dataset.title}" was created, but the upload stopped: ${err.message}. ${summary(out, files.length)}`, 'error');
      form.reset(); $('#n-count').textContent = '';
      loadDatasets();
    } else {
      say('Could not publish. ' + err.message, 'error');
    }
  } finally { btn.disabled = false; btn.textContent = 'Publish dataset'; }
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
  $('#e-files').value = ''; $('#e-folder').value = ''; $('#e-sel').textContent = '';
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

// Edit window: tell the admin up front what will be uploaded and what will not
let eToken = 0;
async function refreshEdit() {
  const my = ++eToken, el = $('#e-sel');
  const r = collect('#e-files', '#e-folder');
  if (!r.ok.length && !r.skipped.length && !r.big.length) { el.textContent = ''; return; }
  el.textContent = 'Checking what is already in this dataset…';
  try {
    const useSize = hasDuplicateNames(r.ok);
    const have = haveSet(await existingItems(editSlug), useSize);
    if (my !== eToken) return;
    const already = r.ok.filter((f) => have.has(keyOf(f.name, f.size, useSize))).length;
    el.textContent = (`Chosen: ${r.ok.length + r.skipped.length + r.big.length}. Ready: ${r.ok.length}. Already in this dataset: ${already}. ` +
      `Will be uploaded: ${r.ok.length - already}.` + leftOut(r)).trim();
  } catch (err) { if (my === eToken) el.textContent = 'Could not check the dataset: ' + err.message; }
}
$('#e-files').addEventListener('change', refreshEdit);
$('#e-folder').addEventListener('change', refreshEdit);
editor.addEventListener('close', () => { $('#e-folder').value = ''; $('#e-files').value = ''; $('#e-sel').textContent = ''; });

$('#e-upload').addEventListener('click', async () => {
  const btn = $('#e-upload'), msg = $('#e-msg');
  const chosen = collect('#e-files', '#e-folder').ok;
  if (!chosen.length) { msg.innerHTML = '<div class="notice error">Choose some images or a folder first.</div>'; return; }
  const out = { dataset: null, added: 0, failed: [], stopped: null };
  btn.disabled = true; btn.textContent = 'Checking…'; msg.innerHTML = '';
  try {
    const useSize = hasDuplicateNames(chosen);
    const have = haveSet(await existingItems(editSlug), useSize);
    const files = chosen.filter((f) => !have.has(keyOf(f.name, f.size, useSize)));
    const already = chosen.length - files.length;
    if (!files.length) {
      msg.innerHTML = `<div class="notice ok">All ${chosen.length} image(s) are already in this dataset. Nothing to upload.</div>`;
    } else {
      btn.textContent = 'Uploading…';
      await runUpload({
        files, out, datasetId: $('#e-id').value, slug: editSlug, useSize,
        onProgress: (done, total) => { btn.textContent = `Uploaded ${done} of ${total}…`; },
      });
      const note = already ? ` (${already} already in the dataset, skipped.)` : '';
      msg.innerHTML = `<div class="notice ${out.failed.length ? 'error' : 'ok'}">${esc(summary(out, files.length) + note)}</div>`;
    }
  } catch (err) {
    msg.innerHTML = `<div class="notice error">Stopped: ${esc(err.message)}. ${esc(summary(out, chosen.length))}</div>`;
  } finally {
    $('#e-files').value = ''; $('#e-folder').value = ''; $('#e-sel').textContent = '';
    btn.disabled = false; btn.textContent = 'Upload selected images';
    $('#e-thumbs').innerHTML = ''; editPage = 1; editLoaded = 0;
    loadEditThumbs();
  }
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

      <h3 style="margin-bottom:.6rem">Latest images: database record to Cloudinary file <span class="hint">(the All images tab lists every image)</span></h3>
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

// ---- All images tab ----
const IM_LIMIT = 25;
let imPage = 1, imTimer = null, imReq = 0;

async function openImagesTab() {
  try {
    const keep = $('#im-dataset').value;
    const data = await api('/api/datasets?limit=100');
    $('#im-dataset').innerHTML = '<option value="">All datasets</option>' +
      data.items.map((d) => `<option value="${d.id}">${esc(d.title)} (${d.image_count})</option>`).join('');
    $('#im-dataset').value = keep;
  } catch { /* the list below still works */ }
  loadImagesTab(true);
}

async function loadImagesTab(reset) {
  if (reset) imPage = 1;
  const my = ++imReq, rows = $('#im-rows');
  const params = new URLSearchParams({ page: imPage, limit: IM_LIMIT });
  if ($('#im-dataset').value) params.set('dataset_id', $('#im-dataset').value);
  if ($('#im-q').value.trim()) params.set('q', $('#im-q').value.trim());
  rows.innerHTML = '<tr><td colspan="7" class="muted" style="padding:1.5rem;text-align:center">Loading…</td></tr>';
  try {
    const r = await authed('/api/admin/images?' + params);
    if (my !== imReq) return;
    const pages = Math.max(1, Math.ceil(r.total / IM_LIMIT));
    const first = (imPage - 1) * IM_LIMIT;
    rows.innerHTML = r.items.length ? r.items.map((i, n) => `
      <tr>
        <td>${first + n + 1}</td>
        <td><img class="im-thumb" src="${esc(i.thumb_url)}" alt="" width="64" height="48" loading="lazy"></td>
        <td>${esc(i.filename)}</td>
        <td>${esc(i.dataset)}</td>
        <td>${fmtBytes(i.size_bytes)}</td>
        <td><code>${esc(i.cloudinary_public_id)}</code></td>
        <td><a class="btn secondary small" href="/api/images/${i.id}/view" target="_blank" rel="noopener">Open picture</a></td>
      </tr>`).join('')
      : '<tr><td colspan="7" class="muted" style="padding:1.5rem;text-align:center">No images match.</td></tr>';
    $('#im-summary').textContent = r.total ? `${plural(r.total, 'image')} stored (database record, then Cloudinary file).` : '';
    $('#im-page').textContent = `Page ${imPage} of ${pages}`;
    $('#im-prev').disabled = imPage <= 1;
    $('#im-next').disabled = imPage >= pages;
  } catch (err) { rows.innerHTML = `<tr><td colspan="7"><div class="notice error" style="margin:1rem">Could not load images. ${esc(err.message)}</div></td></tr>`; }
}

$('#im-dataset').addEventListener('change', () => loadImagesTab(true));
$('#im-q').addEventListener('input', () => { clearTimeout(imTimer); imTimer = setTimeout(() => loadImagesTab(true), 300); });
$('#im-prev').addEventListener('click', () => { if (imPage > 1) { imPage--; loadImagesTab(false); } });
$('#im-next').addEventListener('click', () => { imPage++; loadImagesTab(false); });

render();
