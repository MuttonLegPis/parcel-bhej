const { loadConfig } = require('./config');
const { createDatabase } = require('./db');
const { hashPassword } = require('./auth');
const { writeAudit } = require('./audit');

const DEFAULT_DEMO_USERS = [
  { email: 'admin@lms.local', full_name: 'Yash Admin', role: 'ADMIN', password: 'Password123!' },
  { email: 'ops@lms.local', full_name: 'Prem Ops Manager', role: 'OPS_MANAGER', password: 'Password123!' },
  { email: 'warehouse@lms.local', full_name: 'Jayshil Hub Manager', role: 'WAREHOUSE_MANAGER', password: 'Password123!' },
  { email: 'staff@lms.local', full_name: 'Aparnesh Hub Staff', role: 'WAREHOUSE_STAFF', password: 'Password123!' },
  { email: 'pickup@lms.local', full_name: 'Rohan Pickup Exec', role: 'PICKUP_EXEC', password: 'Password123!' },
  { email: 'delivery@lms.local', full_name: 'Karan Delivery Exec', role: 'DELIVERY_EXEC', password: 'Password123!' },
  { email: 'finance@lms.local', full_name: 'Nishanth Finance', role: 'FINANCE', password: 'Password123!' },
  { email: 'client@acme.local', full_name: 'Acme B2B Client', role: 'CLIENT', password: 'Password123!' },
];

function seedDatabase(db) {
  const existing = db.prepare('SELECT id FROM users WHERE email = ?');
  const insert = db.prepare(`
    INSERT INTO users (email, full_name, role, password_hash, password_salt, client_id, active, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?)
  `);
  const now = new Date().toISOString();
  let inserted = 0;

  for (const user of DEFAULT_DEMO_USERS) {
    if (!existing.get(user.email)) {
      const { hash, salt } = hashPassword(user.password);
      insert.run(user.email, user.full_name, user.role, hash, salt, null, now);
      inserted += 1;
    }
  }

  if (inserted > 0) {
    writeAudit(db, null, 'SEED_USERS', 'users', null, { count: inserted });
  }
  return { usersInserted: inserted };
}

if (require.main === module) {
  const config = loadConfig();
  const db = createDatabase(config.dbPath);
  const result = seedDatabase(db);
  console.log('Seed complete:', result);
  db.close();
}

module.exports = { DEFAULT_DEMO_USERS, seedDatabase };
