const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function createDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  migrate(db);
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      client_id INTEGER,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id INTEGER,
      actor_email TEXT,
      actor_role TEXT,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      details_json TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (actor_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      contact_email TEXT NOT NULL UNIQUE,
      pickup_address TEXT NOT NULL,
      pickup_city TEXT NOT NULL,
      pickup_pincode TEXT NOT NULL,
      contract_tier TEXT NOT NULL DEFAULT 'STANDARD',
      rate_per_kg REAL NOT NULL DEFAULT 45,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS serviceable_pincodes (
      pincode TEXT PRIMARY KEY,
      city TEXT NOT NULL,
      state TEXT NOT NULL,
      hub_code TEXT NOT NULL,
      zone TEXT NOT NULL,
      cod_available INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS shipments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      awb TEXT NOT NULL UNIQUE,
      client_id INTEGER NOT NULL,
      sender_name TEXT NOT NULL,
      sender_phone TEXT NOT NULL,
      sender_address TEXT NOT NULL,
      sender_pincode TEXT NOT NULL,
      recipient_name TEXT NOT NULL,
      recipient_phone TEXT NOT NULL,
      recipient_address TEXT NOT NULL,
      recipient_pincode TEXT NOT NULL,
      weight_kg REAL NOT NULL,
      length_cm REAL NOT NULL,
      width_cm REAL NOT NULL,
      height_cm REAL NOT NULL,
      chargeable_weight_kg REAL NOT NULL,
      service_type TEXT NOT NULL,
      payment_mode TEXT NOT NULL,
      cod_amount REAL NOT NULL DEFAULT 0,
      freight_charge REAL NOT NULL,
      status TEXT NOT NULL,
      current_holder TEXT NOT NULL,
      origin_hub TEXT NOT NULL,
      dest_hub TEXT NOT NULL,
      dest_zone TEXT NOT NULL,
      shelf_location TEXT,
      pickup_exec_id INTEGER,
      pickup_vehicle_id INTEGER,
      delivery_exec_id INTEGER,
      linehaul_batch_id INTEGER,
      otp_code TEXT NOT NULL,
      pod_recipient TEXT,
      delivered_at TEXT,
      delivery_attempts INTEGER NOT NULL DEFAULT 0,
      eta TEXT,
      created_by INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (client_id) REFERENCES clients(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS shipment_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shipment_id INTEGER NOT NULL,
      awb TEXT NOT NULL,
      status TEXT NOT NULL,
      location TEXT NOT NULL,
      holder TEXT NOT NULL,
      actor_id INTEGER,
      actor_role TEXT,
      notes TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (shipment_id) REFERENCES shipments(id)
    );

    CREATE TABLE IF NOT EXISTS vehicles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      registration_no TEXT NOT NULL UNIQUE,
      vehicle_type TEXT NOT NULL,
      capacity_kg REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'AVAILABLE',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS drivers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      license_no TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'AVAILABLE',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dispatch_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_code TEXT NOT NULL UNIQUE,
      origin_hub TEXT NOT NULL,
      dest_hub TEXT NOT NULL,
      vehicle_id INTEGER NOT NULL,
      driver_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'IN_TRANSIT',
      dispatched_by INTEGER NOT NULL,
      dispatched_at TEXT NOT NULL,
      FOREIGN KEY (vehicle_id) REFERENCES vehicles(id),
      FOREIGN KEY (driver_id) REFERENCES drivers(id)
    );

    CREATE TABLE IF NOT EXISTS dispatch_batch_items (
      batch_id INTEGER NOT NULL,
      shipment_id INTEGER NOT NULL,
      PRIMARY KEY (batch_id, shipment_id),
      FOREIGN KEY (batch_id) REFERENCES dispatch_batches(id),
      FOREIGN KEY (shipment_id) REFERENCES shipments(id)
    );

    CREATE TABLE IF NOT EXISTS shift_handovers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hub_code TEXT NOT NULL,
      shift_name TEXT NOT NULL,
      arrived_count INTEGER NOT NULL,
      departed_count INTEGER NOT NULL,
      pending_count INTEGER NOT NULL,
      issue_count INTEGER NOT NULL,
      notes TEXT,
      created_by INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS transit_exceptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shipment_id INTEGER NOT NULL,
      awb TEXT NOT NULL,
      reason TEXT NOT NULL,
      notes TEXT,
      updated_eta TEXT,
      new_vehicle_id INTEGER,
      new_driver_id INTEGER,
      logged_by INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (shipment_id) REFERENCES shipments(id)
    );

    CREATE TABLE IF NOT EXISTS delivery_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shipment_id INTEGER NOT NULL,
      awb TEXT NOT NULL,
      attempt_no INTEGER NOT NULL,
      reason TEXT NOT NULL,
      notes TEXT,
      actor_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (shipment_id) REFERENCES shipments(id)
    );

    CREATE TABLE IF NOT EXISTS cod_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shipment_id INTEGER NOT NULL UNIQUE,
      awb TEXT NOT NULL UNIQUE,
      expected_amount REAL NOT NULL,
      collected_amount REAL,
      collected_by INTEGER,
      collected_at TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING',
      settled_by INTEGER,
      settled_at TEXT,
      settlement_ref TEXT,
      FOREIGN KEY (shipment_id) REFERENCES shipments(id)
    );

    CREATE INDEX IF NOT EXISTS idx_audit_created_at ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS idx_shipments_status ON shipments(status);
    CREATE INDEX IF NOT EXISTS idx_shipments_client ON shipments(client_id);
    CREATE INDEX IF NOT EXISTS idx_events_shipment ON shipment_events(shipment_id, id);
  `);
}

module.exports = { createDatabase, migrate };
