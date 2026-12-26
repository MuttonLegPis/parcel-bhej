const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { seedDatabase } = require('../src/seed');

describe('Phase 2: Client Management & Shipment Booking', () => {
  let server;
  let baseUrl;
  let db;

  before(async () => {
    const created = createApp({ dbPath: ':memory:', tokenSecret: 'test-secret-phase2' });
    db = created.db;
    seedDatabase(db);
    await new Promise((resolve) => {
      server = created.app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(() => {
    server.close();
    db.close();
  });

  async function api(path, token, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}${path}`, { ...opts, headers });
    return { status: res.status, body: await res.json() };
  }

  async function login(email) {
    const res = await api('/api/auth/login', null, {
      method: 'POST',
      body: JSON.stringify({ email, password: 'Password123!' }),
    });
    return res.body.token;
  }

  it('BOOK-01: ops can create a B2B client with contract terms', async () => {
    const opsToken = await login('ops@lms.local');
    const created = await api('/api/clients', opsToken, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Nova Retail Ltd',
        contact_email: 'logistics@novaretail.local',
        pickup_address: '45 Baner Road',
        pickup_city: 'Pune',
        pickup_pincode: '411001',
        contract_tier: 'GOLD',
        rate_per_kg: 38,
      }),
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.client.contract_tier, 'GOLD');
  });

  it('BOOK-02/03/04: client books valid Prepaid & COD shipments, gets AWB, freight estimate, and label', async () => {
    const clientToken = await login('client@acme.local');

    const prepaid = await api('/api/shipments', clientToken, {
      method: 'POST',
      body: JSON.stringify({
        sender_phone: '9820012345',
        recipient_name: 'Ananya Sharma',
        recipient_phone: '9845012345',
        recipient_address: '10 MG Road, Indiranagar',
        recipient_pincode: '560001',
        weight_kg: 2,
        length_cm: 20,
        width_cm: 15,
        height_cm: 10,
        service_type: 'EXPRESS',
        payment_mode: 'PREPAID',
      }),
    });
    assert.equal(prepaid.status, 201);
    assert.match(prepaid.body.shipment.awb, /^LMS-\d{8}-[A-F0-9]{6}$/);
    assert.equal(prepaid.body.shipment.status, 'BOOKED');
    assert.equal(prepaid.body.shipment.origin_hub, 'HUB-BOM');
    assert.equal(prepaid.body.shipment.dest_hub, 'HUB-BLR');
    assert.equal(prepaid.body.shipment.freight_charge, 112); // 2kg * 40 * 1.4

    const cod = await api('/api/shipments', clientToken, {
      method: 'POST',
      body: JSON.stringify({
        sender_phone: '9820012345',
        recipient_name: 'Vikram Nair',
        recipient_phone: '9845099999',
        recipient_address: '22 Connaught Place',
        recipient_pincode: '110001',
        weight_kg: 1,
        length_cm: 10,
        width_cm: 10,
        height_cm: 10,
        service_type: 'STANDARD',
        payment_mode: 'COD',
        cod_amount: 1499,
      }),
    });
    assert.equal(cod.status, 201);
    assert.equal(cod.body.shipment.freight_charge, 75); // 1kg * 40 + 35 COD fee

    const label = await api(`/api/shipments/${prepaid.body.shipment.awb}/label`, clientToken);
    assert.equal(label.status, 200);
    assert.equal(label.body.label.awb, prepaid.body.shipment.awb);
  });

  it('BOOK-03: rejects unserviceable pincode and invalid COD booking', async () => {
    const clientToken = await login('client@acme.local');
    const badPin = await api('/api/shipments', clientToken, {
      method: 'POST',
      body: JSON.stringify({
        sender_phone: '9820012345',
        recipient_name: 'Ghost',
        recipient_phone: '9999999999',
        recipient_address: 'Nowhere',
        recipient_pincode: '999999',
        weight_kg: 1,
        length_cm: 10,
        width_cm: 10,
        height_cm: 10,
      }),
    });
    assert.equal(badPin.status, 400);
    assert.match(badPin.body.error, /not serviceable/i);

    const badCod = await api('/api/shipments', clientToken, {
      method: 'POST',
      body: JSON.stringify({
        sender_phone: '9820012345',
        recipient_name: 'Buyer',
        recipient_phone: '9999999999',
        recipient_address: '10 MG Road',
        recipient_pincode: '560001',
        weight_kg: 1,
        length_cm: 10,
        width_cm: 10,
        height_cm: 10,
        payment_mode: 'COD',
        cod_amount: 0,
      }),
    });
    assert.equal(badCod.status, 400);
  });
});
