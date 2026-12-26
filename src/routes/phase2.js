const express = require('express');
const { writeAudit } = require('../audit');
const { generateAwb, generateOtp, calculateFreight, addShipmentEvent, sanitizeShipment } = require('../logistics');

function createPhase2Router(db, { requireAuth, requireRole }) {
  const router = express.Router();

  // Pincode serviceability lookup
  router.get('/pincodes', requireAuth, (req, res) => {
    const q = String(req.query.pincode ?? '').trim();
    if (q) {
      const pin = db.prepare('SELECT * FROM serviceable_pincodes WHERE pincode = ?').get(q);
      if (!pin) return res.status(404).json({ serviceable: false, error: `Pincode ${q} is not serviceable` });
      return res.json({ serviceable: true, pincode: pin });
    }
    const rows = db.prepare('SELECT * FROM serviceable_pincodes ORDER BY pincode ASC').all();
    res.json({ pincodes: rows });
  });

  // Client self-profile
  router.get('/clients/me', requireAuth, requireRole('CLIENT'), (req, res) => {
    if (!req.user.client_id) return res.status(404).json({ error: 'No client profile linked' });
    const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(req.user.client_id);
    if (!client) return res.status(404).json({ error: 'Client not found' });
    res.json({ client });
  });

  // Admin/Ops list clients
  router.get('/clients', requireAuth, requireRole('ADMIN', 'OPS_MANAGER', 'FINANCE'), (_req, res) => {
    const clients = db.prepare('SELECT * FROM clients ORDER BY id ASC').all();
    res.json({ clients });
  });

  // Admin/Ops create B2B client
  router.post('/clients', requireAuth, requireRole('ADMIN', 'OPS_MANAGER'), (req, res) => {
    const name = String(req.body?.name ?? '').trim();
    const contactEmail = String(req.body?.contact_email ?? '').trim().toLowerCase();
    const pickupAddress = String(req.body?.pickup_address ?? '').trim();
    const pickupCity = String(req.body?.pickup_city ?? '').trim();
    const pickupPincode = String(req.body?.pickup_pincode ?? '').trim();
    const contractTier = String(req.body?.contract_tier ?? 'STANDARD').trim().toUpperCase();
    const ratePerKg = Number(req.body?.rate_per_kg ?? 45);

    if (!name || !contactEmail || !pickupAddress || !pickupCity || !/^\d{6}$/.test(pickupPincode)) {
      return res.status(400).json({ error: 'Valid name, contact_email, pickup_address, pickup_city, and 6-digit pickup_pincode are required' });
    }
    if (!Number.isFinite(ratePerKg) || ratePerKg <= 0) {
      return res.status(400).json({ error: 'rate_per_kg must be a positive number' });
    }
    const existing = db.prepare('SELECT id FROM clients WHERE lower(contact_email) = ?').get(contactEmail);
    if (existing) return res.status(409).json({ error: 'Client with this contact_email already exists' });

    const now = new Date().toISOString();
    const info = db.prepare(`
      INSERT INTO clients (name, contact_email, pickup_address, pickup_city, pickup_pincode, contract_tier, rate_per_kg, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
    `).run(name, contactEmail, pickupAddress, pickupCity, pickupPincode, contractTier, ratePerKg, now);

    const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(info.lastInsertRowid);
    writeAudit(db, req.user, 'CLIENT_CREATED', 'client', client.id, { name, contract_tier: contractTier, rate_per_kg: ratePerKg });
    res.status(201).json({ client });
  });

  // Create shipment booking
  router.post('/shipments', requireAuth, requireRole('CLIENT', 'OPS_MANAGER', 'ADMIN'), (req, res) => {
    const b = req.body || {};
    const clientId = req.user.role === 'CLIENT' ? req.user.client_id : Number(b.client_id);
    if (!clientId) return res.status(400).json({ error: 'Valid client_id is required' });
    const client = db.prepare('SELECT * FROM clients WHERE id = ? AND active = 1').get(clientId);
    if (!client) return res.status(404).json({ error: 'Active client not found' });

    const senderName = String(b.sender_name ?? client.name).trim();
    const senderPhone = String(b.sender_phone ?? '').trim();
    const senderAddress = String(b.sender_address ?? client.pickup_address).trim();
    const senderPincode = String(b.sender_pincode ?? client.pickup_pincode).trim();

    const recipientName = String(b.recipient_name ?? '').trim();
    const recipientPhone = String(b.recipient_phone ?? '').trim();
    const recipientAddress = String(b.recipient_address ?? '').trim();
    const recipientPincode = String(b.recipient_pincode ?? '').trim();

    const weightKg = Number(b.weight_kg);
    const lengthCm = Number(b.length_cm);
    const widthCm = Number(b.width_cm);
    const heightCm = Number(b.height_cm);
    const serviceType = String(b.service_type ?? 'STANDARD').trim().toUpperCase();
    const paymentMode = String(b.payment_mode ?? 'PREPAID').trim().toUpperCase();
    const codAmount = paymentMode === 'COD' ? Number(b.cod_amount ?? 0) : 0;

    if (!senderPhone || !recipientName || !recipientPhone || !recipientAddress) {
      return res.status(400).json({ error: 'sender_phone, recipient_name, recipient_phone, and recipient_address are required' });
    }
    if (!/^\d{6}$/.test(senderPincode) || !/^\d{6}$/.test(recipientPincode)) {
      return res.status(400).json({ error: 'sender_pincode and recipient_pincode must be 6-digit numbers' });
    }
    if (![weightKg, lengthCm, widthCm, heightCm].every((n) => Number.isFinite(n) && n > 0)) {
      return res.status(400).json({ error: 'weight_kg, length_cm, width_cm, and height_cm must be positive numbers' });
    }
    if (!['STANDARD', 'EXPRESS'].includes(serviceType)) {
      return res.status(400).json({ error: 'service_type must be STANDARD or EXPRESS' });
    }
    if (!['PREPAID', 'COD'].includes(paymentMode)) {
      return res.status(400).json({ error: 'payment_mode must be PREPAID or COD' });
    }
    if (paymentMode === 'COD' && (!Number.isFinite(codAmount) || codAmount <= 0)) {
      return res.status(400).json({ error: 'cod_amount must be positive for COD shipments' });
    }

    const originPin = db.prepare('SELECT * FROM serviceable_pincodes WHERE pincode = ?').get(senderPincode);
    if (!originPin) {
      return res.status(400).json({ error: `Origin pincode ${senderPincode} is not serviceable` });
    }
    const destPin = db.prepare('SELECT * FROM serviceable_pincodes WHERE pincode = ?').get(recipientPincode);
    if (!destPin) {
      return res.status(400).json({ error: `Destination pincode ${recipientPincode} is not serviceable` });
    }
    if (paymentMode === 'COD' && !destPin.cod_available) {
      return res.status(400).json({ error: `COD is not available for destination pincode ${recipientPincode}` });
    }

    const { chargeableWeightKg, freightCharge } = calculateFreight({
      weightKg,
      lengthCm,
      widthCm,
      heightCm,
      ratePerKg: client.rate_per_kg,
      serviceType,
      paymentMode,
    });

    const awb = generateAwb();
    const otpCode = generateOtp();
    const now = new Date().toISOString();
    const etaDays = serviceType === 'EXPRESS' ? 2 : 4;
    const eta = new Date(Date.now() + etaDays * 86400 * 1000).toISOString();

    const info = db.prepare(`
      INSERT INTO shipments (
        awb, client_id, sender_name, sender_phone, sender_address, sender_pincode,
        recipient_name, recipient_phone, recipient_address, recipient_pincode,
        weight_kg, length_cm, width_cm, height_cm, chargeable_weight_kg,
        service_type, payment_mode, cod_amount, freight_charge,
        status, current_holder, origin_hub, dest_hub, dest_zone,
        otp_code, eta, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BOOKED', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      awb, client.id, senderName, senderPhone, senderAddress, senderPincode,
      recipientName, recipientPhone, recipientAddress, recipientPincode,
      weightKg, lengthCm, widthCm, heightCm, chargeableWeightKg,
      serviceType, paymentMode, codAmount, freightCharge,
      `CLIENT:${client.name}`, originPin.hub_code, destPin.hub_code, destPin.zone,
      otpCode, eta, req.user.id, now, now,
    );

    const shipmentId = Number(info.lastInsertRowid);
    if (paymentMode === 'COD') {
      db.prepare(`
        INSERT INTO cod_ledger (shipment_id, awb, expected_amount, status)
        VALUES (?, ?, ?, 'PENDING')
      `).run(shipmentId, awb, codAmount);
    }

    addShipmentEvent(db, {
      shipmentId,
      awb,
      status: 'BOOKED',
      location: `${originPin.city} (${senderPincode})`,
      holder: `CLIENT:${client.name}`,
      actor: req.user,
      notes: `Booked ${serviceType} ${paymentMode} parcel, freight INR ${freightCharge}`,
    });
    writeAudit(db, req.user, 'SHIPMENT_BOOKED', 'shipment', awb, {
      client_id: client.id,
      payment_mode: paymentMode,
      freight_charge: freightCharge,
      origin_hub: originPin.hub_code,
      dest_hub: destPin.hub_code,
    });

    const shipment = db.prepare('SELECT * FROM shipments WHERE id = ?').get(shipmentId);
    res.status(201).json({ shipment: sanitizeShipment(shipment, req.user.role) });
  });

  // List shipments (role-scoped)
  router.get('/shipments', requireAuth, (req, res) => {
    const status = req.query.status ? String(req.query.status).trim().toUpperCase() : null;
    let rows;
    if (req.user.role === 'CLIENT') {
      rows = status
        ? db.prepare('SELECT * FROM shipments WHERE client_id = ? AND status = ? ORDER BY id DESC').all(req.user.client_id, status)
        : db.prepare('SELECT * FROM shipments WHERE client_id = ? ORDER BY id DESC').all(req.user.client_id);
    } else if (req.user.role === 'PICKUP_EXEC') {
      rows = db.prepare("SELECT * FROM shipments WHERE pickup_exec_id = ? OR status = 'PICKUP_ASSIGNED' ORDER BY id DESC").all(req.user.id);
    } else if (req.user.role === 'DELIVERY_EXEC') {
      rows = db.prepare("SELECT * FROM shipments WHERE delivery_exec_id = ? OR status = 'OUT_FOR_DELIVERY' ORDER BY id DESC").all(req.user.id);
    } else {
      rows = status
        ? db.prepare('SELECT * FROM shipments WHERE status = ? ORDER BY id DESC').all(status)
        : db.prepare('SELECT * FROM shipments ORDER BY id DESC').all();
    }
    res.json({ shipments: rows.map((r) => sanitizeShipment(r, req.user.role)) });
  });

  // Shipping label & manifest payload
  router.get('/shipments/:awb/label', requireAuth, (req, res) => {
    const awb = String(req.params.awb).trim().toUpperCase();
    const shipment = db.prepare('SELECT * FROM shipments WHERE awb = ?').get(awb);
    if (!shipment) return res.status(404).json({ error: 'Shipment not found' });
    if (req.user.role === 'CLIENT' && shipment.client_id !== req.user.client_id) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const client = db.prepare('SELECT id, name, contract_tier FROM clients WHERE id = ?').get(shipment.client_id);
    res.json({
      label: {
        awb: shipment.awb,
        client_name: client?.name,
        service_type: shipment.service_type,
        payment_mode: shipment.payment_mode,
        cod_amount: shipment.cod_amount,
        freight_charge: shipment.freight_charge,
        origin_hub: shipment.origin_hub,
        dest_hub: shipment.dest_hub,
        dest_zone: shipment.dest_zone,
        chargeable_weight_kg: shipment.chargeable_weight_kg,
        sender: { name: shipment.sender_name, phone: shipment.sender_phone, address: shipment.sender_address, pincode: shipment.sender_pincode },
        recipient: { name: shipment.recipient_name, phone: shipment.recipient_phone, address: shipment.recipient_address, pincode: shipment.recipient_pincode },
        status: shipment.status,
        booked_at: shipment.created_at,
      },
    });
  });

  return router;
}

module.exports = { createPhase2Router };
