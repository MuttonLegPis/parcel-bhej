# Logistics Management System (LMS)

End-to-end domestic parcel **Logistics Management System** built for the Agile Software Development (ASD) and Software Engineering (SE) semester assignment.

## Tech Stack
- **Runtime:** Node.js 24 (`node:sqlite`, `node:crypto`, `node:test`)
- **API:** Express 5 REST API
- **Frontend:** Responsive HTML/CSS/JS SPA served from `public/`

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the data model, RBAC matrix, and parcel lifecycle state machine.

## Quick Start

```bash
npm install
npm start
```

Open `http://localhost:3000` and sign in with any seeded demo account (password: `Password123!`):
- `admin@lms.local` (`ADMIN`)
- `ops@lms.local` (`OPS_MANAGER`)
- `warehouse@lms.local` (`WAREHOUSE_MANAGER`)
- `staff@lms.local` (`WAREHOUSE_STAFF`)
- `pickup@lms.local` (`PICKUP_EXEC`)
- `delivery@lms.local` (`DELIVERY_EXEC`)
- `finance@lms.local` (`FINANCE`)
- `client@acme.local` (`CLIENT`)

## Automated Tests

```bash
npm test
```

Covers all 21 requirements across Phases 1–5 (RBAC, audit logs, booking, serviceability, pickup, warehouse ops, dispatch manifests, shift handover, OTP delivery, tracking timeline, transit exceptions, failed delivery re-attempts, RTO, and COD settlement).
