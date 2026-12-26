function writeAudit(db, actor, action, entityType, entityId = null, details = null) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO audit_logs (actor_id, actor_email, actor_role, action, entity_type, entity_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    actor?.id ?? null,
    actor?.email ?? null,
    actor?.role ?? 'SYSTEM',
    action,
    entityType,
    entityId != null ? String(entityId) : null,
    details != null ? JSON.stringify(details) : null,
    now,
  );
}

module.exports = { writeAudit };
