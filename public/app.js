const state = {
  token: localStorage.getItem('lms_token') || '',
  user: null,
  activeTab: 'shipments',
};

const DEMO_ACCOUNTS = [
  ['ADMIN', 'admin@lms.local'],
  ['OPS_MANAGER', 'ops@lms.local'],
  ['WAREHOUSE_MANAGER', 'warehouse@lms.local'],
  ['WAREHOUSE_STAFF', 'staff@lms.local'],
  ['PICKUP_EXEC', 'pickup@lms.local'],
  ['DELIVERY_EXEC', 'delivery@lms.local'],
  ['FINANCE', 'finance@lms.local'],
  ['CLIENT', 'client@acme.local'],
];

async function api(url, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function showFlash(message, type = 'success') {
  const el = document.getElementById('flash');
  el.textContent = message;
  el.className = `alert ${type === 'success' ? 'success' : ''}`;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 5000);
}

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function statusBadge(status) {
  if (['DELIVERED', 'COD_SETTLED', 'SETTLED', 'RETURNED'].includes(status)) return `<span class="badge badge-green">${esc(status)}</span>`;
  if (['PICKUP_EXCEPTION', 'TRANSIT_EXCEPTION', 'DELIVERY_FAILED', 'RTO_INITIATED'].includes(status)) return `<span class="badge badge-red">${esc(status)}</span>`;
  if (['OUT_FOR_DELIVERY', 'IN_TRANSIT', 'RTO_IN_TRANSIT'].includes(status)) return `<span class="badge badge-amber">${esc(status)}</span>`;
  return `<span class="badge">${esc(status)}</span>`;
}

function renderDemoChips() {
  const el = document.getElementById('demoChips');
  el.innerHTML = DEMO_ACCOUNTS.map(([role, email]) =>
    `<button type="button" class="chip" data-email="${esc(email)}">${esc(role)}</button>`
  ).join('');
  el.querySelectorAll('.chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('loginEmail').value = btn.dataset.email;
      document.getElementById('loginPassword').value = 'Password123!';
    });
  });
}

function getTabsForRole(role) {
  const tabs = [{ id: 'shipments', label: 'Shipments' }, { id: 'tracking', label: 'Track AWB' }];
  if (['CLIENT', 'OPS_MANAGER', 'ADMIN'].includes(role)) tabs.push({ id: 'book', label: 'Book Shipment' });
  if (['ADMIN', 'OPS_MANAGER', 'WAREHOUSE_MANAGER'].includes(role)) tabs.push({ id: 'fleet', label: 'Fleet & Batches' });
  if (['FINANCE', 'OPS_MANAGER', 'ADMIN'].includes(role)) tabs.push({ id: 'cod', label: 'COD Ledger' });
  if (['ADMIN', 'OPS_MANAGER'].includes(role)) {
    tabs.push({ id: 'audit', label: 'Audit Logs' });
    tabs.push({ id: 'users', label: 'Users' });
  }
  return tabs;
}

function renderTabs() {
  const nav = document.getElementById('tabNav');
  const tabs = getTabsForRole(state.user.role);
  if (!tabs.some((t) => t.id === state.activeTab)) state.activeTab = tabs[0].id;
  nav.innerHTML = tabs.map((t) =>
    `<button class="tab ${t.id === state.activeTab ? 'active' : ''}" data-tab="${t.id}">${esc(t.label)}</button>`
  ).join('');
  nav.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.tab;
      renderTabs();
      renderActiveTab();
    });
  });
}

