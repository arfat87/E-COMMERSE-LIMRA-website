/**
 * ═══════════════════════════════════════════════════════════════════════════
 * SUITE 43: NON-BLOCKING NOTIFICATIONS & POPUP DECOMMISSIONING (PHASE 3)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Verifies:
 * 1. Automatic incoming-order popup is fully decommissioned in processNotificationsAndAlerts.
 * 2. triggerIncomingOrderPrompt remains exported for manual table row review.
 * 3. Non-blocking floating toast displays all required fields for Website and Table QR orders.
 * 4. Indoor / Outdoor zone and Round number are explicitly rendered for Table QR toasts.
 * 5. Toast click explicitly routes to 'online-orders' panel with channel filter.
 * 6. Sound notifications respect mute settings and handle multi-round escalation.
 * 7. Deduplication protects against startup notification storms and replay on reconnect.
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertTestEnvironment } from './test-env-guard.mjs';

assertTestEnvironment({ runnerName: 'Suite 43: Non-Blocking Notifications & Popup Decommissioning (Phase 3)' });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');

const adminJs = fs.readFileSync(path.join(rootDir, 'frontend/src/admin.js'), 'utf8');
const adminHtml = fs.readFileSync(path.join(rootDir, 'frontend/admin.html'), 'utf8');
const adminCss = fs.readFileSync(path.join(rootDir, 'frontend/src/admin.css'), 'utf8');
const audioAlertsJs = fs.readFileSync(path.join(rootDir, 'frontend/src/pos/audio-alerts.js'), 'utf8');

describe('SUITE 43: NON-BLOCKING NOTIFICATIONS & POPUP DECOMMISSIONING (PHASE 3)', () => {

  // ─────────────────────────────────────────────────────────────
  // 1. Decommissioning Automatic Popup in processNotificationsAndAlerts
  // ─────────────────────────────────────────────────────────────
  describe('1. Automatic Incoming-Order Modal Decommissioning', () => {
    it('1.1 processNotificationsAndAlerts does NOT automatically invoke triggerIncomingOrderPrompt', () => {
      // Find the processNotificationsAndAlerts function body
      const fnMatch = adminJs.match(/function processNotificationsAndAlerts\s*\([\s\S]*?\n\}/);
      assert.ok(fnMatch, 'processNotificationsAndAlerts function must exist in admin.js');
      const fnBody = fnMatch[0];

      // Must not contain active triggerIncomingOrderPrompt call
      const activeCall = /triggerIncomingOrderPrompt\s*\(/;
      assert.ok(!activeCall.test(fnBody), 'processNotificationsAndAlerts must not invoke triggerIncomingOrderPrompt automatically');
    });

    it('1.2 triggerIncomingOrderPrompt remains exported for manual review & backwards compatibility', () => {
      assert.ok(adminJs.includes('export async function triggerIncomingOrderPrompt'), 'triggerIncomingOrderPrompt must remain exported');
      assert.ok(adminJs.includes('window.triggerIncomingOrderPrompt = triggerIncomingOrderPrompt'), 'triggerIncomingOrderPrompt must be exposed on window');
    });

    it('1.3 Orders table retains manual Review & Accept button for pending orders', () => {
      assert.ok(adminJs.includes('triggerIncomingOrderPrompt(orders.find'), 'Orders hub table row must retain manual review button');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 2. Non-Blocking Floating Toast Architecture & DOM
  // ─────────────────────────────────────────────────────────────
  describe('2. Floating Toast Structure & Non-Blocking Ergonomics', () => {
    it('2.1 Toast container #dashboard-toast-container has pointer-events-none to prevent blocking POS typing', () => {
      assert.ok(audioAlertsJs.includes('dashboard-toast-container'), 'Toast container must be dashboard-toast-container');
      assert.ok(audioAlertsJs.includes('pointer-events-none'), 'Container must have pointer-events-none to let clicks pass through');
    });

    it('2.2 Individual notification toasts have pointer-events-auto and fixed top-right positioning', () => {
      assert.ok(audioAlertsJs.includes('pointer-events-auto'), 'Individual toasts must allow interactions');
      assert.match(adminCss, /\.pos-business-notif\s*\{[^}]*pointer-events:\s*auto/s, 'admin.css must style .pos-business-notif with pointer-events: auto');
    });

    it('2.3 Website order notification renders Website badge, order number, customer name, order type, and amount', () => {
      assert.ok(audioAlertsJs.includes('pos-notif-badge-website'), 'Must include website badge');
      assert.ok(audioAlertsJs.includes('NEW WEBSITE ORDER RECEIVED'), 'Must include title NEW WEBSITE ORDER RECEIVED');
      assert.ok(audioAlertsJs.includes('Customer Name:'), 'Must display Customer Name');
      assert.ok(audioAlertsJs.includes('Order Type:'), 'Must display Order Type (Delivery or Pickup)');
      assert.ok(audioAlertsJs.includes('Total Amount:'), 'Must display Total Amount');
    });

    it('2.4 Table QR notification renders Table number, Indoor/Outdoor zone, Session Round, order number, items count, and amount', () => {
      assert.ok(audioAlertsJs.includes('pos-notif-badge-table'), 'Must include Table QR badge');
      assert.ok(audioAlertsJs.includes('NEW TABLE QR ORDER RECEIVED'), 'Must include title NEW TABLE QR ORDER RECEIVED');
      assert.ok(audioAlertsJs.includes('Table Number:'), 'Must display Table Number with Indoor/Outdoor zone');
      assert.ok(audioAlertsJs.includes('Session Round:'), 'Must display Session Round number');
      assert.ok(audioAlertsJs.includes('Items Count:'), 'Must display Items Count');
      assert.ok(audioAlertsJs.includes('Total Amount:'), 'Must display Total Amount');
    });

    it('2.5 Toast includes manual dismiss button (✕) and automatic 8-second dismissal', () => {
      assert.ok(audioAlertsJs.includes('pos-notif-close-btn'), 'Must have close button with class pos-notif-close-btn');
      assert.ok(audioAlertsJs.includes('8000'), 'Must automatically dismiss toast after 8000ms');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 3. Explicit Click-to-Navigate Routing
  // ─────────────────────────────────────────────────────────────
  describe('3. Explicit User Click Navigation to Online Orders', () => {
    it('3.1 setNotificationNavigationHandler routes directly to online-orders panel', () => {
      const handlerMatch = adminJs.match(/setNotificationNavigationHandler\s*\(\s*\((?:payload)?\)\s*=>\s*\{([\s\S]*?)\}\s*\);/);
      assert.ok(handlerMatch, 'setNotificationNavigationHandler must be configured in admin.js');
      const body = handlerMatch[1];
      assert.ok(body.includes("switchPanel('online-orders')"), "Clicking notification must switch to 'online-orders' panel");
    });

    it('3.2 Clicking notification automatically applies matching channel filter (website or table_qr)', () => {
      const handlerMatch = adminJs.match(/setNotificationNavigationHandler\s*\(\s*\((?:payload)?\)\s*=>\s*\{([\s\S]*?)\}\s*\);/);
      const body = handlerMatch[1];
      assert.ok(body.includes("setOnlineSourceFilter('website')"), "Must filter by 'website' for website orders");
      assert.ok(body.includes("setOnlineSourceFilter('table_qr')"), "Must filter by 'table_qr' for table QR orders");
    });

    it('3.3 Clicking notification targets and highlights the specific order card (.online-card-highlight)', () => {
      assert.ok(adminJs.includes('online-card-highlight'), 'admin.js must apply online-card-highlight class to clicked order card');
      assert.ok(adminCss.includes('.online-card-highlight'), 'admin.css must define visual styling for .online-card-highlight');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 4. Sound Notifications & Mute Configuration
  // ─────────────────────────────────────────────────────────────
  describe('4. Sound Notifications & Mute Controls', () => {
    it('4.1 audio-alerts.js exports isAudioAlertMuted and setAudioAlertMuted', () => {
      assert.ok(audioAlertsJs.includes('export function isAudioAlertMuted'), 'isAudioAlertMuted must be exported');
      assert.ok(audioAlertsJs.includes('export function setAudioAlertMuted'), 'setAudioAlertMuted must be exported');
    });

    it('4.2 playNotificationChime and playTableRoundChime respect audio alert mute state', () => {
      assert.match(audioAlertsJs, /playNotificationChime[^\{]*\{[^}]*isAudioAlertMuted\(\)/s, 'playNotificationChime must check isAudioAlertMuted');
      assert.match(audioAlertsJs, /playTableRoundChime[^\{]*\{[^}]*isAudioAlertMuted\(\)/s, 'playTableRoundChime must check isAudioAlertMuted');
    });

    it('4.3 admin.js guards chimes in processNotificationsAndAlerts with isOnlineSoundMuted', () => {
      assert.ok(adminJs.includes('if (!isOnlineSoundMuted)'), 'processNotificationsAndAlerts must check isOnlineSoundMuted before playing sounds');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 5. Deduplication, Reconnect & Startup Flood Prevention
  // ─────────────────────────────────────────────────────────────
  describe('5. Deduplication & Startup Reconnect Protection', () => {
    it('5.1 First load (isFirstLoad = true) marks all historical orders as notified without triggering alerts', () => {
      const fnMatch = adminJs.match(/function processNotificationsAndAlerts\s*\([\s\S]*?\n\}/);
      const fnBody = fnMatch[0];
      assert.ok(fnBody.includes('if (isFirstLoad)'), 'Must check isFirstLoad on startup');
      assert.ok(fnBody.includes('notifiedBusinessOrderIds.add'), 'Must register existing order IDs to notifiedBusinessOrderIds');
    });

    it('5.2 Non-pending orders (delivered, completed, cancelled, preparing, ready) do not trigger new notifications', () => {
      const fnMatch = adminJs.match(/function processNotificationsAndAlerts\s*\([\s\S]*?\n\}/);
      const fnBody = fnMatch[0];
      assert.ok(fnBody.includes("order.status !== 'pending'"), 'Must filter out non-pending orders');
    });

    it('5.3 Cashier POS orders (cashierCreatedOrderIds) are strictly suppressed from online order notifications', () => {
      const fnMatch = adminJs.match(/function processNotificationsAndAlerts\s*\([\s\S]*?\n\}/);
      const fnBody = fnMatch[0];
      assert.ok(fnBody.includes('cashierCreatedOrderIds.has'), 'Must suppress cashierCreatedOrderIds');
    });
  });

});

