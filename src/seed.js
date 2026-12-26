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

const DEFAULT_PINCODES = [
  ['400001', 'Mumbai', 'Maharashtra', 'HUB-BOM', 'WEST', 1],
  ['411001', 'Pune', 'Maharashtra', 'HUB-PNQ', 'WEST', 1],
  ['380001', 'Ahmedabad', 'Gujarat', 'HUB-AMD', 'WEST', 1],
  ['560001', 'Bengaluru', 'Karnataka', 'HUB-BLR', 'SOUTH', 1],
  ['500001', 'Hyderabad', 'Telangana', 'HUB-HYD', 'SOUTH', 1],
  ['600001', 'Chennai', 'Tamil Nadu', 'HUB-MAA', 'SOUTH', 1],
  ['110001', 'New Delhi', 'Delhi', 'HUB-DEL', 'NORTH', 1],
  ['700001', 'Kolkata', 'West Bengal', 'HUB-CCU', 'EAST', 1],
];

const DEFAULT_VEHICLES = [
  ['MH-12-AB-1001', 'PICKUP_VAN', 800],
  ['MH-01-LH-2002', 'LINE_HAUL_TRUCK', 5000],
  ['KA-01-DM-3003', 'DELIVERY_BIKE', 40],
];

const DEFAULT_DRIVERS = [
  ['Suresh Patil', '9820011001', 'DL-MH12-2020-001'],
  ['Mahesh Rao', '9820011002', 'DL-KA01-2021-002'],
];

function seedDatabase(db) {
  const now = new Date().toISOString();

  // Seed pincodes
  const insertPin = db.prepare(`
    INSERT OR IGNORE INTO serviceable_pincodes (pincode, city, state, hub_code, zone, cod_available)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const pin of DEFAULT_PINCODES) insertPin.run(...pin);

  // Seed default B2B client
  let acme = db.prepare('SELECT id FROM clients WHERE contact_email = ?').get('client@acme.local');
  if (!acme) {
    const info = db.prepare(`
      INSERT INTO clients (name, contact_email, pickup_address, pickup_city, pickup_pincode, contract_tier, rate_per_kg, active, created_at)
      VALUES (?, ?, ?, ?, ?, 'ENTERPRISE', 40, 1, ?)
    `).run('Acme Commerce Pvt Ltd', 'client@acme.local', '12 Industrial Estate, Lower Parel', 'Mumbai', '400001', now);
    acme = { id: Number(info.lastInsertRowid) };
  }

  // Seed users
  const existing = db.prepare('SELECT id, client_id FROM users WHERE email = ?');
  const insert = db.prepare(`
    INSERT INTO users (email, full_name, role, password_hash, password_salt, client_id, active, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?)
  `);
  let inserted = 0;

  for (const user of DEFAULT_DEMO_USERS) {
    const found = existing.get(user.email);
    const clientId = user.role === 'CLIENT' ? acme.id : null;
    if (!found) {
      const { hash, salt } = hashPassword(user.password);
      insert.run(user.email, user.full_name, user.role, hash, salt, clientId, now);
      inserted += 1;
    } else if (clientId && !found.client_id) {
      db.prepare('UPDATE users SET client_id = ? WHERE id = ?').run(clientId, found.id);
    }
  }

  // Seed default vehicles & drivers
  const insertVehicle = db.prepare(`
    INSERT OR IGNORE INTO vehicles (registration_no, vehicle_type, capacity_kg, status, created_at)
    VALUES (?, ?, ?, 'AVAILABLE', ?)
  `);
  for (const v of DEFAULT_VEHICLES) insertVehicle.run(v[0], v[1], v[2], now);

  const insertDriver = db.prepare(`
    INSERT OR IGNORE INTO drivers (full_name, phone, license_no, status, created_at)
    VALUES (?, ?, ?, 'AVAILABLE', ?)
  `);
  for (const d of DEFAULT_DRIVERS) insertDriver.run(d[0], d[1], d[2], now);

  if (inserted > 0) {
    writeAudit(db, null, 'SEED_DATA', 'system', null, { users_inserted: inserted });
  }
  return { usersInserted: inserted, acmeClientId: acme.id };
}

if (require.main === module) {
  const config = loadConfig();
  const db = createDatabase(config.dbPath);
  const result = seedDatabase(db);
  console.log('Seed complete:', result);
  db.close();
}

module.exports = { DEFAULT_DEMO_USERS, DEFAULT_PINCODES, seedDatabase };
