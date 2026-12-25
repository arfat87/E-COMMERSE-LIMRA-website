<div align="center">

<img src="./doc/images/readme-hero-banner.jpg" alt="LIMRA Restaurant — Enterprise POS, E-Commerce & Multi-Surface Hospitality Platform" width="100%" />

<br />
<br />

# 🍽️ LIMRA Restaurant — Enterprise POS, E-Commerce & Hospitality Platform

**Production-grade TypeScript monorepo powering online food delivery, contactless dine-in Table QR ordering, counter POS billing, delivery fleet tracking, godown FIFO inventory, and calibrated 80mm thermal printing.**

<p>
  <a href="https://limraresturent.in"><img src="https://img.shields.io/badge/Production-limraresturent.in-D92D20?style=for-the-badge&logo=vercel&logoColor=white" alt="Production Domain" /></a>
  <img src="https://img.shields.io/badge/Tests-66%20%2F%2066%20Suites%20Passing-16A34A?style=for-the-badge&logo=checkmarx&logoColor=white" alt="66 Test Suites Passing" />
  <img src="https://img.shields.io/badge/Stack-React%2019%20%E2%80%A2%20Vite%206.4.6%20%E2%80%A2%20Hono-2563EB?style=for-the-badge&logo=typescript&logoColor=white" alt="Tech Stack" />
  <img src="https://img.shields.io/badge/Database-Supabase%20PostgreSQL%2017-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white" alt="Supabase PostgreSQL 17" />
</p>

<p>
  <img src="https://img.shields.io/badge/Platforms-Web%20PWA%20%7C%20Electron%2044%20%7C%20Android%20Capacitor-4F46E5?style=flat-square" alt="Multi-Platform" />
  <img src="https://img.shields.io/badge/Hardware-TVS%20RP%203200%20Plus%20(80mm%2F58mm)-EA580C?style=flat-square" alt="TVS RP 3200 Plus" />
  <img src="https://img.shields.io/badge/GST%20Compliance-Rule%2046%20%E2%80%A2%20SAC%20996331%20(5%25)-0D9488?style=flat-square" alt="GST Rule 46" />
  <img src="https://img.shields.io/badge/Security-Fail--Closed%20HMAC%20%E2%80%A2%200%20Critical%20CVEs-059669?style=flat-square" alt="Security" />
</p>

