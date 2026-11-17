const grid = document.getElementById('grid');
const moreBtn = document.getElementById('more');
const errorBox = document.getElementById('error');
let page = 1, q = '', category = '';

function cardHtml(d) {
  const cover = d.cover_thumb
    ? `<div class="cover"><img src="${esc(d.cover_thumb)}" alt="" loading="lazy"></div>`
    : `<div class="cover empty">No images yet</div>`;
  return `<a class="card" href="/dataset.html?slug=${encodeURIComponent(d.slug)}">
    ${cover}
    <div class="body">
      <span class="tag">${esc(d.category)}</span>
      <h3>${esc(d.title)}</h3>
      <p>${esc(d.description) || 'No description yet.'}</p>
      <div class="facts"><span>${plural(d.image_count, 'image')}</span><span>${fmtBytes(d.total_bytes)}</span><span>${plural(d.downloads, 'download')}</span></div>
    </div>
  </a>`;
}

async function load(reset) {
  if (reset) { page = 1; grid.innerHTML = ''; }
  errorBox.innerHTML = '';
  try {
    const params = new URLSearchParams({ page, limit: 12 });
    if (q) params.set('q', q);
    if (category) params.set('category', category);
    const data = await api('/api/datasets?' + params);
    if (reset && !data.items.length) {
      grid.innerHTML = `<div class="empty-state">${q || category ? 'No datasets match your search. Try a different word or category.' : 'No datasets have been published yet. Check back soon.'}</div>`;
    } else {
      grid.insertAdjacentHTML('beforeend', data.items.map(cardHtml).join(''));
    }
    document.getElementById('count').textContent = data.total ? plural(data.total, 'dataset') : '';
    document.getElementById('list-title').textContent = q || category ? 'Search results' : 'All datasets';
    moreBtn.hidden = grid.querySelectorAll('.card').length >= data.total;
  } catch (err) {
    errorBox.innerHTML = `<div class="notice error">Could not load datasets. ${esc(err.message)}</div>`;
  }
}

async function loadStats() {
  try {
    const data = await api('/api/datasets?limit=100');
    const images = data.items.reduce((s, d) => s + d.image_count, 0);
    const bytes = data.items.reduce((s, d) => s + d.total_bytes, 0);
    document.getElementById('stats').innerHTML =
      `<span><strong>${data.total.toLocaleString()}</strong> datasets</span>` +
      `<span><strong>${images.toLocaleString()}</strong> images</span>` +
      `<span><strong>${fmtBytes(bytes)}</strong> of data</span>`;
    const cats = await api('/api/categories');
    const sel = document.getElementById('category');
    cats.forEach((c) => sel.insertAdjacentHTML('beforeend', `<option>${esc(c)}</option>`));
  } catch { /* stats are optional */ }
}

document.getElementById('search').addEventListener('submit', (e) => {
  e.preventDefault();
  q = document.getElementById('q').value.trim();
  category = document.getElementById('category').value;
  load(true);
});
moreBtn.addEventListener('click', () => { page++; load(false); });

loadStats();
load(true);
