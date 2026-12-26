# LMS Architecture & Tech Stack Decision Record

## 1. Tech Stack

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Runtime | Node.js 24 LTS | Already installed; native `node:sqlite`, `node:crypto`, and `node:test` eliminate native-addon issues on Windows. |
| HTTP API | Express 5 | Minimal, well-understood REST framework for a 5-person student team. |
| Database | SQLite (`node:sqlite` `DatabaseSync`) | Real relational SQL with foreign keys, WAL mode, transactions, zero external daemon setup. |
| Auth & Crypto | `node:crypto` (`scryptSync`, HMAC-SHA256 tokens, `timingSafeEqual`) | Zero third-party auth CVEs, stateless bearer tokens, per-user random salt. |
| Frontend | Responsive HTML/CSS/JS SPA served by Express (`public/`) | Zero build step — `npm start` runs the full stack immediately. |
| Testing | Built-in `node:test` + `node:assert/strict` | Fast, deterministic API/RBAC/state-machine tests against isolated temp databases. |

## 2. Roles & RBAC Matrix

| Role | Scope |
|------|-------|
| `ADMIN` | Full system access: users, clients, audit logs, hubs, all views |
| `OPS_MANAGER` | Clients, shipments, fleet, drivers, pickup/delivery assignment, transit exceptions, tracking |
| `WAREHOUSE_MANAGER` | Inbound receiving, sorting, shelving, dispatch consolidation, shift handover |
| `WAREHOUSE_STAFF` | Inbound receiving, sorting, shelving |
| `PICKUP_EXEC` | Assigned pickups, parcel inspection, pickup exceptions, `PICKED_UP` |
| `DELIVERY_EXEC` | Assigned deliveries, OTP PoD, failed attempts, COD collection |
| `FINANCE` | COD reconciliation & settlement (`COD_SETTLED`), client billing view |
| `CLIENT` | Own B2B client bookings, labels, tracking timeline |

## 3. Core Data Model (SQLite)

- `users` — accounts, role, hashed password, optional `client_id` FK, active flag
- `audit_logs` — append-only actor, role, action, entity, JSON details, timestamp
- `clients` — B2B client profiles, pickup address/pincode, contract terms
- `serviceable_pincodes` — domestic hub/zone serviceability directory
- `shipments` — unique `AWB`, client, sender/recipient, dimensions, weight, payment mode (`PREPAID`/`COD`), COD amount, freight estimate, OTP hash/code, status, current holder, ETA, attempt count
- `shipment_events` — ordered lifecycle timeline with status, location, actor, notes, timestamp
- `vehicles` & `drivers` — fleet registry with capacity & availability
- `hub_inventory` — inbound manifest verification, zone sort, shelf/staging location
- `dispatch_batches` & `dispatch_batch_items` — consolidated line-haul manifests
- `shift_handovers` — shift summary snapshots (arrived, departed, pending, issues)
- `transit_exceptions` — breakdowns/delays, updated ETA, vehicle reassignment
- `delivery_attempts` — failed delivery reasons and attempt numbering (max 3)
- `cod_ledger` — COD collected amount, timestamp, finance deposit reconciliation

## 4. Parcel Lifecycle State Machine

```text
BOOKED
  -> PICKUP_ASSIGNED
  -> PICKED_UP | PICKUP_EXCEPTION
  -> AT_ORIGIN_HUB
  -> SORTED_ORIGIN
  -> IN_TRANSIT (can loop through TRANSIT_EXCEPTION -> IN_TRANSIT)
  -> AT_DEST_HUB
  -> OUT_FOR_DELIVERY
  -> DELIVERED (Prepaid complete; COD moves to COD_COLLECTED -> COD_SETTLED)
  -> DELIVERY_FAILED (re-attempt up to 3x -> OUT_FOR_DELIVERY)
  -> RTO_INITIATED -> RTO_IN_TRANSIT -> RETURNED
```

## 5. Module Layout

```text
src/
  config.js        # Env-driven port, db path, token secret
  db.js            # SQLite schema & connection factory
  auth.js          # Password hashing, token sign/verify
  audit.js         # Append-only audit log helper
  middleware.js    # Security headers, requireAuth, requireRole
  seed.js          # Idempotent demo users, clients, pincodes, fleet
  routes/          # Modular REST endpoints per domain phase
  app.js           # Express app factory (testable without listen)
  server.js        # HTTP server entry point
public/
  index.html       # Responsive web portal
  styles.css       # Clean modern dashboard theme
  app.js           # Role-aware client application
tests/
  phase1.test.js ... phase5.test.js
```
