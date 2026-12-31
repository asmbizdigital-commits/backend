/**
 * /api/prescripteurs — gestion des prescripteurs.
 *
 *  POST /public   : formulaire libre (sans connexion), limité par IP
 *  POST /externe  : logiciels tiers, jeton obligatoire (PRESCRIPTEURS_API_KEYS)
 *  autres routes  : Administrateur, Patron, Directeur des Opérations
 *
 * Les créations sont en multipart/form-data, avec le PDF dans le champ « piece_identite ».
 */
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { body, param, validationResult } = require('express-validator');
const { Op } = require('sequelize');
const Prescripteur = require('../models/Prescripteur');
const User = require('../models/User');
const pieceIdentite = require('../services/pieceIdentiteService');
const { authenticateToken } = require('../middleware/auth');
const { authenticatePrescripteurApi } = require('../utils/prescripteursApiKeys');
const { validatePasswordStrength } = require('../utils/passwordPolicy');
const { canAccessPrescripteurs } = require('../utils/userRoles');

const router = express.Router();

const MAX_PDF_BYTES = 4 * 1024 * 1024;
const STATUTS = ['en_attente', 'approuve', 'rejete'];
const SOURCES = ['public', 'api', 'interne'];
const DOUBLON = 'Un prescripteur existe déjà avec cette adresse e-mail ou ce numéro NIF.';

/* ------------------------------------------------------------------ */
/* Middlewares                                                          */
/* ------------------------------------------------------------------ */

const limiter = (max, keyGenerator) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    ...(keyGenerator ? { keyGenerator } : {}),
    message: { success: false, message: 'Trop de demandes. Réessayez dans quelques minutes.' }
  });

/**
 * Le site passe par le proxy Netlify : req.ip peut y être commune à tous les visiteurs. On limite donc
 * par visiteur annoncé (X-Forwarded-For, falsifiable), avec un plafond plus large par IP réelle.
 */
const publicLimiter = [
  limiter(300),
  limiter(20, (req) => String(req.headers['x-forwarded-for'] || req.ip).split(',')[0].trim())
];
const externeLimiter = limiter(120, (req) => `prescripteurs-api:${req.apiClient.client}`);

const uploader = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PDF_BYTES, files: 1, fields: 30, fieldSize: 10 * 1024 }
}).single('piece_identite');

/** Reçoit le PDF en mémoire et vérifie sa signature réelle (le type MIME déclaré n'est pas fiable). */
function receivePdf(req, res, next) {
  uploader(req, res, (err) => {
    if (err) {
      const tooBig = err.code === 'LIMIT_FILE_SIZE';
      return res.status(tooBig ? 413 : 400).json({
        success: false,
        message: tooBig ? 'La pièce d’identité dépasse 4 Mo.' : 'Fichier ou formulaire invalide.'
      });
    }
    if (req.file && req.file.buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
      return res.status(400).json({ success: false, message: 'La pièce d’identité doit être un fichier PDF.' });
    }
    return next();
  });
}

function requireGestionnaire(req, res, next) {
  if (!canAccessPrescripteurs(req.user?.role)) {
    return res.status(403).json({ success: false, message: 'Accès refusé à la gestion des prescripteurs.' });
  }
  return next();
}

const handle = (fn) => (req, res, next) => fn(req, res, next).catch(next);

function checkValidation(req, res, next) {
  const errors = validationResult(req).array({ onlyFirstError: true });
  if (!errors.length) return next();
  return res.status(400).json({
    success: false,
    message: errors[0].msg,
    errors: errors.map((e) => ({ champ: e.path, message: e.msg }))
  });
}

/* ------------------------------------------------------------------ */
/* Validation                                                           */
/* ------------------------------------------------------------------ */

const text = (field, label, max) =>
  body(field)
    .isString().withMessage(`${label} : champ requis.`)
    .bail()
    .trim()
    .notEmpty().withMessage(`${label} : champ requis.`)
    .isLength({ max }).withMessage(`${label} : ${max} caractères maximum.`);

