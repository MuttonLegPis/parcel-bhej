const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { seedDatabase } = require('../src/seed');

describe('Phase 3: First-Mile Pickup, Warehouse & Line-Haul Dispatch', () => {
  let server;
  let baseUrl;
  let db;

  before(async () => {
    const created = createApp({ dbPath: ':memory:', tokenSecret: 'test-secret-phase3' });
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

  it('runs fleet registration -> pickup -> hub receive -> sort -> dispatch -> shift handover', async () => {
    const ops = await login('ops@lms.local');
    const client = await login('client@acme.local');
    const pickupExec = await login('pickup@lms.local');
    const whMgr = await login('warehouse@lms.local');
    const whStaff = await login('staff@lms.local');

    // FLEET-01
    const veh = await api('/api/fleet/vehicles', ops.token, {
      method: 'POST',
      body: JSON.stringify({ registration_no: 'MH-14-TEST-99', vehicle_type: 'LINE_HAUL_TRUCK', capacity_kg: 4000 }),
    });
    assert.equal(veh.status, 201);

    const drv = await api('/api/fleet/drivers', ops.token, {
      method: 'POST',
      body: JSON.stringify({ full_name: 'Vikram Driver', phone: '9820099999', license_no: 'DL-MH14-999' }),
    });
    assert.equal(drv.status, 201);

    // Book parcel
    const booked = await api('/api/shipments', client.token, {
      method: 'POST',
      body: JSON.stringify({
        sender_phone: '9820012345',
        recipient_name: 'Meera Joshi',
        recipient_phone: '9845011111',
        recipient_address: '88 Koramangala',
        recipient_pincode: '560001',
        weight_kg: 3,
        length_cm: 20,
        width_cm: 20,
        height_cm: 20,
        service_type: 'STANDARD',
        payment_mode: 'PREPAID',
      }),
    });
    const awb = booked.body.shipment.awb;

    // FLEET-02
    const assigned = await api(`/api/shipments/${awb}/assign-pickup`, ops.token, {
      method: 'POST',
      body: JSON.stringify({ pickup_exec_id: pickupExec.user.id, vehicle_id: veh.body.vehicle.id }),
    });
    assert.equal(assigned.status, 200);
    assert.equal(assigned.body.shipment.status, 'PICKUP_ASSIGNED');

    // FLEET-03
    const picked = await api(`/api/shipments/${awb}/pickup`, pickupExec.token, {
      method: 'POST',
      body: JSON.stringify({ outcome: 'PICKED_UP', notes: 'Sealed box intact' }),
    });
    assert.equal(picked.status, 200);
    assert.equal(picked.body.shipment.status, 'PICKED_UP');

    // WHSE-01
    const recv = await api(`/api/shipments/${awb}/hub-receive`, whStaff.token, {
      method: 'POST',
      body: JSON.stringify({ condition: 'OK' }),
    });
    assert.equal(recv.status, 200);
    assert.equal(recv.body.shipment.status, 'AT_ORIGIN_HUB');

    // WHSE-02
    const sorted = await api(`/api/shipments/${awb}/hub-sort`, whStaff.token, {
      method: 'POST',
      body: JSON.stringify({ shelf_location: 'RACK-S-04' }),
    });
    assert.equal(sorted.status, 200);
    assert.equal(sorted.body.shipment.status, 'SORTED_ORIGIN');
    assert.equal(sorted.body.shipment.shelf_location, 'RACK-S-04');

    // WHSE-03
    const batch = await api('/api/dispatch-batches', whMgr.token, {
      method: 'POST',
      body: JSON.stringify({ awbs: [awb], vehicle_id: veh.body.vehicle.id, driver_id: drv.body.driver.id }),
    });
    assert.equal(batch.status, 201);
    assert.equal(batch.body.batch.status, 'IN_TRANSIT');

    // WHSE-04
    const handover = await api('/api/warehouse/shift-handovers', whMgr.token, {
      method: 'POST',
      body: JSON.stringify({ hub_code: 'HUB-BOM', shift_name: 'EVENING', notes: 'Clean shift' }),
    });
    assert.equal(handover.status, 201);
    assert.equal(handover.body.handover.departed_count, 1);
  });
});
