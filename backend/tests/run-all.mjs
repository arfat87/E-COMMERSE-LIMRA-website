/**
 * LIMRA RESTAURANT — MASTER TEST RUNNER
 * 
 * Runs the entire test suite across all subsystems:
 * 1. Stock FIFO Engine & Inventory Accounting
 * 2. API Security & RBAC Enforcement
 * 3. Payment Gateway HMAC Security & Signatures
 * 4. Transaction Integrity, Idempotency & Concurrency
 * 5. Table Sessions & Notification Deduplication
 * 6. Thermal Printing, KOT Sequencing & Printer Queue
 * 7. Offline-First IndexedDB Sync & Network Resiliency
 * 8. Billing, Item-Level GST & State Transitions
 * 9. Supabase Egress, Caching & Performance
 * 10. Deployment, Multi-Platform Builds & Operational Reliability
 * 11. Settings Interface & Hub Integrity
 * 12. Close Orders Historical Queries & Pagination
 * 13. Held Orders Cash/UPI Payment Selection & Settlement
 * 14. GST Date-Range Filtering & Report Compliance
 * 15. Table Management, Deferred Bill & Settle Workflow
 * 16. Unified Bill Management & Deferred Payment System
 * 17. Testing Security & Database Isolation
 * 18. Notification System Optimization & Strict Event Filtering
 */

import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertTestEnvironment } from "./test-env-guard.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../../");

// -----------------------------------------------------------------------------
// STEP 0: MANDATORY TESTING SECURITY & PRODUCTION ENVIRONMENT ASSERTION
// -----------------------------------------------------------------------------
assertTestEnvironment({ runnerName: "Master Test Runner (run-all.mjs)" });

console.log("\n========================================================");
console.log("   🍽️  LIMRA RESTAURANT — COMPREHENSIVE TEST SUITE");
console.log("========================================================\n");

