# 🍽️ LIMRA Restaurant — Full POS & E-Commerce Master Plan & Mind Map

> **Project:** `limra-restaurant-monorepo` (Customer Website `/` + Dine-In Table QR `/table` + Admin Master Panel `/admin` + Cashier Counter POS `/cashier` + Staff Portals + Stock & Alert Engine)  
> **Document Role:** Permanent Authoritative Architecture Blueprint & Technical Specification  
> **Language:** Hinglish + Production Technical Spec (Next dev teams & autonomous agent swarms can build directly from this document)  
> **Workspace Invariant (`.agents/AGENTS.md`):** Dine-In Table QR Ordering (`/table`, `frontend/table/`, `frontend/src/table/`) core operations, multi-round KOT flows, styles, and table selections MUST remain 100% intact with zero breaking changes.

---

## 🎯 0. Project Goal & Codebase Audit Summary

**LIMRA Restaurant** ek complete 360° restaurant commerce aur POS ecosystem hai jisme **Customer Website (`/`)**, **Dine-In Table QR Ordering (`/table?t=1..19`)**, **Admin Master Panel (`/admin`)**, **Cashier Counter POS (`/cashier`)**, aur supporting staff portals (**Waiter `/waiter`, Delivery `/delivery`, Kitchen `/kitchen`, Stock Operator `/stock-user`**) ek hi Supabase + Vercel/Node monorepo me chalte hain.

Codebase ke deep technical audit ke baad jo **real production gaps** mile hain aur unka target architectural solution niche diya gaya hai:

| Area | Previous Audit Finding (Problem) | Target Production Solution |
| :--- | :--- | :--- |
| **🎨 Design, Color & Brand Consistency** | 3 alag-alag disconnected color themes clash kar rahe the: Website pe **Blinkit Green (`#0c831f`)**, Admin pe **Charcoal + Amber (`#d97706`)**, aur Cashier/Staff portals pe **Maroon + Cream (`#7c1d1d`)**. | **1 Unified LIMRA Design System (`frontend/src/styles/tokens.css`)** — Royal Spiced Amber (`#C8860A` / hover `#A16207`), Warm Obsidian (`#1C1917`), Warm Ivory canvas (`#FAF8F5`), Crisp White surfaces (`#FFFFFF`), aur clean Semantic Emerald/Crimson/Amber/Blue status tokens. |
| **🖼️ Typography, Icons & Ergonomics** | Mixed raw emojis, inconsistent font sizing, non-aligned tabular numbers, aur inconsistent touch targets. | Strict `Inter` + `Fraunces` typography scale (`12px` / `0.75rem` strict floor), `font-variant-numeric: tabular-nums` for prices/bills, crisp Lucide SVG icons, aur `44px–48px` POS touch targets. |
| **🗂️ Admin Sidebar Clutter** | Unnecessary SaaS boilerplate (`Billing & subscriptions`, `Help > Community/Live Chat`) restaurant operators ko confuse kar rahi thi, aur koi dedicated Alerts Center ya Store Open/Close toggle header me nahi tha. | Clean restaurant-focused Admin navigation: SaaS boilerplate safely demoted/hidden, dedicated **Alerts & Notifications (`alerts-center`)** workspace added, aur persistent **Store Online Orders Open/Closed** toggle pill header me add ki gayi. |
| **🎛️ Admin → Cashier Control** | `roles.section_toggles` + `admin_users.section_overrides` me sirf 8 basic toggles the; Cashier screen ko live update nahi milta tha (manual reload chahiye tha) aur discount cap / stock-edit / reprint / price override locks missing the. | **16 Granular Live Toggles + Guardrails** (Max Manual Discount %, Manager 4-digit PIN lock, Read-only Stock vs Stock In/Out, Today-only lock) with **Supabase Realtime instant UI sync** (<2s without page refresh). |
| **🔔 POS Closed / Unaccepted Order Alerts** | `backend/api/orders.js` me koi **server-side email ya escalation watchdog** nahi tha; agar POS band ho ya staff busy ho to owner ko online order ka pata hi nahi chalta tha. | **3-Layer Server Alert Engine (`mailer.js` + `alerts.js` + `cron-watchdog.js`)**: Instant New-Order Email (Resend API) + **60s POS Heartbeat** + **Watchdog Cron** (3 min 1st Urgent Escalation + 7 min Critical Escalation when unaccepted or POS offline). |
| **📦 Low-Stock Email Alerts** | Low stock sirf dashboard open karne par dikhta tha; stock-out ya order deduction par koi automatic email trigger nahi tha. | **Real-Time Low-Stock Trigger** (order inventory deduction + Admin/Cashier Stock-Out par automatic check) + **Anti-Spam Cooldown (12h default)** + **Daily Low-Stock Digest Email (09:00 IST)** + editable `min_stock` thresholds. |
| **👥 Customer Login, Address Book & CRM** | Website customer login/address UX aur Admin Customer CRM drawer me Saved Addresses + Google Maps links aur order history ko polish karna zaroori tha. | Frictionless 3-method Customer Login (WhatsApp/SMS OTP, Google OAuth, Email OTP) + Multi-Address Book (`Home`/`Work`/`Other`, GPS Pin, Default, Zone validation) + Split-Tab Admin CRM with Customer Detail Drawer & CSV export. |
| **🍽️ Dine-In Table QR (`/table`)** | Tables 1–19, multi-round KOT, aur dynamic cross-sell pairings already live & working. | **100% Preserved** — zero unintended changes to `frontend/table/` or `frontend/src/table/`. |

