# LIMRA RESTAURANT POS
## PHASE 0: ONLINE ORDER MODULE — COMPLETE FULL-STACK TECHNICAL AUDIT

**Project:** LIMRA Restaurant POS & Online Ordering Platform  
**Target URL:** [https://www.limraresturent.in](https://www.limraresturent.in)  
**Author:** Senior Full-Stack Developer & System Architect  
**Audit Date:** November 2026  
**Status:** Read-Only Technical Audit Completed (Zero Code or Database Changes Made)

---

## TABLE OF CONTENTS
1. [Executive Summary](#1-executive-summary)
2. [Existing POS Architecture Overview](#2-existing-pos-architecture-overview)
3. [Website Order Architecture (Customer Website)](#3-website-order-architecture-customer-website)
4. [Table QR Ordering Architecture (Table Ordering System)](#4-table-qr-ordering-architecture-table-ordering-system)
5. [Database Schema & Entity Analysis](#5-database-schema--entity-analysis)
6. [Backend API & Serverless Function Analysis](#6-backend-api--serverless-function-analysis)
7. [Existing New-Order Popup Analysis & Deconstruction](#7-existing-new-order-popup-analysis--deconstruction)
8. [Audio & In-App Notification System Analysis](#8-audio--in-app-notification-system-analysis)
9. [Realtime Event Detection & Subscriptions](#9-realtime-event-detection--subscriptions)
10. [Order Source Identification Strategy](#10-order-source-identification-strategy)
11. [Order Lifecycle & Action Workflows](#11-order-lifecycle--action-workflows)
12. [Recommended Architecture for ONLINE ORDER Module](#12-recommended-architecture-for-online-order-module)
13. [Files & Functions to Modify (Phase 1 Implementation Plan)](#13-files--functions-to-modify-phase-1-implementation-plan)
14. [Database Changes Assessment (Schema & Migrations)](#14-database-changes-assessment-schema--migrations)
15. [Security, RBAC & RLS Assessment](#15-security-rbac--rls-assessment)
16. [Risk Analysis & Regression Prevention](#16-risk-analysis--regression-prevention)
17. [Testing & Verification Strategy](#17-testing--verification-strategy)
18. [Step-by-Step Implementation Roadmap](#18-step-by-step-implementation-roadmap)

---

## 1. EXECUTIVE SUMMARY

The LIMRA Restaurant POS currently processes orders originating from three distinct operational streams:
1. **Cashier / In-Store POS Orders:** Initiated directly on the billing workstation by cashiers.
2. **Website Online Orders:** Placed by remote customers via `https://www.limraresturent.in` (Home Delivery & Takeaway Pickup) using Cash on Delivery or Razorpay digital payments.
3. **Dining Table QR Orders:** Placed by dine-in customers via `https://www.limraresturent.in/table/?table=X` scanning table QR codes (multi-round dining sessions).

### Key Audit Findings:
- **Feasibility:** Introducing a centralized **ONLINE ORDER** section in the POS Admin Dashboard to aggregate and manage both Website and Table QR orders is **100% feasible without any breaking schema changes or architectural rewrites**.
- **Root Cause of Disturbance (The Popup Problem):** Whenever a new website order arrives, `triggerIncomingOrderPrompt(order)` inside `frontend/src/admin.js` forces a modal overlay (`#adm-incoming-order-modal`) on top of the cashier's active screen. This interrupts billing, freezes focus, and creates operational bottlenecks during busy dining rushes.
- **Unified Persistence Pipeline:** Both Website and Table QR systems already write to the same core PostgreSQL tables (`public.orders` and `public.order_items`), using identical UUID primary keys and sequential integer `order_number` identifiers.
- **Source Differentiation:** Although the `orders` table does not currently feature an explicit column named `source`, all incoming records are deterministically classifiable using `orders.order_type` (`'delivery'`, `'pickup'`, vs `'table'`), `orders.table_number`, and structured tags within `orders.notes`.
- **Verdict & Recommendation:** The disruptive popup can be safely retired by routing all incoming external orders into a dedicated, high-performance **ONLINE ORDER** dashboard view. Realtime auditory alerts and floating, non-modal toasts will notify staff without stealing screen focus.

---

## 2. EXISTING POS ARCHITECTURE OVERVIEW

### 2.1 Dashboard Structure
The POS dashboard is implemented as a Single-Page Application (SPA) driven by `frontend/admin.html` and modular JavaScript within `frontend/src/admin.js` and `frontend/src/pos/`.

```
frontend/
├── admin.html               # Master POS shell, HTML templates, modal definitions
└── src/
    ├── admin.js             # Core POS controller, realtime dispatch, panel switcher
    └── pos/
        ├── audio-alerts.js      # Web Audio chimes, speech synthesis, floating notifications
        ├── catalog-crm.js       # Customer lookup, coupon validation, catalog helpers
        ├── kds.js               # Kitchen Display System (KDS) & bump bar logic
        ├── pos-utils.js         # Formatting, rounding, sanitization, date helpers
        ├── reports-gst.js       # Daily sales summaries, GSTR-1, GST breakdown
        ├── settings-staff.js    # Staff management, restaurant profile, printer config
        ├── state.js             # Centralized posState store & event bus
        ├── tables-billing.js    # Table bill consolidation, floor plan helpers
        ├── thermal-printer.js   # ESC/POS raw printing, browser thermal print, KOT generator
        └── workstation.js       # Hardware terminal configuration, local cache sync
```

### 2.2 Navigation & Workspace Management
In `frontend/src/admin.js` (lines 11880–11940), dashboard views are managed through `switchPanel(panelId, pushHistory)`. The existing navigation supports 9 top-level workspaces:
1. `dashboard` — Executive KPI overview, quick links, revenue metrics.
2. `order-detail` — POS Billing terminal (cashier order builder, cart, payments).
3. `orders` — Orders Hub (`orders` Live Orders, `hold-orders` Hold Orders, `closed-orders` Settled Bills).
4. `tables` — Dine-in floor plan (Tables 1–19, indoor/outdoor zones).
5. `kitchen` — Kitchen Display System (KDS tickets, preparation countdowns).
6. `foods` — Menu & Catalog (Dishes, Combos, Coupons, Delivery Areas).
7. `stock` — Inventory & FIFO ingredient tracking.
8. `daily-sales-report` — Daily bill registers, item tallies, GST accounting.
9. `settings` — Printer configuration, restaurant details, staff credentials.

### 2.3 State Management & Event Bus
The application maintains an in-memory reactive state in `frontend/src/pos/state.js` (`posState`) and global arrays in `frontend/src/admin.js`:
- `orders` — Array of active and historical order objects.
- `orderItems` — Flattened array of order line items linked via `order_id`.
- `dirtyPanels` — Set of panel IDs requiring re-render upon data changes.
- `cashierCreatedOrderIds` — Set of order IDs created locally to prevent echo chimes.
- `notifiedBusinessOrderIds` — Set of order IDs already announced via sound/notification.

---

## 3. WEBSITE ORDER ARCHITECTURE (CUSTOMER WEBSITE)

### 3.1 Customer Ordering Journey
- **Client Entry Point:** `frontend/index.html` managed by `frontend/src/main.js` (lines 3420–4170).
- **Service Types:**
  - `delivery` — Requires delivery address, village/place selection (`getDeliveryAreas`), landmark, and optional GPS coordinates.
  - `pickup` — Takeaway order collected in-restaurant.
- **Cart & Pricing Engine:** Calculations are performed using `frontend/src/lib/billing-engine.js` (`calculateOrderBilling`), enforcing 5% GST (2.5% CGST + 2.5% SGST), packaging fees, and coupon discounts.

### 3.2 Payment Flow
1. **Cash on Delivery (COD) / Pay at Pickup:**
   - Handled directly in `saveAndCompleteOrder()` at `frontend/src/main.js` line 3651.
   - Sets `paymentMethod = 'cash'` and `paymentStatus = 'unpaid'`.
2. **Razorpay Online Payments:**
   - **Step 1:** Client calls `POST /api/create-order` (`backend/api/create-order.js`) to generate a Razorpay order in paise (`INR`).
   - **Step 2:** Razorpay checkout modal opens via `RazorpaySDK`.
   - **Step 3:** On success, client sends `razorpay_order_id`, `razorpay_payment_id`, and `razorpay_signature` to `POST /api/verify-payment` (`backend/api/verify-payment.js`).
   - **Step 4:** The server verifies HMAC SHA-256 signatures with timing-safe comparison and records the transaction in `public.verified_payments`.
   - **Step 5:** Client invokes `saveAndCompleteOrder(razorpay_payment_id)` with `paymentMethod = 'online'`, `paymentStatus = 'paid'`, and `txnRef = razorpay_payment_id`.

### 3.3 Database Insertion Pipeline
In `frontend/src/lib/supabase.js` (`saveOrder`, lines 230–356):
- **Primary Mechanism:** Calls Supabase RPC `place_order(...)` (`database/migrations/20261017020000_offline_reliability_and_authoritative_validation.sql`).
- **Serverless Fallback:** If RPC fails, falls back to `POST /api/orders` (`backend/api/orders.js`).
- **Offline Fallback:** If internet is disconnected (for COD), saves to IndexedDB via `offlineSync.enqueueCustomerOrder(...)` (`frontend/src/lib/offline-sync.js`).
- **Created Row Values:**
  - `order_type`: `'delivery'` or `'pickup'`
  - `table_number`: `NULL`
  - `table_zone`: `NULL`
  - `status`: `'pending'`
  - `ticket_status`: `'OPEN'`
  - `notes`: `[DELIVERY] Place: ... | Landmark: ... | [PAYMENT: ...]`
  - An entry is inserted into `public.notifications` (`type = 'order'`).

---

## 4. TABLE QR ORDERING ARCHITECTURE (TABLE ORDERING SYSTEM)

### 4.1 Client Architecture
- **Client Entry Point:** `frontend/table/index.html` controlled by `frontend/src/table/table.js` (lines 840–940).
- **Session Identification:** Extracted from URL parameters `?table=X&zone=indoor/outdoor`. Valid table range: 1 to 19.
- **Dynamic Cross-Selling:** Recommends appetizers, beverages, and desserts dynamically based on cart composition.

### 4.2 Multi-Round Lifecycle
Dine-in customers order in multiple rounds:
- **Round 1 (Session Initiation):** Customer selects dishes and places order.
- **Round 2+ (Subsequent Orders):** Additional dishes placed by the customer are tied back to the primary active ticket via `[PARENT_ORDER_ID: <uuid>]` and `[ROUND: N]`.

### 4.3 Database Persistence Pipeline
In `frontend/src/lib/supabase.js` (`saveTableRound`, lines 361–440):
- **Primary Mechanism:** Calls Supabase RPC `place_table_round(...)` (`database/migrations/20261017020000_offline_reliability_and_authoritative_validation.sql` lines 221–465).
- **Transactional Locking:** Acquires PostgreSQL advisory lock `pg_advisory_xact_lock(hashtext('limra_table_session_' || p_table_number::text))` to prevent concurrent round collision.
- **Serverless Fallback:** Calls `POST /api/db` with action `rpc: 'place_table_round'`.
- **Created Row Values:**
  - `order_type`: `'table'`
  - `table_number`: integer (1 to 19)
  - `table_zone`: `'indoor'` or `'outdoor'`
  - `status`: `'pending'`
  - `ticket_status`: `'OPEN'`
  - `payment_status`: `'unpaid'`
  - `payment_method`: `'cash'`
  - `notes`: `[ROUND: 1]` (or `[ROUND: 2] [PARENT_ORDER_ID: ...] | ...`)
  - Notification inserted into `public.notifications` (`type = 'table_order'`).

---

## 5. DATABASE SCHEMA & ENTITY ANALYSIS

Both ordering systems utilize the primary PostgreSQL database hosted on Supabase.

### 5.1 The `orders` Table Definition (`database/schema.sql`)
```sql
CREATE TABLE IF NOT EXISTS public.orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number SERIAL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  total_amount NUMERIC(10, 2) NOT NULL DEFAULT 0,
  subtotal_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (subtotal_amount >= 0),
  discount_pct NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
  discount_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  taxable_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  cgst_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  sgst_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  delivery_fee NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  packaging_fee NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  round_off_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled', 'hold')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid'
    CHECK (payment_status IN ('unpaid', 'paid', 'refunded', 'failed')),
  payment_method TEXT DEFAULT 'cash',
  notes TEXT,
  latitude NUMERIC(10, 7),
  longitude NUMERIC(10, 7),
  landmark TEXT,
  delivery_notes TEXT,
  location_verified BOOLEAN DEFAULT false,
  order_type TEXT NOT NULL DEFAULT 'delivery'
    CHECK (order_type IN ('delivery', 'pickup', 'takeaway', 'dine_in', 'table')),
  table_number INTEGER,
  table_zone TEXT DEFAULT 'indoor',
  txn_ref TEXT UNIQUE,
  ticket_status TEXT NOT NULL DEFAULT 'OPEN'
    CHECK (ticket_status IN ('OPEN', 'HOLD', 'BILLED', 'PAID', 'CLOSED', 'CANCELLED')),
  idempotency_key TEXT,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  settled_at TIMESTAMPTZ,
  consolidated_into_order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### 5.2 Architectural Comparison Matrix

| Attribute | Website Orders | Table QR Orders | POS Cashier Orders |
| :--- | :--- | :--- | :--- |
| **Primary Table** | `public.orders` | `public.orders` | `public.orders` |
| **Line Items Table** | `public.order_items` | `public.order_items` | `public.order_items` |
| **ID Format** | UUID v4 (`gen_random_uuid()`) | UUID v4 (`gen_random_uuid()`) | UUID v4 (`gen_random_uuid()`) |
| **Order Number** | `order_number SERIAL` | `order_number SERIAL` | `order_number SERIAL` |
| **`order_type` Field** | `'delivery'` or `'pickup'` | `'table'` | `'dine_in'`, `'takeaway'`, or `'delivery'` |
| **`table_number`** | `NULL` | `1..19` | `1..19` (if dine-in) or `NULL` |
| **`table_zone`** | `NULL` | `'indoor'` or `'outdoor'` | `'indoor'` or `'outdoor'` |
| **Initial `status`** | `'pending'` | `'pending'` | `'hold'`, `'pending'`, or `'delivered'` |
| **Initial `ticket_status`** | `'OPEN'` | `'OPEN'` | `'OPEN'`, `'HOLD'`, or `'CLOSED'` |
| **`payment_status`** | `'unpaid'` (COD) / `'paid'` (Razorpay) | `'unpaid'` | `'unpaid'` (Hold/Billed) / `'paid'` |
| **`payment_method`** | `'cash'` or `'online'` | `'cash'` (or `'upi'`) | `'cash'`, `'upi'`, `'card'`, `'mixed'` |
| **Notification Type** | `'order'` | `'table_order'` | Suppressed locally (`cashierCreatedOrderIds`) |

---

## 6. BACKEND API & SERVERLESS FUNCTION ANALYSIS

Backend routes reside in `backend/api/` and are exposed as serverless API handlers:

### 6.1 `backend/api/orders.js`
- **`POST` (lines 125–594):** Order creation handler with rate limiting and idempotency replay protection (`x-idempotency-key`). Enforces server-side dish pricing and menu availability from `public.menu_overrides`.
- **`GET` (lines 595–668):** Authenticated listing and query filters (`status`, `date`, `order_type`, `table_number`).
- **`PATCH / PUT` (lines 669–1143):** Updates order status (`preparing`, `ready`, `delivered`, `cancelled`), settles payments, processes item voids, and updates `ticket_status`.
- **`DELETE` (lines 1144–1260):** Void or cancellation handler with security safeguards preventing deletion of settled orders.

### 6.2 `backend/api/create-order.js`
- Creates Razorpay checkout orders with currency enforcement (`INR`), rate limiting, and dev test simulation mode.

### 6.3 `backend/api/verify-payment.js`
- Verifies Razorpay HMAC SHA-256 signatures, logs verified records in `public.verified_payments`, and links payments to orders.

### 6.4 `backend/api/db.js`
- Secure Supabase proxy that exposes authenticated and anonymous RPC calls (including `place_table_round` and `place_order`) when direct client Supabase connections face CORS or network hurdles.

---

## 7. EXISTING NEW-ORDER POPUP ANALYSIS & DECONSTRUCTION

### 7.1 Location of Existing Modal
- **HTML Container:** `frontend/admin.html` (lines 5164–5247):
  ```html
  <div id="adm-incoming-order-modal" class="adm-incoming-alert-container" style="display:none;" aria-live="polite">
    <div class="adm-incoming-alert-card">
      <h3 id="incoming-order-modal-title">New Online Order Received!</h3>
      ...
      <button type="button" id="incoming-order-reject-btn">Reject</button>
      <button type="button" id="incoming-order-accept-btn">Accept & KOT</button>
      <button type="button" id="incoming-order-close-btn">✕</button>
    </div>
  </div>
  ```
- **Trigger Function:** `triggerIncomingOrderPrompt(order)` in `frontend/src/admin.js` (lines 1434–1546).
- **Execution Call Site:** In `frontend/src/admin.js` at line 1406 inside `processNotificationsAndAlerts`:
  ```javascript
  // Trigger incoming order prompt modal if pending
  try {
    if (order.status === 'pending') {
      triggerIncomingOrderPrompt(order); // <-- THIS CAUSES THE FORCED POPUP
    }
  } catch (promptErr) {
    console.error('[Incoming Order] Prompt failed:', promptErr);
  }
  ```
- **Event Listeners:** `frontend/src/admin.js` (lines 21500–21505) attaches click listeners to:
  - `incoming-order-accept-btn` $\rightarrow$ calls `acceptIncomingOnlineOrder()` (line 1548).
  - `incoming-order-reject-btn` $\rightarrow$ calls `rejectIncomingOnlineOrder()` (line 1592).
  - `incoming-order-close-btn` $\rightarrow$ calls `closeIncomingOrderModal()` (line 1424).

### 7.2 Why Cashiers Experience Friction
1. **Modal Interruption:** The popup forces itself over the cashier's active billing workflow. If the cashier is typing customer phone numbers or adding items to a POS bill, focus is interrupted.
2. **Table Orders Don't Have a Dedicated Home:** Currently, table QR orders do not open this modal; they chime and appear only on the floor plan or kitchen KDS. Website orders, on the other hand, pop up immediately. Cashiers have no single, unified dashboard to view and manage both external sources simultaneously.

### 7.3 Safe Deconstruction Plan
- By retiring the forced call to `triggerIncomingOrderPrompt(order)` and hiding `#adm-incoming-order-modal`, orders will silently flow into the state.
- Staff will be notified via non-blocking floating toasts (`showBusinessNotification`) and sound alerts, while the full order actions (Accept, Reject, KOT) will be cleanly relocated to the new **ONLINE ORDER** section cards.

---

## 8. AUDIO & IN-APP NOTIFICATION SYSTEM ANALYSIS

The notification subsystem is implemented in `frontend/src/pos/audio-alerts.js`:

### 8.1 Floating Toast System (`showBusinessNotification`, lines 504–620)
- Injects non-modal toast cards into `#dashboard-toast-container` (fixed at `top-6 right-6 z-[200]`).
- Distinguishes notification appearance:
  - Website Orders: `pos-business-notif-website` (Emerald border, `🌐 Website` badge, order number, customer name, delivery type, amount).
  - Table QR Orders: `pos-business-notif-table` (Blue border, `🪑 Table QR` badge, table number, round number, items count, amount).
- Does **not** block user interaction; dismisses automatically after 10 seconds or on manual close.
- Clicking the toast invokes `_notificationNavigationHandler(payload)` or emits `posEvents.emit('navigate:order', payload)`.

### 8.2 Audio Chimes & Synthesis
- **`playNotificationChime()` (lines 347–420):** Multi-oscillator harmonic chord synthesized via Web Audio API (`AudioContext`). Used for new Website orders and Table Round 1.
- **`playTableRoundChime(roundNumber, tableNumber, order)` (lines 272–340):** High-energy multi-harmonic bell chime used for Table Round 2+.
- **`speakTableRoundAnnouncement(roundNum, tableNum)` (lines 244–270):** Speech synthesis voice alert: *"Table X, Round Y added"*.

---

## 9. REALTIME EVENT DETECTION & SUBSCRIPTIONS

### 9.1 Supabase Realtime Listener
Located in `frontend/src/admin.js` (`initOrdersRealtime` / `initAdminChannels`):
- Subscribes to postgres changes on table `public.orders` (`event: '*'`).
- On `INSERT` or `UPDATE`, the row is received in real time and pushed to the local `orders` array.

### 9.2 Delta Sync & Fallback Polling
- In `frontend/src/admin.js` (`fetchNewOrdersDelta`, lines 1890–1950):
  - In addition to Realtime, a delta poller executes every 12 seconds to fetch orders created or updated since `lastOrderSyncTimestamp`.
  - Ensures zero missed orders even if the browser drops websocket connectivity.

### 9.3 Deduplication & Alert Filtering
Located in `processNotificationsAndAlerts` (`frontend/src/admin.js`, lines 1278–1420):
- **`knownOrderIds`**: Prevents re-alerting on known orders.
- **`notifiedBusinessOrderIds`**: Tracks orders that have already chimed.
- **`cashierCreatedOrderIds`**: Tracks orders generated locally by the cashier on the POS terminal to suppress self-notification.
- Completed, delivered, closed, and cancelled orders are filtered out from triggering chimes.

---

## 10. ORDER SOURCE IDENTIFICATION STRATEGY

### 10.1 Deterministic Source Mapping
Since every order is stored in `public.orders`, the source can be reliably classified using the following evaluation hierarchy:

```
                     ┌───────────────────────────────┐
                     │         Incoming Order        │
                     └───────────────┬───────────────┘
                                     │
                 Is order_type == 'table' OR table_number != null?
                                     │
                         ┌───────────┴───────────┐
                        YES                      NO
                         │                       │
             ┌───────────────────────┐  Is order in cashierCreatedOrderIds
             │  SOURCE: TABLE_QR     │  OR notes contains '[FINAL_BILL]'/'[POS]'?
             │  (Dining Table QR)    │           │
             └───────────────────────┘   ┌───────┴───────┐
                                        YES              NO
                                         │               │
                             ┌───────────────────┐ ┌───────────────────┐
                             │    SOURCE: POS    │ │  SOURCE: WEBSITE  │
                             │ (Cashier Billing) │ │(Customer Website) │
                             └───────────────────┘ └─────────┬─────────┘
                                                             │
                                                  Is order_type == 'delivery'?
                                                             │
                                                 ┌───────────┴───────────┐
                                                YES                      NO
                                                 │                       │
                                     ┌───────────────────────┐ ┌───────────────────┐
                                     │   Website Delivery    │ │  Website Takeaway │
                                     │    (Home Delivery)    │ │ (In-store Pickup) │
                                     └───────────────────────┘ └───────────────────┘
```

### 10.2 Recommended Helper Function (Zero Database Migration Required)
```javascript
export function getOrderSource(order) {
  if (!order) return { source: 'unknown', label: 'Unknown', icon: '❓', badgeClass: 'badge-gray' };

  const isTable = order.order_type === 'table' || Boolean(order.table_number);
  if (isTable) {
    return {
      source: 'table_qr',
      subType: 'dine_in',
      label: `Table ${order.table_number || '—'}`,
      zone: order.table_zone || 'indoor',
      icon: '🪑',
      badgeClass: 'badge-blue',
      badgeColor: '#2563eb'
    };
  }

  const notesStr = String(order.notes || '');
  const isPos = notesStr.includes('[FINAL_BILL]') || 
                notesStr.includes('[BILLED_UNPAID]') || 
                notesStr.includes('[POS]') ||
                (typeof cashierCreatedOrderIds !== 'undefined' && cashierCreatedOrderIds.has(String(order.id)));
  if (isPos) {
    return {
      source: 'pos',
      subType: order.order_type || 'counter',
      label: 'POS Counter',
      icon: '🖥️',
      badgeClass: 'badge-gray',
      badgeColor: '#64748b'
    };
  }

  const isDelivery = order.order_type === 'delivery' || notesStr.includes('[DELIVERY]');
  return {
    source: 'website',
    subType: isDelivery ? 'delivery' : 'pickup',
    label: isDelivery ? 'Website Delivery' : 'Website Pickup',
    icon: isDelivery ? '🚗' : '🥡',
    badgeClass: isDelivery ? 'badge-emerald' : 'badge-indigo',
    badgeColor: isDelivery ? '#059669' : '#6366f1'
  };
}
```

---

## 11. ORDER LIFECYCLE & ACTION WORKFLOWS

### 11.1 Lifecycle States

```
                ┌────────────────────────────────────────────────────────┐
                │                     INCOMING ORDER                     │
                │                (Website OR Table QR)                   │
                │               status: 'pending', ticket: 'OPEN'        │
                └───────────────────────────┬────────────────────────────┘
                                            │
                           ┌────────────────┴────────────────┐
                           │                                 │
                   [Accept & Print KOT]                 [Reject Order]
                           │                                 │
                           ▼                                 ▼
           ┌───────────────────────────────┐ ┌───────────────────────────────┐
           │        IN PREPARATION         │ │           CANCELLED           │
           │      status: 'preparing'      │ │      status: 'cancelled'      │
           │     ticket_status: 'OPEN'     │ │   ticket_status: 'CANCELLED'  │
           │  KOT dispatched to kitchen    │ └───────────────────────────────┘
           └───────────────┬───────────────┘
                           │
                    [Mark as Ready]
                           │
                           ▼
           ┌───────────────────────────────┐
           │        FOOD IS READY          │
           │       status: 'ready'         │
           │ Ready for dispatch / serving  │
           └───────────────┬───────────────┘
                           │
              ┌────────────┴────────────┐
              │                         │
     [Website Delivery/Pickup]  [Table QR Dine-in]
              │                         │
              ▼                         ▼
┌───────────────────────────┐ ┌───────────────────────────┐
│     DELIVERED / SETTLED   │ │      SETTLED AT POS       │
│    status: 'delivered'    │ │   status: 'delivered'     │
│   payment_status: 'paid'  │ │   ticket_status: 'CLOSED' │
│  ticket_status: 'CLOSED'  │ │   payment_status: 'paid'  │
└───────────────────────────┘ └───────────────────────────┘
```

### 11.2 Required Actions by Source

| Action | Website Orders | Table QR Orders | Implementation Mechanics |
| :--- | :--- | :--- | :--- |
| **Accept & KOT** | Required (moves from `pending` to `preparing`) | Required (approves round for cooking) | `updateOrderStatus(id, 'preparing')` + `printKOT(order, items)` |
| **Reject / Cancel** | Prompts confirmation, marks `cancelled` | Prompts confirmation, cancels round | `updateOrderStatus(id, 'cancelled')` |
| **Mark Ready** | Changes status to `ready`, alerts runner | Changes status to `ready`, alerts waiter | `updateOrderStatus(id, 'ready')` |
| **Mark Delivered / Out for Delivery** | Completes delivery lifecycle | Serves food to table | `updateOrderStatus(id, 'delivered')` |
| **Open in POS Billing** | Imports customer details to POS terminal | Opens table bill for cashier settlement | `openPosForTable(tableNum)` or billing drawer |
| **Reprint KOT** | Reprints kitchen ticket | Reprints round KOT | `printKOT(order, items, { isReprint: true })` |

---

## 12. RECOMMENDED ARCHITECTURE FOR ONLINE ORDER MODULE

### 12.1 Visual Placement in POS Dashboard
A dedicated navigation item will be introduced into the main sidebar in `frontend/admin.html`:

```html
<!-- ONLINE ORDER NAVIGATION BUTTON -->
<button data-panel="online-orders" class="adm-nav-item" data-tooltip="Online Orders" title="Online Orders" aria-label="Online Orders">
  <span class="adm-nav-icon">
    <svg fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
      <path stroke-linecap="round" stroke-linejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z"/>
    </svg>
  </span>
  <span class="adm-nav-label">Online Orders</span>
  <span id="online-orders-badge" class="adm-nav-badge adm-hidden" title="Pending Online Orders">0</span>
</button>
```

### 12.2 Workspace Layout & Filter Design (`#panel-online-orders`)
The workspace layout consists of:
1. **Header & KPI Ribbon:**
   - Active Pending Count (Website vs Table).
   - Realtime Connection Indicator.
   - Quick Sound Mute/Unmute Toggle.
2. **Segmented Filter Bar:**
   - **Source Filter:** `[All Sources]`, `[🌐 Website Orders]`, `[🪑 Table QR Orders]`.
   - **Status Filter:** `[Pending Review]`, `[Preparing in Kitchen]`, `[Ready for Dispatch/Serving]`, `[Completed Today]`.
   - **Search Bar:** Real-time search by Customer Name, Phone Number, Order Number, or Table Number.
3. **Card Grid View:**
   - Live order cards displaying:
     - Prominent Source Badge (`🌐 Website Delivery`, `🥡 Website Pickup`, or `🪑 Table 04 (Indoor)`).
     - Live elapsed time ticker (*"Received 2 mins ago"*).
     - Item summary with quantities and customer special instructions.
     - Payment status chip (`✅ Paid Online` vs `💵 Cash on Delivery / Unpaid`).
     - Action buttons: `[✅ Accept & KOT]`, `[✕ Reject]`, `[🍳 Mark Ready]`, `[🧾 Open in POS]`.
4. **Order Detail Inspection Drawer:**
   - Sliding right-side drawer showing full customer notes, delivery address, map link, line item prices, GST breakdown, and audit timestamps.

### 12.3 Non-Intrusive Notification Flow
```
New Order Arrives (Realtime / Polling)
         │
         ├── 1. Add order to in-memory state (`orders.unshift(order)`)
         ├── 2. Increment badge `#online-orders-badge`
         ├── 3. Play chime sound (notification chime or table round chime)
         ├── 4. Trigger floating non-blocking toast in `#dashboard-toast-container`
         └── 5. Update `#panel-online-orders` in background (DO NOT redirect or open popup)
```

---

## 13. FILES & FUNCTIONS TO MODIFY (PHASE 1 IMPLEMENTATION PLAN)

The following files and functions will be updated during the implementation phase:

| File Path | Function / Section | Scope of Modification |
| :--- | :--- | :--- |
| `frontend/admin.html` | Sidebar Nav (lines 90–146) | Add `<button data-panel="online-orders">` with `#online-orders-badge`. |
| `frontend/admin.html` | Panel Section (between lines 630 & 850) | Add `<section id="panel-online-orders" class="adm-panel">` markup. |
| `frontend/admin.html` | Incoming Modal (lines 5164–5247) | Safely decommission / remove `#adm-incoming-order-modal`. |
| `frontend/src/admin.js` | `switchPanel` (line 11880) | Register `'online-orders': 'online-orders'` in `workspaceMap`. |
| `frontend/src/admin.js` | `ROLE_WORKSPACE_PERMISSIONS` (line 1077) | Grant `online-orders` permission to `owner`, `admin`, `manager`, `cashier`. |
| `frontend/src/admin.js` | `processNotificationsAndAlerts` (line 1406) | Remove `triggerIncomingOrderPrompt(order)` call; increment badge & refresh panel. |
| `frontend/src/admin.js` | `triggerIncomingOrderPrompt` (lines 1434–1546) | Retire function or redirect logic into online orders panel update. |
| `frontend/src/admin.js` | New Module `initOnlineOrdersPanel()` | Implement render loop, filter state, and card action handlers. |
| `frontend/src/admin.js` | Navigation Handler (line 330) | Update toast click handler to navigate to `online-orders` panel. |
| `frontend/src/pos/audio-alerts.js` | `showBusinessNotification` (line 605) | Ensure toast click navigates to `online-orders` panel directly. |

---

## 14. DATABASE CHANGES ASSESSMENT (SCHEMA & MIGRATIONS)

### 14.1 Are Schema Modifications Required?
**Verdict: NO BREAKING DATABASE CHANGES ARE REQUIRED.**
The existing PostgreSQL database schema already stores all required attributes:
- `orders.order_type` holds `'delivery'`, `'pickup'`, or `'table'`.
- `orders.table_number` and `orders.table_zone` identify table orders.
- `orders.notes` contains structured metadata (`[ROUND: N]`, `[DELIVERY]`, `[PAYMENT: ...]`).
- `orders.status` tracks `'pending'`, `'confirmed'`, `'preparing'`, `'ready'`, `'delivered'`, `'cancelled'`.
- `orders.ticket_status` tracks `'OPEN'`, `'HOLD'`, `'BILLED'`, `'PAID'`, `'CLOSED'`, `'CANCELLED'`.
- `orders.payment_status` tracks `'unpaid'`, `'paid'`.

### 14.2 Optional Future Optimization (Non-Breaking)
If desired in a future migration, an optional index on `(order_type, created_at DESC)` can be created to optimize queries:
```sql
CREATE INDEX IF NOT EXISTS idx_orders_online_orders_lookup 
ON public.orders (order_type, status, created_at DESC);
```
No table alterations, drops, or breaking constraints are needed.

---

## 15. SECURITY, RBAC & RLS ASSESSMENT

### 15.1 Role-Based Access Control (RBAC)
Staff authorization is governed by `ROLE_WORKSPACE_PERMISSIONS` in `frontend/src/admin.js` (line 1077):
- **Owner / Admin / Manager:** Full access to view, accept, reject, and reassign online orders.
- **Cashier:** Full access to view, accept, reject, and settle online orders in POS billing.
- **Kitchen Staff:** View-only access (focused on Kitchen KDS tickets; can be optionally granted read access to the online order queue).
- **Waiters:** Restricted from modifying website delivery orders; permitted to view table orders.

### 15.2 Supabase Row-Level Security (RLS)
- Both `place_order` and `place_table_round` execute as `SECURITY DEFINER` functions in PostgreSQL. This allows anonymous customer clients to place orders while preventing direct, unauthorized table reads or writes.
- POS Dashboard queries run under authenticated staff sessions (`authenticated` role) with full operational privileges on `orders` and `order_items`.
- All customer notes and names displayed in the new UI will be sanitized using `escapeHtml()` to eliminate XSS risks.

---

## 16. RISK ANALYSIS & REGRESSION PREVENTION

| Potential Risk | Root Cause | Impact | Mitigation Strategy |
| :--- | :--- | :--- | :--- |
| **Dine-In Table State Desync** | Modifying table orders outside of `place_table_round` lifecycle. | Table floor plan or round counter miscalculates dishes. | Use existing `updateOrderStatus` and preserve parent-child `[ROUND: N]` notes intact. |
| **Duplicate KOT Printing** | Clicking "Accept & KOT" multiple times. | Kitchen receives duplicate paper tickets. | Use deduplication key `kot:${order.id}:${roundNumber}` in `thermal-printer.js` (already supported). |
| **Lost Incoming Orders** | Removing popup without replacing notification cue. | Cashier unaware of incoming order. | Dual alerting: high-priority badge count `#online-orders-badge`, Web Audio chime, and non-blocking toast. |
| **Focus Stealing Regression** | Script inadvertently calling `.focus()` on a background element. | Cashier typing interrupted on POS terminal. | Keep DOM updates strictly contained within `#panel-online-orders` container without focus shifting. |

---

## 17. TESTING & VERIFICATION STRATEGY

### 17.1 Test Matrix

```
┌─────────────────────────────────┬────────────────────────────────────────────────────────┐
│ Test Scenario                   │ Expected Behavior                                      │
├─────────────────────────────────┼────────────────────────────────────────────────────────┤
│ 1. Website Delivery Order (COD) │ Chime plays; toast appears; badge increments;          │
│                                 │ order card renders under "Website Orders" with         │
│                                 │ green badge; NO POPUP appears over active screen.      │
├─────────────────────────────────┼────────────────────────────────────────────────────────┤
│ 2. Website Online Paid (Razorpay│ Razorpay verified; card shows "✅ Paid Online";         │
│    Simulator / Live)            │ grand total matches; address expandable.               │
├─────────────────────────────────┼────────────────────────────────────────────────────────┤
│ 3. Table QR Order (Round 1)     │ Chime plays; toast displays "Table X"; card renders    │
│                                 │ with blue "🪑 Table X" badge; NO POPUP appears.       │
├─────────────────────────────────┼────────────────────────────────────────────────────────┤
│ 4. Table QR Order (Round 2+)    │ Table round chime plays; card clearly displays         │
│                                 │ "[Round 2]"; parent order ID linked.                   │
├─────────────────────────────────┼────────────────────────────────────────────────────────┤
│ 5. Cashier Active POS Billing   │ While cashier is entering items in POS Billing, new    │
│                                 │ online orders arrive quietly in background without     │
│                                 │ stealing input focus or opening modals.                │
├─────────────────────────────────┼────────────────────────────────────────────────────────┤
│ 6. Action: Accept & KOT         │ Status updates to "preparing"; KOT prints once; card   │
│                                 │ moves to "In Kitchen" tab.                             │
├─────────────────────────────────┼────────────────────────────────────────────────────────┤
│ 7. Action: Reject & Cancel      │ Prompts confirmation; status updates to "cancelled";   │
│                                 │ ticket removed from active queue.                      │
└─────────────────────────────────┴────────────────────────────────────────────────────────┘
```

---

## 18. STEP-BY-STEP IMPLEMENTATION ROADMAP

Following user approval, Phase 1 implementation will proceed in four distinct steps:

### Step 1: Decommission Disruptive Popup
- In `frontend/src/admin.js`, suppress the automatic popup trigger at line 1406.
- Hide or comment out `#adm-incoming-order-modal` in `frontend/admin.html`.
- Redirect toast click events to open the new **ONLINE ORDER** section instead of opening a modal.

### Step 2: Add Sidebar Navigation & Badging
- Add the `Online Orders` navigation button in `frontend/admin.html` with badge `#online-orders-badge`.
- Update `switchPanel` and `ROLE_WORKSPACE_PERMISSIONS` in `frontend/src/admin.js` to recognize `online-orders`.

### Step 3: Implement the ONLINE ORDER Section UI
- Build the `#panel-online-orders` container in `frontend/admin.html`.
- Create the render engine:
  - Source filter toggle (`All`, `Website`, `Table QR`).
  - Order card generator with distinct badges, dish list, and action buttons.
  - Detail inspection drawer.

### Step 4: Wire Realtime Actions & Verification
- Connect `Accept & KOT`, `Reject`, `Mark Ready`, and `Open in POS` handlers.
- Verify end-to-end with simulated Website orders and Table QR orders.
- Validate printer deduplication and ensure zero focus interruptions on the cashier POS billing terminal.

---

**End of Technical Audit Report**  
*Awaiting user review and authorization to proceed with Phase 1 Implementation.*