const optionalText = (field, label, max) =>
  body(field)
    .optional({ values: 'falsy' })
    .isString().withMessage(`${label} : valeur invalide.`)
    .bail()
    .trim()
    .isLength({ max }).withMessage(`${label} : ${max} caractères maximum.`);

const dateOnly = (field, label) =>
  body(field)
    .isISO8601({ strict: true }).withMessage(`${label} : date requise (AAAA-MM-JJ).`)
    .bail()
    .matches(/^\d{4}-\d{2}-\d{2}$/).withMessage(`${label} : date requise (AAAA-MM-JJ).`);

const baseRules = [
  body('est_representant').optional({ values: 'falsy' }).isBoolean().withMessage('Représentant : valeur invalide.'),
  text('nom', 'Nom de famille', 150),
  text('prenom', 'Prénom', 150),
  body('email')
    .isString().withMessage('Adresse e-mail invalide.')
    .bail()
    .trim()
    .toLowerCase()
    .isEmail().withMessage('Adresse e-mail invalide.')
    .isLength({ max: 190 }).withMessage('Adresse e-mail trop longue.'),
  text('numero_nif', 'Numéro NIF', 50),
  optionalText('numero_abonnement', 'Numéro d’abonnement', 100),
  optionalText('telephone', 'Téléphone', 50),
  text('siege_activites', 'Siège (activités)', 500),
  text('adresse_personnelle', 'Adresse personnelle', 500),
  dateOnly('piece_validite_debut', 'Date de début de validité'),
  dateOnly('piece_validite_fin', 'Date de fin de validité').custom((fin, { req }) => {
    if (fin <= String(req.body.piece_validite_debut)) {
      throw new Error('La date de fin de validité doit être postérieure à la date de début.');
    }
    return true;
  })
];

/** Règles propres à la création : pièce fournie et non expirée. */
const creationRules = [
  body('piece_identite').custom((_v, { req }) => {
    if (!req.file) throw new Error('Pièce d’identité : fichier PDF requis.');
    return true;
  }),
  body('piece_validite_fin').custom((fin) => {
    if (String(fin) < new Date().toISOString().slice(0, 10)) throw new Error('La pièce d’identité est expirée.');
    return true;
  })
];

/** Secrets : obligatoires sur le formulaire public, facultatifs ailleurs. */
const secretRules = (required) => {
  const start = (field) => (required ? body(field) : body(field).optional({ values: 'falsy' }));
  return [
    start('mot_de_passe').custom((v) => {
      if (typeof v !== 'string') throw new Error('Mot de passe : champ requis.');
      const check = validatePasswordStrength(v);
      if (!check.ok) throw new Error(check.message);
      return true;
    }),
    start('cle_recuperation')
      .isString().withMessage('Clé de récupération : champ requis.')
      .bail()
      .isLength({ min: 6, max: 128 }).withMessage('La clé de récupération doit contenir entre 6 et 128 caractères.')
  ];
};

/* ------------------------------------------------------------------ */
/* Écriture                                                             */
/* ------------------------------------------------------------------ */

function readFields({ body: b }) {
  return {
    est_representant: ['true', '1'].includes(String(b.est_representant)),
    nom: b.nom.toUpperCase(),
    prenom: b.prenom,
    email: b.email,
    numero_nif: b.numero_nif,
    numero_abonnement: b.numero_abonnement || null,
    telephone: b.telephone || null,
    siege_activites: b.siege_activites,
    adresse_personnelle: b.adresse_personnelle,
    piece_validite_debut: b.piece_validite_debut,
    piece_validite_fin: b.piece_validite_fin
  };
}

async function findDoublon({ email, numero_nif }, exceptId = null) {
  return Prescripteur.findOne({
    attributes: ['id'],
    where: { [Op.or]: [{ email }, { numero_nif }], ...(exceptId ? { id: { [Op.ne]: exceptId } } : {}) }
  });
}