---

## 🧠 1. Complete System Mind Map (Visual Architecture)

### 1.1 LIMRA Full Ecosystem Mind Map

```mermaid
flowchart TD
    Root["LIMRA RESTAURANT ECOSYSTEM"]

    Root --> Web["Customer Website (/)"]
    Root --> Table["Dine-In Table QR (/table?t=1..19)"]
    Root --> Admin["Admin Master Panel (/admin)"]
    Root --> Cashier["Cashier POS Panel (/cashier)"]
    Root --> Staff["Other Staff Portals"]
    Root --> Engine["Backend, Realtime & Alert Engine"]

    Web --> W1["Auth: Phone OTP / Google / Email OTP"]
    Web --> W2["Menu (202+ Dishes, Search, Filters, Combos)"]
    Web --> W3["Multi-Address Book + GPS Map Pin"]
    Web --> W4["Cart, Coupons, Razorpay / UPI / COD"]
    Web --> W5["Live Store Open/Closed Banner + Order Tracker"]

    Table --> T1["QR Scan (Tables 1-19)"]
    Table --> T2["Multi-Round KOT Ordering"]
    Table --> T3["Dynamic Cross-Sell Pairings"]

    Admin --> A1["Dashboard & Live KPIs"]
    Admin --> A2["Live Ops: POS, Online Orders, Tables, KDS"]
    Admin --> A3["Master Access Control (16 Cashier Toggles)"]
    Admin --> A4["Menu, Combos, Coupons & Delivery Zones"]
    Admin --> A5["Godown Inventory & FIFO Accounting"]
    Admin --> A6["Customer CRM & Saved Addresses Drawer"]
    Admin --> A7["Reports, GST, Shifts & Z-Reports"]
    Admin --> A8["Alerts & Notification Center (Email/Watchdog)"]
    Admin --> A9["Settings, Store Open/Close & Thermal Printers"]

    Cashier --> C1["CORE Always ON: Fast POS Billing + Print"]
    Cashier --> C2["Toggle: Online Orders Intake + Audio Alarm"]
    Cashier --> C3["Toggle: Dine-In Tables 1-19 Settlement"]
    Cashier --> C4["Toggle: Delivery Dispatch & Rider COD"]
    Cashier --> C5["Toggle: Today-Only Shift Sales vs Full Sales"]
    Cashier --> C6["Toggle: Stock Read-Only vs Stock In/Out"]
    Cashier --> C7["Toggle: Void / Discount / Refund (Manager PIN)"]

    Staff --> S1["Waiter Portal (/waiter)"]
    Staff --> S2["Delivery Rider App (/delivery)"]
    Staff --> S3["Kitchen KDS (/kitchen)"]
    Staff --> S4["Stock Operator (/stock-user)"]

    Engine --> E1["Supabase PostgreSQL + RLS + Realtime"]
    Engine --> E2["Vercel Serverless / Node API (/api/*)"]
    Engine --> E3["Offline-First Queue + Thermal Print Bridge"]
    Engine --> E4["Resend Email Engine (Order + Low Stock)"]
    Engine --> E5["Cron Watchdog (POS Offline / Unaccepted Orders)"]
```

