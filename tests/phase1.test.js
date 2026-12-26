const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { seedDatabase } = require('../src/seed');

describe('Phase 1: Foundation, Tech Stack & RBAC', () => {
  let server;
  let baseUrl;
  let db;

  before(async () => {
    const created = createApp({ dbPath: ':memory:', tokenSecret: 'test-secret-key-123456' });
    db = created.db;
    seedDatabase(db);
    await new Promise((resolve) => {
      server = created.app.listen(0, () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(() => {
    server.close();
    db.close();
  });

  async function req(path, opts = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    });
    const body = await res.json();
    return { status: res.status, body, headers: res.headers };
  }

  async function login(email, password = 'Password123!') {
    const res = await req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    assert.equal(res.status, 200);
    return res.body;
  }

  it('serves health check with security headers', async () => {
    const res = await req('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
  });

  it('AUTH-01: logs in valid user and hides password fields', async () => {
    const data = await login('admin@lms.local');
    assert.ok(data.token);
    assert.equal(data.user.role, 'ADMIN');
    assert.equal(data.user.password_hash, undefined);
    assert.equal(data.user.password_salt, undefined);
  });

  it('AUTH-01: rejects invalid password and logs failed login', async () => {
    const res = await req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@lms.local', password: 'wrong' }),
    });
    assert.equal(res.status, 401);
  });

  it('AUTH-02/03: blocks unauthenticated and unauthorized role access and writes audit logs', async () => {
    const unauth = await req('/api/audit-logs');
    assert.equal(unauth.status, 401);

    const clientLogin = await login('client@acme.local');
    const forbidden = await req('/api/audit-logs', {
      headers: { Authorization: `Bearer ${clientLogin.token}` },
    });
    assert.equal(forbidden.status, 403);

    const adminLogin = await login('admin@lms.local');
    const auditRes = await req('/api/audit-logs?limit=20', {
      headers: { Authorization: `Bearer ${adminLogin.token}` },
    });
    assert.equal(auditRes.status, 200);
    const actions = auditRes.body.audit_logs.map((r) => r.action);
    assert.ok(actions.includes('LOGIN_SUCCESS'));
    assert.ok(actions.includes('LOGIN_FAILED'));
    assert.ok(actions.includes('ACCESS_DENIED'));
  });

  it('AUTH-01/02: allows ADMIN to register a new user and blocks non-ADMIN', async () => {
    const adminLogin = await login('admin@lms.local');
    const created = await req('/api/auth/register', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminLogin.token}` },
      body: JSON.stringify({
        email: 'newops@lms.local',
        full_name: 'New Ops',
        role: 'OPS_MANAGER',
        password: 'StrongPassword1!',
      }),
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.user.role, 'OPS_MANAGER');
    assert.equal(created.body.user.password_hash, undefined);

    const opsLogin = await login('newops@lms.local', 'StrongPassword1!');
    const blocked = await req('/api/auth/register', {
      method: 'POST',
      headers: { Authorization: `Bearer ${opsLogin.token}` },
      body: JSON.stringify({
        email: 'bad@lms.local',
        full_name: 'Bad',
        role: 'ADMIN',
        password: 'StrongPassword1!',
      }),
    });
    assert.equal(blocked.status, 403);
  });
});
