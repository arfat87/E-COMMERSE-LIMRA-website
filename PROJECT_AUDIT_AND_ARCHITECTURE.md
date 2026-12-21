# LIMRA Restaurant Ecosystem — Forensic Architecture & Bug Audit

> **Audit Mode:** Strictly Read-Only Forensic Audit  
> **Repository:** `arfat87/E-COMMERSE-LIMRA-website` (Graphify Snapshot: commit `96e1363`, 2,973 nodes / 8,649 edges / 182 communities)  
> **Scope:** Admin Panel, Cashier Portal, Delivery Partner Portal, Customer Website, Table QR Ordering, and Phase-2 Modules (Waiter, Kitchen KDS, Advanced Stock)

---

## 1. Executive Tech Stack & Repository Map

### 1.1 Exact Technology Stack

| Layer | Technology / Package | Evidence / Notes |
|---|---|---|
| **Frontend Framework** | **Vanilla ES Modules (Zero JS Framework)** — No React, Vue, or Svelte | `frontend/package.json:11-21`; multi-page HTML + raw DOM/template literals (`admin.js` = 28,858 lines, `main.js` = 8,064 lines, `cashier-portal.js` = 5,920 lines) |
| **Build Tool & Styling** | **Vite `6.3.5`** (multi-page Rollup build) + **Tailwind CSS `4.3.0`** (`@tailwindcss/vite`) + Custom CSS (`style.css`, `admin.css`, `portal.css`, `stock.css`, `tokens.css`) | `frontend/vite.config.js:40-93`; `chunkSizeWarningLimit: 2000` (`vite.config.js:71`) |
| **Charts, Maps & QR** | `chart.js@4.5.1`, `qrcode@1.5.4`, local `/vendor/leaflet.js`, Google Maps URLs, CDN `xlsx@0.18.5`, `jspdf@2.5.1`, `jspdf-autotable@3.5.31` (no SRI hashes) | `frontend/package.json:15-16`, `frontend/index.html`, `frontend/admin.html` |
| **Backend / Serverless** | **Node.js ESM** (`type: "module"`). Production: **Unified Vercel Serverless Function** (`api/index.js`, 1/12 Hobby limit). Local: raw `node:http` + `ws` server (`backend/server.js`) | `vercel.json:19-33`, `api/index.js:21-39`, `backend/server.js:1-361` |
| **Database & BaaS** | **Supabase PostgreSQL** (`@supabase/supabase-js`: `^2.112.4` root, `^2.49.1` frontend/backend). **Dead Legacy SDK:** `@insforge/sdk@^1.5.2` is listed in all 3 `package.json` files but **imported nowhere**; `frontend/src/lib/insforge.js` is a 3-line re-export shim of `supabase.js` | `package.json:67-68`, `frontend/src/lib/insforge.js:1-3`, `frontend/src/lib/supabase.js:57-61` |
| **Realtime Engine** | **Supabase Realtime** (intended), wrapped in a broken InsForge compatibility layer (`supabase.realtime.{on,subscribe,publish}` in `frontend/src/lib/supabase.js:265-344`) | Broadcast listener binding is missing; `publish()` tears down channel before join (see Bug 2) |
| **Thermal Printing** | 4-tier hybrid stack: (1) Local WebSocket bridge `ws://127.0.0.1:3000` (`backend/server.js:222-326`), (2) Persistent Electron print daemon (`backend/print-worker.cjs` + `backend/api/print-silent.js`), (3) Windows PowerShell raw spooler (`Out-Printer`), (4) Browser iframe / `window.print()` + QZ Tray CDN (`qz-tray@2.2.6` in `admin.html`) + ESC/POS encoder (`frontend/src/lib/escpos.js`) | `backend/server.js:222-326`, `backend/api/print-silent.js`, `frontend/src/pos/thermal-printer.js`, `frontend/src/lib/print-queue.js` |
| **Payment SDKs** | **Razorpay** (`razorpay@2.9.6` on backend + Checkout.js CDN on frontend) + **Static UPI Deep-Link QR** (`upi://pay?pa=...` rendered via `qrcode`) + Cash/COD | `backend/api/create-order.js`, `backend/api/verify-payment.js`, `backend/api/webhook.js`, `frontend/src/portals/delivery-portal.js:125-145` |
| **Desktop & Mobile Wrappers** | **Electron `44.4.3`** (`electron/main.cjs`, `electron/preload.cjs`, `electron-builder@26.15.3`) + **Capacitor Android `8.5.2`** (`capacitor.config.json`, `android/`) | `package.json:6-37, 58-63`, `capacitor.config.json:1-13` |

---

### 1.2 Complete Directory Structure (3–4 Levels)

```text
E-COMMERSE LIMRA website/
├── api/
│   └── index.js                       # Unified Vercel serverless API router (17 route keys; missing /api/print-silent)
├── backend/
│   ├── server.js                      # Local HTTP API server + static server + WS thermal print bridge (port 3000)
│   ├── print-worker.cjs               # Persistent background Electron thermal print daemon (Windows)
│   ├── package.json                   # Backend workspace deps (@supabase/supabase-js, razorpay, dotenv, dead @insforge/sdk)
│   ├── api/
│   │   ├── alerts.js                  # Operational alerts & store open/close status API
│   │   ├── analytics.js               # Revenue/top-dish/hourly analytics API (UTC timezone & scope bugs)
│   │   ├── auth.js                    # Email/Phone OTP, phone-password auth, magic-link generation (CRITICAL OTP leak)
│   │   ├── create-order.js            # Razorpay order creation (pre-order, price/fee tampering gaps)
│   │   ├── cron-watchdog.js           # Vercel cron jobs (pending-order watchdog & daily digest)
│   │   ├── customer-profile.js        # Customer profile CRUD & public Maps config (missing UPI VPA)
│   │   ├── db.js                      # Generic service-role DB/RPC proxy (CRITICAL privilege escalation & IDOR)
│   │   ├── db-status.js               # Unauthenticated 24-table exact row-count healthcheck (DoS + info leak)
│   │   ├── delivery.js                # Delivery dispatch, rider GPS Map, milestones, COD/UPI collection
│   │   ├── menu.js                    # Menu override PATCH/POST API (404 on legacy price edits)
│   │   ├── orders.js                  # Authoritative order creation, status/ticket PATCH, void/amend, settlement
│   │   ├── print-silent.js            # Local Windows spooler / Electron worker print API (local-only, unauthenticated)
│   │   ├── rbac.js                    # Staff account creation, role toggles, permission updates (escalation flaw)
│   │   ├── upload.js                  # Image upload to Supabase Storage / local FS / base64 fallback
│   │   ├── verify-payment.js          # Razorpay HMAC signature verification (fail-open amount check)
│   │   ├── webhook.js                 # Razorpay webhook handler (broken rawBody HMAC on Vercel)
│   │   └── lib/
│   │       ├── alert-engine.js        # Alert dispatch helpers
│   │       ├── api-response.js        # Standardized JSON envelope + wildcard Origin CORS reflection
│   │       ├── auth-middleware.js     # JWT/API-token auth, staff lookup, role normalization & section toggles
│   │       ├── billing-engine.js      # GST/discount math + ticket lifecycle state machine (HOLD->CLOSED bug)
│   │       ├── delivery-pricing.js    # Haversine distance & late-night delivery fee calculator
│   │       ├── env-validator.js       # Startup environment variable warnings
│   │       ├── mailer.js              # Resend email transport
│   │       ├── order-source.js        # Order channel/source tag parser ([SOURCE:...])
│   │       ├── rate-limiter.js        # In-memory Map rate limiter (useless across Vercel lambdas)
│   │       ├── supabase.js            # Service-role Supabase client (hardcoded fallback URL/anon key)
│   │       └── test-guard.js          # Test-mode execution guards
│   └── tests/                         # Node test suites (run via `npm test`)
├── database/
│   ├── schema.sql                     # Consolidated schema (has SQL syntax error L77-81; drifts from later migrations)
│   └── migrations/                    # 45 chronological SQL migrations (20260529 -> 20261215)
├── electron/
│   ├── main.cjs                       # Electron main process, local static server (path traversal risk), IPC printing
│   └── preload.cjs                    # Context-isolated preload exposing `window.electronPOS`
├── frontend/
│   ├── index.html                     # Customer storefront (2,654 lines)
│   ├── admin.html                     # Monolithic Admin/POS dashboard (7,668 lines, 32 panels)
│   ├── admin-login.html               # Staff login page (140 lines)
│   ├── portal.html                    # Unified role-isolated staff portal shell (42 lines)
│   ├── privacy.html                   # Static privacy policy
│   ├── vite.config.js                 # Multi-page Rollup config + SW asset manifest plugin + partial dev rewrites
│   ├── table/
│   │   ├── index.html                 # Dine-in Table QR ordering HTML (992 lines)
│   │   └── qr-admin.html              # Unauthenticated static QR label generator/printer
│   ├── public/                        # Static assets (`images/food_tea.png`, `media/items/1..202.jpg`, `sw.js`, `vendor/`)
│   └── src/
│       ├── main.js                    # Customer website storefront, cart, checkout, live tracker (8,064 lines)
│       ├── admin.js                   # Monolithic Admin + Legacy POS logic (28,858 lines)
│       ├── admin-login.js             # Staff login & post-login redirector (bypasses portal routing)
│       ├── admin-stock.js             # 13-line redundant pass-through wrapper to `stock/stock-ui.js`
│       ├── portal.js                  # Role router for `/cashier`, `/waiter`, `/delivery`, `/kitchen`, `/stock-user`
│       ├── data/menu.js               # Hardcoded 202 legacy menu items + `categoryImages` (6 categories -> `food_tea.png`)
│       ├── lib/                       # Shared frontend services (`supabase.js`, `insforge.js`, `staff-api.js`, `billing-engine.js`, `escpos.js`, `print-queue.js`, `payments.js`, `offline-sync.js`, `customer-account-location.js`, `portal-helpers.js`, `admin-routes.js`, `api-base.js`, `notifications.js`, `email-service.js`, `i18n.js`, `image-optimizer.js`, `order-source.js`, `pwa-install.js`, `reference-cache.js`)
│       ├── portals/                   # Dedicated role portals (`cashier-portal.js`, `delivery-portal.js`, `waiter-portal.js`, `portal-auth.js` + CSS)
│       ├── pos/                       # 17 modular/enterprise Admin POS modules (`workstation.js`, `tables-billing.js`, `thermal-printer.js`, `master-access-control.js`, `enterprise-catalog.js`, `enterprise-settings.js`, `rbac-pin-timecards.js`, `settings-staff.js`, `catalog-crm.js`, `customer-data-portal.js`, `shifts-reports.js`, `reports-gst.js`, `kds.js`, `alerts-center.js`, `website-delivery-settings.js`, `audio-alerts.js`, `state.js`, `pos-utils.js`, `pagination.js`)
│       ├── sales-report/sales-report.js # Daily/range sales report hub (1,192 lines)
│       ├── stock/                     # Phase-2 FIFO & Enterprise inventory suite (`stock-ui.js`, `stock-enterprise.js`, `stock-engine.js`, `stock-data.js`, `initial-stock-data.js`)
│       └── table/table.js             # Dine-in table ordering client (1,592 lines, zero realtime tracking)
├── scripts/                           # Dev runner, menu generator (`generate-menu.mjs`), CSV importers, Windows print-bridge scripts
├── capacitor.config.json              # Android WebView wrapper (`cleartext: true`, `allowMixedContent: true`)
├── vercel.json                        # Production rewrites, CORS headers, 2 cron jobs, dead `/stock-manager` rewrite
└── package.json                       # Monorepo workspaces (`frontend`, `backend`), Electron & Capacitor build scripts
```

