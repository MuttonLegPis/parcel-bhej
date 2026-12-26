const express = require('express');
const { writeAudit } = require('../audit');
const { addShipmentEvent, sanitizeShipment } = require('../logistics');

function createPhase5Router(db, { requireAuth, requireRole }) {
  const router = express.Router();

  // EXTN-01: Log transit exception with updated ETA and optional vehicle/driver reassignment
  router.post('/shipments/:awb/transit-exception', requireAuth, requireRole('OPS_MANAGER', 'ADMIN'), (req, res) => {
    const awb = String(req.params.awb).trim().toUpperCase();
    const shipment = db.prepare('SELECT * FROM shipments WHERE awb = ?').get(awb);
    if (!shipment) return res.status(404).json({ error: 'Shipment not found' });
    if (!['IN_TRANSIT', 'TRANSIT_EXCEPTION'].includes(shipment.status)) {
      return res.status(400).json({ error: `Transit exception requires IN_TRANSIT status (current: ${shipment.status})` });
    }
    const reason = String(req.body?.reason ?? 'DELAY').trim().toUpperCase();
    const notes = String(req.body?.notes ?? '').trim();
    const updatedEta = req.body?.updated_eta ? String(req.body.updated_eta) : shipment.eta;
    const newVehicleId = req.body?.new_vehicle_id ? Number(req.body.new_vehicle_id) : null;
    const newDriverId = req.body?.new_driver_id ? Number(req.body.new_driver_id) : null;
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO transit_exceptions (shipment_id, awb, reason, notes, updated_eta, new_vehicle_id, new_driver_id, logged_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(shipment.id, awb, reason, notes, updatedEta, newVehicleId, newDriverId, req.user.id, now);

    db.prepare('UPDATE shipments SET eta = ? WHERE id = ?').run(updatedEta, shipment.id);

    let extra = '';
    if (newVehicleId) {
      const v = db.prepare('SELECT registration_no FROM vehicles WHERE id = ?').get(newVehicleId);
      if (v) extra += ` | reassigned vehicle ${v.registration_no}`;
    }

    addShipmentEvent(db, {
      shipmentId: shipment.id,
      awb,
      status: 'TRANSIT_EXCEPTION',
      location: `${shipment.origin_hub} -> ${shipment.dest_hub}`,
      holder: shipment.current_holder,
      actor: req.user,
      notes: `${reason}: ${notes}${extra}`,
    });
    writeAudit(db, req.user, 'TRANSIT_EXCEPTION', 'shipment', awb, { reason, updated_eta: updatedEta, new_vehicle_id: newVehicleId, new_driver_id: newDriverId });
    const updated = db.prepare('SELECT * FROM shipments WHERE id = ?').get(shipment.id);
    res.json({ shipment: sanitizeShipment(updated, req.user.role) });
  });

  // EXTN-01: Resume transit after exception resolved
  router.post('/shipments/:awb/transit-resume', requireAuth, requireRole('OPS_MANAGER', 'ADMIN'), (req, res) => {
    const awb = String(req.params.awb).trim().toUpperCase();
    const shipment = db.prepare('SELECT * FROM shipments WHERE awb = ?').get(awb);
    if (!shipment) return res.status(404).json({ error: 'Shipment not found' });
    if (shipment.status !== 'TRANSIT_EXCEPTION') {
      return res.status(400).json({ error: 'Shipment is not in TRANSIT_EXCEPTION status' });
    }
    addShipmentEvent(db, {
      shipmentId: shipment.id,
      awb,
      status: 'IN_TRANSIT',
      location: `${shipment.origin_hub} -> ${shipment.dest_hub}`,
      holder: shipment.current_holder,
      actor: req.user,
      notes: String(req.body?.notes ?? 'Transit resumed').trim(),
    });
    writeAudit(db, req.user, 'TRANSIT_RESUMED', 'shipment', awb, {});
    const updated = db.prepare('SELECT * FROM shipments WHERE id = ?').get(shipment.id);
    res.json({ shipment: sanitizeShipment(updated, req.user.role) });
  });

  // EXTN-02 & EXTN-03: Failed delivery attempt (max 3 -> auto RTO; REFUSED -> immediate RTO)
  router.post('/shipments/:awb/delivery-failed', requireAuth, requireRole('DELIVERY_EXEC', 'OPS_MANAGER', 'ADMIN'), (req, res) => {
    const awb = String(req.params.awb).trim().toUpperCase();
    const shipment = db.prepare('SELECT * FROM shipments WHERE awb = ?').get(awb);
    if (!shipment) return res.status(404).json({ error: 'Shipment not found' });
    if (shipment.status !== 'OUT_FOR_DELIVERY') {
      return res.status(400).json({ error: `Shipment must be OUT_FOR_DELIVERY (current: ${shipment.status})` });
    }

    const reason = String(req.body?.reason ?? 'UNAVAILABLE').trim().toUpperCase();
    const allowedReasons = ['UNAVAILABLE', 'WRONG_ADDRESS', 'REFUSED'];
    if (!allowedReasons.includes(reason)) {
      return res.status(400).json({ error: `reason must be one of ${allowedReasons.join(', ')}` });
    }
    const notes = String(req.body?.notes ?? '').trim();
    const attemptNo = shipment.delivery_attempts + 1;
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO delivery_attempts (shipment_id, awb, attempt_no, reason, notes, actor_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(shipment.id, awb, attemptNo, reason, notes, req.user.id, now);

    db.prepare('UPDATE shipments SET delivery_attempts = ? WHERE id = ?').run(attemptNo, shipment.id);

    addShipmentEvent(db, {
      shipmentId: shipment.id,
      awb,
      status: 'DELIVERY_FAILED',
      location: shipment.recipient_pincode,
      holder: `HUB:${shipment.dest_hub}`,
      actor: req.user,
      notes: `Attempt ${attemptNo} failed (${reason})${notes ? ': ' + notes : ''}`,
    });

    const triggerRto = reason === 'REFUSED' || attemptNo >= 3;
    if (triggerRto) {
      addShipmentEvent(db, {
        shipmentId: shipment.id,
        awb,
        status: 'RTO_INITIATED',
        location: shipment.dest_hub,
        holder: `HUB:${shipment.dest_hub}`,
        actor: req.user,
        notes: reason === 'REFUSED' ? 'Recipient refused delivery — RTO initiated' : 'Max delivery attempts (3) reached — RTO initiated',
      });
    }

    writeAudit(db, req.user, triggerRto ? 'RTO_INITIATED' : 'DELIVERY_FAILED', 'shipment', awb, { attempt_no: attemptNo, reason });
    const updated = db.prepare('SELECT * FROM shipments WHERE id = ?').get(shipment.id);
    res.json({ shipment: sanitizeShipment(updated, req.user.role), rto_triggered: triggerRto, attempt_no: attemptNo });
  });

  // EXTN-03: Advance RTO back to origin client
  router.post('/shipments/:awb/rto-advance', requireAuth, requireRole('WAREHOUSE_MANAGER', 'OPS_MANAGER', 'ADMIN'), (req, res) => {
    const awb = String(req.params.awb).trim().toUpperCase();
    const shipment = db.prepare('SELECT * FROM shipments WHERE awb = ?').get(awb);
    if (!shipment) return res.status(404).json({ error: 'Shipment not found' });

    const nextMap = {
      RTO_INITIATED: { status: 'RTO_IN_TRANSIT', location: `${shipment.dest_hub} -> ${shipment.origin_hub}`, holder: `LINE_HAUL:RTO` },
      RTO_IN_TRANSIT: { status: 'RETURNED', location: shipment.sender_pincode, holder: `CLIENT:${shipment.sender_name}` },
    };
    const next = nextMap[shipment.status];
    if (!next) {
      return res.status(400).json({ error: `Cannot advance RTO from status ${shipment.status}` });
    }

    addShipmentEvent(db, {
      shipmentId: shipment.id,
      awb,
      status: next.status,
      location: next.location,
      holder: next.holder,
      actor: req.user,
      notes: String(req.body?.notes ?? `RTO transitioned to ${next.status}`).trim(),
    });
    writeAudit(db, req.user, next.status, 'shipment', awb, {});
    const updated = db.prepare('SELECT * FROM shipments WHERE id = ?').get(shipment.id);
    res.json({ shipment: sanitizeShipment(updated, req.user.role) });
  });

  // EXTN-04: COD ledger & Finance settlement
  router.get('/cod/ledger', requireAuth, requireRole('FINANCE', 'OPS_MANAGER', 'ADMIN'), (_req, res) => {
    const entries = db.prepare('SELECT * FROM cod_ledger ORDER BY id DESC').all();
    res.json({ ledger: entries });
  });

  router.post('/cod/:awb/settle', requireAuth, requireRole('FINANCE', 'ADMIN'), (req, res) => {
    const awb = String(req.params.awb).trim().toUpperCase();
    const entry = db.prepare('SELECT * FROM cod_ledger WHERE awb = ?').get(awb);
    if (!entry) return res.status(404).json({ error: 'COD ledger entry not found' });
    if (entry.status !== 'COLLECTED') {
      return res.status(400).json({ error: `COD entry must be COLLECTED before settlement (current: ${entry.status})` });
    }
    const settlementRef = String(req.body?.settlement_ref ?? `SETTLE-${Date.now()}`).trim();
    const now = new Date().toISOString();

    db.prepare(`
      UPDATE cod_ledger
      SET status = 'SETTLED', settled_by = ?, settled_at = ?, settlement_ref = ?
      WHERE id = ?
    `).run(req.user.id, now, settlementRef, entry.id);

    const shipment = db.prepare('SELECT * FROM shipments WHERE id = ?').get(entry.shipment_id);
    addShipmentEvent(db, {
      shipmentId: shipment.id,
      awb,
      status: 'COD_SETTLED',
      location: 'FINANCE_DESK',
      holder: `FINANCE:${req.user.full_name}`,
      actor: req.user,
      notes: `COD INR ${entry.collected_amount} reconciled (ref: ${settlementRef})`,
    });
    writeAudit(db, req.user, 'COD_SETTLED', 'cod_ledger', awb, { amount: entry.collected_amount, settlement_ref: settlementRef });
    const updated = db.prepare('SELECT * FROM cod_ledger WHERE id = ?').get(entry.id);
    res.json({ entry: updated });
  });

  return router;
}

module.exports = { createPhase5Router };
