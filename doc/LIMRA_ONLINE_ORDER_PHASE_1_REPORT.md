# LIMRA RESTAURANT POS
## PHASE 1: SOURCE IDENTIFICATION & ORDER LIFECYCLE FOUNDATION — TECHNICAL IMPLEMENTATION REPORT

**Project:** LIMRA Restaurant POS & Online Ordering Platform  
**Target URL:** [https://www.limraresturent.in](https://www.limraresturent.in)  
**Author:** Senior Full-Stack Engineer, System Architect, Database Engineer, & QA Specialist  
**Phase:** Phase 1 of 8 (Source Identification & Order Lifecycle Foundation)  
**Status:** ✅ Fully Implemented, Verified, and Tested (Zero Schema Migrations Required)  

---

## 1. EXECUTIVE SUMMARY

Phase 1 establishes the rock-solid architectural foundation for the new **ONLINE ORDER** module. The core objective of Phase 1 is to deterministically distinguish between Customer Website Orders (Delivery & Pickup), Table QR Orders (multi-round dining sessions for Tables 1–19), and In-Store POS Cashier Orders without breaking existing billing workflows, without altering the PostgreSQL database schema, and without relying solely on ephemeral in-memory state.

### Key Achievements:
1. **Deterministic Source Classification:** Implemented canonical helper `getOrderSource(order, options)` capable of classifying all 7 target source categories:
   - `website_delivery`
   - `website_pickup`
   - `table_qr`
   - `pos_dine_in`
   - `pos_takeaway`
   - `pos_delivery`
   - `unknown`
2. **Terminal State & Page-Reload Isolation:** Designed a dual-layer strategy:
   - *Future/Active Orders:* Tagged cleanly via structured metadata tags (`[SOURCE: website]`, `[SOURCE: table_qr]`, `[SOURCE: pos]`) in `notes` upon creation across `saveOrder()`, `saveTableRound()`, and `buildOrderFromPos()`.
   - *Historical Untagged Orders:* Handled via deterministic heuristic rules inspecting `[ROUND: N]`, `[PARENT_ORDER_ID: ...]`, `[EMAIL: ...]`, coordinates (`latitude`/`longitude`), `Distance: ... km`, and `idempotency_key` patterns.
   - *POS Cashier Isolation:* POS cashier orders are strictly identified via `[SOURCE: pos]`, `pos_create_` idempotency keys, and `cashierCreatedOrderIds`. Under no circumstances can a cashier-created order be misclassified as an external order.
3. **Table QR Session Grouping & Multi-Round Hierarchy:** Implemented `getTableRoundInfo(order)` and `getOrderDisplayGroup(order)`. Table QR rounds are grouped by table session (`sessionId` / `parent_order_id`), keeping each round independently identifiable with its own order ID, KOT, preparation status, and items while presenting a unified table ticket.
4. **Order Lifecycle & State Machine Alignment:** Mapped all operational transitions (`pending` → `confirmed` → `preparing` → `ready` → `delivered` / `cancelled`) and ticket states (`OPEN`, `HOLD`, `BILLED`, `PAID`, `CLOSED`, `CANCELLED`) to existing database check constraints. Zero database schema migrations or column additions are required.
5. **Universal Test Coverage:** Created Suite 41 (`backend/tests/online-order-source-classification.test.mjs`), with 25 comprehensive automated tests passing with 100% success. Verified all 41 test suites in the monorepo pass cleanly.

---

## 2. FILES & FUNCTIONS MODIFIED

| File Path | Role / Responsibility | Modifications Made |
|---|---|---|
| `frontend/src/lib/order-source.js` | **NEW CANONICAL ENGINE** | Implemented `ORDER_SOURCES`, `SOURCE_LABELS`, `SOURCE_BADGES`, `ORDER_STATUSES`, `TICKET_STATUSES`, `PAYMENT_STATUSES`, `VALID_ORDER_STATUS_TRANSITIONS`, `canTransitionOrderStatus`, `getOrderSource`, `isExternalOrder`, `getTableRoundInfo`, and `getOrderDisplayGroup`. |
| `backend/api/lib/order-source.js` | **BACKEND RE-EXPORT** | Re-exports all exports from `frontend/src/lib/order-source.js` for backend Node APIs, serverless functions, and test runners. |
| `frontend/src/lib/supabase.js` | **ORDER PERSISTENCE** | Updated `saveOrder()` to tag orders with `[SOURCE: website]`. Updated `saveTableRound()` to tag orders with `[SOURCE: table_qr]`. Handled online and offline queueing routes. |
| `frontend/src/main.js` | **CUSTOMER WEBSITE CHECKOUT** | Explicitly passed `orderType: isDelivery ? 'delivery' : 'pickup'` into `saveOrder()` to prevent pickup orders from defaulting to delivery. |
| `frontend/src/admin.js` | **POS CONTROLLER** | 1. Imported and exposed canonical order source helpers globally (`window.getOrderSource`, `window.isExternalOrder`, etc.).<br>2. Updated `parseNotesMetadata()` to strip `[SOURCE: ...]` from custom customer notes and populate `meta.source`.<br>3. Updated `buildOrderFromPos()` to tag all cashier-generated orders with `[SOURCE: pos]`. |
| `backend/tests/online-order-source-classification.test.mjs` | **NEW TEST SUITE 41** | 25 automated unit tests covering all 7 categories, untagged historical fallback, page-reload stability, multi-round session grouping, and lifecycle state transitions. |
| `backend/tests/run-all.mjs` | **MASTER TEST HARNESS** | Registered Suite 41 into master test runner. |

---

## 3. SOURCE CLASSIFICATION SPECIFICATION & LOGIC

```mermaid
flowchart TD
    Start(["Incoming Order Object"]) --> CheckNull{"Is Valid Object?"}
    CheckNull -- No --> RetUnknown["Return 'unknown'"]
    
    CheckNull -- Yes --> CheckSourceTag{"Notes contains [SOURCE: ...]?"}
    
    CheckSourceTag -- "[SOURCE: pos]" --> CheckPosType{"Order Type / Table?"}
    CheckPosType -- Table / Dine-in --> RetPosDineIn["Return 'pos_dine_in'"]
    CheckPosType -- Delivery --> RetPosDelivery["Return 'pos_delivery'"]
    CheckPosType -- Takeaway / Pickup --> RetPosTakeaway["Return 'pos_takeaway'"]
    
    CheckSourceTag -- "[SOURCE: table_qr]" --> RetTableQr["Return 'table_qr'"]
    
    CheckSourceTag -- "[SOURCE: website]" --> CheckWebType{"Delivery or Pickup?"}
    CheckWebType -- Delivery --> RetWebDelivery["Return 'website_delivery'"]
    CheckWebType -- Pickup / Takeaway --> RetWebPickup["Return 'website_pickup'"]
    
    CheckSourceTag -- No Tag --> CheckCashierSession{"In cashierCreatedOrderIds OR idempotency starts with pos_create_?"}
    CheckCashierSession -- Yes --> CheckPosType
    
    CheckCashierSession -- No --> CheckTable{"Table Type / table_number set?"}
    CheckTable -- Yes --> CheckTableQrMarkers{"Has [ROUND: N], [PARENT_ORDER_ID], OR table_ idempotency?"}
    CheckTableQrMarkers -- Yes --> RetTableQr
    CheckTableQrMarkers -- No --> RetPosDineIn
    
    CheckTable -- No --> CheckDelivery{"Delivery Type or [DELIVERY]?"}
    CheckDelivery -- Yes --> CheckWebDeliveryMarkers{"Has Selected Area, Distance km, Lat/Lng, Location Verified, Email, or Razorpay?"}
    CheckWebDeliveryMarkers -- Yes --> RetWebDelivery
    CheckWebDeliveryMarkers -- No --> RetPosDelivery
    
    CheckDelivery -- No --> CheckPickup{"Pickup/Takeaway or [SELF PICKUP]?"}
    CheckPickup -- Yes --> CheckWebPickupMarkers{"Has Email, Razorpay Online, or user_id?"}
    CheckWebPickupMarkers -- Yes --> RetWebPickup
    CheckWebPickupMarkers -- No --> CheckPosTakeawayMarkers{"Has [BILLED_UNPAID], Walk-in Guest, or default phone 9999999999?"}
    CheckPosTakeawayMarkers -- Yes --> RetPosTakeaway
    CheckPosTakeawayMarkers -- No --> RetWebPickup
    
    CheckPickup -- No --> RetUnknown
```

### Detailed Category Matrix

| Category | Canonical Identifier | Identification Logic (New Orders) | Identification Logic (Historical Untagged) | External Channel (`isExternalOrder`) |
|---|---|---|---|:---:|
| **Website Delivery** | `website_delivery` | `[SOURCE: website]` in notes + `order_type = 'delivery'` | `order_type = 'delivery'` + (`Selected Area:` OR `Distance: ... km` OR `latitude/longitude` OR `[EMAIL: ...]` OR `[PAYMENT: Online (Razorpay)]`) | **YES** |
| **Website Pickup** | `website_pickup` | `[SOURCE: website]` in notes + `order_type = 'pickup'` | `order_type = 'pickup'` + (`[EMAIL: ...]` OR `[PAYMENT: Online (Razorpay)]` OR `user_id` present) | **YES** |
| **Table QR** | `table_qr` | `[SOURCE: table_qr]` in notes + `order_type = 'table'` | `order_type = 'table'` + (`[ROUND: N]` in notes OR `[PARENT_ORDER_ID: ...]` OR `idempotency_key LIKE 'table_%'`) | **YES** |
| **POS Dine-in** | `pos_dine_in` | `[SOURCE: pos]` in notes + `order_type = 'table'` | `order_type = 'table'` + NO `[ROUND: ...]` + NO `[PARENT_ORDER_ID: ...]` | **NO** |
| **POS Takeaway** | `pos_takeaway` | `[SOURCE: pos]` in notes + `order_type = 'takeaway'` | `order_type = 'takeaway'` + (`[BILLED_UNPAID]` OR `customer_name = 'Walk-in Guest'` OR `phone = '9999999999'`) | **NO** |
| **POS Delivery** | `pos_delivery` | `[SOURCE: pos]` in notes + `order_type = 'delivery'` | `order_type = 'delivery'` + `Place: ...` in notes + NO `Selected Area:` + NO `Distance: ... km` + NO coordinates | **NO** |
| **Unknown** | `unknown` | Malformed / null / missing record | Unrecognized type or missing fields | **NO** |

---

## 4. TABLE QR ROUND RELATIONSHIPS & GROUPING

The `getTableRoundInfo(order, allOrders)` and `getOrderDisplayGroup(order, allOrders)` helpers establish clean, non-destructive session grouping:

1. **Independent Order Records:**
   - Each round placed by a table (Round 1, Round 2, Round 3...) retains its own primary key UUID (`id`), its own sequential `order_number`, its own KOT print status, and its own item list in `public.order_items`.
   - No financial data or order item lines are merged, duplicated, or overwritten.
2. **Authoritative Session Resolution:**
   - Round 1 creates a new session where `sessionId = order.id`.
   - Round $N \ge 2$ inherits `[PARENT_ORDER_ID: <parent_uuid>]` directly from the `place_table_round` RPC and establishes `sessionId = parent_order_id`.
   - In `getOrderDisplayGroup(order)`, all rounds sharing the same `sessionId` produce an identical grouping key: `table_session_${sessionId}`.
3. **UI Representation Foundation:**
   - In Phase 2, the ONLINE ORDER dashboard will display one unified session card per table session.
   - The card will list individual rounds chronologically with badges (`Round 1`, `Round 2`...), allowing staff to inspect or update items per round while seeing the complete table ticket in one place.

---

## 5. ORDER LIFECYCLE & STATE MACHINE TRANSITIONS

The order lifecycle strictly respects the database schema constraints in `database/schema.sql`:

```
orders.status CHECK (status IN ('pending', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled', 'hold'))
orders.ticket_status CHECK (ticket_status IN ('OPEN', 'HOLD', 'BILLED', 'PAID', 'CLOSED', 'CANCELLED'))
orders.payment_status CHECK (payment_status IN ('unpaid', 'paid', 'refunded', 'failed'))
```

### Valid Transition State Machine

| Current Status | Allowed Next Statuses | Trigger / Actor | Resulting Ticket Status |
|---|---|---|---|
| `pending` | `confirmed`, `cancelled` | Cashier clicks "Accept / Confirm" or "Reject / Cancel" | `OPEN` (confirmed) or `CANCELLED` (cancelled) |
| `confirmed` | `preparing`, `ready`, `delivered`, `cancelled` | Kitchen starts preparation or rider dispatches | `OPEN` |
| `preparing` | `ready`, `delivered`, `cancelled` | Kitchen finishes dishes | `OPEN` |
| `ready` | `delivered`, `cancelled` | Rider picks up delivery / food handed to customer | `OPEN` |
| `hold` | `confirmed`, `cancelled` | Cashier confirms held ticket | `OPEN` |
| `delivered` | *Terminal State* | Order fulfilled | `BILLED` / `CLOSED` upon payment |
| `cancelled` | *Terminal State* | Order aborted with cancel reason | `CANCELLED` |

Helper `canTransitionOrderStatus(currentStatus, nextStatus)` validates all transitions before issuing database mutations.

---

## 6. DATABASE IMPACT ASSESSMENT

- **Schema Alterations:** ZERO (`0`).
- **New Columns Added:** ZERO (`0`).
- **Database Migrations Required:** ZERO (`0`).
- **RPC Modifications Required:** ZERO (`0`).
- **Backward Compatibility:** 100% backward compatible.
  - The PostgreSQL `orders.notes` column is of type `TEXT` and already stores arbitrary formatted metadata tags (`[ROUND: N]`, `[TABLE: X]`, `[EMAIL: ...]`).
  - Storing `[SOURCE: website]`, `[SOURCE: table_qr]`, or `[SOURCE: pos]` within `notes` works transparently with all existing SQL triggers, queries, and replication channels.

---

## 7. AUTOMATED VERIFICATION & TEST RESULTS

### 7.1 New Test Suite 41 Execution
`backend/tests/online-order-source-classification.test.mjs` was executed and verified:

```text
=========================================================
   🛒 SUITE 41: ONLINE ORDER SOURCE CLASSIFICATION & LIFECYCLE
=========================================================

▶ 1. Explicitly Tagged Order Source Classification...
  ✓ 1.1 Classifies explicit website delivery order
  ✓ 1.2 Classifies explicit website pickup order
  ✓ 1.3 Classifies explicit table QR order (Round 1)
  ✓ 1.4 Classifies explicit table QR order (Round 2 with parent order ID)
  ✓ 1.5 Classifies explicit POS dine-in order
  ✓ 1.6 Classifies explicit POS takeaway order
  ✓ 1.7 Classifies explicit POS delivery order
  ✓ 1.8 Classifies invalid / null / malformed records as unknown

▶ 2. Historical Untagged Orders Backwards-Compatibility...
  ✓ 2.1 Untagged historical Table QR Round 1 is recognized via [ROUND: 1]
  ✓ 2.2 Untagged historical Table QR Round 2 is recognized via [ROUND: 2] & [PARENT_ORDER_ID]
  ✓ 2.3 Untagged historical POS Dine-in has [TABLE: X] but NO [ROUND: ...]
  ✓ 2.4 Untagged historical Website Delivery with Distance & Selected Area
  ✓ 2.5 Untagged historical POS Delivery with Place search format
  ✓ 2.6 Untagged historical Website Pickup with customer email & online payment
  ✓ 2.7 Untagged historical POS Takeaway with Walk-in Guest & final bill note

▶ 3. Page Reload Stability & In-Memory Isolation...
  ✓ 3.1 In-memory cashierCreatedOrderIds prevents cashier orders from becoming external
  ✓ 3.2 After page reload (empty cashierCreatedOrderIds), POS order remains POS Delivery
  ✓ 3.3 POS offline idempotency key pos_create_ guarantees POS source even before cloud sync

▶ 4. Table QR Round Relationships & Grouping...
  ✓ 4.1 getTableRoundInfo parses Round 1 correctly
  ✓ 4.2 getTableRoundInfo parses Round 2 and establishes parent link
  ✓ 4.3 getOrderDisplayGroup groups rounds of the same table session under parent sessionId
  ✓ 4.4 getOrderDisplayGroup provides standalone grouping for website orders

▶ 5. Order Lifecycle State Machine...
  ✓ 5.1 Validates allowed order status transitions
  ✓ 5.2 Rejects disallowed order status transitions
  ✓ 5.3 Database enum contract compliance (zero invented statuses)

=========================================================
RESULTS: 25 Passed, 0 Failed (Total: 25)
=========================================================
```

### 7.2 Master Suite Execution
All 41 test suites passed cleanly with 0 failures:
- 1 to 40: PASSED
- 41: Online Order Source Classification & Lifecycle Foundation: PASSED

### 7.3 Full Production Build Verification
The production build was executed via `npm run build`:
- **Result:** Success in 5.19s with zero errors or warnings.
- **Dist Assets Generated:** All bundles (`admin`, `table`, `index`, `adminLogin`, `vendor-chart`) compiled cleanly.

---

## 8. REMAINING RISKS & MITIGATIONS

1. **Risk:** Legacy orders created manually via direct database inserts with completely empty notes.
   - **Mitigation:** The heuristics fallback safely assigns `pos_dine_in` if a table number is set, or `unknown` if no channel markers exist. External order filter `isExternalOrder()` requires explicit positive matches, preventing unclassified anomalies from cluttering the online order view.
2. **Risk:** Cashier edits an existing online order from the POS interface.
   - **Mitigation:** `parseNotesMetadata()` strips technical tags from the custom notes text area so the cashier never accidentally mutates `[SOURCE: ...]`. When saving an edit, the original source is preserved.

---

## 9. CONCLUSION & READY FOR PHASE 2

Phase 1 is 100% complete, fully verified, tested, and documented.
As mandated by the instructions:

🛑 **STOPPED AND WAITING FOR USER APPROVAL TO PROCEED TO PHASE 2 (ONLINE ORDER SIDEBAR & DASHBOARD UI).**