---

### 1.3 Complete Route & Entry-Point Map

| Panel / Surface | Production URL (`vercel.json`) | Local Dev (`vite.config.js` / `server.js`) | HTML Entry | JS Entry | Auth / Isolation Status |
|---|---|---|---|---|---|
| **Customer Website** | `/` & `/(.*)` | `/` | `frontend/index.html` | `frontend/src/main.js` | Public + Optional Customer Auth |
| **Table QR Ordering** | `/table` | `/table/index.html` *(missing Vite rewrite)* | `frontend/table/index.html` | `frontend/src/table/table.js` | Public (table number via `?table=`) |
| **Table QR Admin** | `/table/qr-admin` | `/table/qr-admin.html` | `frontend/table/qr-admin.html` | Inline `<script>` | **UNAUTHENTICATED** (Security flaw) |
| **Admin Dashboard** | `/admin` | `/admin` → `/admin.html` | `frontend/admin.html` | `frontend/src/admin.js` | Staff Auth (`admin_users` — leaks non-admin staff in!) |
| **Staff Login** | `/admin-login` | `/admin-login.html` *(missing Vite rewrite)* | `frontend/admin-login.html` | `frontend/src/admin-login.js` | Public login form |
| **Cashier Portal** | `/cashier` | `/cashier` → `/portal.html` | `frontend/portal.html` | `frontend/src/portal.js` → `portals/cashier-portal.js` | Role-gated (`cashier` / `owner` / `admin` / `manager`) |
| **Delivery Portal** | `/delivery` | `/delivery` → `/portal.html` | `frontend/portal.html` | `frontend/src/portal.js` → `portals/delivery-portal.js` | Role-gated (`delivery` / `owner` / `admin` / `manager`) |
| **Waiter Portal (Phase 2)** | `/waiter` | `/waiter` → `/portal.html` | `frontend/portal.html` | `frontend/src/portal.js` → `portals/waiter-portal.js` | Role-gated (`waiter` / `owner` / `admin` / `manager`) |
| **Kitchen KDS (Phase 2)** | `/kitchen` | `/kitchen` → `/portal.html` | `frontend/portal.html` | `frontend/src/portal.js` (`mountKitchenPortal`) | Role-gated (`kitchen` / `owner` / `admin` / `manager`) |
| **Stock/Data User (Phase 2)** | `/stock-user` | `/stock-user` → `/portal.html` | `frontend/portal.html` | `frontend/src/portal.js` (`mountStockUserPortal`) | Role-gated (`data_user` / `owner` / `admin` / `manager`) |
| **Stock Manager (DEAD)** | `/stock-manager` | **404 / Dead** | **DOES NOT EXIST** | **DOES NOT EXIST** | Dead rewrite in `vercel.json:31` & `electron/main.cjs:119` |
| **Privacy Policy** | `/privacy` | `/privacy.html` | `frontend/privacy.html` | None | Public static |
| **API Layer** | `/api/:path*` → `api/index.js` | `/api/*` → `backend/server.js` | N/A | `backend/api/*.js` | **Parity Gap:** `/api/print-silent` absent from `api/index.js` |

---

## 2. Database Schema, Auth, RLS & State Machine Audit

### 2.1 Database Tables, Foreign Keys, Indexes & Schema Defects

#### Core Operational Tables (`database/schema.sql`)
- **`orders`** (`schema.sql:15`): PK `id UUID`, `order_number INT`, `customer_name`, `customer_phone`, `order_type`, `status`, `ticket_status`, `payment_status`, `payment_method`, `delivery_status`, `assigned_delivery_partner_id`, `total_amount`, `delivery_fee`, `latitude`, `longitude`, `landmark`, `delivery_notes`, `location_verified`, `notes`, `user_id`, `idempotency_key`. Extended by `20261215000000:101-106` with `accepted_at`, `alert_sent_count`, `last_alert_sent_at`, `distance_km`, `late_night_fee`. **Missing dedicated `delivery_address` column.**
- **`order_items`** (`schema.sql:84`): FK `order_id -> orders.id ON DELETE CASCADE`. Trigger `trg_check_ticket_not_closed` (`schema.sql:138`) prevents edits on `CLOSED` tickets.
- **`admin_users`** (`schema.sql:169`): `email UNIQUE`, FK `user_id -> auth.users.id CASCADE`, `role TEXT`, `role_id UUID -> roles.id`, `is_active BOOLEAN`, `pin_hash TEXT`, `section_overrides JSONB`.
- **`menu_overrides`** (`schema.sql:187`): Integer `id` keyed to legacy `menu.js` IDs `1..202`; stores `price`, `available`, `mrp`, `featured`, and bracket-encoded overrides inside `description`.
- **`combos`** (`schema.sql:198`): Stores both combos AND newly created custom dishes (`items: { is_custom_dish: true, ... }`).
- **Other core tables**: `bookings` (`L144`), `coupons` (`L211`), `coupon_usage` (`L224`, FKs `coupon_code`, `order_id`), `delivery_areas` (`L233`), `notifications` (`L244`, FKs `user_id`, `order_id`), `printer_settings` (`L260`, PK `id TEXT`), `reviews` (`L323`), `customer_profiles` (`L335`, `phone UNIQUE`, FK `auth_user_id -> auth.users.id`, trigger `tr_profile_upsert_or_verify`), `phone_verifications` (`L355`), `verified_payments` (`L368`, PK `utr`, FK `order_id`), `payment_history` (`L377`, FK `order_id`), `sync_queue` (`L391`), `security_audit_logs` (`L409`).
- **Inventory tables**: `stock_items` (`L425`, PK `id TEXT`, extended with `min_stock`, `last_low_stock_alert_at` in `20261215000000:129-131`), `stock_in` (`L442`), `stock_out` (`L457`), `stock_logs` (`L471`), `stock_in_entries` (`L481`), `stock_out_entries` (`L495`).