### 1.2 Website Order → POS Open vs POS Closed (Alert & Escalation Flow)

```mermaid
sequenceDiagram
    participant C as Customer (Website)
    participant API as Backend (/api/orders)
    participant DB as Supabase DB & Realtime
    participant POS as Admin / Cashier POS
    participant CRON as Watchdog Cron (/api/cron-watchdog)
    participant MAIL as Owner Email (Resend)

    C->>API: Places Order (Delivery / Pickup)
    API->>DB: Insert Order (status=pending) + Order Items
    API->>MAIL: Instant Email: "New Order Received"
    DB-->>POS: Realtime Push Event (Chime + Non-Blocking Alert Card)

    alt POS is OPEN & Staff Accepts within 3 min
        POS->>API: Click "Accept & Print KOT"
        API->>DB: Update status=confirmed, accepted_at=now()
        DB-->>C: Live Tracker updates to "Accepted & Preparing"
    else POS is CLOSED or Nobody Accepts in 3 min
        CRON->>DB: Query pending orders older than 3m/7m & check POS heartbeat
        CRON->>MAIL: URGENT EMAIL: "Order UNACCEPTED (POS Offline/Busy!)"
        CRON->>DB: Log alert in notification_logs + increment alert_sent_count
        Note over MAIL: Owner clicks 1-tap Admin/Call link from phone
    end
```

### 1.3 Stock Deduction → Automated Low-Stock Email Alert Flow

```mermaid
sequenceDiagram
    participant SRC as Trigger (Order / Cashier Stock-Out / Admin Stock-Out)
    participant API as Stock & Alerts Engine (/api/alerts)
    participant DB as Supabase (stock_items & logs)
    participant CHK as Low-Stock Alert Evaluator
    participant MAIL as Owner Email (Resend)

    SRC->>API: Deduct / Record Stock-Out
    API->>DB: Update current qty + Insert stock_out / stock_logs
    API->>CHK: Evaluate updated items (current_qty <= min_stock)
    alt Below min_stock AND Cooldown (12h) Passed
        CHK->>MAIL: Send "Low Stock Alert" (Item, Qty, Min Limit, Supplier)
        CHK->>DB: Update last_low_stock_alert_at = now()
        CHK->>DB: Insert audit record in notification_logs
    else Above min_stock OR Recently Alerted
        CHK-->>API: Skip duplicate email (Anti-Spam Protected)
    end
```

---

## 🎨 2. Unified UI/UX, Design Token & Graphics Standard

Pure LIMRA ecosystem (Website, Admin, Cashier, Waiter, Delivery, Kitchen, Stock User) ek hi central token file **`frontend/src/styles/tokens.css`** ko import/adopt karta hai.

### 2.1 Unified Brand Color Palette (`frontend/src/styles/tokens.css`)

