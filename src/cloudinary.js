const cloudinary = require('cloudinary').v2;

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true,
});

function uploadBuffer(buffer, folder) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder, resource_type: 'image', unique_filename: true },
      (err, result) => (err ? reject(err) : resolve(result))
    );
    stream.end(buffer);
  });
}

async function deleteFromCloudinary(publicIds) {
  for (let i = 0; i < publicIds.length; i += 100) {
    const batch = publicIds.slice(i, i + 100);
    await cloudinary.api.delete_resources(batch, { resource_type: 'image' });
  }
}

// Insert a transformation segment into a Cloudinary delivery URL.
function transform(url, t) {
  return url.replace('/upload/', `/upload/${t}/`);
}

function thumb(url, w = 400, h = 300) {
  return transform(url, `c_fill,w_${w},h_${h},q_auto,f_auto`);
}

function preview(url) {
  return transform(url, 'c_limit,w_1400,q_auto,f_auto');
}

// URL that makes the browser download the original file instead of showing it.
function attachmentUrl(url, filename) {
  const base = filename.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 80) || 'image';
  return transform(url, `fl_attachment:${base}`);
}

module.exports = { cloudinary, uploadBuffer, deleteFromCloudinary, thumb, preview, attachmentUrl };
