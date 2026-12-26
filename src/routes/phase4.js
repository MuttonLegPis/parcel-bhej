const crypto = require('node:crypto');
const express = require('express');
const { writeAudit } = require('../audit');
const { addShipmentEvent, sanitizeShipment } = require('../logistics');

function constantTimeEquals(a, b) {
  const bufA = Buffer.from(String(a ?? ''));
  const bufB = Buffer.from(String(b ?? ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function createPhase4Router(db, { requireAuth, requireRole }) {
  const router = express.Router();

  // DLVR-01: Destination hub receive
  router.post('/shipments/:awb/dest-receive', requireAuth, requireRole('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF', 'OPS_MANAGER', 'ADMIN'), (req, res) => {
    const awb = String(req.params.awb).trim().toUpperCase();
    const shipment = db.prepare('SELECT * FROM shipments WHERE awb = ?').get(awb);
    if (!shipment) return res.status(404).json({ error: 'Shipment not found' });
    if (shipment.status !== 'IN_TRANSIT') {
      return res.status(400).json({ error: `Shipment must be IN_TRANSIT (current: ${shipment.status})` });
    }
    const notes = String(req.body?.notes ?? 'Arrived at destination hub and sorted for local delivery').trim();
    addShipmentEvent(db, {
      shipmentId: shipment.id,
      awb,
      status: 'AT_DEST_HUB',
      location: shipment.dest_hub,
      holder: `HUB:${shipment.dest_hub}`,
      actor: req.user,
      notes,
    });
    writeAudit(db, req.user, 'DEST_HUB_RECEIVED', 'shipment', awb, { dest_hub: shipment.dest_hub });
    const updated = db.prepare('SELECT * FROM shipments WHERE id = ?').get(shipment.id);
    res.json({ shipment: sanitizeShipment(updated, req.user.role) });
  });

  // DLVR-01: Assign delivery executive (OUT_FOR_DELIVERY)
  router.post('/shipments/:awb/assign-delivery', requireAuth, requireRole('WAREHOUSE_MANAGER', 'OPS_MANAGER', 'ADMIN'), (req, res) => {
    const awb = String(req.params.awb).trim().toUpperCase();
    const shipment = db.prepare('SELECT * FROM shipments WHERE awb = ?').get(awb);
    if (!shipment) return res.status(404).json({ error: 'Shipment not found' });
    if (!['AT_DEST_HUB', 'DELIVERY_FAILED'].includes(shipment.status)) {
      return res.status(400).json({ error: `Cannot assign delivery in status ${shipment.status}` });
    }
    const deliveryExecId = Number(req.body?.delivery_exec_id);
    const exec = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'DELIVERY_EXEC' AND active = 1").get(deliveryExecId);
    if (!exec) return res.status(400).json({ error: 'Valid active DELIVERY_EXEC user required' });

    db.prepare('UPDATE shipments SET delivery_exec_id = ? WHERE id = ?').run(exec.id, shipment.id);
    addShipmentEvent(db, {
      shipmentId: shipment.id,
      awb,
      status: 'OUT_FOR_DELIVERY',
      location: `${shipment.dest_hub} -> ${shipment.recipient_pincode}`,
      holder: `DELIVERY_EXEC:${exec.full_name}`,
      actor: req.user,
      notes: `Assigned to delivery executive ${exec.full_name}`,
    });
    writeAudit(db, req.user, 'DELIVERY_ASSIGNED', 'shipment', awb, { delivery_exec_id: exec.id });
    const updated = db.prepare('SELECT * FROM shipments WHERE id = ?').get(shipment.id);
    res.json({ shipment: sanitizeShipment(updated, req.user.role) });
  });

  // DLVR-02: OTP-verified Proof of Delivery
  router.post('/shipments/:awb/deliver', requireAuth, requireRole('DELIVERY_EXEC', 'OPS_MANAGER', 'ADMIN'), (req, res) => {
    const awb = String(req.params.awb).trim().toUpperCase();
    const shipment = db.prepare('SELECT * FROM shipments WHERE awb = ?').get(awb);
    if (!shipment) return res.status(404).json({ error: 'Shipment not found' });
    if (shipment.status !== 'OUT_FOR_DELIVERY') {
      return res.status(400).json({ error: `Shipment must be OUT_FOR_DELIVERY (current: ${shipment.status})` });
    }

    const otp = String(req.body?.otp ?? '').trim();
    const podRecipient = String(req.body?.pod_recipient ?? shipment.recipient_name).trim();
    if (!constantTimeEquals(otp, shipment.otp_code)) {
      writeAudit(db, req.user, 'DELIVERY_OTP_FAILED', 'shipment', awb, { reason: 'otp_mismatch' });
      return res.status(400).json({ error: 'Invalid OTP. Proof of Delivery rejected.' });
    }

    const now = new Date().toISOString();
    let codNote = '';
    if (shipment.payment_mode === 'COD') {
      const collectedAmount = Number(req.body?.cod_collected_amount ?? 0);
      if (!Number.isFinite(collectedAmount) || collectedAmount !== shipment.cod_amount) {
        return res.status(400).json({ error: `COD collected amount must equal expected INR ${shipment.cod_amount}` });
      }
      db.prepare(`
        UPDATE cod_ledger
        SET collected_amount = ?, collected_by = ?, collected_at = ?, status = 'COLLECTED'
        WHERE shipment_id = ?
      `).run(collectedAmount, req.user.id, now, shipment.id);
      codNote = `; COD INR ${collectedAmount} collected`;
    }

    db.prepare('UPDATE shipments SET pod_recipient = ?, delivered_at = ? WHERE id = ?')
      .run(podRecipient, now, shipment.id);

    addShipmentEvent(db, {
      shipmentId: shipment.id,
      awb,
      status: 'DELIVERED',
      location: shipment.recipient_pincode,
      holder: `RECIPIENT:${podRecipient}`,
      actor: req.user,
      notes: `OTP verified; delivered to ${podRecipient}${codNote}`,
    });
    writeAudit(db, req.user, 'SHIPMENT_DELIVERED', 'shipment', awb, {
      pod_recipient: podRecipient,
      payment_mode: shipment.payment_mode,
    });
    const updated = db.prepare('SELECT * FROM shipments WHERE id = ?').get(shipment.id);
    res.json({ shipment: sanitizeShipment(updated, req.user.role) });
  });

  // DLVR-03: End-to-end live tracking timeline
  router.get('/shipments/:awb/track', requireAuth, (req, res) => {
    const awb = String(req.params.awb).trim().toUpperCase();
    const shipment = db.prepare('SELECT * FROM shipments WHERE awb = ?').get(awb);
    if (!shipment) return res.status(404).json({ error: 'Shipment not found' });
    if (req.user.role === 'CLIENT' && shipment.client_id !== req.user.client_id) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const timeline = db.prepare('SELECT * FROM shipment_events WHERE shipment_id = ? ORDER BY id ASC').all(shipment.id);
    res.json({
      shipment: sanitizeShipment(shipment, req.user.role),
      timeline,
    });
  });

  return router;
}

module.exports = { createPhase4Router };