#### Enterprise & Watchdog Tables (Omitted from `database/schema.sql` — Schema Drift!)
- **`20261126010000_enterprise_pos_core_schema.sql`** (26 tables): `stores`, `pos_devices`, `store_settings`, `payment_types`, `taxes`, `categories`, `items` (UUID PK, `legacy_menu_id TEXT UNIQUE`), `item_variants`, `modifier_groups`, `modifier_options`, `item_modifier_groups`, `item_recipes` (FK `stock_item_id -> stock_items.id RESTRICT`), `discounts`, `roles` (`name UNIQUE`, `pos_permissions`, `backoffice_permissions`, `section_toggles` added in `20261130010000:19`, `max_discount_pct` in `20261215000000:255`), `cash_shifts`, `cash_drawer_movements`, `timecards` (FK `staff_id -> admin_users.id`), `loyalty_config`, `loyalty_transactions`, `purchase_orders`, `purchase_order_items`, `transfer_orders`, `transfer_order_items`, `stocktakes`, `stocktake_items`, `api_tokens` (`token_hash UNIQUE`).
- **`20261215000000_alerts_watchdog_and_granular_rbac.sql`** (2 tables): `notification_logs` (`L157`), `push_subscriptions` (`L213`, FKs `user_id`, `staff_id`).

#### Critical Schema & RLS Defects
1. **SQL Syntax Error in `database/schema.sql:77-81`**: Stray `ON public.orders(idempotency_key) WHERE idempotency_key IS NOT NULL;` after semicolon breaks clean execution of `schema.sql`.
2. **Missing RLS on `sync_queue`**: `database/schema.sql:3344-3366` never enables RLS on `public.sync_queue`.
3. **Catastrophic Wide-Open `anon` RLS Policies** (`schema.sql` + `20261103010000` + `20261103020000`):
   - `orders`: `Public can update orders` (`FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true)`, `20261103020000:633`) — any anonymous user can mutate `total_amount`, `payment_status`, or `status` on any order!
   - `order_items`: `Public can manage order items` (`FOR ALL TO anon, authenticated USING (true)`, `20261103020000:641`) — `anon` can delete/edit any open order's items.
   - `notifications` (`20261103010000:501`), `payment_history` (`20261103020000:612, 619`), `coupons` (`schema.sql:3383` — `anon` can rewrite `discount_pct = 100`), `printer_settings` (`20261103010000:494` — leaks `admin_alert_emails`, `bill_upi_id`, `google_maps_public_key`).
4. **`SECURITY DEFINER` RPC Auth Bypass for `anon`**: `settle_order_atomic` (`20261103020000:199,338`), `transfer_table_session_atomic` (`L365,472`), `swap_table_sessions_atomic` (`L497,606`), and `deduct_order_inventory_atomic` (`L171`) all `GRANT EXECUTE ... TO anon` and check `IF auth.role() = 'authenticated' AND NOT public.is_admin()`. When called as `anon`, the `IF` evaluates `FALSE`, allowing unauthenticated callers to settle orders, deduct stock, and swap tables!

---

### 2.2 Order Lifecycle State Machine & String Mismatch Matrix

#### Canonical DB CHECK Constraints (`schema.sql:30-53`, `20261130010000:359`, `20261201010000:14`)
- **`orders.status`**: `'pending' | 'confirmed' | 'preparing' | 'ready' | 'delivered' | 'cancelled' | 'hold'`
- **`orders.ticket_status`**: `'OPEN' | 'HOLD' | 'BILLED' | 'PAID' | 'CLOSED' | 'CANCELLED'`
- **`orders.payment_status`**: `'unpaid' | 'paid' | 'refunded' | 'failed'`
- **`orders.delivery_status`**: `NULL | 'assigned' | 'picked_up' | 'out_for_delivery' | 'delivered'`

#### Exact Cross-Layer Mismatches & Broken Transitions

| Layer / File | Column / Transition | Value Used in Code | DB / Engine Contract | Impact |
|---|---|---|---|---|
| `backend/api/delivery.js:12, 219, 536` + `delivery-portal.js:418, 451` | `delivery_status` | `'accepted'` | CHECK only allows `('assigned', 'picked_up', 'out_for_delivery', 'delivered')` (`schema.sql:53`, `20261130010000:359`) | **HTTP 500 PostgreSQL `23514` crash** every time a rider clicks "Accept Order" |
| `cashier-portal.js:2548, 4126, 4431` → `backend/api/orders.js:1045` | `ticket_status` transition | `'HOLD' → 'CLOSED'` | `isValidTicketTransition` (`billing-engine.js:457-458`) only allows `'HOLD' → ['OPEN', 'CANCELLED']` | **HTTP 400** blocks all Cashier Hold-Order settlements & printing (Bug 1) |
| `cashier-portal.js:4499-4508` → `backend/api/orders.js:830-852` | Closed bill refund | Sends `payment_status: 'refunded'` without top-level `reason` using Cashier JWT | `orders.js:830-852` treats as `isVoidRequest`, rejects `cashier` with **403** and missing `reason` with **400** | Cashier refund after Manager PIN verification always fails |
| `frontend/src/main.js:7228-7246` | Customer Order History `o.status` | Checks `'accepted'`, `'cooking'`, `'out_for_delivery'`, `'on_the_way'`, `'completed'`; **omits `'ready'`** and ignores `delivery_status` | DB uses `'confirmed'`, `'preparing'`, `'ready'`, `'delivered'` + `delivery_status` | `'ready'` / out-for-delivery orders regress to **"Pending" (step 0)** |
| `frontend/src/main.js:3900-3914` | Live Order Tracker `state.status` | Checks `'placed'`, `'out for delivery'`, `'out_for_delivery'`, `'rejected'`; maps `'ready' → 'out_for_delivery'` | DB uses `'pending'`, `'cancelled'`, `'ready'` | Status timeline desyncs from actual kitchen/delivery state |
| `frontend/src/pos/kds.js:518` vs `portal.js:169` | KDS bump `ready → delivered` | `kds.js:518` directly sets `status = 'delivered'` without settling payment | `isActiveOrder` (`portal-helpers.js:22-23`) excludes `status === 'delivered'` | Bumping "Served" in Admin KDS prematurely marks an **unpaid dine-in table as FREE** |
| `admin.js:297,830,1663`, `orders.js:754`, `20261103020000:399` | `orders.status` | References `'completed'`, `'closed'`, `'merged'`, `'billed'` | None of these exist in `orders.status` CHECK constraint | Dead filter branches & misleading queries |

---

### 2.3 Auth & Role-Based Access Control (RBAC) Audit
- **Role Storage**: Staff live in `public.admin_users` (`role TEXT`, `role_id UUID -> roles.id`, `user_id UUID -> auth.users.id`, `is_active`, `pin_hash`, `section_overrides JSONB`) + `public.roles` (`pos_permissions`, `backoffice_permissions`, `section_toggles`, `max_discount_pct`). Customers have no `admin_users` row (`auth.users` + `customer_profiles`) and default to `role: "customer"` (`auth-middleware.js:478`).
- **Backend Enforcement (`backend/api/lib/auth-middleware.js:368-580`)**: `authenticateUser()` validates Supabase JWT (or `api_tokens` hash — which **unconditionally grants `role: "admin"` and ignores `scopes`**, `L425, 464`), looks up `admin_users`, normalizes to 8 canonical keys (`owner`, `admin`, `manager`, `cashier`, `waiter`, `delivery`, `kitchen`, `data_user`). `hasRequiredRole()` (`L562-580`) lets `owner` pass everything and lets `admin`/`manager` pass any non-owner staff role — causing a **critical privilege escalation** on `PATCH /api/rbac` (`rbac.js:314, 446`).
- **DB Enforcement**: `public.is_admin()` and `public.has_role(text[])` (`20261130010000:180-244`) check active `admin_users` rows. However, wide-open `anon` RLS policies and `SECURITY DEFINER` RPCs bypass these completely.
- **UI Enforcement**: Dedicated portals (`/cashier`, `/delivery`, etc. via `portal.js:584`) call `GET /api/rbac` and block role mismatches via `renderPortalRoleMismatch` (`portal-auth.js:175`). However, `/admin.html` (`admin.js:1278-1345`) admits **all active `admin_users`** without redirecting non-admin staff to their dedicated portals.

