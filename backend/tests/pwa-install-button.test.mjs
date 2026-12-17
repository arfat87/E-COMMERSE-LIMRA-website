import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initPwaInstall, isRunningAsStandalone } from '../../frontend/src/lib/pwa-install.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

function createMockEnvironment({ standalone = false, initialDeferredPrompt = null } = {}) {
  const winListeners = new Map();
  const btnListeners = new Map();
  const mediaListeners = [];

  const classSet = new Set(['pwa-install-btn', 'hidden']);
  const attrs = new Map([['aria-hidden', 'true']]);

  const button = {
    id: 'install-btn',
    hidden: true,
    disabled: false,
    classList: {
      add: (...cls) => cls.forEach((c) => classSet.add(c)),
      remove: (...cls) => cls.forEach((c) => classSet.delete(c)),
      contains: (c) => classSet.has(c)
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    removeAttribute: (k) => attrs.delete(k),
    addEventListener: (type, fn) => {
      if (!btnListeners.has(type)) btnListeners.set(type, new Set());
      btnListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      btnListeners.get(type)?.delete(fn);
    },
    async click() {
      const fns = Array.from(btnListeners.get('click') || []);
      for (const fn of fns) {
        await fn({ currentTarget: button });
      }
    }
  };

  const win = {
    __deferredPwaPrompt: initialDeferredPrompt,
    __pwaInstallInitialized: false,
    navigator: { standalone: false },
    matchMedia: (query) => ({
      matches: standalone && query.includes('standalone'),
      addEventListener: (_type, fn) => mediaListeners.push(fn),
      removeEventListener: (_type, fn) => {
        const idx = mediaListeners.indexOf(fn);
        if (idx >= 0) mediaListeners.splice(idx, 1);
      }
    }),
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent: (type, eventObj = {}) => {
      const fns = Array.from(winListeners.get(type) || []);
      for (const fn of fns) fn(eventObj);
    }
  };

  const doc = {
    getElementById: (id) => (id === 'install-btn' ? button : null)
  };

  return { win, doc, button, mediaListeners };
}

function createMockBeforeInstallPromptEvent(outcome = 'accepted') {
  let prevented = false;
  let promptCalls = 0;
  return {
    get defaultPrevented() { return prevented; },
    get promptCalls() { return promptCalls; },
    preventDefault() { prevented = true; },
    async prompt() { promptCalls += 1; },
    userChoice: Promise.resolve({ outcome, platform: 'web' })
  };
}

describe('PWA Install Button Integration & Lifecycle', () => {
  it('HTML templates include an initially hidden button with id="install-btn"', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'frontend/index.html'), 'utf8');
    const adminHtml = fs.readFileSync(path.join(ROOT_DIR, 'frontend/admin.html'), 'utf8');

    const indexBtnMatch = indexHtml.match(/<button[^>]*id="install-btn"[^>]*>/i);
    assert.ok(indexBtnMatch, 'frontend/index.html must contain button with id="install-btn"');
    assert.ok(/\bhidden\b/.test(indexBtnMatch[0]), 'index.html #install-btn must be initially hidden');

    const adminBtnMatch = adminHtml.match(/<button[^>]*id="install-btn"[^>]*>/i);
    assert.ok(adminBtnMatch, 'frontend/admin.html must contain button with id="install-btn"');
    assert.ok(/\bhidden\b/.test(adminBtnMatch[0]), 'admin.html #install-btn must be initially hidden');
  });

  it('keeps #install-btn hidden initially, shows it on beforeinstallprompt, and hides it after accepted install', async () => {
    const { win, doc, button } = createMockEnvironment();
    let acceptedCount = 0;
    let appInstalledCount = 0;

    const ctrl = initPwaInstall({
      win,
      doc,
      onAccepted: () => { acceptedCount += 1; },
      onAppInstalled: () => { appInstalledCount += 1; }
    });

    assert.equal(button.hidden, true);
    assert.equal(button.classList.contains('hidden'), true);

    const promptEvent = createMockBeforeInstallPromptEvent('accepted');
    win.dispatchEvent('beforeinstallprompt', promptEvent);

    assert.equal(promptEvent.defaultPrevented, true, 'beforeinstallprompt must call preventDefault()');
    assert.equal(button.hidden, false, '#install-btn must become visible after beforeinstallprompt');
    assert.equal(button.classList.contains('hidden'), false);
    assert.equal(ctrl.getDeferredPrompt(), promptEvent);

    await button.click();

    assert.equal(promptEvent.promptCalls, 1, 'Clicking #install-btn must trigger native prompt()');
    assert.equal(acceptedCount, 1);
    assert.equal(button.hidden, true, '#install-btn must hide once prompt is accepted');
    assert.equal(button.classList.contains('hidden'), true);
    assert.equal(ctrl.getDeferredPrompt(), null);

    win.dispatchEvent('appinstalled', {});
    assert.equal(appInstalledCount, 1);
    assert.equal(button.hidden, true);

    ctrl.destroy();
  });

  it('hides #install-btn when the user dismisses the install prompt', async () => {
    const { win, doc, button } = createMockEnvironment();
    let dismissedCount = 0;

    const ctrl = initPwaInstall({
      win,
      doc,
      onDismissed: () => { dismissedCount += 1; }
    });

    const promptEvent = createMockBeforeInstallPromptEvent('dismissed');
    win.dispatchEvent('beforeinstallprompt', promptEvent);
    assert.equal(button.hidden, false);

    await button.click();

    assert.equal(promptEvent.promptCalls, 1);
    assert.equal(dismissedCount, 1);
    assert.equal(button.hidden, true, '#install-btn must hide when prompt is dismissed');
    assert.equal(button.classList.contains('hidden'), true);
    assert.equal(ctrl.getDeferredPrompt(), null);

    ctrl.destroy();
  });

  it('hides #install-btn when appinstalled fires externally (e.g. browser address bar install)', () => {
    const { win, doc, button } = createMockEnvironment();
    const ctrl = initPwaInstall({ win, doc });

    const promptEvent = createMockBeforeInstallPromptEvent('accepted');
    win.dispatchEvent('beforeinstallprompt', promptEvent);
    assert.equal(button.hidden, false);

    win.dispatchEvent('appinstalled', {});
    assert.equal(button.hidden, true);
    assert.equal(button.classList.contains('hidden'), true);
    assert.equal(ctrl.getDeferredPrompt(), null);

    ctrl.destroy();
  });

  it('consumes an early-captured window.__deferredPwaPrompt on init', () => {
    const earlyEvent = createMockBeforeInstallPromptEvent('accepted');
    const { win, doc, button } = createMockEnvironment({ initialDeferredPrompt: earlyEvent });

    const ctrl = initPwaInstall({ win, doc });
    assert.equal(button.hidden, false, '#install-btn must reveal if beforeinstallprompt fired before module init');
    assert.equal(ctrl.getDeferredPrompt(), earlyEvent);
    assert.equal(win.__deferredPwaPrompt, null);

    ctrl.destroy();
  });

  it('keeps #install-btn hidden when already running in standalone mode', () => {
    const { win, doc, button } = createMockEnvironment({ standalone: true });
    assert.equal(isRunningAsStandalone(win), true);

    const ctrl = initPwaInstall({ win, doc });
    const promptEvent = createMockBeforeInstallPromptEvent('accepted');
    win.dispatchEvent('beforeinstallprompt', promptEvent);

    assert.equal(button.hidden, true);
    assert.equal(button.classList.contains('hidden'), true);

    ctrl.destroy();
  });
});