async function renderActiveTab() {
  const container = document.getElementById('panelContainer');
  try {
    if (state.activeTab === 'shipments') {
      const { shipments } = await api('/api/shipments');
      container.innerHTML = `
        <div class="card">
          <h2>Shipments (${shipments.length})</h2>
          <div class="table-wrap">
            <table>
              <thead><tr><th>AWB</th><th>Status</th><th>Route</th><th>Payment</th><th>Freight</th><th>Holder</th><th>Action</th></tr></thead>
              <tbody>
                ${shipments.map((s) => `
                  <tr>
                    <td><strong>${esc(s.awb)}</strong></td>
                    <td>${statusBadge(s.status)}</td>
                    <td>${esc(s.origin_hub)} → ${esc(s.dest_hub)}</td>
                    <td>${esc(s.payment_mode)}${s.cod_amount ? ` (₹${esc(s.cod_amount)})` : ''}</td>
                    <td>₹${esc(s.freight_charge)}</td>
                    <td>${esc(s.current_holder)}</td>
                    <td><button class="btn btn-secondary btn-sm track-btn" data-awb="${esc(s.awb)}">Track</button></td>
                  </tr>`).join('') || '<tr><td colspan="7" class="muted">No shipments yet. Use Book Shipment to create one.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>`;
      container.querySelectorAll('.track-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.activeTab = 'tracking';
          renderTabs();
          renderTrackingTab(btn.dataset.awb);
        });
      });
      return;
    }

    if (state.activeTab === 'tracking') {
      await renderTrackingTab();
      return;
    }

    if (state.activeTab === 'book') {
      container.innerHTML = `
        <div class="card">
          <h2>Book New Shipment</h2>
          <form id="bookForm" class="stack">
            <div class="grid-2">
              ${state.user.role !== 'CLIENT' ? '<label>Client ID<input name="client_id" type="number" value="1" required></label>' : ''}
              <label>Sender Phone<input name="sender_phone" required value="9820012345"></label>
              <label>Recipient Name<input name="recipient_name" required placeholder="Ananya Sharma"></label>
              <label>Recipient Phone<input name="recipient_phone" required value="9845012345"></label>
              <label>Recipient Pincode<input name="recipient_pincode" required value="560001" placeholder="560001"></label>
              <label>Recipient Address<input name="recipient_address" required placeholder="10 MG Road, Bengaluru"></label>
            </div>
            <div class="grid-3">
              <label>Weight (kg)<input name="weight_kg" type="number" step="0.1" value="1.5" required></label>
              <label>Length (cm)<input name="length_cm" type="number" value="20" required></label>
              <label>Width (cm)<input name="width_cm" type="number" value="15" required></label>
              <label>Height (cm)<input name="height_cm" type="number" value="10" required></label>
              <label>Service<select name="service_type"><option>STANDARD</option><option>EXPRESS</option></select></label>
              <label>Payment<select name="payment_mode"><option>PREPAID</option><option>COD</option></select></label>
              <label>COD Amount (₹)<input name="cod_amount" type="number" value="0"></label>
            </div>
            <button type="submit" class="btn btn-primary">Confirm Booking</button>
          </form>
        </div>`;
      document.getElementById('bookForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const payload = Object.fromEntries(fd.entries());
        try {
          const { shipment } = await api('/api/shipments', { method: 'POST', body: JSON.stringify(payload) });
          showFlash(`Booked ${shipment.awb}! Freight: ₹${shipment.freight_charge}`);
          state.activeTab = 'shipments';
          renderTabs();
          await renderActiveTab();
        } catch (err) {
          showFlash(err.message, 'error');
        }
      });
      return;
    }

    if (state.activeTab === 'fleet') {
      const [vData, dData, bData] = await Promise.all([
        api('/api/fleet/vehicles'),
        api('/api/fleet/drivers'),
        api('/api/dispatch-batches'),
      ]);
      container.innerHTML = `
        <div class="card"><h2>Vehicles</h2><table><thead><tr><th>Reg No</th><th>Type</th><th>Capacity</th><th>Status</th></tr></thead><tbody>
          ${vData.vehicles.map((v) => `<tr><td>${esc(v.registration_no)}</td><td>${esc(v.vehicle_type)}</td><td>${esc(v.capacity_kg)} kg</td><td>${statusBadge(v.status)}</td></tr>`).join('')}
        </tbody></table></div>
        <div class="card"><h2>Drivers</h2><table><thead><tr><th>Name</th><th>Phone</th><th>License</th><th>Status</th></tr></thead><tbody>
          ${dData.drivers.map((d) => `<tr><td>${esc(d.full_name)}</td><td>${esc(d.phone)}</td><td>${esc(d.license_no)}</td><td>${statusBadge(d.status)}</td></tr>`).join('')}
        </tbody></table></div>
        <div class="card"><h2>Dispatch Batches</h2><table><thead><tr><th>Batch</th><th>Route</th><th>Vehicle</th><th>Driver</th><th>AWBs</th></tr></thead><tbody>
          ${bData.batches.map((b) => `<tr><td>${esc(b.batch_code)}</td><td>${esc(b.origin_hub)} → ${esc(b.dest_hub)}</td><td>${esc(b.registration_no)}</td><td>${esc(b.driver_name)}</td><td>${esc(b.awbs.join(', '))}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No dispatch batches yet.</td></tr>'}
        </tbody></table></div>`;
      return;
    }

    if (state.activeTab === 'cod') {
      const { ledger } = await api('/api/cod/ledger');
      container.innerHTML = `
        <div class="card">
          <h2>COD Reconciliation Ledger</h2>
          <table><thead><tr><th>AWB</th><th>Expected</th><th>Collected</th><th>Status</th><th>Ref</th><th>Action</th></tr></thead><tbody>
            ${ledger.map((e) => `
              <tr>
                <td>${esc(e.awb)}</td>
                <td>₹${esc(e.expected_amount)}</td>
                <td>${e.collected_amount != null ? `₹${esc(e.collected_amount)}` : '-'}</td>
                <td>${statusBadge(e.status)}</td>
                <td>${esc(e.settlement_ref || '-')}</td>
                <td>${e.status === 'COLLECTED' && ['FINANCE', 'ADMIN'].includes(state.user.role) ? `<button class="btn btn-primary btn-sm settle-btn" data-awb="${esc(e.awb)}">Settle</button>` : '-'}</td>
              </tr>`).join('') || '<tr><td colspan="6" class="muted">No COD shipments yet.</td></tr>'}
          </tbody></table>
        </div>`;
      container.querySelectorAll('.settle-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await api(`/api/cod/${btn.dataset.awb}/settle`, { method: 'POST', body: JSON.stringify({}) });
            showFlash(`COD settled for ${btn.dataset.awb}`);
            await renderActiveTab();
          } catch (err) { showFlash(err.message, 'error'); }
        });
      });
      return;
    }

    if (state.activeTab === 'audit') {
      const data = await api('/api/audit-logs?limit=50');
      container.innerHTML = `
        <div class="card"><h2>Audit Logs</h2><div class="table-wrap"><table>
          <thead><tr><th>Time</th><th>Actor</th><th>Role</th><th>Action</th><th>Entity</th><th>Details</th></tr></thead>
          <tbody>${data.audit_logs.map((r) => `<tr><td>${esc(r.created_at)}</td><td>${esc(r.actor_email || 'SYSTEM')}</td><td><span class="badge">${esc(r.actor_role)}</span></td><td>${esc(r.action)}</td><td>${esc(r.entity_type)} ${esc(r.entity_id || '')}</td><td><code>${esc(r.details_json || '')}</code></td></tr>`).join('')}</tbody>
        </table></div></div>`;
      return;
    }

    if (state.activeTab === 'users') {
      const data = await api('/api/users');
      container.innerHTML = `
        <div class="card"><h2>Registered Users</h2><div class="table-wrap"><table>
          <thead><tr><th>ID</th><th>Name</th><th>Email</th><th>Role</th><th>Status</th></tr></thead>
          <tbody>${data.users.map((u) => `<tr><td>${esc(u.id)}</td><td>${esc(u.full_name)}</td><td>${esc(u.email)}</td><td><span class="badge">${esc(u.role)}</span></td><td>${u.active ? 'Active' : 'Inactive'}</td></tr>`).join('')}</tbody>
        </table></div></div>`;
    }
  } catch (err) {
    showFlash(err.message, 'error');
  }
}

async function renderTrackingTab(initialAwb = '') {
  const container = document.getElementById('panelContainer');
  container.innerHTML = `
    <div class="card">
      <h2>Track Shipment by AWB</h2>
      <form id="trackForm" class="grid-2">
        <input id="trackAwb" required placeholder="LMS-YYYYMMDD-XXXXXX" value="${esc(initialAwb)}">
        <button type="submit" class="btn btn-primary">Track</button>
      </form>
      <div id="trackResult" style="margin-top:16px"></div>
    </div>`;

  const runTrack = async (awb) => {
    const out = document.getElementById('trackResult');
    try {
      const { shipment, timeline } = await api(`/api/shipments/${encodeURIComponent(awb.trim())}/track`);
      out.innerHTML = `
        <div class="grid-3">
          <div class="stat-card"><span class="muted">Status</span><strong>${esc(shipment.status)}</strong></div>
          <div class="stat-card"><span class="muted">Current Holder</span><strong>${esc(shipment.current_holder)}</strong></div>
          <div class="stat-card"><span class="muted">Route</span><strong>${esc(shipment.origin_hub)} → ${esc(shipment.dest_hub)}</strong></div>
        </div>
        <ul class="timeline">
          ${timeline.map((e) => `<li><strong>${esc(e.status)}</strong> — ${esc(e.location)} <span class="muted">(${esc(e.created_at)})</span><br><small>${esc(e.notes)}</small></li>`).join('')}
        </ul>`;
    } catch (err) {
      out.innerHTML = `<div class="alert">${esc(err.message)}</div>`;
    }
  };

  document.getElementById('trackForm').addEventListener('submit', (e) => {
    e.preventDefault();
    runTrack(document.getElementById('trackAwb').value);
  });
  if (initialAwb) await runTrack(initialAwb);
}

async function bootSession() {
  if (!state.token) {
    document.getElementById('loginView').classList.remove('hidden');
    document.getElementById('appView').classList.add('hidden');
    document.getElementById('userBar').classList.add('hidden');
    return;
  }
  try {
    const { user } = await api('/api/auth/me');
    state.user = user;
    document.getElementById('loginView').classList.add('hidden');
    document.getElementById('appView').classList.remove('hidden');
    document.getElementById('userBar').classList.remove('hidden');
    document.getElementById('userRole').textContent = user.role;
    document.getElementById('userName').textContent = user.full_name;
    renderTabs();
    await renderActiveTab();
  } catch {
    state.token = '';
    localStorage.removeItem('lms_token');
    bootSession();
  }
}

document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('loginError');
  errEl.classList.add('hidden');
  try {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: document.getElementById('loginEmail').value,
        password: document.getElementById('loginPassword').value,
      }),
    });
    state.token = data.token;
    localStorage.setItem('lms_token', data.token);
    await bootSession();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

document.getElementById('logoutBtn').addEventListener('click', () => {
  state.token = '';
  state.user = null;
  localStorage.removeItem('lms_token');
  bootSession();
});

renderDemoChips();
bootSession();
