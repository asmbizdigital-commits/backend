/**
 * Jetons des logiciels tiers autorisés à déposer un prescripteur.
 *
 * PRESCRIPTEURS_API_KEYS (JSON, même format que TRACKING_API_KEYS) :
 * [{ "client": "mon-logiciel", "label": "Mon logiciel", "key": "secret-aleatoire", "allowedIps": [] }]
 */
const { parseJsonKeys, timingSafeEqual } = require('./trackingApiKeys');

const MIN_KEY_LENGTH = 32;

function loadEntries() {
  return parseJsonKeys(process.env.PRESCRIPTEURS_API_KEYS).filter((e) => e.key.length >= MIN_KEY_LENGTH);
}

function extractToken(req) {
  const header = String(req.headers['x-api-key'] || '').trim();
  if (header) return header;
  const match = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
  return match ? match[1].trim() : '';
}

/** Exige un jeton de logiciel tiers ; renseigne req.apiClient = { client, label }. */
function authenticatePrescripteurApi(req, res, next) {
  const entries = loadEntries();
  if (!entries.length) {
    return res.status(503).json({ success: false, message: 'API prescripteurs non configurée sur ce serveur.' });
  }
  const token = extractToken(req);
  const entry = token ? entries.find((e) => timingSafeEqual(token, e.key)) : null;
  // req.ip tient compte du proxy de confiance (contrairement à X-Forwarded-For brut, falsifiable)
  const ip = String(req.ip || '').replace(/^::ffff:/, '');
  if (!entry || (entry.allowedIps.length && !entry.allowedIps.includes(ip))) {
    return res.status(401).json({ success: false, message: 'Jeton invalide ou adresse IP non autorisée.' });
  }
  req.apiClient = { client: entry.client, label: entry.label };
  return next();
}

module.exports = { authenticatePrescripteurApi, MIN_KEY_LENGTH };