---

## 3. Duplicate Sections & UI Clutter Audit (Admin & Other Panels)

`frontend/admin.html` (7,668 lines) + `frontend/src/admin.js` (28,858 lines) mount **32 `<section id="panel-*">` views**, **12 sidebar groups (47+ subitems)**, and **two parallel POS architectures** (Legacy LIMRA panels vs. bolted-on Loyverse-style `#/...` Enterprise modules in `navigateEnterpriseRoute`, `admin.js:16645-16722`).

### 3.1 Master Section Deduplication Table

| Section / Feature | File Path(s) | Route | Status (Active / Duplicate / Legacy / Dead) | Recommendation (KEEP / MERGE INTO X / REMOVE / MOVE TO PHASE-2) | Reason |
|---|---|---|---|---|---|
| **Dashboard (Overview)** | `frontend/admin.html:398`, `frontend/src/admin.js` (`renderOverview`) | `#panel=dashboard` / `#/dashboard` | Active | **KEEP** | Phase 1 core KPIs, live map, quick actions. |
| **POS Billing Workstation** | `frontend/admin.html:1715`, `admin.js`, `pos/workstation.js`, `pos/thermal-printer.js` | `#panel=order-detail` / `#/pos` | Active | **KEEP** | Phase 1 core billing, KOT, thermal print, settle. |
| **Online Orders Intake** | `frontend/admin.html:806`, `admin.js` (`renderOnlineOrdersPanel`) | `#panel=online-orders` / `#/orders` | Active | **KEEP** | Phase 1 website delivery/pickup/QR order intake. |
| **Orders Hub (Live / Hold / Closed)** | `frontend/admin.html:966,1462,1532`, `admin.js` | `#panel=orders`, `hold-orders`, `closed-orders` | Active | **KEEP** | Phase 1 order management, hold tickets, closed invoice void/amend. |
| **Tables Floor Plan** | `frontend/admin.html:1185`, `admin.js`, `pos/tables-billing.js` | `#panel=tables` / `#/tables` | Active | **KEEP** | Phase 1 dine-in table status, transfer/swap, running bills. |
| **Kitchen KDS (Admin)** | `frontend/admin.html:1370`, `pos/kds.js` | `#panel=kitchen` | Active | **MOVE TO PHASE-2** | Phase 2 module; currently clutters Admin Daily Operations sidebar (`admin.html:125`). |
| **Menu Hub (Dishes, Combos, Coupons, Delivery Zones)** | `frontend/admin.html:3067,3212,3360,3503`, `admin.js:13217-14260`, `pos/catalog-crm.js` | `#panel=foods`, `combos`, `coupons`, `places` / `#/items/legacy` | Active / Legacy | **KEEP** | Only catalog wired to Website (`main.js`), Table QR (`table.js`), and POS billing. |
| **Enterprise Item Catalog, Categories, Modifiers, Discounts** | `frontend/admin.html:4657`, `pos/enterprise-catalog.js` (1,578L) | `#/items/list`, `categories`, `modifiers`, `discounts` | **Duplicate** | **REMOVE** (or **MOVE TO PHASE-2** after unifying tables) | Writes to `public.items`/`categories`/`discounts`, completely disconnected from Website, Table QR, and POS. Causes Bug 5 confusion. |
| **Inventory — Stock Overview & FIFO** | `frontend/admin.html:4648`, `admin-stock.js` (13L), `stock/stock-ui.js` (2,073L), `stock-engine.js`, `stock-data.js` | `#panel=stock` / `#/inventory/overview`, `adjustments`, `history` | Active (`admin-stock.js` is thin pass-through) | **MOVE TO PHASE-2** (remove `admin-stock.js` wrapper) | Full FIFO godown suite belongs in Phase 2; `admin-stock.js` is a redundant 13-line wrapper. |
| **Inventory — Enterprise Ops (PO, Transfers, Counts, Production, Valuation, Labels)** | `stock/stock-enterprise.js` (715L) | `#/inventory/purchase-orders`, `transfers`, `counts`, `production`, `valuation`, `labels` | **Duplicate / Over-engineered** | **MOVE TO PHASE-2** (merge into `stock-ui.js`) | Multi-store transfers & barcode labels are Phase 2 SaaS bloat; dynamically mutates `#panel-stock` DOM. |
| **Customers Directory & Registered Portal** | `frontend/admin.html:2163`, `pos/customer-data-portal.js`, `pos/catalog-crm.js:272-393` | `#panel=customers` / `#/customers` | Active | **KEEP** | Phase 1 CRM, loyalty tiers, registered profiles. |
| **Master Access & Toggles + Delivery Fleet/COD** | `frontend/admin.html:4658`, `pos/master-access-control.js` (939L) | `#/employees/master-access`, `#/employees/fleet` | Active | **KEEP** | Authoritative RBAC section toggles (`role_section_toggles`), cashier guardrails, and delivery fleet/COD management. |
| **Staff — Waiter Roster (`#panel-staff-manager`)** | `frontend/admin.html:2278`, `pos/settings-staff.js` (386L) | `#panel=staff-manager` / `#/employees/waiters` | **Duplicate / Legacy** | **MERGE INTO Master Access** (defer Waiter roster to Phase 2) | Duplicates staff CRUD without creating Supabase Auth accounts (causes Bug 3). |
| **Staff — Enterprise Directory, Access Rights, Timecards & PIN Lock** | `pos/rbac-pin-timecards.js` (778L) | `#/employees/list`, `access-rights`, `timecards` | **Duplicate** | **REMOVE** (merge needed list fields into Master Access) | 2nd duplicate staff CRUD (no Auth user creation + corrupts Delivery role to `cashier`). Duplicates permission matrices. |
| **Settings — Staff Subtab** | `frontend/admin.html:4186`, `pos/settings-staff.js` | Inside `#panel=settings` | **Duplicate / Legacy** | **REMOVE** | 3rd copy of Staff Management UI inside legacy settings. |
| **Daily Sales Report Hub** | `frontend/admin.html:2679`, `sales-report/sales-report.js` (1,192L) | `#panel=daily-sales-report` | Active | **KEEP** | Phase 1 core daily/range sales, PDF/CSV export, visibility masking. |
| **GST Filing, Customer Analysis & Analytics** | `frontend/admin.html:2504,2849`, `pos/reports-gst.js` (624L), `admin.js` | `#panel=customer-analysis`, `#panel=analytics` | Active / Overlapping | **MERGE INTO Daily Sales Report** (keep Customer Analysis) | `reports-gst.js` duplicates `#/reports/taxes` in `shifts-reports.js`. |
| **Enterprise 9-Report Suite & Shifts/Z-Reports** | `frontend/admin.html:4656,4662`, `pos/shifts-reports.js` (827L) | `#/reports/sales-summary`, `by-item`, `by-category`, `by-employee`, `by-payment`, `receipts`, `by-modifier`, `discounts`, `taxes`, `shifts` | **Duplicate** | **MERGE INTO Daily Sales Report** (`shifts`, `by-item`, `by-payment`); **REMOVE** duplicates | Duplicates `#panel-daily-sales-report`, `reports-gst.js`, and `#panel-closed-orders`. Sidebar "Reports & GST" vs "Sales Summary" opens two different UIs! |
| **Settings — Legacy Restaurant, Printer, WhatsApp, Profile** | `frontend/admin.html:3556-4647, 6137-6800+`, `admin.js` | `#panel=settings` / `#/settings/legacy` | Active / Legacy | **KEEP** core; **REMOVE** duplicate subtabs (`payments`, `billing`, `staff`, `integrations`) | Core restaurant/printer/WhatsApp config lives here; subtabs duplicate `enterprise-settings.js`. |
| **Settings — Alerts Center** | `frontend/admin.html:4666`, `pos/alerts-center.js` | `#panel=alerts-center` / `#/settings/alerts` | Active | **KEEP** | Operational alerts & online store open/close status sync. |
| **Settings — Website Photos & Delivery Pricing** | `frontend/admin.html:4675`, `pos/website-delivery-settings.js` | `#panel=website-delivery` / `#/settings/website-delivery` | Active | **KEEP** | Phase 1 website hero/gallery photos & distance-based delivery fees. |
| **Settings — Enterprise Suite (Features, Payments, Taxes, Receipt, Loyalty, Stores, POS Devices, Billing)** | `frontend/admin.html:4660`, `pos/enterprise-settings.js` (958L) | `#/settings/features`, `payments`, `taxes`, `receipt`, `loyalty`, `stores`, `pos-devices`, `billing` | **Duplicate / SaaS Clutter** | **MERGE INTO `#panel=settings`** (`payments`/`taxes`/`receipt`); **REMOVE** multi-store SaaS tabs | Single-restaurant app carrying Loyverse multi-store boilerplate (`billing` & store switcher already `adm-hidden`). |
| **Integrations (Apps, API Tokens) & Help Center** | `frontend/admin.html:247-270,4659,4661`, `pos/enterprise-settings.js` | `#/integrations/*`, `#/help/*` | **Dead (Hidden)** | **REMOVE** | Already `adm-hidden` + `aria-hidden="true"`; dead SaaS placeholders. |
| **Customer Display (Second Screen)** | `frontend/admin.html:4663`, `pos/enterprise-settings.js` | `#/customer-display` | **Dead / Unlinked** | **REMOVE** (or **MOVE TO PHASE-2**) | No sidebar link exists; unreachable without manual hash entry. |
| **Table Bookings Panel** | `frontend/admin.html:3037`, `admin.js:14540` | `#panel=bookings` | **Legacy / Semi-Orphaned** | **KEEP** (add sidebar link) or **REMOVE** | No sidebar button; `#pending-bookings-badge` sits orphaned on Settings (`admin.html:225`). |
| **Hidden Header Pills (Store, Shift, Timeclock, PIN)** | `frontend/admin.html:301-321`, `admin.js:16730-16751` | Admin Header | **Dead (Hidden)** | **REMOVE** | All 4 are `adm-hidden`, yet `admin.js:16749-16751` still fetches shifts/timecards on every boot! |