const TEST_STEPS = [
  { name: "1. FIFO Inventory Accounting Engine", cmd: "node frontend/src/stock/stock-engine.test.mjs" },
  { name: "2. Security & RBAC Enforcement", cmd: "node backend/tests/security.test.mjs" },
  { name: "3. Razorpay Payment Security & Signatures", cmd: "node backend/tests/payment-security.test.mjs" },
  { name: "4. Transaction Integrity & Idempotency", cmd: "node backend/tests/transaction-integrity.test.mjs" },
  { name: "5. Table Session Lifecycle & Notifications", cmd: "node backend/tests/table-session.test.mjs" },
  { name: "6. Thermal Printing & KOT Sequencing", cmd: "node backend/tests/thermal-printing.test.mjs" },
  { name: "7. Offline-First Sync & IndexedDB Resilience", cmd: "node backend/tests/offline-sync.test.mjs" },
  { name: "8. Billing, GST Math & State Integrity", cmd: "node backend/tests/billing-and-state-integrity.test.mjs" },
  { name: "9. Egress Optimization & Cache Performance", cmd: "node backend/tests/egress-and-performance.test.mjs" },
  { name: "10. Deployment & Operational Reliability", cmd: "node backend/tests/deployment-and-reliability.test.mjs" },
  { name: "11. Settings Interface & Hub Integrity", cmd: "node backend/tests/settings-interface.test.mjs" },
  { name: "12. Close Orders Historical Queries & Pagination", cmd: "node backend/tests/close-orders-historical.test.mjs" },
  { name: "13. Held Orders Cash/UPI Payment Selection & Settlement", cmd: "node backend/tests/hold-orders-payment.test.mjs" },
  { name: "14. GST Date-Range Filtering & Report Compliance", cmd: "node backend/tests/gst-date-filtering.test.mjs" },
  { name: "15. Table Management, Deferred Bill & Settle Workflow", cmd: "node backend/tests/table-management-deferred-bill.test.mjs" },
  { name: "16. Unified Bill Management & Deferred Payment System", cmd: "node backend/tests/unified-bill-management.test.mjs" },
  { name: "17. Testing Security & Database Isolation", cmd: "node backend/tests/testing-security.test.mjs" },
  { name: "18. Notification System Optimization & Strict Event Filtering", cmd: "node backend/tests/notification-system.test.mjs" },
  { name: "19. Table, Bill, Close, Occupied & Status Lifecycle", cmd: "node backend/tests/table-bill-close-occupied.test.mjs" },
  { name: "20. Scoped order_items Polling & Active-Panel Rendering (Task 1.1)", cmd: "node backend/tests/order-items-polling-and-rendering.test.mjs" },
  { name: "21. Table Cancellation, Atomic Settlement & F1 Hotkey (Task 1.2)", cmd: "node backend/tests/task-1-2-cancel-settle-f1.test.mjs" },
  { name: "22. Auditable Closed-Order Void & Amendment (Task 1.3)", cmd: "node backend/tests/task-1-3-void-amend-closed-orders.test.mjs" },
  { name: "23. POS Cart Space, Popovers, Compact Tiles & Order Detail Drawer (Task 2.1)", cmd: "node backend/tests/task-2-1-pos-cart-and-drawer.test.mjs" },
  { name: "24. POS Combos, Promo Coupons & Customer Autocomplete (Task 2.2)", cmd: "node backend/tests/task-2-2-combos-coupons-customer-autocomplete.test.mjs" },
  { name: "25. Table Transfer, Table Swap & Three-State Floor Plan (Task 2.3)", cmd: "node backend/tests/task-2-3-table-transfer-swap-floor-plan.test.mjs" },
  { name: "26. Sidebar Navigation Redesign & Persistent Header (Task 3.1)", cmd: "node --test backend/tests/task-3-1-sidebar-navigation-header.test.mjs" },
  { name: "27. Unified Design System Tokens & Touch Ergonomics (Task 3.2)", cmd: "node --test backend/tests/task-3-2-design-system-tokens.test.mjs" },
  { name: "28. Kitchen Display System Upgrade & Batch Production Tally (Task 4.1)", cmd: "node --test backend/tests/task-4-1-kds-upgrade.test.mjs" },
  { name: "29. Database-Backed Staff RBAC & Permissions (Task 4.2)", cmd: "node --test backend/tests/task-4-2-staff-rbac.test.mjs" },
  { name: "30. Safe Removal of Legacy Stock Manager (Task 4.3)", cmd: "node --test backend/tests/task-4-3-stock-manager-purge.test.mjs" },
  { name: "31. Normalized Financial & Order Lifecycle Data (Task 5.1)", cmd: "node --test backend/tests/task-5-1-normalize-financial-orders.test.mjs" },
  { name: "32. Reliable Offline Mutation Queuing for POS (Task 5.2)", cmd: "node --test backend/tests/task-5-2-offline-mutation-queue.test.mjs" },
  { name: "33. Domain ES Modules Architecture for POS Frontend (Task 6.1)", cmd: "node --test backend/tests/task-6-1-modular-pos-architecture.test.mjs" },
  { name: "34. Complete Menu Management — Edit, Delete, Optimization & Immutability", cmd: "node --test test/menu-management.test.js" },
  { name: "35. Universal Direct Silent Thermal Printing (TVS 3200)", cmd: "node --test backend/tests/thermal-silent-printing.test.mjs" },
  { name: "36. Printing Workflow & Navigation Performance Optimization", cmd: "node --test backend/tests/printing-and-navigation-optimization.test.mjs" },
  { name: "37. POS Hold → Close + Bill Dual Visibility & Payment Lifecycle Repair", cmd: "node --test backend/tests/hold-bill-close-lifecycle.test.mjs" },
  { name: "38. Phase 3 Close & Settle Historical Orders Repair", cmd: "node --test backend/tests/close-orders-repair-phase3.test.mjs" },
  { name: "39. Phase 4 Offline Sync Failed Queue Recovery & Reconciliation", cmd: "node --test backend/tests/offline-sync-recovery-phase4.test.mjs" },
  { name: "40. Targeted Auto-Redirect Removal & Navigation State Preservation", cmd: "node --test backend/tests/workflow-navigation-state.test.mjs" },
  { name: "41. Online Order Source Classification & Lifecycle Foundation", cmd: "node backend/tests/online-order-source-classification.test.mjs" },
  { name: "42. Online Order Sidebar Navigation & Dashboard UI (Phase 2)", cmd: "node backend/tests/online-orders-ui-dashboard.test.mjs" },
  { name: "43. Non-Blocking Notifications & Popup Decommissioning (Phase 3)", cmd: "node --test backend/tests/non-blocking-notifications-phase3.test.mjs" },
  { name: "44. Realtime Online Order Engine & Dynamic Dispatch (Phase 4)", cmd: "node --test backend/tests/realtime-online-orders-engine-phase4.test.mjs" },
  { name: "45. Order Management Actions & POS Workstation Integration (Phase 5)", cmd: "node --test backend/tests/order-management-actions-phase5.test.mjs" },
  { name: "46. Order Detail Drawer & Advanced Management (Phase 6)", cmd: "node --test backend/tests/order-detail-drawer-phase6.test.mjs" },
  { name: "47. Online Orders Security, Permissions & Offline Safety (Phase 7)", cmd: "node --test backend/tests/online-orders-security-phase7.test.mjs" },
  { name: "48. Online Orders E2E Integration & Release Readiness (Phase 8)", cmd: "node --test backend/tests/online-orders-e2e-phase8.test.mjs" },
  { name: "49. POS Professional Upgrade Suite (9 Requirements)", cmd: "node --test backend/tests/pos-professional-upgrade.test.mjs" },
  { name: "50. Phase 1 Database, RBAC Toggles, Delivery Auto-Routing & Customer Profile Foundation", cmd: "node --test backend/tests/phase1-database-security-foundation.test.mjs" },
  { name: "51. Phase 2 Offline Billing Reload Persistence & Service Worker Bundle Precaching", cmd: "node --test backend/tests/phase2-offline-reload-and-sw.test.mjs" },
  { name: "52. Phase 3 Website Phone/Email Login Fix, Editable Account & Blinkit Google Maps Gate", cmd: "node --test backend/tests/phase3-website-login-account-maps.test.mjs" },
  { name: "53. Phase 4 Master Admin Controls & Dedicated Role Portals (Cashier/Waiter/Delivery/Kitchen/Stock)", cmd: "node --test backend/tests/phase4-master-access-role-portals.test.mjs" },
  { name: "54. Phase 5 Multi-Platform Packaging (PWA / Electron / Android) & Printer Sync", cmd: "node --test backend/tests/phase5-multiplatform-packaging.test.mjs" },
  { name: "55. Phase 6 Full E2E QA, Waiter/Kitchen Actions, Packaged API Base & Regression Suite", cmd: "node --test backend/tests/phase6-e2e-qa-regression.test.mjs" },
  { name: "56. PGRST204 Fallback, Sync-Before-Settle & Offline Queue Recovery", cmd: "node --test backend/tests/pgrst204-sync-settle.test.mjs" },
  { name: "57. QA Architecture Verification — 5 Portals & Customer Website", cmd: "node --test backend/tests/architecture-5-portals-verification.test.mjs" },
  { name: "58. Alerts Email Engine, POS Heartbeat & Unaccepted Order Watchdog", cmd: "node --test backend/tests/alerts-email-and-watchdog.test.mjs" },
  { name: "59. Automated Low-Stock Email Trigger, Cooldown & Daily Digest", cmd: "node --test backend/tests/low-stock-email-trigger.test.mjs" },
  { name: "60. 16 Granular Cashier RBAC Toggles, Guardrails & Live Realtime Sync", cmd: "node --test backend/tests/cashier-granular-rbac-live.test.mjs" },
  { name: "61. Smart Phone Auth (OTP + Password) & Delivery Accept + Live Rider GPS", cmd: "node --test backend/tests/smart-phone-auth-and-delivery-gps.test.mjs" },
  { name: "62. Distance Delivery Pricing (₹10/km + Late-Night IST) & Admin Website Media", cmd: "node --test backend/tests/delivery-pricing-and-website-media.test.mjs" },
  { name: "63. M3 Hold-Bill Cash vs Online/UPI Settlement Gate", cmd: "node --test backend/tests/m3-hold-cash-online-gate.test.mjs" },
  { name: "64. M3 Stock Godown Ledger, FIFO & RBAC Cost Masking", cmd: "node --test backend/tests/m3-stock-godown-rbac-masking.test.mjs" },
  { name: "65. M3 DB Broadcast Migration, Rider GPS, IDOR & Security Gates", cmd: "node --test backend/tests/m3-db-broadcast-rider-gps.test.mjs" },
  { name: "66. M3 Indian GST Rule 46 FY Invoice, SAC 996331 & Receipts", cmd: "node --test backend/tests/m3-gst-invoice-rule46.test.mjs" },
  { name: "67. M4 Admin Super CMS, Blog/Letters & Multi-Panel Controls", cmd: "node --test backend/tests/m4-admin-super-cms-and-panel-controls.test.mjs" },
  { name: "68. M5 Catalog Sentinel Guard, Missing-Item Placeholder & Table Preservation", cmd: "node --test backend/tests/suite-68-catalog-sentinel.test.mjs" },
  { name: "69. M5 Redis LRU Fallback, Distributed Rate Limit, Compression & Pagination", cmd: "node --test backend/tests/suite-69-redis-ratelimit-pagination.test.mjs" },
  { name: "70. M5 Argon2id Hashing, Security Headers & Secret Isolation", cmd: "node --test backend/tests/suite-70-argon2-headers-secrets.test.mjs" },
  { name: "71. M5 Circuit Breaker, Idempotency, Background Jobs & Delivery Controls", cmd: "node --test backend/tests/suite-71-circuit-breaker-idempotency-jobs.test.mjs" },
  { name: "72. M5 Telemetry, Redacting Logger, Timeouts & Health P95", cmd: "node --test backend/tests/suite-72-telemetry-timeouts-p95.test.mjs" },
  { name: "73. M5 Gate 2 Challenger Idempotency Concurrency Regressions", cmd: "node --test backend/tests/suite-73-challenger-regressions.test.mjs" }
];

let allPassed = true;
const summary = [];

for (const step of TEST_STEPS) {
  console.log(`\n▶ Running ${step.name}...`);
  try {
    execSync(step.cmd, {
      cwd: ROOT_DIR,
      stdio: "inherit",
      env: {
        ...process.env,
        NODE_ENV: "test",
        LIMRA_TEST_ENV: "true"
      }
    });
    summary.push({ name: step.name, status: "PASSED" });
  } catch (err) {
    console.error(`❌ Suite Failed: ${step.name}`);
    summary.push({ name: step.name, status: "FAILED" });
    allPassed = false;
    break;
  }
}

console.log("\n========================================================");
console.log("           OVERALL TEST SUITE SUMMARY                   ");
console.log("========================================================");
for (const s of summary) {
  const icon = s.status === "PASSED" ? "✅" : "❌";
  console.log(`${icon} ${s.name}: ${s.status}`);
}
console.log("========================================================\n");

if (!allPassed) {
  process.exit(1);
} else {
  console.log("🎉 ALL LIMRA RESTAURANT TEST SUITES PASSED CLEANLY!\n");
}
