const path = require('node:path');
const crypto = require('node:crypto');

const ROLES = Object.freeze([
  'ADMIN',
  'OPS_MANAGER',
  'WAREHOUSE_MANAGER',
  'WAREHOUSE_STAFF',
  'PICKUP_EXEC',
  'DELIVERY_EXEC',
  'FINANCE',
  'CLIENT',
]);

function loadConfig(overrides = {}) {
  return {
    port: Number(overrides.port ?? process.env.PORT ?? 3000),
    dbPath: overrides.dbPath ?? process.env.DB_PATH ?? path.join(__dirname, '..', 'data', 'lms.sqlite'),
    tokenSecret: overrides.tokenSecret ?? process.env.TOKEN_SECRET ?? crypto.createHash('sha256').update(process.env.LMS_SECRET_SEED || 'lms-dev-local-secret-change-in-prod').digest('hex'),
    tokenTtlSeconds: Number(overrides.tokenTtlSeconds ?? process.env.TOKEN_TTL_SECONDS ?? 60 * 60 * 12),
  };
}

module.exports = { ROLES, loadConfig };