### 3.2 Clean Phase 1 vs Phase 2 Boundary

- **Phase 1 Core Panels (Launch Scope):**
  1. **Customer Website** (`/`, `frontend/index.html`, `frontend/src/main.js`)
  2. **Table QR Ordering** (`/table`, `frontend/table/index.html`, `frontend/src/table/table.js`)
  3. **Admin Dashboard** (`/admin`, `frontend/admin.html`, `frontend/src/admin.js` — pruned to Dashboard, POS Billing, Online Orders, Orders Hub, Tables, Menu Hub, Customers, Master Access & Fleet, Daily Sales Report, Settings/Alerts/Website-Delivery)
  4. **Cashier Portal** (`/cashier`, `frontend/src/portals/cashier-portal.js`)
  5. **Delivery Partner Portal** (`/delivery`, `frontend/src/portals/delivery-portal.js`)
- **Phase 2 Future Modules (Isolate Behind Feature Flags / Hide from Phase 1 Nav):**
  1. **Waiter Portal & Roster** (`/waiter`, `frontend/src/portals/waiter-portal.js`, `#panel-staff-manager`)
  2. **Kitchen KDS** (`/kitchen`, `portal.js:134-243`, `#panel=kitchen`, `frontend/src/pos/kds.js`)
  3. **Advanced Stock & Data Operator Suite** (`/stock-user`, `portal.js:246-549`, `#panel=stock`, `frontend/src/stock/*`)

---

## 4. Deep-Dive Root Cause Analysis of 6 Reported Critical Bugs

### Bug 1 — Cashier Hold Order → Confirm → Bill Print Failure

**Exact Trace:**
`#cp-hold-btn` (`cashier-portal.js:3486`) → `triggerHoldBill()` (`L2226-2285`) saves `orders` row with `status='hold', ticket_status='HOLD', payment_status='unpaid'` → `renderHoldOrdersTab()` (`L4173-4468`) exposes 3 resume/settle paths (`[data-hold-settle]` `L4420`, `#cp-he-settle` `L4113`, and `[data-hold-add]` → `loadOrdersIntoPosCart` → `triggerSettleBill` `L2519`). All 3 send `PATCH /api/orders` with `{ status: 'delivered', payment_status: 'paid', ticket_status: 'CLOSED' }`, then call `dispatchToPrintQueue()`.

**4 Exact Root Causes:**
1. **Primary Blocker — HTTP 400 State Machine Rejection Aborts Before Printing (`backend/api/orders.js:1034-1051`, `backend/api/lib/billing-engine.js:444-466`)**:
   - `PATCH /api/orders` invokes `isValidTicketTransition('HOLD', 'CLOSED')`. In `billing-engine.js:457-458`:
     ```js
     case 'HOLD': return ['OPEN', 'CANCELLED'].includes(tgt);
     ```
   - `'CLOSED'` is rejected with **HTTP 400** (`Invalid ticket lifecycle state transition from 'HOLD' to 'CLOSED'`). `staffFetch()` throws into `catch`, so **`dispatchToPrintQueue()` never executes**.
2. **WebSocket Print Bridge Protocol Mismatch — Silent Black-Hole (`cashier-portal.js:1640-1678` vs `backend/server.js:224-321`)**:
   - `sendSingleEscPosJob()` (`cashier-portal.js:1655`) sends `{ type: queuedJob.type, raw: queuedJob.payload }` over `ws://127.0.0.1:3000`, immediately closes the socket, and sets `spooledToBridge = true` without waiting for a response.
   - `backend/server.js:233-256` **only** handles `msg.action === "print"` with `{ html, escposText, plainText }`. The frame is silently ignored, nothing prints, HTTP/iframe fallbacks are skipped, and the UI displays a false `"sent to thermal printer!"` toast.
3. **5-Second Deduplication Key Collision Drops `BILL` (`cashier-portal.js:1703, 2604-2609` vs `backend/api/print-silent.js:65-77`)**:
   - HTTP fallback posts `jobId: queuedJob.orderNumber` (omitting `type` and unique `queuedJob.id`). In `KOT_AND_BILL` mode (`triggerSettleBill`, `L2604`), `KOT` and `BILL` share the identical `jobId`, so `isDuplicateJob()` (`print-silent.js:65-77`) silently drops the `BILL` within 5 seconds.
4. **Missing `forceBrowserPrint: true` on All 3 Settle Calls (`cashier-portal.js:1728, 2604-2609, 4142-4157, 4447-4460`)**:
   - `dispatchToPrintQueue` checks `forceBrowserPrint || state.autoPrint`. Manual Hold print buttons pass `forceBrowserPrint: true`, but all 3 settle calls omit it — silently skipping browser print whenever `limra_cashier_autoprint === 'false'`.

---

### Bug 2 — No Real-Time Order Status Sync (Admin/Cashier → Customer Website)

**Exact Trace:**
Admin updates `orders` via `insforge.database.from('orders').update(...)` (`admin.js:5725-5846`) and calls `insforge.realtime.publish('order-updates:' + orderId, ...)`. Cashier updates via `PATCH /api/orders` (`cashier-portal.js:5114`). Customer Website listens via `subscribeToOrderUpdates()` (`main.js:3737-3809`) and `startNotificationListening()` (`main.js:7714-7785`).

**6 Exact Root Causes:**
1. **`supabase.realtime.subscribe()` Never Binds Broadcast Listeners — AND Disables Polling (`frontend/src/lib/supabase.js:269-302`)**:
   - `realtime.on(event, handler)` (`L272-277`) stores callbacks in a local `Map`, but `realtime.subscribe(channelName)` (`L285-302`) calls `ch.subscribe()` **without ever registering `ch.on('broadcast', ...)` or invoking `realtimeEventHandlers`**.
   - Worse, `subscribe()` unconditionally returns `{ error: null }`, which tricks `main.js:3784-3808` and `main.js:7760-7770` into **suppressing/clearing their HTTP polling fallbacks** (`startOrderTrackingPolling` never starts). Result: **0 realtime events AND 0 polling**.
2. **`supabase.realtime.publish()` Tears Down Channel Before Join (`frontend/src/lib/supabase.js:317-332`)**:
   - `await ch.subscribe()` does not return a Promise in `@supabase/supabase-js` v2. `ch.send()` fires before `SUBSCRIBED` and `supabase.removeChannel(ch)` destroys the channel immediately.
3. **Cashier Portal & Backend `PATCH /api/orders` Never Emit Notifications or Realtime Events (`cashier-portal.js:5108-5121`, `backend/api/orders.js:797-1315`)**:
   - Only `admin.js:5828, 5839` attempts broadcast/notifications. Cashier confirmations via `PATCH /api/orders` emit zero realtime signals and insert zero `customer_notifications`.
4. **RLS Blocks Customer `SELECT` & `postgres_changes` Because `orders.user_id` Is Never Saved (`backend/api/orders.js:525-555`, `20261015000000_security_lockdown.sql:14-29`, `20261103020000:625-638`)**:
   - `20261015000000` locked customer `SELECT` on `orders` to `user_id = auth.uid()`. `POST /api/orders` (`orders.js:525-555`) **never populates `user_id`**, leaving it `NULL` even for logged-in customers. Direct PostgREST reads (`main.js:3764, 3816`) and `postgres_changes` events are filtered out by RLS.