/** Envoie le PDF, exécute l'écriture en base et supprime le PDF si elle échoue. */
async function withUploadedPdf(file, reference, write) {
  if (!file) return write({});
  let publicId;
  try {
    publicId = await pieceIdentite.upload(file.buffer, reference);
  } catch (err) {
    console.error('Envoi pièce d’identité prescripteur :', err.message);
    throw Object.assign(new Error('upload'), { httpStatus: 502 });
  }
  try {
    return await write({
      piece_identite_public_id: publicId,
      piece_identite_nom: Buffer.from(file.originalname, 'latin1').toString('utf8').slice(0, 255),
      piece_identite_taille: file.size
    });
  } catch (err) {
    await pieceIdentite.remove(publicId);
    throw err;
  }
}

function sendWriteError(err, res, next) {
  if (err.name === 'SequelizeUniqueConstraintError') {
    return res.status(409).json({ success: false, message: DOUBLON });
  }
  if (err.httpStatus === 502) {
    return res.status(502).json({ success: false, message: 'Envoi de la pièce d’identité impossible. Réessayez.' });
  }
  return next(err);
}

/** Création commune aux trois canaux ; `origin` fixe la source, jamais lue depuis la requête. */
const createFrom = (origin, respond) => async (req, res, next) => {
  try {
    const fields = readFields(req);
    if (await findDoublon(fields)) return res.status(409).json({ success: false, message: DOUBLON });

    const { mot_de_passe: motDePasse, cle_recuperation: cle } = req.body;
    const reference = `PR-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
    const hashes = {
      mot_de_passe_hash: motDePasse ? await bcrypt.hash(motDePasse, 12) : null,
      cle_recuperation_hash: cle ? await bcrypt.hash(cle, 12) : null
    };
    const created = await withUploadedPdf(req.file, reference, (piece) =>
      Prescripteur.create({ ...fields, ...hashes, ...piece, reference, ...origin(req) })
    );
    return res.status(201).json({ success: true, ...respond(created) });
  } catch (err) {
    return sendWriteError(err, res, next);
  }
};

const receipt = (p) => ({
  message: 'Demande enregistrée. Elle sera examinée par nos équipes.',
  reference: p.reference,
  statut: p.statut
});

/* ------------------------------------------------------------------ */
/* Routes ouvertes : public et logiciels tiers                          */
/* ------------------------------------------------------------------ */

router.post(
  '/public',
  publicLimiter,
  receivePdf,
  [...baseRules, ...creationRules, ...secretRules(true)],
  checkValidation,
  createFrom(() => ({ source: 'public' }), receipt)
);

// Le jeton est vérifié avant de lire le fichier.
router.post(
  '/externe',
  authenticatePrescripteurApi,
  externeLimiter,
  receivePdf,
  [...baseRules, ...creationRules, ...secretRules(false)],
  checkValidation,
  createFrom((req) => ({ source: 'api', source_client: req.apiClient.label.slice(0, 100) }), receipt)
);

/* ------------------------------------------------------------------ */
/* Routes internes                                                      */
/* ------------------------------------------------------------------ */

router.use(authenticateToken, requireGestionnaire);

const TRAITE_PAR = { model: User, as: 'traitePar', attributes: ['id', 'nom', 'prenom'] };

router.param('id', (req, res, next, id) => {
  if (!/^\d{1,10}$/.test(id)) return res.status(404).json({ success: false, message: 'Prescripteur introuvable.' });
  return Prescripteur.findByPk(id, { include: [TRAITE_PAR] })
    .then((p) => {
      if (!p) return res.status(404).json({ success: false, message: 'Prescripteur introuvable.' });
      req.prescripteur = p;
      return next();
    })
    .catch(next);
});

// GET /api/prescripteurs?search=&statut=&source=&page=&limit=
router.get('/', handle(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const where = {};
  if (STATUTS.includes(req.query.statut)) where.statut = req.query.statut;
  if (SOURCES.includes(req.query.source)) where.source = req.query.source;
  const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
  if (search) {
    const like = { [Op.like]: `%${search}%` };
    where[Op.or] = ['nom', 'prenom', 'email', 'numero_nif', 'reference', 'telephone'].map((f) => ({ [f]: like }));
  }

  const [{ rows, count }, parStatut] = await Promise.all([
    Prescripteur.findAndCountAll({
      where,
      include: [TRAITE_PAR],
      order: [['created_at', 'DESC'], ['id', 'DESC']],
      limit,
      offset: (page - 1) * limit
    }),
    Prescripteur.count({ group: ['statut'] })
  ]);
  const stats = Object.fromEntries(STATUTS.map((s) => [s, 0]));
  parStatut.forEach((r) => { stats[r.statut] = Number(r.count); });

  res.json({
    success: true,
    prescripteurs: rows,
    stats,
    pagination: { page, limit, total: count, pages: Math.max(1, Math.ceil(count / limit)) }
  });
}));

router.get('/:id', (req, res) => res.json({ success: true, prescripteur: req.prescripteur }));

router.get('/:id/piece-identite', handle(async (req, res) => {
  const p = req.prescripteur;
  let pdf;
  try {
    pdf = await pieceIdentite.download(p.piece_identite_public_id);
  } catch (err) {
    console.error('Lecture pièce d’identité prescripteur :', err.message);
    return res.status(502).json({ success: false, message: 'Pièce d’identité momentanément indisponible.' });
  }
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="piece-identite-${p.reference}.pdf"`,
    'Cache-Control': 'private, no-store'
  });
  return res.send(pdf);
}));

