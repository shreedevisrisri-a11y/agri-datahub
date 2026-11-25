require('dotenv').config();
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const pool = require('../db');

(async () => {
  try {
    const sql = fs.readFileSync(path.join(__dirname, '..', '..', 'schema.sql'), 'utf8');
    await pool.query(sql);
    console.log('Tables ready: admins, datasets, images');

    const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    const password = process.env.ADMIN_PASSWORD || '';
    if (!email || password.length < 8) {
      console.log('Skipped admin creation: set ADMIN_EMAIL and an ADMIN_PASSWORD of 8+ characters in .env');
    } else {
      const hash = await bcrypt.hash(password, 10);
      await pool.query(
        `INSERT INTO admins (email, password_hash) VALUES ($1, $2)
         ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
        [email, hash]
      );
      console.log(`Admin account ready: ${email}`);
    }
  } catch (err) {
    console.error('init-db failed:', err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