5. **Status Enum Mismatch in Customer "My Orders" (`frontend/src/main.js:7228-7246`)**:
   - Checks invalid strings (`accepted`, `cooking`, `out_for_delivery`, `on_the_way`, `completed`) and omits `'ready'` + `delivery_status`, displaying `'ready'` orders as **Pending**.
6. **Table Ordering Has Zero Order-Status Tracking (`frontend/src/table/table.js`)**:
   - No Realtime subscriptions or polling intervals exist anywhere in `table.js`.

---

### Bug 3 — Staff & Master Access Control Account Creation Broken & Forced Onto Admin Panel

**Part A — Why Staff Accounts Fail to Create / Assign Properly:**
1. **2 of 3 Staff Creation Forms NEVER Create Supabase Auth Users (`admin.js:27370-27408`, `settings-staff.js:149-189`, `rbac-pin-timecards.js:199-306`)**:
   - Both Staff Manager (`saveStaffMemberToDB`) and Enterprise Employee List (`openEmployeeEditorModal`) insert directly into `public.admin_users` with `user_id = NULL`, `role_id = NULL`, and no password — never calling `POST /api/rbac` or `supabase.auth.admin.createUser()`. Staff created here **cannot log in**.
2. **Silent Role Corruption for Delivery Partners (`settings-staff.js:33-44`, `rbac-pin-timecards.js:277`, `admin.js:1225`, `backend/api/delivery.js:381`)**:
   - `settings-staff.js:33-44` (`normalizeStaffRole`) omits `'delivery'`/`'rider'` and falls through to `return 'cashier'` (`L43`) — creating a Delivery Partner in Enterprise Employee List **silently saves them as `'cashier'`**.
   - `admin.js:1225` saves `'Delivery Partner'` as `'rider'`, while `backend/api/delivery.js:381` filters `.ilike("role", "%deliver%")` — making those riders **invisible** in dispatch dropdowns.
3. **Master Access Control (`POST /api/rbac` `create_staff`) Gaps (`backend/api/rbac.js:182, 252, 267-277`, `backend/api/db.js:50-64`)**:
   - `rbac.js:267-277` inserts `role` (text) but **never sets `role_id` FK** (`verify_staff_pin` joins `roles.id = au.role_id`, returning empty permissions on PIN login).
   - `master-access-control.js:870-877` calls `POST /api/db { rpc: 'set_staff_pin' }`, which is **missing from `STAFF_RESTRICTED_RPCS`** (`db.js:50-64`), returning **403** for `admin` and `manager`.
   - `rbac.js:106` lets `manager` view Master Access & the Create User form, but `rbac.js:182` rejects `POST /api/rbac` for `manager` with 403.
   - If `SUPABASE_SERVICE_ROLE_KEY` is missing, `backend/api/lib/supabase.js:64` falls back to `ANON_KEY`, causing `auth.admin.createUser()` to fail with `400 AUTH_CREATE_FAILED`.

**Part B — Why Staff Are Forced Onto the Admin Panel:**
1. **`admin.js:handleAuthenticated()` (`L16510-16532`) & `checkAdminAccess()` (`L1278-1345`) Never Redirect Non-Admin Staff**: Admits every active `admin_users` row (`cashier`, `waiter`, `delivery`, `kitchen`, `data_user`) directly into `/admin.html`. Worse, `ROLE_WORKSPACE_PERMISSIONS` (`admin.js:1190-1199`) has no `delivery`/`rider` key and falls back to `cashier` (`L1248, 1254`).
2. **`admin-login.js:goToDashboard()` (`L55-71`) Bypasses Portal Routing**: When redirected from `/admin.html`, the URL has `?redirect=%2Fadmin.html` (`admin-routes.js:4-7`). `hasExplicitRedirect` (`admin-login.js:57`) skips `fetchMyAccess()` + `portalPathForRole()` and sends all staff straight back to `/admin.html`. If `fetchMyAccess()` throws, `L66-70` also falls through to `/admin.html`.
3. **Portal Links & OAuth Trap (`admin-login.js:347, 432-435, 482-492`)**: Clicking `/cashier` / `/delivery` on `admin-login.html` intercepts with `e.preventDefault()` (`L482`), Google OAuth (`L347`) drops `?redirect=`, and dev auto-login (`L432`) unconditionally redirects to `/admin.html`.

---

### Bug 4 — Delivery Partner Address Tracing & COD / Online Payment Flow

**Part A — Address, Landmark & GPS Tracing Defects:**
1. **No `delivery_address` Column (`database/schema.sql:15-63`)**: Street address is stuffed into free-text `orders.notes` (`main.js:4229-4239`) alongside internal tags (`[EMAIL:...]`, `[CGST: 2.5%]`, `[GPS:...]`).
2. **Silent Field Drops on Order Save (`frontend/src/lib/supabase.js:360-377, 428-443, 466-482`)**: `saveOrder()` drops `distance_km`, `delivery_fee`, and `late_night_fee` from its destructuring. Primary `place_order` RPC (`schema.sql:773-826`) ignores delivery fee, late-night fee, and GST, inserting `delivery_fee = 0.00`.
3. **Address Display Inversion & Customer Instruction Destruction (`delivery-portal.js:1246-1250, 1430-1437`, `backend/api/delivery.js:15-16, 590`)**:
   - `DELIVERY_ORDER_SELECT` (`delivery.js:15-16`) omits `distance_km` and `late_night_fee` (even though `L313` reads `o.distance_km`).
   - `delivery-portal.js:1246` sets `addrPrimary = o.delivery_notes || o.notes`, displaying doorstep notes (e.g. `"Ring bell"`) as the primary address while dumping raw metadata tags into `📝`.
   - Updating a milestone with a rider remark **overwrites `orders.delivery_notes` in-place** (`delivery.js:590`, `20261130010000:491`), permanently erasing the customer's instructions.
4. **Rider Accept Order Crash (`backend/api/delivery.js:217-227` vs `schema.sql:53`)**: Writes `delivery_status: "accepted"`, which violates the DB CHECK constraint → **HTTP 500**.
5. **Ephemeral Rider GPS (`backend/api/delivery.js:33, 446`)**: `riderLocationStore = new Map()` is lost across Vercel serverless instances. *(Note: Lat/Lng order in `extractOrderCoords` `delivery-portal.js:62-94` and Google Maps turn-by-turn URL `L428-444` is correct, no swap.)*

**Part B — COD / Online Payment & UPI QR Architectural Gaps:**
1. **Lost Paid Orders (`main.js:4598-4782`, `create-order.js:298`, `webhook.js:86-89`)**: Razorpay order is created *before* any internal `orders` row exists (`rzpOrder.notes.order_id = undefined`). If the customer's browser drops after Razorpay capture, `webhook.js` receives `internalOrderId = null` and cannot create or settle the order — money is debited with zero order record.
2. **Production Payment Simulator Bypass (`frontend/src/main.js:4622-4641, 4674-4679, 4708-4730`)**: Any `/api/create-order` error or Razorpay script load failure activates `#payment-simulator-modal` in production, and when `/api/verify-payment` rejects the simulated payload, `L4674-4679` sets `isVerified = true` anyway (plus hardcoded test key `'rzp_test_TBmsInWXVkKowt'` at `L4730`).
3. **Broken Delivery Portal UPI QR VPA (`delivery-portal.js:29, 1686-1705` vs `backend/api/customer-profile.js:57-97`)**: `loadPublicConfig()` fetches `/api/customer-profile?publicConfig=maps` expecting `upiId`/`merchantName`, which `customer-profile.js` **never returns**. Every delivery UPI QR therefore encodes the **fake hardcoded VPA `limrarestaurant@upi`** instead of `printer_settings.bill_upi_id` (`7501299357@YBL`).
4. **Manual-Only UPI QR Verification (Zero Automated Confirmation)**: All UPI QRs (`delivery-portal.js:1595-1683`, `admin.js:19314`, `cashier-portal.js:1014`) are static `upi://pay?...` strings. There is **no Razorpay QR API, webhook, or bank polling** — riders tap `✅ Confirm UPI Paid` with an optional UTR (`#dp-upi-ref`).
5. **COD & Handover Reconciliation Flaws (`backend/api/delivery.js:524-707`)**: `collect_payment` (`L602-650`) does not check `payment_status === 'paid'`, does not validate `amount === total_amount`, and writes no `payment_history` row. `update_status('delivered')` does not require COD collection first. `settle_handover` fallback (`L678-688`) omits `delivery_payment_mode = 'cash'`, summing UPI/prepaid orders into cash handover totals.

