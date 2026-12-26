const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { seedDatabase } = require('../src/seed');

describe('Phase 4: Last-Mile Delivery, OTP & Live Tracking', () => {
  let server;
  let baseUrl;
  let db;

  before(async () => {
    const created = createApp({ dbPath: ':memory:', tokenSecret: 'test-secret-phase4' });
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
    return res.body;
  }

  it('DLVR-01/02/03: completes end-to-end delivery only with valid OTP and shows full ordered timeline', async () => {
    const ops = await login('ops@lms.local');
    const client = await login('client@acme.local');
    const pickup = await login('pickup@lms.local');
    const wh = await login('warehouse@lms.local');
    const delivery = await login('delivery@lms.local');

    const vehicles = await api('/api/fleet/vehicles', ops.token);
    const drivers = await api('/api/fleet/drivers', ops.token);

    const booked = await api('/api/shipments', client.token, {
      method: 'POST',
      body: JSON.stringify({
        sender_phone: '9820012345',
        recipient_name: 'Priya Menon',
        recipient_phone: '9845077777',
        recipient_address: '15 Church Street',
        recipient_pincode: '560001',
        weight_kg: 1.5,
        length_cm: 15,
        width_cm: 10,
        height_cm: 10,
        service_type: 'EXPRESS',
        payment_mode: 'PREPAID',
      }),
    });
    const awb = booked.body.shipment.awb;
    const validOtp = booked.body.shipment.otp_code;

    await api(`/api/shipments/${awb}/assign-pickup`, ops.token, {
      method: 'POST',
      body: JSON.stringify({ pickup_exec_id: pickup.user.id, vehicle_id: vehicles.body.vehicles[0].id }),
    });
    await api(`/api/shipments/${awb}/pickup`, pickup.token, { method: 'POST', body: JSON.stringify({ outcome: 'PICKED_UP' }) });
    await api(`/api/shipments/${awb}/hub-receive`, wh.token, { method: 'POST', body: JSON.stringify({ condition: 'OK' }) });
    await api(`/api/shipments/${awb}/hub-sort`, wh.token, { method: 'POST', body: JSON.stringify({ shelf_location: 'RACK-BLR-1' }) });
    await api('/api/dispatch-batches', wh.token, {
      method: 'POST',
      body: JSON.stringify({ awbs: [awb], vehicle_id: vehicles.body.vehicles[1].id, driver_id: drivers.body.drivers[0].id }),
    });

    // DLVR-01
    const destRecv = await api(`/api/shipments/${awb}/dest-receive`, wh.token, { method: 'POST' });
    assert.equal(destRecv.status, 200);
    assert.equal(destRecv.body.shipment.status, 'AT_DEST_HUB');

    const assignDel = await api(`/api/shipments/${awb}/assign-delivery`, wh.token, {
      method: 'POST',
      body: JSON.stringify({ delivery_exec_id: delivery.user.id }),
    });
    assert.equal(assignDel.status, 200);
    assert.equal(assignDel.body.shipment.status, 'OUT_FOR_DELIVERY');
    // OTP must be hidden from delivery exec responses
    const delView = await api(`/api/shipments/${awb}/track`, delivery.token);
    assert.equal(delView.status, 200);
    assert.equal(delView.body.shipment.otp_code, undefined);

    // DLVR-02: invalid OTP rejected
    const badOtp = await api(`/api/shipments/${awb}/deliver`, delivery.token, {
      method: 'POST',
      body: JSON.stringify({ otp: '000000', pod_recipient: 'Priya Menon' }),
    });
    assert.equal(badOtp.status, 400);

    // DLVR-02: valid OTP succeeds
    const goodOtp = await api(`/api/shipments/${awb}/deliver`, delivery.token, {
      method: 'POST',
      body: JSON.stringify({ otp: validOtp, pod_recipient: 'Priya Menon' }),
    });
    assert.equal(goodOtp.status, 200);
    assert.equal(goodOtp.body.shipment.status, 'DELIVERED');
    assert.equal(goodOtp.body.shipment.pod_recipient, 'Priya Menon');

    // DLVR-03: complete ordered timeline
    const track = await api(`/api/shipments/${awb}/track`, client.token);
    assert.equal(track.status, 200);
    const statuses = track.body.timeline.map((e) => e.status);
    assert.deepEqual(statuses, [
      'BOOKED',
      'PICKUP_ASSIGNED',
      'PICKED_UP',
      'AT_ORIGIN_HUB',
      'SORTED_ORIGIN',
      'IN_TRANSIT',
      'AT_DEST_HUB',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
    ]);
  });
});
