#!/usr/bin/env node
/**
 * Génère un jeton pour un logiciel tiers (POST /api/prescripteurs/externe).
 * Usage : node scripts/generate-prescripteurs-api-key.js [clientId] [label]
 */
const crypto = require('crypto');

const client = process.argv[2] || 'client-externe';
const label = process.argv[3] || 'Logiciel tiers';
const key = crypto.randomBytes(32).toString('hex');

console.log(`\nJeton à remettre à « ${label} » :\n${key}\n`);
console.log('Entrée à ajouter au tableau JSON de PRESCRIPTEURS_API_KEYS (backend) :\n');
console.log(`${JSON.stringify([{ client, label, key, allowedIps: [] }])}\n`);
