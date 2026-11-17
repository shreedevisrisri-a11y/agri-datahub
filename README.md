# AgriDataHub

Kaggle-style agriculture image dataset platform.

- **Public (no login):** browse datasets, search, view images, download one image, download the whole dataset as ZIP (with `metadata.csv`).
- **Admin only (login):** create, update and delete datasets and images; storage report page.
- **Storage:** image files in **Cloudinary**, dataset details / image records / admin login in **PostgreSQL**.

## Run locally

1. Install Node.js 18 or newer.
2. Create a free PostgreSQL database (Neon: neon.tech) and copy its connection string.
3. Get your Cloudinary cloud name, API key and API secret (Cloudinary dashboard).
4. `cp .env.example .env` and fill in the values (`JWT_SECRET`: any long random string).
5. Install and set up:
   ```
   npm install
   npm run init-db     # creates tables + the admin account from .env
   npm start
   ```
6. Open http://localhost:3000 (public) and http://localhost:3000/admin.html (admin).

## Project layout

```
schema.sql              database tables
src/server.js           Express app
src/routes/public.js    list, view, single-image download, ZIP download
src/routes/admin.js     login, upload, edit, delete, storage report
src/cloudinary.js       Cloudinary upload / delete / URL helpers
public/                 front end (index, dataset, admin pages)
```

## Security notes

- Upload, edit and delete routes all sit behind the admin token; public routes are read-only.
- Admin login is rate limited (10 tries per 15 minutes).
- Never commit `.env`. Keep `JWT_SECRET` and the Cloudinary secret private.
