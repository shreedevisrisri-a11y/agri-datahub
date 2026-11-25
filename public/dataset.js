const slug = new URLSearchParams(location.search).get('slug');
const thumbs = document.getElementById('thumbs');
const moreBtn = document.getElementById('more');
const box = document.getElementById('lightbox');
let page = 1, total = 0, items = [], current = -1;

function showError(msg) {
  document.getElementById('error').innerHTML = `<div class="notice error">${esc(msg)}</div>`;
}

async function loadDataset() {
  if (!slug) return showError('No dataset selected. Go back and choose one from the list.');
  try {
    const d = await api('/api/datasets/' + encodeURIComponent(slug));
    document.title = d.title + ' | AgriDataHub';
    document.getElementById('category').textContent = d.category;
    document.getElementById('title').textContent = d.title;
    document.getElementById('description').textContent = d.description || 'No description provided.';
    document.getElementById('zip').href = `/api/datasets/${encodeURIComponent(d.slug)}/download`;
    if (!d.image_count) document.getElementById('zip').hidden = true;
    document.getElementById('meta').innerHTML = [
      ['Images', d.image_count.toLocaleString()],
      ['Total size', fmtBytes(d.total_bytes)],
      ['Downloads', d.downloads.toLocaleString()],
      ['License', d.license],
      ['Last updated', fmtDate(d.updated_at)],
    ].map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('');
    document.getElementById('content').hidden = false;
    await loadImages();
  } catch (err) {
    showError(err.status === 404 ? 'This dataset does not exist or was removed.' : 'Could not load this dataset. ' + err.message);
  }
}

async function loadImages() {
  const data = await api(`/api/datasets/${encodeURIComponent(slug)}/images?page=${page}&limit=24`);
  total = data.total;
  const start = items.length;
  items.push(...data.items);
  if (!total) {
    thumbs.innerHTML = '<div class="empty-state">This dataset has no images yet.</div>';
  } else {
    thumbs.insertAdjacentHTML('beforeend', data.items.map((img, i) =>
      `<button class="thumb" data-i="${start + i}" aria-label="View ${esc(img.filename)}">
        <img src="${esc(img.thumb_url)}" alt="${esc(img.filename)}" loading="lazy">
        <span class="name">${esc(img.filename)}</span>
      </button>`).join(''));
  }
  document.getElementById('shown').textContent = total ? `Showing ${items.length} of ${total.toLocaleString()}` : '';
  moreBtn.hidden = items.length >= total;
}

function openAt(i) {
  if (i < 0 || i >= items.length) return;
  current = i;
  const img = items[i];
  document.getElementById('lb-img').src = img.preview_url;
  document.getElementById('lb-img').alt = img.filename;
  document.getElementById('lb-name').textContent = img.filename;
  const dims = img.width && img.height ? `${img.width} x ${img.height} px, ` : '';
  document.getElementById('lb-info').textContent = `${dims}${fmtBytes(img.size_bytes)}`;
  document.getElementById('lb-download').href = img.download_url;
  document.getElementById('lb-prev').disabled = i === 0;
  document.getElementById('lb-next').disabled = i === items.length - 1 && items.length >= total;
  if (!box.open) box.showModal();
}

thumbs.addEventListener('click', (e) => {
  const b = e.target.closest('.thumb');
  if (b) openAt(Number(b.dataset.i));
});
moreBtn.addEventListener('click', async () => { page++; moreBtn.disabled = true; try { await loadImages(); } finally { moreBtn.disabled = false; } });
document.getElementById('lb-close').addEventListener('click', () => box.close());
document.getElementById('lb-prev').addEventListener('click', () => openAt(current - 1));
document.getElementById('lb-next').addEventListener('click', async () => {
  if (current === items.length - 1 && items.length < total) { page++; await loadImages(); }
  openAt(current + 1);
});
box.addEventListener('click', (e) => { if (e.target === box) box.close(); });
document.addEventListener('keydown', (e) => {
  if (!box.open) return;
  if (e.key === 'ArrowLeft') openAt(current - 1);
  if (e.key === 'ArrowRight') document.getElementById('lb-next').click();
});

loadDataset();
