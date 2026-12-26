const path = require('node:path');
const express = require('express');
const { ROLES, loadConfig } = require('./config');
const { createDatabase } = require('./db');
const { hashPassword, verifyPassword, signToken, sanitizeUser } = require('./auth');
const { writeAudit } = require('./audit');
const { securityHeaders, createAuthMiddleware } = require('./middleware');
const { createPhase2Router } = require('./routes/phase2');
const { createPhase3Router } = require('./routes/phase3');
const { createPhase4Router } = require('./routes/phase4');
const { createPhase5Router } = require('./routes/phase5');

function createApp(overrides = {}) {
  const config = loadConfig(overrides);
  const db = overrides.db ?? createDatabase(config.dbPath);
  const app = express();

  app.use(securityHeaders);
  app.use(express.json({ limit: '1mb' }));

  const { requireAuth, requireRole } = createAuthMiddleware(db, config);

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'logistics-management-system', time: new Date().toISOString() });
  });

  app.post('/api/auth/login', (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }
    const user = db.prepare('SELECT * FROM users WHERE lower(email) = ? AND active = 1').get(email);
    if (!user || !verifyPassword(password, user.password_hash, user.password_salt)) {
      writeAudit(db, null, 'LOGIN_FAILED', 'auth', email, { reason: 'invalid_credentials' });
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    const safeUser = sanitizeUser(user);
    const token = signToken(
      { sub: safeUser.id, role: safeUser.role, email: safeUser.email },
      config.tokenSecret,
      config.tokenTtlSeconds,
    );
    writeAudit(db, safeUser, 'LOGIN_SUCCESS', 'user', safeUser.id, { email: safeUser.email });
    return res.json({ token, user: safeUser });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  app.post('/api/auth/register', requireAuth, requireRole('ADMIN'), (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const fullName = String(req.body?.full_name ?? '').trim();
    const role = String(req.body?.role ?? '').trim().toUpperCase();
    const password = String(req.body?.password ?? '');
    const clientId = req.body?.client_id != null ? Number(req.body.client_id) : null;

    if (!email || !fullName || !password || !ROLES.includes(role)) {
      return res.status(400).json({ error: 'Valid email, full_name, password, and role are required' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }
    const existing = db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(email);
    if (existing) {
      return res.status(409).json({ error: 'User with this email already exists' });
    }

    const { hash, salt } = hashPassword(password);
    const now = new Date().toISOString();
    const info = db.prepare(`
      INSERT INTO users (email, full_name, role, password_hash, password_salt, client_id, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `).run(email, fullName, role, hash, salt, clientId, now);

    const created = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid));
    writeAudit(db, req.user, 'USER_CREATED', 'user', created.id, { email: created.email, role: created.role });
    res.status(201).json({ user: created });
  });

  app.get('/api/users', requireAuth, requireRole('ADMIN', 'OPS_MANAGER'), (_req, res) => {
    const rows = db.prepare('SELECT * FROM users ORDER BY id ASC').all();
    res.json({ users: rows.map(sanitizeUser) });
  });

  app.get('/api/audit-logs', requireAuth, requireRole('ADMIN', 'OPS_MANAGER'), (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit ?? 50), 1), 200);
    const rows = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?').all(limit);
    res.json({
      audit_logs: rows.map((row) => ({
        ...row,
        details: row.details_json ? JSON.parse(row.details_json) : null,
      })),
    });
  });

  app.use('/api', createPhase2Router(db, { requireAuth, requireRole }));
  app.use('/api', createPhase3Router(db, { requireAuth, requireRole }));
  app.use('/api', createPhase4Router(db, { requireAuth, requireRole }));
  app.use('/api', createPhase5Router(db, { requireAuth, requireRole }));

  const publicDir = path.join(__dirname, '..', 'public');
  app.use(express.static(publicDir));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  app.use((err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return { app, db, config };
}

module.exports = { createApp };
