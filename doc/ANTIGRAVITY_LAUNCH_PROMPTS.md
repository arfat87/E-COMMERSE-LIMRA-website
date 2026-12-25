# LIMRA Restaurant Monorepo — Google Antigravity Launch Prompts

Use these copy-paste prompts to launch and orchestrate Milestones **M0–M3** cleanly inside Google Antigravity while preserving `.agents/AGENTS.md`, `database/migrations/20260529*`–`20261221*`, and production safety (`limraresturent.in` / `ynrtlcasbndkrqeotgzt.supabase.co` untouched).

---

## 1. Master Orchestrator Prompt (Full M0–M3 Run)

```text
Act as coordinator using AGENTS.md, .agents/AGENTS.md, and .agents/rules/*.
Refactor the LIMRA Restaurant repository into a strict TypeScript + React 19 + Vite (>=6.4.6) + Hono (@hono/zod-openapi) monorepo across Milestones M0–M3 without mutating live production (limraresturent.in or ynrtlcasbndkrqeotgzt.supabase.co).

Execute in milestone order with disjoint specialist ownership:
1. M0 (limra-architect): Verify vite ^6.4.6, cross-spawn ^7.1.2 override, @insforge/sdk removal, strict 127.0.0.1 loopback binding, tsconfig*.json, and all 14 Antigravity config files.
2. M1 (limra-db-migrator + limra-shared/limra-architect + limra-api-engineer): Add idempotent M1 SQL migration (canonical menu_items, rider_locations, FY invoice_number LIM/26-27/0001, GSTIN/FSSAI/SAC 996331, realtime.send() broadcast triggers), build @limra/shared, consolidate 17 routes in apps/api + sole Vercel function api/index.ts.
3. M2 (limra-architect core + limra-pos-cashier-engineer + limra-storefront-table-engineer + limra-delivery-stock-engineer): Build apps/web core (Dexie offline outbox, DB Broadcast + polling fallback, PHASE2_KITCHEN_WAITER_ENABLED = false) and all 6 Phase-1 surfaces with zero cross-module imports and full .agents/AGENTS.md table cross-selling preservation.
4. M3 (limra-qa-release-gate): Run .agents/skills/run-limra-release-gate/SKILL.md — npm audit, lint:boundaries, typecheck, build, cap:sync, 66-suite npm test, /browser smoke on all 6 routes, thermal bridge ping, and Vercel Preview build check (NO --prod cutover).
```

---

## 2. Per-Agent Specialist Prompts

### `limra-architect` (M0 & Shared Contracts)
```text
Using .agents/agents/limra-architect.md and .agents/rules/*:
Implement/verify packages/shared (@limra/shared) with enums (PHASE2_KITCHEN_WAITER_ENABLED = false, CASHIER_18_TOGGLES, SAC_RESTAURANT_SERVICE = '996331'), GST Rule 46 billing math (5% = 2.5% CGST + 2.5% SGST, FY LIM/YY-YY/NNNN, GSTIN/FSSAI validators), Egra Haversine delivery math (21.8603074, 87.4793798, ₹10/km, 15km max, ₹25 late-night 22:00–05:00 IST, ₹500 >5km / ₹1500 >10km), and strict Zod DTOs (HoldBillSettleSchema with no default payment_method and payment_confirmed_by_cashier: true). Verify npm run typecheck and npm run lint:boundaries.
```

### `limra-db-migrator` (M1 Database)
```text
Using .agents/agents/limra-db-migrator.md:
Create idempotent migration database/migrations/20261224010000_m1_monorepo_canonical_schema_gst_broadcast.sql preserving all 46 existing migrations and atomic RPCs. Define canonical public.menu_items, public.rider_locations with RLS, invoice_sequences + next_fy_invoice_number() + tr_orders_assign_invoice_number, GSTIN/FSSAI/SAC 996331 columns & checks, settle_rider_handover_atomic (strict delivery_payment_mode = 'cash'), update_delivery_order_progress (accepted status, rider_notes isolation, COD_PAYMENT_REQUIRED), and guarded realtime.send() broadcast triggers on orders and rider_locations. Never target production Supabase.
```

