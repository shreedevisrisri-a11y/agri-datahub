// folder-upload.js
// Adds "choose a whole folder" + batch uploading on top of admin.js. Nothing in admin.js needs to change.
(function () {
  var MAX = 10 * 1024 * 1024;
  var CHUNK = 10; // images per request
  var q = function (s) { return document.querySelector(s); };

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

  async function sendInChunks(files, firstUrl, nextUrl, fields, onProgress, out) {
    var url = firstUrl;
    var total = files.length;
    for (var i = 0; i < Math.max(total, 1); i += CHUNK) {
      var fd = new FormData();
      if (i === 0 && fields) Object.keys(fields).forEach(function (k) { fd.append(k, fields[k]); });
      files.slice(i, i + CHUNK).forEach(function (f) { fd.append('images', f, f.name); });
      var r = await authed(url, { method: 'POST', body: fd });
      if (r.dataset) { out.dataset = r.dataset; if (nextUrl) url = nextUrl(r.dataset.id); }
      out.added += r.added;
      Array.prototype.push.apply(out.failed, r.failed);
      if (onProgress) onProgress(Math.min(i + CHUNK, total), total);
    }
  }

  function failedNote(failed) {
    return failed.length ? ' ' + failed.length + ' failed: ' + failed.slice(0, 5).join(', ') + '.' : '';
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
    var form = e.target;
    var btn = q('#n-submit');
    var f = form.elements;
    var fields = { title: f.title.value, description: f.description.value, category: f.category.value, license: f.license.value };
    var files = collect('#n-files', '#n-folder').ok;
    var out = { dataset: null, added: 0, failed: [] };
    btn.disabled = true; btn.textContent = 'Uploading, please wait…';
    try {
      await sendInChunks(files, '/api/admin/datasets',
        function (id) { return '/api/admin/datasets/' + id + '/images'; },
        fields,
        function (done, total) { btn.textContent = 'Uploaded ' + done + ' of ' + total + '…'; },
        out);
      var msg = 'Published "' + out.dataset.title + '" with ' + out.added + ' image(s).' + failedNote(out.failed);
      form.reset(); nCount.textContent = '';
      q('[data-tab=datasets]').click();
      say(msg, out.failed.length ? 'error' : 'ok');
    } catch (err) {
      if (out.dataset) {
        say('Upload stopped after ' + out.added + ' image(s). The dataset "' + out.dataset.title + '" was created. Open it with Edit and add the remaining images. (' + err.message + ')', 'error');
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
    var files = collect('#e-files', '#e-folder').ok;
    if (!files.length) { msg.innerHTML = '<div class="notice error">Choose some images or a folder first.</div>'; return; }
    var out = { dataset: null, added: 0, failed: [] };
    b.disabled = true; b.textContent = 'Uploading…'; msg.innerHTML = '';
    try {
      await sendInChunks(files, '/api/admin/datasets/' + q('#e-id').value + '/images', null, null,
        function (done, total) { b.textContent = 'Uploaded ' + done + ' of ' + total + '…'; }, out);
      msg.innerHTML = '<div class="notice ' + (out.failed.length ? 'error' : 'ok') + '">Added ' + out.added + ' image(s).' + esc(failedNote(out.failed)) + '</div>';
    } catch (err) {
      msg.innerHTML = '<div class="notice error">Stopped after ' + out.added + ' image(s). ' + esc(err.message) + '</div>';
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