| Token | Hex Value | Usage Scope | Rationale |
| :--- | :--- | :--- | :--- |
| `--brand-primary` | `#C8860A` (Royal Spiced Amber) | Primary CTAs, active tabs, highlights, brand accents | Authentic LIMRA Indian/Mughlai culinary identity (replaces Blinkit green & portal maroon clash). |
| `--brand-primary-hover` | `#A16207` (Deep Amber) | Hover, active, pressed states | Clear tactile interactive feedback + accessible contrast. |
| `--brand-primary-soft` | `#FEF8EE` (Warm Gold Tint) | Soft tinted backgrounds, active chip fills | Warm, appetizing highlight without visual harshness. |
| `--brand-dark` | `#1C1917` (Warm Obsidian) | Admin sidebar, Portal headers, strong headings | Premium warmth + 15:1+ WCAG AAA contrast. |
| `--bg-canvas` | `#FAF8F5` (Warm Ivory) | Website, Admin & Portal page canvas | Eliminates stark white glare during 10-hour cashier shifts. |
| `--bg-surface` | `#FFFFFF` (Crisp White) | Cards, modals, tables, POS order tickets | Clean visual separation & elevation depth. |
| `--status-success` | `#15803D` (Herb Emerald) | Veg dot, Paid badge, Store Open, Accepted | Strictly reserved for semantic success / Veg meaning. |
| `--status-danger` | `#DC2626` (Crimson) | Non-Veg dot, Low/Out-of-Stock, Void/Cancel, Urgent Alerts | Instant high-priority operational signal. |
| `--status-warning` | `#D97706` (Amber Warning) | Hold Bill, Pending Acceptance, Low Stock Caution | Distinct pending / caution state. |
| `--status-info` | `#2563EB` (Royal Blue) | Occupied Table, Out for Delivery, Online Payment | Clean informational & active logistics state. |

### 2.2 Typography, Tabular Numerals & Touch Ergonomics
1. **Font Stack:**
   - Display / Brand Headings: `'Fraunces', Georgia, serif` (`--font-display`)
   - UI / POS / Tables / Body: `'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif` (`--font-sans`)
   - Thermal Receipts / Order Codes: `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace` (`--font-mono`)
2. **Strict Readability Floor:**
   - Minimum font size across Admin & POS is strictly **`12px` (`0.75rem`)** (`--text-xs`). Zero sub-12px rules allowed.
   - All prices, currency amounts (`₹`), KPI totals, and receipt quantities use `font-variant-numeric: tabular-nums` so columns align vertically.
3. **Touch Ergonomics:**
   - Standard interactive controls: min `40px` (`--touch-target-min`).
   - Primary POS / Portal touch controls: `44px` (`--touch-target`) and Primary Checkout/Settle CTAs: `48px` (`--touch-target-primary`).
4. **Iconography & Imagery:**
   - Crisp scalable SVG / Lucide icons in navigation and action buttons.
   - Standardized food cards with FSSAI Veg (`#15803D`) / Non-Veg (`#DC2626`) square markers and clean Sold-Out overlays.

---

## 👑 3. Admin Panel (`/admin`) — 9-Module Command Center Blueprint

Admin panel = **Owner ka Master Command Center**. Existing DOM hooks aur workspace mappings 100% preserved hain, SaaS boilerplate (`Billing & subscriptions`, `Community`, `Live chat`) safely demoted/hidden hai, aur live operational controls add kiye gaye hain:

1. **📊 Dashboard (`panel-dashboard`)**: Live KPIs (Today / Week / Month), Channel Mix, Low-Stock highlights, aur persistent header **Store Online Orders Open/Closed Pill (`#header-store-online-toggle`)**.
2. **⚡ Live Operations (`order-detail`, `online-orders`, `orders`, `tables`, `kitchen`)**:
   - **POS Billing**: Fast 2-column billing, Hold (`F1`), KOT, Settle (`F2`), Waiter attribution, MRP vs Selling Price savings.
   - **Online Orders Queue**: Strict Website + Table QR filtering, non-blocking top-right alert card with sound chime, 1-click Accept & KOT.
   - **Orders Hub**: Unified Live, Hold (with inline table reassignment & quick item add), and Closed Bills.
   - **Tables Floor Plan (1–19)** & **Kitchen Display (KDS)**.
