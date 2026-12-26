const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { seedDatabase } = require('../src/seed');

describe('Phase 5: Exceptions, COD & Reverse Logistics (RTO)', () => {
  let server;
  let baseUrl;
  let db;

  before(async () => {
    const created = createApp({ dbPath: ':memory:', tokenSecret: 'test-secret-phase5' });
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

  async function moveToInTransit(client, ops, pickup, wh, paymentMode = 'PREPAID', codAmount = 0) {
    const vehicles = await api('/api/fleet/vehicles', ops.token);
    const drivers = await api('/api/fleet/drivers', ops.token);
    const booked = await api('/api/shipments', client.token, {
      method: 'POST',
      body: JSON.stringify({
        sender_phone: '9820012345',
        recipient_name: 'Arjun Kapoor',
        recipient_phone: '9845033333',
        recipient_address: '42 Jubilee Hills',
        recipient_pincode: '500001',
        weight_kg: 2,
        length_cm: 12,
        width_cm: 12,
        height_cm: 10,
        service_type: 'STANDARD',
        payment_mode: paymentMode,
        cod_amount: codAmount,
      }),
    });
    const awb = booked.body.shipment.awb;
    const otp = booked.body.shipment.otp_code;
    await api(`/api/shipments/${awb}/assign-pickup`, ops.token, {
      method: 'POST',
      body: JSON.stringify({ pickup_exec_id: pickup.user.id, vehicle_id: vehicles.body.vehicles[0].id }),
    });
    await api(`/api/shipments/${awb}/pickup`, pickup.token, { method: 'POST', body: JSON.stringify({ outcome: 'PICKED_UP' }) });
    await api(`/api/shipments/${awb}/hub-receive`, wh.token, { method: 'POST', body: JSON.stringify({ condition: 'OK' }) });
    await api(`/api/shipments/${awb}/hub-sort`, wh.token, { method: 'POST', body: JSON.stringify({ shelf_location: 'RACK-HYD-2' }) });
    await api('/api/dispatch-batches', wh.token, {
      method: 'POST',
      body: JSON.stringify({ awbs: [awb], vehicle_id: vehicles.body.vehicles[1].id, driver_id: drivers.body.drivers[0].id }),
    });
    return { awb, otp, vehicleId: vehicles.body.vehicles[0].id };
  }

  it('EXTN-01: logs transit exception with updated ETA and resumes transit', async () => {
    const ops = await login('ops@lms.local');
    const client = await login('client@acme.local');
    const pickup = await login('pickup@lms.local');
    const wh = await login('warehouse@lms.local');

    const { awb, vehicleId } = await moveToInTransit(client, ops, pickup, wh);
    const newEta = '2026-12-30T12:00:00.000Z';
    const ex = await api(`/api/shipments/${awb}/transit-exception`, ops.token, {
      method: 'POST',
      body: JSON.stringify({ reason: 'BREAKDOWN', notes: 'Engine fault near Lonavala', updated_eta: newEta, new_vehicle_id: vehicleId }),
    });
    assert.equal(ex.status, 200);
    assert.equal(ex.body.shipment.status, 'TRANSIT_EXCEPTION');
    assert.equal(ex.body.shipment.eta, newEta);

    const resumed = await api(`/api/shipments/${awb}/transit-resume`, ops.token, { method: 'POST' });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.body.shipment.status, 'IN_TRANSIT');
  });

  it('EXTN-02/03: triggers RTO after 3 failed delivery attempts and advances to RETURNED', async () => {
    const ops = await login('ops@lms.local');
    const client = await login('client@acme.local');
    const pickup = await login('pickup@lms.local');
    const wh = await login('warehouse@lms.local');
    const delivery = await login('delivery@lms.local');

    const { awb } = await moveToInTransit(client, ops, pickup, wh);
    await api(`/api/shipments/${awb}/dest-receive`, wh.token, { method: 'POST' });

    for (let i = 1; i <= 3; i += 1) {
      await api(`/api/shipments/${awb}/assign-delivery`, wh.token, {
        method: 'POST',
        body: JSON.stringify({ delivery_exec_id: delivery.user.id }),
      });
      const fail = await api(`/api/shipments/${awb}/delivery-failed`, delivery.token, {
        method: 'POST',
        body: JSON.stringify({ reason: 'UNAVAILABLE', notes: `Door locked #${i}` }),
      });
      assert.equal(fail.status, 200);
      assert.equal(fail.body.attempt_no, i);
      assert.equal(fail.body.rto_triggered, i === 3);
    }

    const rto1 = await api(`/api/shipments/${awb}/rto-advance`, wh.token, { method: 'POST' });
    assert.equal(rto1.body.shipment.status, 'RTO_IN_TRANSIT');
    const rto2 = await api(`/api/shipments/${awb}/rto-advance`, wh.token, { method: 'POST' });
    assert.equal(rto2.body.shipment.status, 'RETURNED');
  });

  it('EXTN-04: collects COD on delivery and Finance reconciles deposit to COD_SETTLED', async () => {
    const ops = await login('ops@lms.local');
    const client = await login('client@acme.local');
    const pickup = await login('pickup@lms.local');
    const wh = await login('warehouse@lms.local');
    const delivery = await login('delivery@lms.local');
    const finance = await login('finance@lms.local');

    const { awb, otp } = await moveToInTransit(client, ops, pickup, wh, 'COD', 2500);
    await api(`/api/shipments/${awb}/dest-receive`, wh.token, { method: 'POST' });
    await api(`/api/shipments/${awb}/assign-delivery`, wh.token, {
      method: 'POST',
      body: JSON.stringify({ delivery_exec_id: delivery.user.id }),
    });

    const delivered = await api(`/api/shipments/${awb}/deliver`, delivery.token, {
      method: 'POST',
      body: JSON.stringify({ otp, pod_recipient: 'Arjun Kapoor', cod_collected_amount: 2500 }),
    });
    assert.equal(delivered.status, 200);
    assert.equal(delivered.body.shipment.status, 'DELIVERED');

    const settled = await api(`/api/cod/${awb}/settle`, finance.token, {
      method: 'POST',
      body: JSON.stringify({ settlement_ref: 'BANK-NEFT-7788' }),
    });
    assert.equal(settled.status, 200);
    assert.equal(settled.body.entry.status, 'SETTLED');

    const track = await api(`/api/shipments/${awb}/track`, ops.token);
    assert.equal(track.body.shipment.status, 'COD_SETTLED');
  });
});
