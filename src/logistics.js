const crypto = require('node:crypto');

function generateAwb() {
  const datePart = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `LMS-${datePart}-${rand}`;
}

function generateOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

function calculateFreight({ weightKg, lengthCm, widthCm, heightCm, ratePerKg = 45, serviceType = 'STANDARD', paymentMode = 'PREPAID' }) {
  const volumetric = (lengthCm * widthCm * heightCm) / 5000;
  const chargeableWeightKg = Math.round(Math.max(weightKg, volumetric, 0.5) * 100) / 100;
  const base = chargeableWeightKg * ratePerKg;
  const multiplier = serviceType === 'EXPRESS' ? 1.4 : 1.0;
  const codFee = paymentMode === 'COD' ? 35 : 0;
  const freightCharge = Math.round((base * multiplier + codFee) * 100) / 100;
  return { chargeableWeightKg, freightCharge };
}

function addShipmentEvent(db, { shipmentId, awb, status, location, holder, actor, notes = '' }) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO shipment_events (shipment_id, awb, status, location, holder, actor_id, actor_role, notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    shipmentId,
    awb,
    status,
    location,
    holder,
    actor?.id ?? null,
    actor?.role ?? 'SYSTEM',
    notes,
    now,
  );
  db.prepare('UPDATE shipments SET status = ?, current_holder = ?, updated_at = ? WHERE id = ?')
    .run(status, holder, now, shipmentId);
  return now;
}

function sanitizeShipment(row, role) {
  if (!row) return null;
  const base = { ...row };
  // Hide delivery OTP from delivery executives so PoD requires recipient verification
  if (role === 'DELIVERY_EXEC') {
    delete base.otp_code;
  }
  return base;
}

module.exports = { generateAwb, generateOtp, calculateFreight, addShipmentEvent, sanitizeShipment };
