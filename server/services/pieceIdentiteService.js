/**
 * Pièces d'identité des prescripteurs : stockage Cloudinary en accès « authenticated ».
 * Contrairement aux documents RH, l'URL n'est jamais publique : le backend relaie le fichier.
 */
const axios = require('axios');
const cloudinary = require('../config/cloudinary').v2;

const STORAGE = { resource_type: 'raw', type: 'authenticated' };

function upload(buffer, reference) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        ...STORAGE,
        folder: 'prescripteurs/pieces_identite',
        public_id: `${reference}_${Date.now()}.pdf`,
        timeout: 25000
      },
      (err, result) => (err ? reject(new Error(err.message || 'Échec Cloudinary')) : resolve(result.public_id))
    );
    stream.end(buffer);
  });
}

async function download(publicId) {
  const url = cloudinary.utils.private_download_url(publicId, '', {
    ...STORAGE,
    expires_at: Math.floor(Date.now() / 1000) + 60
  });
  const { data } = await axios.get(url, { responseType: 'arraybuffer', timeout: 20000 });
  return Buffer.from(data);
}

/** Suppression sans échec bloquant : un fichier orphelin ne doit pas faire échouer la requête. */
async function remove(publicId) {
  if (!publicId) return;
  try {
    await cloudinary.uploader.destroy(publicId, { ...STORAGE, invalidate: true });
  } catch (err) {
    console.error('Suppression pièce d’identité prescripteur :', err.message);
  }
}

module.exports = { upload, download, remove };
