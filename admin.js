const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const pool = require('../db');
const { cloudinary, uploadBuffer, deleteFromCloudinary, thumb } = require('../cloudinary');
const requireAdmin = require('../middleware/auth');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 100 },
  fileFilter: (req, file, cb) => {
    if (/^image\//.test(file.mimetype)) return cb(null, true);
    const err = new Error(`"${file.originalname}" is not an image. Only image files can be uploaded.`);
    err.status = 400;
    cb(err);
  },
});

function slugify(title) {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'dataset';
  return `${base}-${crypto.randomBytes(3).toString('hex')}`;
}

function cleanFields(body) {
  return {
    title: (body.title || '').toString().trim().slice(0, 120),
    description: (body.description || '').toString().trim().slice(0, 2000),
    category: ((body.category || '').toString().trim() || 'General').slice(0, 60),
    license: ((body.license || '').toString().trim() || 'CC BY 4.0').slice(0, 60),
  };
}

// Upload files to Cloudinary (3 at a time) and record them in the database.
async function addImages(dataset, files) {
  const folder = `agri-datahub/${dataset.slug}`;
  const queue = [...files];
  const failed = [];
  let added = 0;

  async function worker() {
    while (queue.length) {
      const f = queue.shift();
      try {
        const r = await uploadBuffer(f.buffer, folder);
        await pool.query(
          `INSERT INTO images (dataset_id, filename, cloudinary_public_id, url, format, size_bytes, width, height)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [dataset.id, f.originalname, r.public_id, r.secure_url, r.format, r.bytes, r.width, r.height]
        );
        added++;
      } catch (err) {
        console.error(`Upload failed for ${f.originalname}:`, err.message || err);
        failed.push(f.originalname);
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  await pool.query('UPDATE datasets SET updated_at = now() WHERE id = $1', [dataset.id]);
  return { added, failed };
}

// ---- Login ----
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Try again in 15 minutes.' },
});

router.post('/login', loginLimiter, async (req, res, next) => {
  try {
    const email = (req.body.email || '').toString().trim().toLowerCase();
    const password = (req.body.password || '').toString();
    const { rows } = await pool.query('SELECT id, email, password_hash FROM admins WHERE email = $1', [email]);
    const ok = rows.length && (await bcrypt.compare(password, rows[0].password_hash));
    if (!ok) return res.status(401).json({ error: 'Email or password is incorrect.' });
    const token = jwt.sign({ id: rows[0].id, email: rows[0].email }, process.env.JWT_SECRET, { expiresIn: '8h' });
    res.json({ token, email: rows[0].email });
  } catch (err) { next(err); }
});

// Everything below needs an admin token.
router.use(requireAdmin);

router.get('/me', (req, res) => res.json({ email: req.admin.email }));

// ---- Create dataset (+ images) ----
router.post('/datasets', upload.array('images', 100), async (req, res, next) => {
  try {
    const f = cleanFields(req.body);
    if (!f.title) return res.status(400).json({ error: 'Title is required.' });

    const { rows } = await pool.query(
      `INSERT INTO datasets (title, slug, description, category, license)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, slug, title`,
      [f.title, slugify(f.title), f.description, f.category, f.license]
    );
    const dataset = rows[0];
    const result = await addImages(dataset, req.files || []);
    res.status(201).json({ dataset, ...result });
  } catch (err) { next(err); }
});

// ---- Update dataset details ----
router.put('/datasets/:id', async (req, res, next) => {
  try {
    const f = cleanFields(req.body);
    if (!f.title) return res.status(400).json({ error: 'Title is required.' });
    const { rows } = await pool.query(
      `UPDATE datasets SET title = $1, description = $2, category = $3, license = $4, updated_at = now()
       WHERE id = $5 RETURNING id, slug, title`,
      [f.title, f.description, f.category, f.license, parseInt(req.params.id)]
    );
    if (!rows.length) return res.status(404).json({ error: 'Dataset not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ---- Add more images to a dataset ----
router.post('/datasets/:id/images', upload.array('images', 100), async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT id, slug FROM datasets WHERE id = $1', [parseInt(req.params.id)]);
    if (!rows.length) return res.status(404).json({ error: 'Dataset not found' });
    if (!req.files?.length) return res.status(400).json({ error: 'Choose at least one image.' });
    res.status(201).json(await addImages(rows[0], req.files));
  } catch (err) { next(err); }
});

// ---- Delete one image (Cloudinary + database) ----
router.delete('/images/:id', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT id, cloudinary_public_id FROM images WHERE id = $1', [parseInt(req.params.id)]);
    if (!rows.length) return res.status(404).json({ error: 'Image not found' });
    await deleteFromCloudinary([rows[0].cloudinary_public_id]);
    await pool.query('DELETE FROM images WHERE id = $1', [rows[0].id]);
    res.json({ deleted: true });
  } catch (err) { next(err); }
});

// ---- Delete dataset and all its images (Cloudinary + database) ----
router.delete('/datasets/:id', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id);
    const ds = await pool.query('SELECT id, slug FROM datasets WHERE id = $1', [id]);
    if (!ds.rows.length) return res.status(404).json({ error: 'Dataset not found' });

    const imgs = await pool.query('SELECT cloudinary_public_id FROM images WHERE dataset_id = $1', [id]);
    await deleteFromCloudinary(imgs.rows.map((r) => r.cloudinary_public_id));
    await pool.query('DELETE FROM datasets WHERE id = $1', [id]); // images rows go with it (ON DELETE CASCADE)
    cloudinary.api.delete_folder(`agri-datahub/${ds.rows[0].slug}`).catch(() => {});
    res.json({ deleted: true, images_removed: imgs.rowCount });
  } catch (err) { next(err); }
});

// ---- Every stored image, paged, with dataset + file-name filters (admin "All images" tab) ----
router.get('/images', async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 25, 1), 100);
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const datasetId = parseInt(req.query.dataset_id) || null;
    const q = (req.query.q || '').toString().trim().slice(0, 100) || null;
    const where = `($1::int IS NULL OR i.dataset_id = $1)
                   AND ($2::text IS NULL OR i.filename ILIKE '%' || $2 || '%')`;

    const count = await pool.query(`SELECT COUNT(*)::int AS n FROM images i WHERE ${where}`, [datasetId, q]);
    const { rows } = await pool.query(
      `SELECT i.id, i.filename, i.cloudinary_public_id, i.url, i.size_bytes::float8 AS size_bytes,
              i.width, i.height, i.created_at, d.id AS dataset_id, d.title AS dataset
       FROM images i JOIN datasets d ON d.id = i.dataset_id
       WHERE ${where}
       ORDER BY i.id DESC LIMIT $3 OFFSET $4`,
      [datasetId, q, limit, (page - 1) * limit]
    );
    res.json({
      total: count.rows[0].n,
      page,
      limit,
      items: rows.map(({ url, ...r }) => ({ ...r, thumb_url: thumb(url, 96, 72) })),
    });
  } catch (err) { next(err); }
});

// ---- Storage report: where is everything stored? ----
router.get('/storage', async (req, res, next) => {
  try {
    const totals = await pool.query(
      `SELECT current_database() AS db_name,
              pg_database_size(current_database())::float8 AS db_bytes,
              (SELECT COUNT(*) FROM admins)::int AS admins,
              (SELECT COUNT(*) FROM datasets)::int AS datasets,
              (SELECT COUNT(*) FROM images)::int AS images,
              (SELECT COALESCE(SUM(size_bytes), 0) FROM images)::float8 AS image_bytes`
    );
    const perDataset = await pool.query(
      `SELECT d.id, d.title, d.slug, COUNT(i.id)::int AS image_count,
              COALESCE(SUM(i.size_bytes), 0)::float8 AS bytes
       FROM datasets d LEFT JOIN images i ON i.dataset_id = d.id
       GROUP BY d.id ORDER BY d.created_at DESC`
    );
    const sample = await pool.query(
      `SELECT i.id, i.filename, i.cloudinary_public_id, i.url, d.title AS dataset
       FROM images i JOIN datasets d ON d.id = i.dataset_id ORDER BY i.id DESC LIMIT 8`
    );

    let dbHost = 'unknown';
    try { dbHost = new URL(process.env.DATABASE_URL).hostname; } catch {}

    let usage = null;
    try { usage = await cloudinary.api.usage(); } catch (err) { console.error('Cloudinary usage failed:', err.message); }

    res.json({
      database: { host: dbHost, name: totals.rows[0].db_name, size_bytes: totals.rows[0].db_bytes,
                  tables: { admins: totals.rows[0].admins, datasets: totals.rows[0].datasets, images: totals.rows[0].images } },
      cloudinary: {
        cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
        folder: 'agri-datahub/',
        image_bytes_in_db: totals.rows[0].image_bytes,
        account_storage_bytes: usage?.storage?.usage ?? null,
        account_resources: usage?.resources ?? null,
      },
      datasets: perDataset.rows,
      recent_images: sample.rows.map((r) => ({ ...r, thumb_url: thumb(r.url, 96, 72) })),
    });
  } catch (err) { next(err); }
});

module.exports = router;