3. **🎛️ Master Control & Staff Manager (`staff-manager` + `#/employees/master-access`)**:
   - Staff Directory, Waiter Roster, Delivery Fleet & Rider COD Handover, Timecards.
   - **16 Granular Cashier Toggles** (role-level + per-staff override) + **Max Manual Discount % Guardrail** + **4-Digit Manager PIN Lock**.
4. **🍛 Menu & Catalog (`foods`, `combos`, `coupons`, `places`)**: 202+ dishes, Veg/Non-Veg, Half/Full variants, 1-click Sold-Out toggle, Categories, Combos, Coupons, Delivery Areas.
5. **📦 Inventory & Godown Stock (`stock`)**: FIFO stock overview, editable `min_stock` alert threshold per item, Low/Out-of-Stock Alert Strip with 1-click filter & `+ Stock IN`, auto Low-Stock Email Trigger on every Stock-Out / Adjustment, Reports & Excel/PDF export.
6. **👥 Customers CRM (`customers`)**:
   - Split tabs: **Registered Website Customers (`customer_profiles`)** vs **POS Walk-In & Loyalty**.
   - **Customer Detail Drawer**: Verified Phone, Email, Auth Provider badge, Last Login, ALL Saved Addresses with `📍 Open in Google Maps` pin links, Past Order History, VIP/Regular/COD-Risk tags, search, and CSV export.
7. **📈 Reports & Accounting (`daily-sales-report`, `customer-analysis`, `analytics`)**: Sales Summary, Item/Category/Employee/Payment breakdowns, GST invoice export, Void/Discount audit, Shifts & Z-Reports.
8. **🔔 Alerts & Notification Center (`alerts-center` → `#panel-alerts-center` / `#alerts-center-root`)**:
   - Owner Alert Emails configuration, Instant New-Order Email toggle, Unaccepted Order Escalation timers (`3m` / `7m`), Low-Stock Alert toggle + Cooldown hours, Daily Digest toggle/time, Store Accepting Online Orders toggle.
   - `Send Test Order Alert` & `Send Test Low-Stock Alert` actions.
   - Live POS Terminal Heartbeat indicator (`Online` / `Offline` + last seen timestamp).
   - Recent `notification_logs` audit table with `Sent` / `Failed` status badges.
9. **⚙️ Settings & Hardware (`settings`)**: Restaurant Profile, GST/Billing, Payments/UPI, Thermal Printer Studio (TVS RP 3200 Plus, Print Queue Retry Hub), Kitchen KOT layout, WhatsApp/Audio, Cloud Integrations.

---

## 💳 4. Cashier Panel (`/cashier`) — 16 Granular Live-Synced Toggles

Cashier panel me **Core POS Billing** hamesha ON rehta hai, aur baki saare workspaces & sensitive actions **Admin Master Control Matrix** se **Supabase Realtime** ke through bina page refresh kiye instantly ON/OFF hote hain.

### 4.1 Complete Admin → Cashier Control Matrix (16 Granular Toggles)