---

### Bug 5 — Menu & Items Not Editable (Legacy vs. Newly Added Items)

**Data Architecture Split:** There is **no `menu_items` table**. Menu data is fragmented across 4 incompatible stores: (1) 202 hardcoded legacy items (`id: 1..202`, relative `"image": "/media/items/{id}.jpg"`) in `frontend/src/data/menu.js`, (2) bracket-encoded patches in `public.menu_overrides`, (3) newly added dishes stuffed into `public.combos` (`items.is_custom_dish = true`, synthetic ID `custom_${id}`), and (4) `public.items` (Enterprise Catalog, disconnected from storefront/POS).

**4 Exact Root Causes:**
1. **PRIMARY — Silent HTML5 Constraint Validation Block on ALL 202 Legacy Items (`frontend/admin.html:5061-5064`, `admin.js:13716, 13898`, `enterprise-catalog.js:714`)**:
   - Every legacy item in `menu.js` has a relative path (`"/media/items/1.jpg"`). Clicking **✏️ Edit Dish** populates `#edit-modal-item-image-url` with `"/media/items/1.jpg"`.
   - `#edit-modal-item-image-url` is declared as **`<input type="url">`** inside a **collapsed `<details>`** (`admin.html:5061-5064`). HTML5 `type="url"` rejects relative paths without a scheme (`https://`).
   - Clicking **"Save Changes"** silently aborts `submit` before `admin.js:13938` ever runs. Because `<details>` is closed, the browser logs `An invalid form control with name='' is not focusable.` in DevTools and shows **zero UI error**.
   - **Exact same bug** exists in `enterprise-catalog.js:714` (`<input type="url" id="ent-im-img-url" ...>`).
   - *Why newly added items work:* Custom dishes have `image: null` (valid empty URL), Supabase `https://...`, or `data:image/webp;base64,...` (valid URI scheme).
2. **Dual-Catalog Split (`enterprise-catalog.js:870-877` vs `main.js:232,2574`, `table.js:184`, `admin.js:13217`)**: Edits in `#/items/list` update only `public.items`, which Website, Table QR, and POS never read.
3. **Backend `PATCH /api/menu` Returns 404 on Legacy Price Edits (`backend/api/menu.js:125-162`, called by `portal.js:478`)**: Legacy items have no row in `menu_overrides` until first edit. `.update()` returns `[]`, and the upsert fallback at `menu.js:131` is gated by `&& available !== undefined` — so editing `price` alone returns **404**.
4. **RLS & Stale Cache Friction (`20260912010000:50-54`, `supabase.js:947`, `main.js:2525,2603`)**: `saveMenuOverride()` upserts directly from browser (blocked by `is_admin()` RLS for non-admin `data_user`), and storefront caches `menu_overrides` in `localStorage` (`limra_fast_overrides`) for 10 minutes.

---

### Bug 6 — Unprofessional Default Placeholder Image (Tea Image)

- **Physical Asset:** `frontend/public/images/food_tea.png` (540,742 bytes).
- **Root Cause:** `categoryImages` maps **6 categories** (`desserts`, `juices`, `lassi`, `milkshakes`, `mocktails`, `beverages` — 39 menu items) to `/images/food_tea.png`, and the homepage Desserts story bubble hardcodes it. (No `unsplash.com` URLs are rendered; only a text placeholder hint at `admin.html:5063`. Also 3 items lack `/media/items/{id}.jpg`: `#42`, `#44`, `#168`.)

#### Exhaustive Occurrence Inventory (13 Direct References + Consumers)

| # | File Path | Line | Exact Code Snippet |
|---|---|---|---|
| 1 | `frontend/index.html` | `1211` | `<img src="/images/food_tea.png" alt="Desserts" class="app-story-img" ... />` |
| 2 | `frontend/src/data/menu.js` | `17` | `"desserts": "/images/food_tea.png",` |
| 3 | `frontend/src/data/menu.js` | `20` | `"juices": "/images/food_tea.png",` |
| 4 | `frontend/src/data/menu.js` | `21` | `"lassi": "/images/food_tea.png",` |
| 5 | `frontend/src/data/menu.js` | `22` | `"milkshakes": "/images/food_tea.png",` |
| 6 | `frontend/src/data/menu.js` | `23` | `"mocktails": "/images/food_tea.png",` |
| 7 | `frontend/src/data/menu.js` | `24` | `"beverages": "/images/food_tea.png",` |
| 8 | `scripts/generate-menu.mjs` | `18` | `desserts: '/images/food_tea.png',` |
| 9 | `scripts/generate-menu.mjs` | `21` | `juices: '/images/food_tea.png',` |
| 10 | `scripts/generate-menu.mjs` | `22` | `lassi: '/images/food_tea.png',` |
| 11 | `scripts/generate-menu.mjs` | `23` | `milkshakes: '/images/food_tea.png',` |
| 12 | `scripts/generate-menu.mjs` | `24` | `mocktails: '/images/food_tea.png',` |
| 13 | `scripts/generate-menu.mjs` | `25` | `beverages: '/images/food_tea.png',` |

- **Indirect Consumers Inheriting `categoryImages[category]`:** `frontend/src/main.js` (`L121, 1032, 2202, 7896, 7961`), `frontend/src/admin.js` (`L12617, 12655, 12703, 13497, 15294, 24883, 25617`), `frontend/src/portals/cashier-portal.js` (`L651`, `onerror` `L2990, 3014`), `frontend/src/table/table.js` (`L349, 393, 490, 1342, 1415, 1441` → falls back to `/images/food_biryani.png`).

---

## 5. Additional Hidden Bugs, Security Flaws & Production Risks

### 5.1 Critical & High Security Vulnerabilities
1. **[CRITICAL] Owner/Admin Account Takeover via Plaintext OTP Leak (`backend/api/auth.js:643-655, 769, 1068-1091`)**: When email/SMS providers are unset or fail, `send-email-otp` / `send-otp` returns the plaintext 6-digit `otp` in HTTP 200 JSON (no `NODE_ENV` guard). `verify-email-otp` (`L769`) generates a Supabase magic-link hash **even for `admin_users`**. Combined with 4 hardcoded Owner/Admin emails in `frontend/src/admin-login.js:84`, any attacker can take over Owner accounts. Also: `phone-password-register` (`auth.js:880-920`) allows unauthenticated password overwrite on OTP-registered customers; `auth.js:312` has hardcoded fallback salt `"limra-secure-phone-auth-salt-2026"`; OTPs use `Math.random()` and plaintext storage with no IP rate limit.
2. **[CRITICAL] RBAC Privilege Escalation to `owner` (`backend/api/rbac.js:314, 446`)**: `PATCH /api/rbac` uses `hasRequiredRole(auth.role, ["owner", "admin"])` which admits `manager` (`auth-middleware.js:569`), and `L446` allows setting `staffPatch.role = "owner"` with zero hierarchy guard.
3. **[CRITICAL] `POST /api/db` Escalation to Admin, Delivery IDOR & Public PII Dump (`backend/api/db.js:36-47, 401-431, 606-654, 687-718`)**:
   - `kitchen`/`cashier` are not blocked from `api_tokens`; inserting a token grants unconditional `role: "admin"` (`auth-middleware.js:425, 464`).
   - Delivery `UPDATE` omits `assigned_delivery_partner_id` filter (IDOR across all orders).
   - `PUBLIC_PERMITTED_RPCS` (`get_customer_orders`, `get_customer_bookings`, `get_customer_notifications`) allow unauthenticated phone-number enumeration of all customer PII.
   - Closed-order delete guard (`L687-718`) only checks `filter.id`, bypassable via `filter.order_number`.