router.post(
  '/',
  receivePdf,
  [...baseRules, ...creationRules, ...secretRules(false)],
  checkValidation,
  createFrom((req) => ({ source: 'interne', cree_par_id: req.user.id }), (p) => ({ prescripteur: p }))
);

// PUT /api/prescripteurs/:id — la pièce et les secrets ne changent que s'ils sont fournis
router.put('/:id', receivePdf, [...baseRules, ...secretRules(false)], checkValidation, async (req, res, next) => {
  try {
    const p = req.prescripteur;
    const fields = readFields(req);
    if (await findDoublon(fields, p.id)) return res.status(409).json({ success: false, message: DOUBLON });

    const { mot_de_passe: motDePasse, cle_recuperation: cle } = req.body;
    if (motDePasse) fields.mot_de_passe_hash = await bcrypt.hash(motDePasse, 12);
    if (cle) fields.cle_recuperation_hash = await bcrypt.hash(cle, 12);

    const oldPublicId = p.piece_identite_public_id;
    await withUploadedPdf(req.file, p.reference, (piece) => p.update({ ...fields, ...piece }));
    if (req.file) await pieceIdentite.remove(oldPublicId);
    return res.json({ success: true, prescripteur: p });
  } catch (err) {
    return sendWriteError(err, res, next);
  }
});

router.patch(
  '/:id/statut',
  [
    param('id').isInt(),
    body('statut').isIn(STATUTS).withMessage('Statut invalide.'),
    body('motif_rejet')
      .if(body('statut').equals('rejete'))
      .isString().withMessage('Indiquez le motif du rejet.')
      .bail()
      .trim()
      .isLength({ min: 3, max: 1000 }).withMessage('Indiquez le motif du rejet (3 à 1000 caractères).')
  ],
  checkValidation,
  handle(async (req, res) => {
    const { statut, motif_rejet: motif } = req.body;
    const traite = statut !== 'en_attente';
    await req.prescripteur.update({
      statut,
      motif_rejet: statut === 'rejete' ? motif : null,
      traite_par_id: traite ? req.user.id : null,
      traite_le: traite ? new Date() : null
    });
    await req.prescripteur.reload();
    res.json({ success: true, prescripteur: req.prescripteur });
  })
);

router.delete('/:id', handle(async (req, res) => {
  const publicId = req.prescripteur.piece_identite_public_id;
  await req.prescripteur.destroy();
  await pieceIdentite.remove(publicId);
  res.json({ success: true });
}));

module.exports = router;