| # | Toggle Key | Cashier Panel Capability | Default | Live Effect When OFF |
| :-: | :--- | :--- | :-: | :--- |
| 1 | `cashier.pos_billing` | **POS Billing Workstation** (Menu, Cart, Settle, Print) | **ALWAYS ON (Locked)** | Core station — cannot be disabled. |
| 2 | `cashier.hold_orders` | **Hold Bill (`F1`) & Recall Hold Bills** | ✅ ON | Hold button & Hold queue hidden. |
| 3 | `cashier.kot_print` | **Send KOT & Reprint KOT** | ✅ ON | KOT-only action hidden. |
| 4 | `cashier.online_orders` | **Online Orders Tab + Audio Alarm** | ✅ ON | Online tab hidden + alarm muted. |
| 5 | `cashier.tables` | **Dine-In Tables (1–19) Settlement Tab** | ✅ ON | Tables tab hidden. |
| 6 | `cashier.delivery_dispatch` | **Delivery Dispatch & Rider COD Handover** | ✅ ON | Delivery dispatch tab hidden. |
| 7 | `cashier.daily_data_only` | **Today's Shift Summary Tab** | ✅ ON | Today's summary hidden (hides Sales tab if Full Sales also OFF). |
| 8 | `cashier.full_sales` | **Historical Sales & Past Date Reports** | ❌ OFF | Cashier restricted to today's shift data only. |
| 9 | `cashier.shift_management` | **Open/Close Shift & Cash Drawer Count** | ✅ ON | Shift close restricted to Manager/Admin. |
| 10 | `cashier.stock_view` | **Stock Quick View Tab** (Qty & Low-Stock badges, no cost/profit) | ✅ ON | Stock tab hidden completely. |
| 11 | `cashier.stock_in_out` | **Cashier Quick `+ Stock IN` / `- Stock OUT`** | ❌ OFF | Stock tab becomes strictly Read-Only; Stock-Out fires `/api/alerts` `check_stock`. |
| 12 | `cashier.void_discount` | **Manual Discount (above cap) / Void Unpaid Bill** | ❌ OFF | Prompts **Manager 4-Digit PIN Modal**. |
| 13 | `cashier.refund_closed` | **Cancel / Refund Already Paid Bill** | ❌ OFF | Blocked / requires Manager 4-Digit PIN + Reason. |
| 14 | `cashier.reprint_bill` | **Reprint Past Customer Receipts** | ✅ ON | Reprint disabled (prevents duplicate-bill leakage). |
| 15 | `cashier.edit_item_price` | **Custom Price Override on Cart Item** | ❌ OFF | Item prices locked to menu master. |
| 16 | `cashier.customer_lookup` | **Customer Phone Auto-Fill (No Export)** | ✅ ON | Manual entry only; full customer directory & CSV export never exposed to Cashier. |

### 4.2 Guardrails & Live POS Heartbeat
- **Max Manual Discount Cap (`max_discount_pct`)**: Admin sets maximum % discount a Cashier can apply without Manager 4-digit PIN (e.g., `0%` or `5%`).
- **Supabase Realtime Sync**: Cashier portal subscribes to `roles` and `admin_users` changes with automatic state merge & graceful fallback.
- **60-Second POS Heartbeat**: Active Admin POS and Cashier POS terminals ping `POST /api/alerts { action: 'pos_heartbeat' }` every 60 seconds so the Owner Dashboard & Cron Watchdog accurately know whether POS is Online or Closed/Offline.

---

## 🌐 5. Customer Website (`/`) — Login, Multi-Address & Ordering Flow

1. **Frictionless 3-Method Customer Login Modal**:
   - **Mobile Number + OTP (Primary)**: 10-digit Indian phone → WhatsApp / SMS OTP → upserts `public.customer_profiles` (`phone_verified: true`).
   - **Continue with Google (1-Tap)**: Supabase OAuth → links phone on first checkout.
   - **Email + 6-Digit OTP**: Server-side Resend email OTP.
2. **Multi-Address Book + GPS Map Pin**:
   - Save up to 10 addresses (`Home`, `Work`, `Other`), Landmark, Delivery Instructions, GPS Map Pin (`Use My Current Location` + drag pin), and `★ Default Address`.
   - Automatic Delivery Area / Distance fee & ETA calculation; graceful Self-Pickup fallback outside delivery radius.
   - Synced immediately to `public.customer_profiles.addresses` and visible inside **Admin → Customers** with direct Google Maps pin links.
3. **Live Store Open/Closed Banner**:
   - Fetches `GET /api/alerts?publicStatus=store`. When Owner pauses Online Orders from Admin header or Alerts Center, storefront cleanly displays a friendly closed banner and pauses checkout.
4. **Unified Royal Amber + Warm Ivory Storefront**:
   - Crisp dish cards with FSSAI Veg/Non-Veg markers, Sold-Out overlays, active coupon banners, Razorpay/UPI/COD checkout, Live Order Tracker, and 1-Tap Reorder.

