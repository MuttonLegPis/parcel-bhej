const crypto = require('node:crypto');
const express = require('express');
const { writeAudit } = require('../audit');
const { addShipmentEvent, sanitizeShipment } = require('../logistics');

function createPhase3Router(db, { requireAuth, requireRole }) {
  const router = express.Router();

  // FLEET-01: Vehicles
  router.get('/fleet/vehicles', requireAuth, requireRole('ADMIN', 'OPS_MANAGER', 'WAREHOUSE_MANAGER'), (_req, res) => {
    const vehicles = db.prepare('SELECT * FROM vehicles ORDER BY id ASC').all();
    res.json({ vehicles });
  });

  router.post('/fleet/vehicles', requireAuth, requireRole('ADMIN', 'OPS_MANAGER'), (req, res) => {
    const regNo = String(req.body?.registration_no ?? '').trim().toUpperCase();
    const vehicleType = String(req.body?.vehicle_type ?? 'PICKUP_VAN').trim().toUpperCase();
    const capacityKg = Number(req.body?.capacity_kg);
    if (!regNo || !Number.isFinite(capacityKg) || capacityKg <= 0) {
      return res.status(400).json({ error: 'Valid registration_no and positive capacity_kg are required' });
    }
    const existing = db.prepare('SELECT id FROM vehicles WHERE registration_no = ?').get(regNo);
    if (existing) return res.status(409).json({ error: 'Vehicle already exists' });

    const now = new Date().toISOString();
    const info = db.prepare(`
      INSERT INTO vehicles (registration_no, vehicle_type, capacity_kg, status, created_at)
      VALUES (?, ?, ?, 'AVAILABLE', ?)
    `).run(regNo, vehicleType, capacityKg, now);
    const vehicle = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(info.lastInsertRowid);
    writeAudit(db, req.user, 'VEHICLE_REGISTERED', 'vehicle', vehicle.id, { registration_no: regNo, vehicle_type: vehicleType });
    res.status(201).json({ vehicle });
  });

  // FLEET-01: Drivers
  router.get('/fleet/drivers', requireAuth, requireRole('ADMIN', 'OPS_MANAGER', 'WAREHOUSE_MANAGER'), (_req, res) => {
    const drivers = db.prepare('SELECT * FROM drivers ORDER BY id ASC').all();
    res.json({ drivers });
  });

  router.post('/fleet/drivers', requireAuth, requireRole('ADMIN', 'OPS_MANAGER'), (req, res) => {
    const fullName = String(req.body?.full_name ?? '').trim();
    const phone = String(req.body?.phone ?? '').trim();
    const licenseNo = String(req.body?.license_no ?? '').trim().toUpperCase();
    if (!fullName || !phone || !licenseNo) {
      return res.status(400).json({ error: 'full_name, phone, and license_no are required' });
    }
    const existing = db.prepare('SELECT id FROM drivers WHERE license_no = ?').get(licenseNo);
    if (existing) return res.status(409).json({ error: 'Driver already exists' });

    const now = new Date().toISOString();
    const info = db.prepare(`
      INSERT INTO drivers (full_name, phone, license_no, status, created_at)
      VALUES (?, ?, ?, 'AVAILABLE', ?)
    `).run(fullName, phone, licenseNo, now);
    const driver = db.prepare('SELECT * FROM drivers WHERE id = ?').get(info.lastInsertRowid);
    writeAudit(db, req.user, 'DRIVER_REGISTERED', 'driver', driver.id, { full_name: fullName, license_no: licenseNo });
    res.status(201).json({ driver });
  });

  // FLEET-02: Assign pickup executive and vehicle
  router.post('/shipments/:awb/assign-pickup', requireAuth, requireRole('ADMIN', 'OPS_MANAGER'), (req, res) => {
    const awb = String(req.params.awb).trim().toUpperCase();
    const shipment = db.prepare('SELECT * FROM shipments WHERE awb = ?').get(awb);
    if (!shipment) return res.status(404).json({ error: 'Shipment not found' });
    if (!['BOOKED', 'PICKUP_EXCEPTION'].includes(shipment.status)) {
      return res.status(400).json({ error: `Cannot assign pickup in status ${shipment.status}` });
    }

    const pickupExecId = Number(req.body?.pickup_exec_id);
    const vehicleId = Number(req.body?.vehicle_id);
    const exec = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'PICKUP_EXEC' AND active = 1").get(pickupExecId);
    if (!exec) return res.status(400).json({ error: 'Valid active PICKUP_EXEC user required' });
    const vehicle = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(vehicleId);
    if (!vehicle) return res.status(400).json({ error: 'Valid vehicle_id required' });

    db.prepare('UPDATE shipments SET pickup_exec_id = ?, pickup_vehicle_id = ? WHERE id = ?')
      .run(exec.id, vehicle.id, shipment.id);

    addShipmentEvent(db, {
      shipmentId: shipment.id,
      awb,
      status: 'PICKUP_ASSIGNED',
      location: shipment.sender_pincode,
      holder: `PICKUP_EXEC:${exec.full_name}`,
      actor: req.user,
      notes: `Assigned pickup to ${exec.full_name} with vehicle ${vehicle.registration_no}`,
    });
    writeAudit(db, req.user, 'PICKUP_ASSIGNED', 'shipment', awb, { pickup_exec_id: exec.id, vehicle_id: vehicle.id });
    const updated = db.prepare('SELECT * FROM shipments WHERE id = ?').get(shipment.id);
    res.json({ shipment: sanitizeShipment(updated, req.user.role) });
  });

  // FLEET-03: Pickup inspection / handover / exception
  router.post('/shipments/:awb/pickup', requireAuth, requireRole('PICKUP_EXEC', 'OPS_MANAGER', 'ADMIN'), (req, res) => {
    const awb = String(req.params.awb).trim().toUpperCase();
    const shipment = db.prepare('SELECT * FROM shipments WHERE awb = ?').get(awb);
    if (!shipment) return res.status(404).json({ error: 'Shipment not found' });
    if (shipment.status !== 'PICKUP_ASSIGNED') {
      return res.status(400).json({ error: `Shipment must be PICKUP_ASSIGNED (current: ${shipment.status})` });
    }
    const outcome = String(req.body?.outcome ?? 'PICKED_UP').trim().toUpperCase();
    const notes = String(req.body?.notes ?? '').trim();

    if (!['PICKED_UP', 'PICKUP_EXCEPTION'].includes(outcome)) {
      return res.status(400).json({ error: 'outcome must be PICKED_UP or PICKUP_EXCEPTION' });
    }

    addShipmentEvent(db, {
      shipmentId: shipment.id,
      awb,
      status: outcome,
      location: shipment.sender_pincode,
      holder: outcome === 'PICKED_UP' ? `PICKUP_EXEC:${req.user.full_name}` : shipment.current_holder,
      actor: req.user,
      notes: notes || (outcome === 'PICKED_UP' ? 'Parcel inspected and picked up' : 'Pickup exception flagged'),
    });
    writeAudit(db, req.user, outcome, 'shipment', awb, { notes });
    const updated = db.prepare('SELECT * FROM shipments WHERE id = ?').get(shipment.id);
    res.json({ shipment: sanitizeShipment(updated, req.user.role) });
  });

  // WHSE-01: Inbound receive at origin hub
  router.post('/shipments/:awb/hub-receive', requireAuth, requireRole('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF', 'OPS_MANAGER', 'ADMIN'), (req, res) => {
    const awb = String(req.params.awb).trim().toUpperCase();
    const shipment = db.prepare('SELECT * FROM shipments WHERE awb = ?').get(awb);
    if (!shipment) return res.status(404).json({ error: 'Shipment not found' });
    if (shipment.status !== 'PICKED_UP') {
      return res.status(400).json({ error: `Shipment must be PICKED_UP for origin hub receive (current: ${shipment.status})` });
    }
    const condition = String(req.body?.condition ?? 'OK').trim().toUpperCase();
    addShipmentEvent(db, {
      shipmentId: shipment.id,
      awb,
      status: 'AT_ORIGIN_HUB',
      location: shipment.origin_hub,
      holder: `HUB:${shipment.origin_hub}`,
      actor: req.user,
      notes: `Inbound manifest verified; condition: ${condition}`,
    });
    writeAudit(db, req.user, 'HUB_RECEIVED', 'shipment', awb, { hub: shipment.origin_hub, condition });
    const updated = db.prepare('SELECT * FROM shipments WHERE id = ?').get(shipment.id);
    res.json({ shipment: sanitizeShipment(updated, req.user.role) });
  });

  // WHSE-02: Sort and assign shelf location
  router.post('/shipments/:awb/hub-sort', requireAuth, requireRole('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF', 'OPS_MANAGER', 'ADMIN'), (req, res) => {
    const awb = String(req.params.awb).trim().toUpperCase();
    const shipment = db.prepare('SELECT * FROM shipments WHERE awb = ?').get(awb);
    if (!shipment) return res.status(404).json({ error: 'Shipment not found' });
    if (shipment.status !== 'AT_ORIGIN_HUB') {
      return res.status(400).json({ error: `Shipment must be AT_ORIGIN_HUB to sort (current: ${shipment.status})` });
    }
    const shelfLocation = String(req.body?.shelf_location ?? '').trim().toUpperCase();
    if (!shelfLocation) return res.status(400).json({ error: 'shelf_location is required' });

    db.prepare('UPDATE shipments SET shelf_location = ? WHERE id = ?').run(shelfLocation, shipment.id);
    addShipmentEvent(db, {
      shipmentId: shipment.id,
      awb,
      status: 'SORTED_ORIGIN',
      location: `${shipment.origin_hub} / ${shelfLocation}`,
      holder: `HUB:${shipment.origin_hub}`,
      actor: req.user,
      notes: `Sorted for zone ${shipment.dest_zone} (${shipment.dest_hub}), staged at ${shelfLocation}`,
    });
    writeAudit(db, req.user, 'HUB_SORTED', 'shipment', awb, { shelf_location: shelfLocation, dest_zone: shipment.dest_zone });
    const updated = db.prepare('SELECT * FROM shipments WHERE id = ?').get(shipment.id);
    res.json({ shipment: sanitizeShipment(updated, req.user.role) });
  });

  // WHSE-03: Consolidate dispatch batch & mark IN_TRANSIT
  router.post('/dispatch-batches', requireAuth, requireRole('WAREHOUSE_MANAGER', 'OPS_MANAGER', 'ADMIN'), (req, res) => {
    const awbs = Array.isArray(req.body?.awbs) ? req.body.awbs.map((a) => String(a).trim().toUpperCase()) : [];
    const vehicleId = Number(req.body?.vehicle_id);
    const driverId = Number(req.body?.driver_id);

    if (awbs.length === 0) return res.status(400).json({ error: 'At least one AWB is required' });
    const vehicle = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(vehicleId);
    const driver = db.prepare('SELECT * FROM drivers WHERE id = ?').get(driverId);
    if (!vehicle || !driver) return res.status(400).json({ error: 'Valid vehicle_id and driver_id are required' });

    const shipments = awbs.map((awb) => db.prepare('SELECT * FROM shipments WHERE awb = ?').get(awb));
    if (shipments.some((s) => !s)) return res.status(404).json({ error: 'One or more AWBs not found' });
    const invalid = shipments.find((s) => s.status !== 'SORTED_ORIGIN');
    if (invalid) return res.status(400).json({ error: `Shipment ${invalid.awb} must be SORTED_ORIGIN (current: ${invalid.status})` });

    const batchCode = `LH-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const originHub = shipments[0].origin_hub;
    const destHub = shipments[0].dest_hub;
    const now = new Date().toISOString();

    const info = db.prepare(`
      INSERT INTO dispatch_batches (batch_code, origin_hub, dest_hub, vehicle_id, driver_id, status, dispatched_by, dispatched_at)
      VALUES (?, ?, ?, ?, ?, 'IN_TRANSIT', ?, ?)
    `).run(batchCode, originHub, destHub, vehicle.id, driver.id, req.user.id, now);
    const batchId = Number(info.lastInsertRowid);

    const linkItem = db.prepare('INSERT INTO dispatch_batch_items (batch_id, shipment_id) VALUES (?, ?)');
    for (const s of shipments) {
      linkItem.run(batchId, s.id);
      db.prepare('UPDATE shipments SET linehaul_batch_id = ? WHERE id = ?').run(batchId, s.id);
      addShipmentEvent(db, {
        shipmentId: s.id,
        awb: s.awb,
        status: 'IN_TRANSIT',
        location: `${originHub} -> ${destHub}`,
        holder: `LINE_HAUL:${vehicle.registration_no}`,
        actor: req.user,
        notes: `Dispatched in batch ${batchCode} with driver ${driver.full_name}`,
      });
    }

    writeAudit(db, req.user, 'BATCH_DISPATCHED', 'dispatch_batch', batchCode, {
      vehicle: vehicle.registration_no,
      driver: driver.full_name,
      awbs,
    });
    res.status(201).json({
      batch: {
        id: batchId,
        batch_code: batchCode,
        origin_hub: originHub,
        dest_hub: destHub,
        vehicle: vehicle.registration_no,
        driver: driver.full_name,
        status: 'IN_TRANSIT',
        awbs,
        dispatched_at: now,
      },
    });
  });

  router.get('/dispatch-batches', requireAuth, requireRole('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF', 'OPS_MANAGER', 'ADMIN'), (_req, res) => {
    const batches = db.prepare(`
      SELECT b.*, v.registration_no, d.full_name AS driver_name
      FROM dispatch_batches b
      JOIN vehicles v ON v.id = b.vehicle_id
      JOIN drivers d ON d.id = b.driver_id
      ORDER BY b.id DESC
    `).all();
    const enriched = batches.map((b) => ({
      ...b,
      awbs: db.prepare(`
        SELECT s.awb FROM dispatch_batch_items i
        JOIN shipments s ON s.id = i.shipment_id
        WHERE i.batch_id = ?
      `).all(b.id).map((r) => r.awb),
    }));
    res.json({ batches: enriched });
  });

  // WHSE-04: Shift handover summary
  router.post('/warehouse/shift-handovers', requireAuth, requireRole('WAREHOUSE_MANAGER', 'OPS_MANAGER', 'ADMIN'), (req, res) => {
    const hubCode = String(req.body?.hub_code ?? 'HUB-BOM').trim().toUpperCase();
    const shiftName = String(req.body?.shift_name ?? 'DAY').trim().toUpperCase();
    const notes = String(req.body?.notes ?? '').trim();

    const arrivedCount = db.prepare("SELECT COUNT(*) AS c FROM shipments WHERE origin_hub = ? AND status IN ('AT_ORIGIN_HUB','SORTED_ORIGIN')").get(hubCode).c;
    const departedCount = db.prepare("SELECT COUNT(*) AS c FROM shipments WHERE origin_hub = ? AND status = 'IN_TRANSIT'").get(hubCode).c;
    const pendingCount = db.prepare("SELECT COUNT(*) AS c FROM shipments WHERE origin_hub = ? AND status IN ('BOOKED','PICKUP_ASSIGNED','PICKED_UP')").get(hubCode).c;
    const issueCount = db.prepare("SELECT COUNT(*) AS c FROM shipments WHERE origin_hub = ? AND status IN ('PICKUP_EXCEPTION','TRANSIT_EXCEPTION')").get(hubCode).c;
    const now = new Date().toISOString();

    const info = db.prepare(`
      INSERT INTO shift_handovers (hub_code, shift_name, arrived_count, departed_count, pending_count, issue_count, notes, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(hubCode, shiftName, arrivedCount, departedCount, pendingCount, issueCount, notes, req.user.id, now);
    const handover = db.prepare('SELECT * FROM shift_handovers WHERE id = ?').get(info.lastInsertRowid);
    writeAudit(db, req.user, 'SHIFT_HANDOVER_CREATED', 'shift_handover', handover.id, { hub_code: hubCode, shift_name: shiftName });
    res.status(201).json({ handover });
  });

  router.get('/warehouse/shift-handovers', requireAuth, requireRole('WAREHOUSE_MANAGER', 'OPS_MANAGER', 'ADMIN'), (_req, res) => {
    const handovers = db.prepare('SELECT * FROM shift_handovers ORDER BY id DESC').all();
    res.json({ handovers });
  });

  return router;
}

module.exports = { createPhase3Router };
