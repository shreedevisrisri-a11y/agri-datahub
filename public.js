const express = require('express');
const archiver = require('archiver');
const { Readable } = require('stream');
const pool = require('../db');
const { thumb, preview, attachmentUrl } = require('../cloudinary');

const router = express.Router();

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// ---- Dataset list (search, category filter, pagination) ----
router.get('/datasets', async (req, res, next) => {
  try {
    const q = (req.query.q || '').toString().trim().slice(0, 100) || null;
    const category = (req.query.category || '').toString().trim() || null;
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 12, 1), 100);
    const page = Math.max(parseInt(req.query.page) || 1, 1);

    const { rows } = await pool.query(
      `SELECT d.id, d.title, d.slug, d.description, d.category, d.license, d.downloads,
              d.created_at, d.updated_at,
              COUNT(i.id)::int AS image_count,
              COALESCE(SUM(i.size_bytes), 0)::float8 AS total_bytes,
              (SELECT url FROM images WHERE dataset_id = d.id ORDER BY id LIMIT 1) AS cover_url,
              COUNT(*) OVER()::int AS total_count
       FROM datasets d
       LEFT JOIN images i ON i.dataset_id = d.id
       WHERE ($1::text IS NULL OR d.title ILIKE '%' || $1 || '%' OR d.description ILIKE '%' || $1 || '%')
         AND ($2::text IS NULL OR d.category = $2)
       GROUP BY d.id
       ORDER BY d.created_at DESC
       LIMIT $3 OFFSET $4`,
      [q, category, limit, (page - 1) * limit]
    );

    res.json({
      total: rows[0]?.total_count || 0,
      page,
      limit,
      items: rows.map(({ total_count, cover_url, ...d }) => ({
        ...d,
        cover_thumb: cover_url ? thumb(cover_url, 640, 420) : null,
      })),
    });
  } catch (err) { next(err); }
});

router.get('/categories', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT DISTINCT category FROM datasets ORDER BY category');
    res.json(rows.map((r) => r.category));
  } catch (err) { next(err); }
});

// ---- Single dataset ----
router.get('/datasets/:slug', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT d.id, d.title, d.slug, d.description, d.category, d.license, d.downloads,
              d.created_at, d.updated_at,
              COUNT(i.id)::int AS image_count,
              COALESCE(SUM(i.size_bytes), 0)::float8 AS total_bytes
       FROM datasets d LEFT JOIN images i ON i.dataset_id = d.id
       WHERE d.slug = $1 GROUP BY d.id`,
      [req.params.slug]
    );
    if (!rows.length) return res.status(404).json({ error: 'Dataset not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ---- Images of a dataset (paginated) ----
router.get('/datasets/:slug/images', async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 24, 1), 100);
    const page = Math.max(parseInt(req.query.page) || 1, 1);

    const ds = await pool.query('SELECT id FROM datasets WHERE slug = $1', [req.params.slug]);
    if (!ds.rows.length) return res.status(404).json({ error: 'Dataset not found' });

    const { rows } = await pool.query(
      `SELECT id, filename, url, format, size_bytes::float8 AS size_bytes, width, height,
              COUNT(*) OVER()::int AS total_count
       FROM images WHERE dataset_id = $1 ORDER BY id LIMIT $2 OFFSET $3`,
      [ds.rows[0].id, limit, (page - 1) * limit]
    );

    res.json({
      total: rows[0]?.total_count || 0,
      page,
      limit,
      items: rows.map(({ url, total_count, ...img }) => ({
        ...img,
        thumb_url: thumb(url, 400, 300),
        preview_url: preview(url),
        download_url: `/api/images/${img.id}/download`,
      })),
    });
  } catch (err) { next(err); }
});

// ---- Download one image (original file) ----
router.get('/images/:id/download', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid image id' });
    const { rows } = await pool.query('SELECT url, filename FROM images WHERE id = $1', [id]);
    if (!rows.length) return res.status(404).json({ error: 'Image not found' });
    res.redirect(attachmentUrl(rows[0].url, rows[0].filename));
  } catch (err) { next(err); }
});

// ---- Show one image itself (backend picture view; streams the file, no redirect) ----
router.get('/images/:id/view', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid image id' });
    const { rows } = await pool.query('SELECT url FROM images WHERE id = $1', [id]);
    if (!rows.length) return res.status(404).json({ error: 'Image not found' });
    const upstream = await fetch(rows[0].url);
    if (!upstream.ok || !upstream.body) return res.status(502).json({ error: 'Image file could not be fetched from storage' });
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/jpeg');
    Readable.fromWeb(upstream.body).pipe(res);
  } catch (err) { next(err); }
});

// ---- Download the whole dataset as ZIP (streamed, images + metadata.csv) ----
router.get('/datasets/:slug/download', async (req, res, next) => {
  try {
    const ds = await pool.query('SELECT id, slug FROM datasets WHERE slug = $1', [req.params.slug]);
    if (!ds.rows.length) return res.status(404).json({ error: 'Dataset not found' });
    const dataset = ds.rows[0];

    const { rows: images } = await pool.query(
      'SELECT filename, url, format, width, height, size_bytes FROM images WHERE dataset_id = $1 ORDER BY id',
      [dataset.id]
    );
    if (!images.length) return res.status(404).json({ error: 'This dataset has no images yet' });

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${dataset.slug}.zip"`);

    const archive = archiver('zip', { zlib: { level: 0 } }); // images are already compressed
    let aborted = false;
    let wake;
    const abortSignal = new Promise((r) => { wake = r; });
    res.on('close', () => {
      if (!res.writableEnded) { aborted = true; archive.abort(); wake(); }
    });
    archive.on('error', (err) => { console.error('zip error:', err.message); aborted = true; wake(); res.destroy(err); });
    archive.pipe(res);

    const used = new Set();
    const manifest = ['filename,format,width,height,size_bytes'];

    for (const img of images) {
      if (aborted) break;
      let name = img.filename.replace(/[\\/:*?"<>|]+/g, '_');
      if (used.has(name)) {
        const dot = name.lastIndexOf('.');
        const stem = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot) : '';
        let n = 2;
        while (used.has(`${stem}_${n}${ext}`)) n++;
        name = `${stem}_${n}${ext}`;
      }
      used.add(name);

      let upstream;
      try { upstream = await fetch(img.url); } catch { continue; }
      if (!upstream.ok || !upstream.body) continue;

      manifest.push([name, img.format, img.width, img.height, img.size_bytes].map(csvCell).join(','));
      await Promise.race([
        new Promise((resolve) => {
          archive.once('entry', resolve);
          archive.append(Readable.fromWeb(upstream.body), { name: `images/${name}` });
        }),
        abortSignal,
      ]);
    }

    if (!aborted) {
      archive.append(manifest.join('\n') + '\n', { name: 'metadata.csv' });
      await archive.finalize();
      pool.query('UPDATE datasets SET downloads = downloads + 1 WHERE id = $1', [dataset.id]).catch(() => {});
    }
  } catch (err) { next(err); }
});

module.exports = router;