---

## 🔔 6. Server-Side Alert, Watchdog & Low-Stock Engine Spec

### 6.1 Database Schema (`database/migrations/20261215000000_alerts_watchdog_and_granular_rbac.sql`)
- **`public.notification_settings`**: `admin_alert_emails TEXT[]`, `notify_on_new_online_order BOOLEAN`, `unaccepted_order_alert_minutes INT DEFAULT 3`, `unaccepted_order_critical_minutes INT DEFAULT 7`, `notify_on_low_stock BOOLEAN`, `low_stock_alert_cooldown_hours INT DEFAULT 12`, `daily_digest_enabled BOOLEAN`, `daily_digest_time TEXT DEFAULT '09:00'`, `store_accepting_online_orders BOOLEAN DEFAULT true`.
- **`public.orders`**: `accepted_at TIMESTAMPTZ`, `alert_sent_count INT DEFAULT 0`, `last_alert_sent_at TIMESTAMPTZ`.
- **`public.stock_items`**: `min_stock NUMERIC DEFAULT 5`, `last_low_stock_alert_at TIMESTAMPTZ`.
- **`public.notification_logs`**: `id UUID`, `event_type TEXT`, `channel TEXT`, `recipient TEXT`, `reference_id TEXT`, `status TEXT`, `provider_response JSONB`, `created_at TIMESTAMPTZ`.
- **`public.pos_devices` heartbeat**: `last_seen_at TIMESTAMPTZ` updated via `/api/alerts` `pos_heartbeat`.

### 6.2 API & Cron Architecture
- **`backend/api/lib/mailer.js`**: Unified Resend HTTP API mailer (`RESEND_API_KEY`, `RESEND_FROM_EMAIL`) with responsive LIMRA-branded HTML templates (`NewOnlineOrderOwnerEmail`, `UrgentUnacceptedOrderEmail`, `LowStockAlertEmail`, `DailyDigestEmail`) and fail-safe logging to `notification_logs`.
- **`backend/api/alerts.js` & `api/alerts.js`**:
  - `GET /api/alerts?publicStatus=store` (public lightweight store open/closed status for Website).
  - Admin-authenticated `GET /api/alerts` (settings + recent `notification_logs` + POS heartbeat summary).
  - Admin-authenticated `PUT /api/alerts` (update notification settings & store open/closed toggle).
  - `POST /api/alerts` actions: `test_email` (with `kind: 'new_order' | 'low_stock'`), `check_stock`, `pos_heartbeat`, `run_watchdog`, `run_digest`.
- **`backend/api/cron-watchdog.js` & `api/cron-watchdog.js`**:
  - Secured via `CRON_SECRET`.
  - Runs every 1–2 minutes (`vercel.json` crons) to detect unaccepted `pending` online/table orders past `3m` / `7m` thresholds and POS offline staleness (`last_seen_at`), sending anti-spam escalated emails.
  - Supports daily `low_stock_digest` mode (09:00 IST / 03:30 UTC) sending consolidated low/out-of-stock digest.
