const { verifyToken, sanitizeUser } = require('./auth');
const { writeAudit } = require('./audit');

function securityHeaders(_req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
}

function createAuthMiddleware(db, config) {
  function requireAuth(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const payload = verifyToken(match[1].trim(), config.tokenSecret);
    if (!payload) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    const user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(payload.sub);
    if (!user) {
      return res.status(401).json({ error: 'User account not found or inactive' });
    }
    req.user = sanitizeUser(user);
    next();
  }

  function requireRole(...allowedRoles) {
    const allowed = new Set(allowedRoles);
    return (req, res, next) => {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      if (!allowed.has(req.user.role)) {
        writeAudit(db, req.user, 'ACCESS_DENIED', 'route', req.originalUrl, {
          method: req.method,
          required_roles: allowedRoles,
        });
        return res.status(403).json({ error: 'Forbidden: insufficient role permissions' });
      }
      next();
    };
  }

  return { requireAuth, requireRole };
}

module.exports = { securityHeaders, createAuthMiddleware };