4. **[CRITICAL] Client-Controlled Price, Delivery Fee & GST Tampering (`backend/api/orders.js:309-334, 372-396, 409-414`, `create-order.js:118-136, 245-255`)**: Server trusts client `item.price` for any item without a `menu_overrides` row, trusts `delivery_fee: 0`, and parses GST rates from customer-supplied `notes`. `PATCH /api/orders` (`L985-998`) only restricts `kitchen`, letting `waiter`/`delivery`/`data_user` mark any order `paid`/`CLOSED`.
5. **[CRITICAL] Unauthenticated Free-Order Exploit (`database/schema.sql:1576-1614`)**: `public.verify_upi_payment(numeric, text, text)` is executable by `anon` and inserts forged UTRs into `verified_payments` with zero bank check.
6. **[HIGH] Fail-Open Payment Verification & Broken Vercel Webhook (`verify-payment.js:170-172, 235-243`, `webhook.js:6, 49, 110-137`)**: Transient Razorpay fetch errors skip amount verification (`verify-payment.js:235`); `webhook.js:49` uses `JSON.stringify(req.body)` on Vercel (breaking HMAC) and skips amount-vs-total checks (`L110-137`).
7. **[HIGH] Unauthenticated Local Print Bridge, PowerShell Injection & Wildcard CORS (`backend/api/print-silent.js:387-391, 414-502`, `backend/server.js:88-100, 222-326`, `api-response.js:10-14`)**: Zero auth on `/api/print-silent` and WS port 3000; `printerName` interpolated into `cmd.exe`/`powershell` (`print-silent.js:387`); arbitrary `Origin` reflection with `Access-Control-Allow-Credentials: true` + `Access-Control-Allow-Private-Network: true`.
8. **[HIGH] Electron Path Traversal, Unauthenticated `db-status` DoS, Unauthenticated `qr-admin.html` & XSS**: `electron/main.cjs:109,125,155` lacks root-containment check; `GET /api/db-status` (`db-status.js:29-62`) runs 24 exact-count queries unauthenticated; `/table/qr-admin` has zero auth; `customer-profile.js:243-245` allows claiming any `auth_user_id IS NULL` profile by phone; unescaped `innerHTML` in `main.js:679, 1373, 1767`; tokens accepted in query strings (`auth-middleware.js:234`, `cron-watchdog.js:25`).

### 5.2 Hidden Operational Bugs & Production Risks
- **Monolithic Maintainability Risk:** `admin.js` (28,858L), `main.js` (8,064L), `admin.html` (7,668L), `cashier-portal.js` (5,920L), `offline-sync.js` (2,376L).
- **Hardcoded Production Supabase Fallbacks:** `frontend/src/lib/supabase.js:33-34` & `backend/api/lib/supabase.js:63` embed live URL/anon key.
- **Serverless In-Memory State Loss:** `rate-limiter.js:6`, `auth.js:15` (`inMemoryOtpStore`), `delivery.js:33` (`riderLocationStore`) fail across Vercel lambda instances.
- **Order Concurrency & Lookup Bugs (`backend/api/orders.js`)**: `SELECT` at `L864` omits `idempotency_key` (breaking void/settle idempotency); 4-digit `order_number` (`L23-25`, 9,000 space) collides and `.limit(1)` without `ORDER BY` hits wrong orders; inventory fallback (`L88-116`) has 3×N sequential read-modify-write races.
- **Analytics Bugs (`backend/api/analytics.js`)**: Cashier daily scope leaks all-time `topDishes` (`L106-110`); hourly chart uses UTC instead of IST (`L89`); `.limit(5000)` silently truncates (`L47`); `analytics.js`, `verify-payment.js`, `webhook.js` miss `OPTIONS` CORS preflight handling.
- **Scalability & Print Concurrency:** `auth.js:289-306` linearly paginates up to 50,000 `auth.users` on every login; `upload.js:96-114` stuffs 340KB base64 strings into Postgres on Vercel; `electron/main.cjs:351-504` shares one `_printWorkerWin` without a print mutex.

---

## 6. AntiGravity Swarm / Multi-Agent File Ownership Map

### 6.1 Shared Contract Files — LOCK & UPDATE FIRST (Phase 0 Coordinator)
Per Graphify dependency analysis (`graphify_imports_exports`), these high-fan-in files MUST be updated and frozen **before** parallel agents branch:

| Shared File | Graphify Dependents | Mandatory Phase-0 Contract Fixes |
|---|---|---|
| `database/migrations/` (new migration) | All backend & frontend | Fix `delivery_status` CHECK (add `'accepted'` or standardize), add `orders.delivery_address`, lock down `anon` RLS & `SECURITY DEFINER` RPCs, revoke `anon` on `verify_upi_payment`, fix `schema.sql:77-81` syntax error |
| `backend/api/lib/billing-engine.js` & `frontend/src/lib/billing-engine.js` | Orders, Cashier, Admin | Permit `HOLD → CLOSED` / `HOLD → PAID` in `isValidTicketTransition()` (`L457-458`); export canonical `ORDER_STATUSES` & `DELIVERY_STATUSES` enums |
| `backend/api/lib/auth-middleware.js` | **31 imports** (all `backend/api/*.js` + tests) | Enforce `api_tokens.scopes`, tighten `hasRequiredRole` for `owner`-only mutations, remove query-string `?access_token=`, escape `.or()` email filter |
| `backend/api/lib/api-response.js` | All `backend/api/*.js` | Replace wildcard Origin reflection with strict allowlist |
| `frontend/src/lib/supabase.js` & `frontend/src/lib/insforge.js` | **40+ imports** (entire frontend) | Fix `realtime.subscribe()` broadcast binding & `realtime.publish()` channel lifecycle; fix `saveOrder()` dropped `distance_km`/`delivery_fee`/`late_night_fee`; remove dead `@insforge/sdk` |
| `frontend/src/lib/staff-api.js` | **20 imports** (Admin + all Portals) | Standardize staff auth headers & error handling |
| `frontend/src/pos/state.js` | **36 imports** (Admin + all `pos/*` + `stock/*`) | Keep read-only contract stable across Phase-1 cleanup |

---

### 6.2 Non-Overlapping Parallel Agent Domains (5 Agents)

| Agent | Domain & Bug Ownership | Exclusive Writable Files | Must NOT Touch |
|---|---|---|---|
| **Agent 1: Auth, RBAC & DB Security** | **Bug 3** (Staff creation & portal redirects) + Critical Auth/RBAC/`db.js` security flaws | `backend/api/auth.js`, `backend/api/rbac.js`, `backend/api/db.js`, `backend/api/db-status.js`, `frontend/src/admin-login.js`, `frontend/src/portal.js`, `frontend/src/portals/portal-auth.js`, `frontend/src/pos/master-access-control.js`, `frontend/src/lib/admin-routes.js` | `orders.js`, `delivery.js`, `cashier-portal.js`, `main.js`, `table.js`, `admin.html` |
| **Agent 2: Admin Cleanup & Menu CRUD** | **Bug 5** (Legacy menu editability) + Admin UI deduplication & Phase 1/2 hiding | `frontend/admin.html`, `frontend/src/admin.js`, `frontend/src/pos/enterprise-catalog.js`, `frontend/src/pos/enterprise-settings.js`, `frontend/src/pos/rbac-pin-timecards.js`, `frontend/src/pos/settings-staff.js`, `frontend/src/pos/shifts-reports.js`, `frontend/src/admin-stock.js`, `backend/api/menu.js`, `backend/api/upload.js`, `backend/api/analytics.js`, `vercel.json` | `cashier-portal.js`, `delivery-portal.js`, `main.js`, `table.js`, `rbac.js` |
| **Agent 3: Cashier Hold/Print & Realtime Sync** | **Bug 1** (Hold → Confirm → Print) + **Bug 2** (Admin/Cashier → Customer Realtime notifications) | `frontend/src/portals/cashier-portal.js`, `frontend/src/pos/workstation.js`, `frontend/src/pos/thermal-printer.js`, `frontend/src/lib/print-queue.js`, `frontend/src/lib/escpos.js`, `backend/api/orders.js`, `backend/api/print-silent.js`, `backend/server.js`, `electron/main.cjs` | `delivery-portal.js`, `main.js`, `admin.html`, `menu.js`, `rbac.js` |
| **Agent 4: Delivery Tracking & Payments/UPI/Razorpay** | **Bug 4** (Address/GPS tracing, Rider Accept, UPI VPA, Razorpay pre-order & webhook, COD handover) | `frontend/src/portals/delivery-portal.js`, `frontend/src/lib/payments.js`, `frontend/src/lib/portal-helpers.js`, `backend/api/delivery.js`, `backend/api/create-order.js`, `backend/api/verify-payment.js`, `backend/api/webhook.js`, `backend/api/customer-profile.js`, `api/index.js` | `cashier-portal.js`, `admin.js`, `main.js`, `table.js`, `rbac.js` |
| **Agent 5: Customer Website, Table Ordering & Media** | **Bug 2** (Customer/Table listeners & status enum UI) + **Bug 6** (Global tea placeholder replacement) + Checkout simulator removal & XSS fixes | `frontend/index.html`, `frontend/src/main.js`, `frontend/src/data/menu.js`, `frontend/src/lib/customer-account-location.js`, `frontend/table/index.html`, `frontend/table/qr-admin.html`, `frontend/src/table/table.js`, `frontend/public/images/*`, `scripts/generate-menu.mjs` | `admin.js`, `cashier-portal.js`, `delivery-portal.js`, `backend/api/*` |
