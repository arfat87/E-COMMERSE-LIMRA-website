# LIMRA Restaurant Monorepo — Agent & Engineering Guide

**Production Domain:** `https://limraresturent.in`  
**Stack:** `TypeScript + React 19 + Vite (patched) + Hono (@hono/zod-openapi) + Supabase PostgreSQL + Capacitor Android + Electron POS`  
**Safety Boundary:** NEVER run tests against or mutate live production (`limraresturent.in` or `ynrtlcasbndkrqeotgzt.supabase.co`). All automated suites must pass `assertTestEnvironment()`.

---

## 1. Monorepo Layout

| Path | Role |
|---|---|
| `packages/shared/` (`@limra/shared`) | Single source of truth for enums, Zod DTOs, GST/billing math (`SAC 996331`), and Egra Haversine delivery pricing. |
| `apps/api/` (`@limra/api`) | Unified Hono + `@hono/zod-openapi` backend (17 consolidated route modules + `/api/stock`, `/api/tables`, `/api/openapi.json`). |
| `api/index.ts` | Sole Vercel Node.js serverless function (`getRequestListener(app.fetch)` from `@hono/node-server`), staying within the Hobby 1/12 function limit. |
| `apps/web/` (`@limra/web`) | React 19 + TypeScript 6-surface Phase-1 UI (`admin`, `cashier`, `delivery`, `stock`, `storefront`, `table-qr`) + Dexie.js offline outbox (`apps/web/src/core/offline-db.ts`). |
| `backend/` | Local thermal print bridge (`backend/server.js` on `127.0.0.1:3000`, WebSocket + `/api/print-silent`), legacy JS handlers for test compatibility, and 66 automated test suites (`backend/tests/`). |
| `frontend/` | Legacy JS/HTML sources preserved for backwards-compatible static & unit test parity while live `dist/` is built from `apps/web/`. |
| `database/migrations/` | 46 preserved historical migrations (`20260529*`–`20261221*`) plus idempotent M1+ migrations (`20261224010000_*`). |
| `electron/` | Desktop POS shell & thermal print daemon (read-only except GSTIN/FSSAI/SAC/FY invoice receipt fields). |
| `android/` | Capacitor Android project synced from root `dist/` via `npm run cap:sync`. |

---

## 2. Phase-1 Scope & Feature Gates

- **Active Phase-1 Surfaces:** `storefront` (`/`), `table-qr` (`/table`, `/table/qr-admin`), `admin` (`/admin`, `/admin-login`), `cashier` (`/cashier`), `delivery` (`/delivery`), and `stock` (`/stock-user` & Admin `#panel=stock`).
- **Phase-2 Feature Flag:** `PHASE2_KITCHEN_WAITER_ENABLED = false` (`packages/shared` & `apps/web/src/core/feature-flags.ts`). `/waiter` and `/kitchen` render gated Phase-2 placeholders and are excluded from Phase-1 navigation.
- **Dine-In Table Protection (Mandatory):** Follow `.agents/AGENTS.md` at all times. Any work in `table/`, `src/table/`, or `apps/web/src/modules/table-qr/` must preserve the dynamic cross-selling recommendation system, multi-round `[ROUND: N]` ordering, styles, and all table operations.

---

## 3. Governance Rules Cross-Reference

All agents and contributors MUST obey:
1. `.agents/AGENTS.md` — Dine-In Table Client Customization & cross-selling preservation rule (MUST remain intact).
2. `.agents/rules/01-architecture-boundaries.md` — Module isolation, sole Vercel function, read-only print bridge / Electron, and dine-in table boundaries.
3. `.agents/rules/02-security-and-payments.md` — Loopback binding, Vite CVE patch, fail-closed Razorpay HMAC, staff OTP block, rider IDOR, no `/api/db` generic proxy writes, and production DB isolation.
4. `.agents/rules/03-gst-and-business-invariants.md` — GST `SAC 996331` (5% = 2.5% CGST + 2.5% SGST), FY `LIM/YY-YY/NNNN`, GSTIN/FSSAI regexes, Hold-Bill Cash vs Online/UPI gate, COD payment gate, cash handover filter, and Egra Haversine pricing.

---

## 4. Canonical Commands

| Command | Purpose |
|---|---|
| `npm run typecheck` | Run strict TypeScript project-reference check (`tsc -b tsconfig.json`). |
| `npm run lint:boundaries` | Verify zero cross-module imports in `apps/web/src/modules/*`. |
| `npm run build` | Build `@limra/shared`, run `typecheck`, build `@limra/web`, and sync `dist/`. |
| `npm test` | Run all 66 automated test suites (`node backend/tests/run-all.mjs`). |
| `npm run dev` | Start Hono API (`127.0.0.1:3001`), thermal bridge (`127.0.0.1:3000`), and Vite (`127.0.0.1:5173`). |
| `npm run cap:sync` | Build `dist/` and sync Capacitor Android web assets (run before final `npm test`). |
| `npm audit --audit-level=critical` | Verify 0 critical CVEs (including `vite` & `cross-spawn`). |

Release verification checklist: `.agents/skills/run-limra-release-gate/SKILL.md`.