- **`backend/api/orders.js` hooks**:
  - Instant owner email on new online order creation (awaited fail-safely so serverless doesn't drop it).
  - Stamps `accepted_at` when order moves to confirmed/preparing.
  - Calls low-stock alert evaluator after inventory deduction.

---

## 🗺️ 7. 6-Phase Execution Roadmap

| Phase | Scope & Deliverables | Key Files |
| :--- | :--- | :--- |
| **Phase 0** | Permanent Master Plan & Mind Map Blueprint | `doc/LIMRA_MASTER_PLAN_AND_MINDMAP.md` |
| **Phase 1** | Unified LIMRA Design System (`tokens.css`), Website/Admin/Portal CSS Unification & `admin.html` Cleanup + Alerts Center & Header Store Toggle | `frontend/src/styles/tokens.css`, `frontend/src/style.css`, `frontend/src/admin.css`, `frontend/src/portals/portal-base.css`, `frontend/src/portals/cashier-portal.css`, `frontend/admin.html` |
| **Phase 2** | DB Migration, Server Email Engine, `/api/alerts`, Cron Watchdog, `vercel.json` Crons & `orders.js` Hooks | `database/migrations/20261215000000_alerts_watchdog_and_granular_rbac.sql`, `backend/api/lib/mailer.js`, `backend/api/alerts.js`, `api/alerts.js`, `backend/api/cron-watchdog.js`, `api/cron-watchdog.js`, `backend/api/orders.js`, `vercel.json` |
| **Phase 3** | 16 Granular Cashier Toggles, Guardrails, Admin Alerts Center UI, Live Realtime Sync & 60s POS Heartbeat | `backend/api/lib/auth-middleware.js`, `backend/api/rbac.js`, `frontend/src/pos/master-access-control.js`, `frontend/src/pos/alerts-center.js`, `frontend/src/admin.js`, `frontend/src/pos/enterprise-settings.js`, `frontend/src/portals/cashier-portal.js`, `frontend/src/portal.js` |
| **Phase 4** | Customer Website Login/Address Polish, Store Open/Closed Banner & Admin Customer CRM Drawer | `frontend/index.html`, `frontend/src/main.js`, `frontend/src/lib/customer-account-location.js`, `frontend/src/pos/customer-data-portal.js` |
| **Phase 5** | Stock `min_stock` Threshold UI, Low-Stock Alert Strip & Real-Time Low-Stock Email Trigger Wiring | `frontend/src/stock/stock-ui.js`, `frontend/src/stock/stock-data.js`, `frontend/src/stock/stock-enterprise.js` |
| **Phase 6** | Dine-In Table Preservation Audit, Automated Test Suites & Full Production Build Verification | `backend/tests/alerts-email-and-watchdog.test.mjs`, `backend/tests/low-stock-email-trigger.test.mjs`, `backend/tests/cashier-granular-rbac-live.test.mjs`, `npm test`, `npm run build` |

---

## ✅ 8. Verification & QA Checklist

### Automated Verification
- [ ] `npm test` — All existing 40+ test suites pass with 0 regressions.
- [ ] `node backend/tests/alerts-email-and-watchdog.test.mjs` — New-order email payload, 3m/7m escalation, POS offline heartbeat, and anti-spam cooldown verified.
- [ ] `node backend/tests/low-stock-email-trigger.test.mjs` — Stock threshold evaluation, cooldown enforcement, and `notification_logs` insert verified.
- [ ] `node backend/tests/cashier-granular-rbac-live.test.mjs` — All 16 Cashier toggles, read-only vs in/out stock gating, discount cap, Manager PIN, and realtime toggle merge verified.
- [ ] `npm run build` — Clean Vite production bundle with zero errors.
- [ ] `git diff -- frontend/table frontend/src/table` — Completely empty (Dine-In Table QR untouched per `.agents/AGENTS.md`).

### Manual End-to-End QA
1. **Brand Unification Check**: Open `/`, `/admin`, `/cashier`, `/waiter`, `/delivery`, `/table?t=1` — verify consistent LIMRA Royal Spiced Amber (`#C8860A`), Warm Obsidian (`#1C1917`), and Warm Ivory (`#FAF8F5`) aesthetic.
2. **Admin → Cashier Live Toggle Check**: Toggle `Online Orders` and `Stock View` OFF in Admin → confirm Cashier tabs update live within 2 seconds without page refresh.
3. **Website Customer Journey**: Login via OTP/Google → Save `Home` & `Work` addresses with GPS Pin → Place order → verify profile, addresses, and Google Maps link in **Admin → Customers**.
4. **POS Closed Escalation Check**: Close POS tabs → place website order → confirm instant New Order email + 3-minute Urgent Unaccepted Order escalation email.
5. **Low-Stock Cooldown Check**: Deduct stock below `min_stock` → confirm immediate Low-Stock email → deduct again within cooldown window → confirm duplicate email is suppressed.
