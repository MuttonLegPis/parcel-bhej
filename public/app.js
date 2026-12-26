const state = {
  token: localStorage.getItem('lms_token') || '',
  user: null,
  activeTab: 'overview',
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
  setTimeout(() => el.classList.add('hidden'), 4500);
}

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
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
  const tabs = [{ id: 'overview', label: 'Overview' }];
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
  if (state.activeTab === 'overview') {
    container.innerHTML = `
      <div class="card">
        <h2>Welcome, ${esc(state.user.full_name)}</h2>
        <p class="muted">Signed in as <strong>${esc(state.user.role)}</strong> (${esc(state.user.email)}).</p>
        <div class="grid-3">
          <div class="stat-card"><span class="muted">Role</span><strong>${esc(state.user.role)}</strong></div>
          <div class="stat-card"><span class="muted">Status</span><strong>Active</strong></div>
          <div class="stat-card"><span class="muted">Auth</span><strong>RBAC + Audit</strong></div>
        </div>
      </div>`;
    return;
  }

  if (state.activeTab === 'audit') {
    const data = await api('/api/audit-logs?limit=50');
    container.innerHTML = `
      <div class="card">
        <h2>Audit Logs</h2>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Time</th><th>Actor</th><th>Role</th><th>Action</th><th>Entity</th><th>Details</th></tr></thead>
            <tbody>
              ${data.audit_logs.map((row) => `
                <tr>
                  <td>${esc(row.created_at)}</td>
                  <td>${esc(row.actor_email || 'SYSTEM')}</td>
                  <td><span class="badge">${esc(row.actor_role)}</span></td>
                  <td>${esc(row.action)}</td>
                  <td>${esc(row.entity_type)} ${esc(row.entity_id || '')}</td>
                  <td><code>${esc(row.details_json || '')}</code></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
    return;
  }

  if (state.activeTab === 'users') {
    const data = await api('/api/users');
    container.innerHTML = `
      <div class="card">
        <h2>Registered Users</h2>
        <div class="table-wrap">
          <table>
            <thead><tr><th>ID</th><th>Name</th><th>Email</th><th>Role</th><th>Status</th></tr></thead>
            <tbody>
              ${data.users.map((u) => `
                <tr>
                  <td>${esc(u.id)}</td>
                  <td>${esc(u.full_name)}</td>
                  <td>${esc(u.email)}</td>
                  <td><span class="badge">${esc(u.role)}</span></td>
                  <td>${u.active ? 'Active' : 'Inactive'}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }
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