### `limra-api-engineer` (M1 Hono API & Sole `api/index.ts`)
```text
Using .agents/agents/limra-api-engineer.md:
Implement apps/api/ with Hono + @hono/zod-openapi covering all 17 route modules + /api/stock, /api/tables, /api/openapi.json, and 127.0.0.1:3001 local dev server. Mount via @hono/node-server getRequestListener(app.fetch) in api/index.ts as the sole function in api/ (removing api/index.js) and preserve /api/index?__route= normalization for vercel.json. Enforce raw-body Razorpay HMAC verification, 403 STAFF_OTP_LOGIN_FORBIDDEN, rider IDOR, 400 PAYMENT_CONFIRMATION_REQUIRED on Hold settlements, 400 COD_PAYMENT_REQUIRED, and 410 GENERIC_DB_PROXY_RETIRED on /api/db writes.
```

### `limra-pos-cashier-engineer` (M2 Admin & Cashier POS)
```text
Using .agents/agents/limra-pos-cashier-engineer.md and .agents/rules/01-architecture-boundaries.md:
Build apps/web/src/modules/admin/ (11-section Admin Panel, 18 Cashier RBAC toggles, Menu Hub URL text inputs, GST SAC 996331 export, #panel=stock, strict owner/admin/manager gate) and apps/web/src/modules/cashier/ (7-tab POS workstation, F1/F2 hotkeys, Hold-Bill Cash vs Online/UPI settlement modal with selectedMethod = null default and explicit payment_confirmed_by_cashier: true). Zero cross-module imports.
```

### `limra-storefront-table-engineer` (M2 Storefront & Table QR)
```text
Using .agents/agents/limra-storefront-table-engineer.md and .agents/AGENTS.md:
Build apps/web/src/modules/storefront/ (Blinkit-style Egra GPS picker, 5km/10km min-order banner, 4-tab Customer Account, Razorpay checkout without simulator, 6-stage DB Broadcast tracker, zero food_tea.png) and apps/web/src/modules/table-qr/ (zero-login browse vs ?table=1..19 multi-round ordering preserving the dynamic cross-selling recommendation system, plus strict owner/admin/manager auth on /table/qr-admin). Zero cross-module imports.
```

### `limra-delivery-stock-engineer` (M2 Delivery & Godown Stock)
```text
Using .agents/agents/limra-delivery-stock-engineer.md:
Build apps/web/src/modules/delivery/ (4-part structured address without raw [TAG:] leakage, Google Maps deep link + map, Accept Order, 1-tap GPS watchPosition sync to rider_locations, COD_PAYMENT_REQUIRED guard, doorstep Cash/UPI QR + 12-digit UTR, cash-only handover summary) and apps/web/src/modules/stock/ (Phase-1 /stock-user & #panel=stock Godown In/Out ledger, FIFO lot math, and strict RBAC cost/profit masking for data_user & cashier). Zero cross-module imports.
```

---

## 3. Release Gate Prompt (`limra-qa-release-gate`)

```text
Follow .agents/skills/run-limra-release-gate/SKILL.md and .agents/agents/limra-qa-release-gate.md:
1. Implement M3 regression Suites #63–#66 in backend/tests/ and register them in backend/tests/run-all.mjs (guarded by assertTestEnvironment()).
2. Run npm audit --audit-level=critical, npm run lint:boundaries, npm run typecheck, npm run build, and npm run cap:sync (BEFORE final npm test).
3. Run npm test (verify 66/66 suites pass).
4. Verify /browser smoke screenshots across /, /admin, /cashier, /delivery, /stock-user, and /table, ping ws://127.0.0.1:3000 thermal bridge, and validate Vercel Preview readiness (NEVER --prod).
```