[Platform Showcase](#-platform-visual-showcase) •
[Architecture](#️-system-architecture) •
[Portal Routes](#️-portal-sitemap--surface-routes) •
[Business Invariants](#️-core-business-invariants--compliance) •
[Monorepo Layout](#-monorepo-structure) •
[Developer Guide](#️-developer-commands--quick-start) •
[QA Matrix](#-automated-qa--release-gate-66-suites)

</div>

---

> **Proprietor & Operator:** SK Arfat Ali — **LIMRA Restaurant**, Main Road, Near Bus Stand, Egra, Purba Medinipur, West Bengal — 721429  
> **Production Website:** [`https://limraresturent.in`](https://limraresturent.in)  
> **Architecture:** Strict TypeScript Monorepo (`@limra/shared` + `@limra/api` Hono OpenAPI + `@limra/web` React 19 + Electron 44 Desktop + Capacitor Android)

---

## 📖 Executive Summary

**LIMRA Restaurant** is an end-to-end hospitality operating system built to handle real-world Indian restaurant rush hours without losing orders, corrupting cash drawers, or dropping thermal print jobs.

It unifies **6 active Phase-1 operational surfaces** behind a single Vercel serverless Hono API (`api/index.ts`), a shared Zod contract & billing engine (`@limra/shared`), **47 Supabase PostgreSQL migrations** with atomic `SECURITY DEFINER` RPCs, **Dexie.js IndexedDB** offline queuing, **Supabase Database Broadcast** realtime sync, and a loopback **TVS RP 3200 Plus 80mm** thermal print bridge.

---

## 🖼️ Platform Visual Showcase

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./doc/images/preview-storefront.png" alt="Customer Storefront PWA" width="100%" />
      <br />
      <strong>🛒 Customer Online Storefront & PWA (<code>/</code>)</strong><br />
      <sub>202-dish categorized menu, Chef's Picks, live Egra distance-tier banner, Razorpay checkout & 6-stage live order tracker.</sub>
    </td>
    <td width="50%" align="center">
      <img src="./doc/images/preview-gps-delivery.png" alt="Blinkit-Style GPS Delivery Location Picker" width="100%" />
      <br />
      <strong>📍 Blinkit-Style Egra GPS Delivery Picker</strong><br />
      <sub>Server-authoritative Haversine distance pricing (₹10/km, 15 km geofence), quick area presets, 4-part address & minimum-subtotal validation.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./doc/images/preview-table-qr.png" alt="Contactless Dine-In Table QR Ordering" width="100%" />
      <br />
      <strong>🍽️ Contactless Dine-In Table QR (<code>/table?table=1</code>)</strong><br />
      <sub>Zero-login dual mode (Order at Table vs Browse Menu), multi-round KOT accumulation, dynamic cross-selling & live 5% GST (SAC 996331) tray.</sub>
    </td>
    <td width="50%" align="center">
      <img src="./doc/images/preview-staff-auth.png" alt="Hardened Staff & Admin Portal Authentication" width="100%" />
      <br />
      <strong>🔐 Hardened Staff & Admin Gate (<code>/admin-login</code>)</strong><br />
      <sub>Role-verified Password & Google OAuth authentication with staff email OTP login blocked server-side (<code>403 STAFF_OTP_LOGIN_FORBIDDEN</code>).</sub>
    </td>
  </tr>
</table>

---

## 🏗️ System Architecture

<div align="center">
  <img src="./doc/images/readme-architecture-overview.jpg" alt="LIMRA Restaurant Monorepo 3-Tier System Architecture" width="100%" />
</div>

### Architectural Guarantees
- **Strict Module Isolation (`npm run lint:boundaries`):** Zero cross-module imports between `apps/web/src/modules/*`. Shared contracts, billing math, GST formatting, and Haversine pricing live exclusively in `packages/shared` (`@limra/shared`).
- **Single Vercel Serverless Function (`api/index.ts`):** All 17 consolidated Hono + `@hono/zod-openapi` route domains mount inside one entry point (`1 / 12` Vercel Hobby limit) with OpenAPI spec served at `/api/openapi.json`.
- **Realtime Broadcast + Resilient Fallback:** PostgreSQL triggers emit live events via Supabase Broadcast from Database (`realtime.send()`), paired with a 4-second RLS-safe polling fallback and dedicated `public.rider_locations` GPS tracking.
- **Offline-First POS Continuity:** `apps/web/src/core/offline-db.ts` replaces `localStorage` limits with a **Dexie.js (IndexedDB)** outbox carrying idempotency keys and pre-flight cloud reconciliation.
- **Locked Hardware Print Layer:** `backend/server.js` (`ws://127.0.0.1:3000`) and `electron/main.cjs` handle silent ESC/POS printing to the **TVS RP 3200 Plus** (80mm / 58mm) with mutex-locked queuing and distinct `KOT` vs `BILL` `jobId`s.

---

## 🗺️ Portal Sitemap & Surface Routes

| Surface | Route | Status | Role Access | Core Capabilities |
| :--- | :--- | :---: | :--- | :--- |
| **Customer Storefront PWA** | `/` | 🟢 Active (Phase 1) | Public / Customer | 202-dish catalog, GPS distance pricing, coupons, Razorpay/COD checkout, 6-stage live order tracker, EN/BN/HI/OD i18n |
| **Dine-In Table QR** | `/table`, `/table/qr-admin` | 🟢 Active (Phase 1) | Public / Staff | Tables 1–19 QR sessions, multi-round `[ROUND: N]` KOT ordering, cross-sell recommendations, batch QR generator |
| **Admin Operations Hub** | `/admin`, `/admin-login` | 🟢 Active (Phase 1) | `owner`, `admin`, `manager` | 11-section control center: Dashboard, POS, Online Orders, Tables, Menu Hub, Staff/Fleet, 18 Cashier RBAC toggles, GST Reports, Stock & Website Control |
| **Cashier Counter POS** | `/cashier` | 🟢 Active (Phase 1) | `cashier` + Admin roles | 7-tab counter POS (`F1` Hold, Hold Orders, Tables 1–19, Online Orders alarm, Sales Reports, Delivery/Printer health, Stock Quick-View) + Hold Cash/Online gate |
| **Delivery Partner Portal** | `/delivery` | 🟢 Active (Phase 1) | `delivery_partner` | IDOR-scoped rider queue, 4-part address card, 1-tap Google Maps GPS, doorstep Cash / Razorpay Link / UPI QR (12-digit UTR), Cash-Only handover balance |
| **Stock Manager Portal** | `/stock-user` & `#panel=stock` | 🟢 Active (Phase 1) | `data_user`, `cashier` (RBAC), Admin | Promoted Phase-1 Godown In/Out ledger, FIFO lot valuation, low-stock & deficit alerts, financial cost masking for `data_user` |
| **Waiter & Kitchen KDS** | `/waiter`, `/kitchen` | 🔒 Gated (Phase 2) | Feature-flagged | Isolated behind `PHASE2_KITCHEN_WAITER_ENABLED = false` until Phase-2 rollout |
| **Unified API & OpenAPI** | `/api/*`, `/api/openapi.json` | 🟢 Active | Bearer / Webhook | 17 Zod-validated Hono route domains consolidated into sole Vercel function `api/index.ts` |

---

## 🛡️ Core Business Invariants & Compliance

### 1. Mandatory Hold-Bill Cash vs Online/UPI Gate
- Settling or confirming any `HOLD` bill opens a blocking modal with **no pre-selected default (`null`)**.
- Both the Confirm button and `Enter` key remain blocked until the Cashier explicitly clicks **Cash** or **Online / UPI**.
- `PATCH /api/orders` enforces `payment_confirmed_by_cashier === true` server-side before allowing `HOLD → CLOSED` transitions, routing Cash to the Shift Cash Drawer and Online/UPI to the Daily Online Report while triggering silent thermal billing (`forceBrowserPrint: true`).

### 2. Fail-Closed Razorpay Pipeline & Anti-Fraud
- Always creates an `unpaid` database order first and binds `rzpOrder.notes.order_id` before opening checkout.
- Hono webhook verifies the raw request body via `HMAC-SHA256` with `crypto.timingSafeEqual` (`payment.captured` / `order.paid`), settling orders reliably even if the customer closes the browser mid-payment.
- **Unpaid COD Delivery Block:** Riders cannot mark an unpaid COD order `delivered` (`400 COD_PAYMENT_REQUIRED`).
- **Cash-Only Handover Reconciliation:** Rider cash handover strictly filters `delivery_payment_mode = 'cash'`—prepaid Razorpay and doorstep UPI collections are never mixed into physical cash drawer settlements.

### 3. Server-Authoritative Egra Distance Delivery Pricing
Calculated identically in `@limra/shared` and Hono APIs from **LIMRA Egra (`21.8603074, 87.4793798`)**:

| Distance Band | Delivery Rate | Minimum Food Subtotal *(excl. fees)* | Late-Night Surcharge *(10 PM–5 AM IST)* |
| :--- | :---: | :---: | :---: |
| **0 – 5 km** | ₹10 / km | ₹0 (No minimum) | +₹25 |
| **>5 – 10 km** | ₹10 / km | **₹500** minimum food subtotal | +₹25 |
| **>10 – 15 km** | ₹10 / km | **₹1,500** minimum food subtotal | +₹25 |
| **>15 km** | Out of delivery radius | Pickup / Takeaway only | — |

### 4. Indian GST Rule 46 Tax Invoice Compliance
- Financial-year sequential invoice numbering: `LIM/YY-YY/NNNN` (e.g., `LIM/26-27/0001`).
- Validated 15-character **GSTIN**, 14-digit **FSSAI** license number, and restaurant **SAC `996331`**.
- Exact **5% GST split** (`2.5% CGST + 2.5% SGST`) across POS UI, API responses, database records, and 80mm thermal receipts.

---

## 📂 Monorepo Structure

```text
E-COMMERSE LIMRA website/
├── AGENTS.md                           # Root monorepo engineering & agent constitution
├── api/
│   └── index.ts                        # Sole Vercel serverless function (mounts Hono @limra/api)
├── packages/
│   └── shared/                         # @limra/shared — Zod DTOs, GST/billing math, delivery pricing, enums
├── apps/
│   ├── api/                            # @limra/api — Hono + @hono/zod-openapi (17 domain route modules)
│   └── web/                            # @limra/web — React 19 + TypeScript + Vite 6.4.6 (patched)
│       └── src/
│           ├── core/                   # Auth, API client, feature flags, Dexie.js offline DB, print bridge
│           └── modules/                # Zero cross-module imports enforced by lint:boundaries
│               ├── admin/              # 11-section Admin Hub + 18 RBAC toggles
│               ├── cashier/            # 7-tab Cashier POS + Hold Cash/Online modal
│               ├── delivery/           # IDOR-safe Delivery Partner PWA + UPI QR collection
│               ├── stock/              # Promoted Phase-1 Godown Ledger + FIFO valuation
│               ├── storefront/         # Customer E-Commerce PWA + GPS picker + 6-stage tracker
│               └── table-qr/           # Dine-In Table 1–19 QR ordering + QR Admin
├── backend/
│   ├── server.js                       # Loopback thermal print bridge (ws://127.0.0.1:3000)
│   └── tests/                          # 66 automated test suites (62 baseline + M3 Suites #63–#66)
├── database/
│   └── migrations/                     # 46 historical migrations + M1 canonical schema, GST & Broadcast SQL
├── electron/                           # Electron 44 desktop POS shell & thermal print daemon
├── android/                            # Capacitor Android native project synced from dist/
├── doc/                                # Engineering audits, release reports & README visual assets
├── scripts/                            # Dev orchestrator (127.0.0.1), boundary linter & dist sync
├── vercel.json                         # Vercel routing, cron watchdog & security headers
└── package.json                        # Root workspace scripts & dependency overrides
```

---

## 🛠️ Developer Commands & Quick Start

### Prerequisites
- **Node.js** `>= 20` and **npm** `>= 10`
- Local/staging **Supabase** credentials in `.env` *(never run automated tests against production `ynrtlcasbndkrqeotgzt.supabase.co`)*

### Setup & Local Loopback Development
```bash
# 1. Install all monorepo workspace dependencies
npm install

# 2. Start Hono API (127.0.0.1:3001), Thermal Print Bridge (127.0.0.1:3000), and Vite Web (127.0.0.1:5173)
npm run dev
```

### Canonical Engineering Commands

| Task | Command | Description |
| :--- | :--- | :--- |
| **Start Full Dev Stack** | `npm run dev` | Starts Hono API (`:3001`), Thermal Bridge (`:3000`), and Vite (`:5173`) strictly on `127.0.0.1`. |
| **TypeScript Check** | `npm run typecheck` | Runs strict project-reference TypeScript checking (`tsc -b tsconfig.json`). |
| **Module Boundary Lint** | `npm run lint:boundaries` | Verifies zero cross-module imports across all `apps/web/src/modules/*` files. |
| **Production Build** | `npm run build` | Builds `@limra/shared`, runs `typecheck`, bundles `@limra/web`, and syncs root `dist/`. |
| **Run All 66 Test Suites** | `NODE_ENV=test LIMRA_TEST_ENV=true npm test` | Runs all 66 suites (`backend/tests/run-all.mjs`) guarded by `assertTestEnvironment()`. |
| **Security CVE Audit** | `npm audit --audit-level=critical` | Verifies `0` critical vulnerabilities (`vite@6.4.6`, `cross-spawn@7.1.2`). |
| **Sync Android APK Assets** | `npm run cap:sync` | Rebuilds production `dist/` and syncs assets into Capacitor `android/`. |
| **Launch Desktop POS** | `npm run desktop:dev` | Builds production assets and opens the Electron 44 POS desktop shell. |
| **Package Windows Installer** | `npm run desktop:dist` | Builds Windows NSIS installer & portable `.exe` via `electron-builder`. |

---

## ✅ Automated QA & Release Gate (66 Suites)

Every release passes all **66 automated suites** in [`backend/tests/run-all.mjs`](./backend/tests/run-all.mjs):

- **Suites #01–#62 (Production Baseline):** Pricing integrity, atomic settlement RPCs, Razorpay raw-body HMAC, RBAC/IDOR enforcement, thermal ESC/POS calibration, offline sync quarantine recovery, navigation state, table session transfer/swap, and delivery zone rules.
- **Suite #63 (`m3-hold-cash-online-gate.test.mjs`):** Verifies mandatory Hold-Bill Cash vs Online/UPI selection in UI & API (`default = null`, rejection without `payment_confirmed_by_cashier: true`).
- **Suite #64 (`m3-stock-godown-rbac-masking.test.mjs`):** Verifies Phase-1 Stock Manager Godown In/Out ledger, FIFO lot math, and `data_user` financial cost masking.
- **Suite #65 (`m3-db-broadcast-rider-gps.test.mjs`):** Verifies `public.rider_locations` GPS persistence and Supabase `realtime.send()` Database Broadcast triggers + fallback polling.
- **Suite #66 (`m3-gst-invoice-rule46.test.mjs`):** Verifies Indian GST Rule 46 FY sequential `invoice_number` (`LIM/YY-YY/NNNN`), GSTIN/FSSAI validation, `SAC 996331`, and 2.5% CGST + 2.5% SGST math.

---

## 📚 Engineering Reports (`doc/`)

All historical audits, forensic connectivity reports, and release checklists are preserved in [`doc/`](./doc/):

| Report | Coverage |
| :--- | :--- |
| [`doc/LIMRA_MASTER_PLAN_AND_MINDMAP.md`](./doc/LIMRA_MASTER_PLAN_AND_MINDMAP.md) | Master architectural roadmap and system domain map |
| [`doc/LIMRA_FINAL_PRE_DEPLOYMENT_CHECKLIST.md`](./doc/LIMRA_FINAL_PRE_DEPLOYMENT_CHECKLIST.md) | Pre-deployment verification checklist across infrastructure, auth & DB |
| [`doc/LIMRA_THERMAL_PRINTING_FINAL_REPAIR_REPORT.md`](./doc/LIMRA_THERMAL_PRINTING_FINAL_REPAIR_REPORT.md) | TVS RP 3200 Plus 80mm calibration, monospace alignment & silent bridge |
| [`doc/LIMRA_HOLD_BILL_CLOSE_LIFECYCLE_REPAIR_REPORT.md`](./doc/LIMRA_HOLD_BILL_CLOSE_LIFECYCLE_REPAIR_REPORT.md) | Hold-bill dual visibility & atomic settlement lifecycle |
| [`doc/LIMRA_PRODUCTION_CONNECTIVITY_SYNC_FORENSIC_AUDIT.md`](./doc/LIMRA_PRODUCTION_CONNECTIVITY_SYNC_FORENSIC_AUDIT.md) | Offline queue resilience, network drops & cloud-state reconciliation |
| [`doc/LIMRA_PRODUCTION_42501_SETTLEMENT_REPAIR_REPORT.md`](./doc/LIMRA_PRODUCTION_42501_SETTLEMENT_REPAIR_REPORT.md) | Supabase PostgreSQL RLS `42501` settlement hardening |

---

## 📞 Business & Support Contact

| Field | Details |
| :--- | :--- |
| **Restaurant** | LIMRA Restaurant |
| **Proprietor** | SK Arfat Ali |
| **Location** | Main Road, Near Bus Stand, Egra, Purba Medinipur, West Bengal — 721429 |
| **Phone** | `+91 7501299357` |
| **Email** | `skarfat78690@gmail.com` |
| **Website** | [`https://limraresturent.in`](https://limraresturent.in) |

---

## 📜 License

This software, visual assets, database migrations, and source code are **proprietary software** owned exclusively by **SK Arfat Ali (LIMRA Restaurant)**.  
Unauthorized copying, redistribution, modification, or commercial use without prior written consent is strictly prohibited.

<sub>Copyright © 2026 LIMRA Restaurant. All rights reserved.</sub>
