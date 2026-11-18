// folder-upload.js  (v2)
// Adds "choose a whole folder" + safe batch uploading on top of admin.js. Nothing in admin.js needs to change.
// - uploads 5 images per request
// - retries a failed batch up to 3 times (checks what already arrived, so no duplicates)
// - keeps going if one batch fails, and lists what did not upload
// - when adding to an existing dataset, skips images whose file name is already there
(function () {
  var MAX = 10 * 1024 * 1024;
  var CHUNK = 5;
  var DELAYS = window.FOLDER_UPLOAD_DELAYS || [3000, 8000, 15000];
  var q = function (s) { return document.querySelector(s); };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  function pickImages(list) {
    var ok = [], skipped = [];
    Array.prototype.forEach.call(list, function (f) {
      if (!f.type || f.type.indexOf('image/') !== 0) skipped.push(f.name);
      else if (f.size > MAX) skipped.push(f.name + ' (over 10 MB)');
      else ok.push(f);
    });
    return { ok: ok, skipped: skipped };
  }

  function collect(filesSel, folderSel) {
    var all = [];
    Array.prototype.push.apply(all, q(filesSel).files || []);
    Array.prototype.push.apply(all, q(folderSel).files || []);
    return pickImages(all);
  }

  function showCount(filesSel, folderSel, el) {
    var r = collect(filesSel, folderSel);
    var bytes = r.ok.reduce(function (s, f) { return s + f.size; }, 0);
    var t = r.ok.length ? r.ok.length + ' image(s) selected, ' + fmtBytes(bytes) + '.' : '';
    if (r.skipped.length) t += ' Skipped ' + r.skipped.length + ' (not an image, or over 10 MB).';
    el.textContent = t;
  }

  // names of every image already stored in a dataset
  async function existingNames(slug) {
    var names = new Set(), fetched = 0, total = 0, page = 1, d;
    do {
      d = await api('/api/datasets/' + encodeURIComponent(slug) + '/images?limit=100&page=' + page);
      total = d.total;
      fetched += d.items.length;
      d.items.forEach(function (i) { names.add(i.filename); });
      page++;
    } while (fetched < total && d.items.length);
    return names;
  }

  function postBatch(url, batch, fields) {
    var fd = new FormData();
    if (fields) Object.keys(fields).forEach(function (k) { fd.append(k, fields[k]); });
    batch.forEach(function (f) { fd.append('images', f, f.name); });
    return authed(url, { method: 'POST', body: fd });
  }

  // opts: files, out, onProgress, createFields (new dataset) OR datasetId + slug (existing dataset)
  async function run(opts) {
    var files = opts.files, out = opts.out, total = files.length;
    var i = 0, strikes = 0, lastErr = null;

    if (opts.createFields) {
      // The request that creates the dataset is tried once only (a blind retry could create two datasets).
      var first = files.slice(0, CHUNK);
      var r = await postBatch('/api/admin/datasets', first, opts.createFields);
      out.dataset = r.dataset; out.added += r.added;
      Array.prototype.push.apply(out.failed, r.failed);
      opts.datasetId = r.dataset.id; opts.slug = r.dataset.slug;
      i = CHUNK;
      if (opts.onProgress) opts.onProgress(Math.min(i, total), total);
    }

    var url = '/api/admin/datasets/' + opts.datasetId + '/images';
    for (; i < total; i += CHUNK) {
      var batch = files.slice(i, i + CHUNK);
      var ok = false;
      for (var attempt = 0; attempt <= DELAYS.length && !ok; attempt++) {
        try {
          if (attempt > 0) {
            await sleep(DELAYS[attempt - 1]);
            // an earlier try may have partly arrived: send only what is still missing
            var have = await existingNames(opts.slug);
            var before = batch.length;
            batch = batch.filter(function (f) { return !have.has(f.name); });
            out.added += before - batch.length;
          }
          if (batch.length) {
            var r2 = await postBatch(url, batch, null);
            out.added += r2.added;
            Array.prototype.push.apply(out.failed, r2.failed);
          }
          ok = true;
        } catch (err) {
          if (err.status === 401) throw err;
          lastErr = err;
        }
      }
      if (!ok) {
        batch.forEach(function (f) { out.failed.push(f.name); });
        strikes++;
        if (strikes >= 3) {
          // server looks down: stop and list everything that was not sent
          files.slice(i + CHUNK).forEach(function (f) { out.failed.push(f.name); });
          out.stopped = lastErr ? lastErr.message : 'server not responding';
          break;
        }
      } else { strikes = 0; }
      if (opts.onProgress) opts.onProgress(Math.min(i + CHUNK, total), total);
    }
  }

  function summary(out, total) {
    var t = out.added + ' of ' + total + ' image(s) uploaded.';
    if (out.failed.length) {
      t += ' ' + out.failed.length + ' did not upload (' + out.failed.slice(0, 4).join(', ') + (out.failed.length > 4 ? ', …' : '') + ').' +
        ' Open the dataset with Edit, choose the same folder again and press Upload: images already there are skipped automatically.';
    }
    if (out.stopped) t += ' The server stopped responding (' + out.stopped + ').';
    return t;
  }

  // ---- live counts when files / folder are chosen ----
  var nCount = q('#n-count');
  q('#n-files').addEventListener('change', function () { showCount('#n-files', '#n-folder', nCount); });
  q('#n-folder').addEventListener('change', function () { showCount('#n-files', '#n-folder', nCount); });

  var eSel = document.createElement('div');
  eSel.className = 'hint';
  eSel.style.margin = '.4rem 0';
  q('#e-folder').insertAdjacentElement('afterend', eSel);
  q('#e-files').addEventListener('change', function () { showCount('#e-files', '#e-folder', eSel); });
  q('#e-folder').addEventListener('change', function () { showCount('#e-files', '#e-folder', eSel); });

  // ---- New dataset: runs BEFORE the old handler and stops it ----
  document.addEventListener('submit', async function (e) {
    if (e.target.id !== 'new-form') return;
    e.preventDefault();
    e.stopPropagation();
    var form = e.target, btn = q('#n-submit'), f = form.elements;
    var fields = { title: f.title.value, description: f.description.value, category: f.category.value, license: f.license.value };
    var files = collect('#n-files', '#n-folder').ok;
    var out = { dataset: null, added: 0, failed: [], stopped: null };
    btn.disabled = true; btn.textContent = 'Uploading, please wait…';
    try {
      await run({
        files: files, out: out, createFields: fields,
        onProgress: function (done, total) { btn.textContent = 'Uploaded ' + done + ' of ' + total + '…'; }
      });
      var msg = 'Dataset "' + out.dataset.title + '": ' + summary(out, files.length);
      form.reset(); nCount.textContent = '';
      q('[data-tab=datasets]').click();
      say(msg, out.failed.length ? 'error' : 'ok');
    } catch (err) {
      if (out.dataset) {
        say('Dataset "' + out.dataset.title + '" was created, but the upload stopped: ' + err.message + '. ' + summary(out, files.length), 'error');
        form.reset(); nCount.textContent = '';
        loadDatasets();
      } else {
        say('Could not publish. ' + err.message, 'error');
      }
    } finally { btn.disabled = false; btn.textContent = 'Publish dataset'; }
  }, true);

  // ---- Edit dataset: "Upload selected images" ----
  document.addEventListener('click', async function (e) {
    var b = e.target.closest && e.target.closest('#e-upload');
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    var msg = q('#e-msg');
    var chosen = collect('#e-files', '#e-folder').ok;
    if (!chosen.length) { msg.innerHTML = '<div class="notice error">Choose some images or a folder first.</div>'; return; }
    var out = { dataset: null, added: 0, failed: [], stopped: null };
    b.disabled = true; b.textContent = 'Checking…'; msg.innerHTML = '';
    try {
      var have = await existingNames(editSlug);
      var files = chosen.filter(function (f) { return !have.has(f.name); });
      var already = chosen.length - files.length;
      if (!files.length) {
        msg.innerHTML = '<div class="notice ok">All ' + chosen.length + ' image(s) are already in this dataset. Nothing to upload.</div>';
      } else {
        b.textContent = 'Uploading…';
        await run({
          files: files, out: out, datasetId: q('#e-id').value, slug: editSlug,
          onProgress: function (done, total) { b.textContent = 'Uploaded ' + done + ' of ' + total + '…'; }
        });
        var note = already ? ' (' + already + ' already in the dataset, skipped.)' : '';
        msg.innerHTML = '<div class="notice ' + (out.failed.length ? 'error' : 'ok') + '">' + esc(summary(out, files.length) + note) + '</div>';
      }
    } catch (err) {
      msg.innerHTML = '<div class="notice error">Stopped: ' + esc(err.message) + '. ' + esc(summary(out, chosen.length)) + '</div>';
    } finally {
      q('#e-files').value = ''; q('#e-folder').value = ''; eSel.textContent = '';
      b.disabled = false; b.textContent = 'Upload selected images';
      q('#e-thumbs').innerHTML = ''; editPage = 1; editLoaded = 0;
      loadEditThumbs();
    }
  }, true);

  // clear a stale folder choice whenever the edit window closes
  q('#editor').addEventListener('close', function () { q('#e-folder').value = ''; eSel.textContent = ''; });
})();
