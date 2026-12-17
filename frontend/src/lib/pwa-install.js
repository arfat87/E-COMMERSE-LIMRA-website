/**
 * Progressive Web App (PWA) Install Controller
 *
 * Captures the browser's `beforeinstallprompt` event, reveals `#install-btn`
 * (which starts hidden), triggers the native install prompt when clicked, and
 * hides the button once the app is installed or the prompt is dismissed.
 */

export function isRunningAsStandalone(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return false;
  try {
    if (typeof win.matchMedia === 'function') {
      if (win.matchMedia('(display-mode: standalone)').matches) return true;
      if (win.matchMedia('(display-mode: window-controls-overlay)').matches) return true;
    }
    if (win.navigator && win.navigator.standalone === true) return true;
  } catch {
    // Ignore matchMedia errors in restricted environments
  }
  return false;
}

export function initPwaInstall(options = {}) {
  const {
    buttonId = 'install-btn',
    hiddenClasses = ['hidden'],
    win = typeof window !== 'undefined' ? window : null,
    doc = typeof document !== 'undefined' ? document : null,
    onPromptShown = null,
    onAccepted = null,
    onDismissed = null,
    onAppInstalled = null
  } = options;

  if (!win || !doc) {
    return null;
  }

  const installBtn = doc.getElementById(buttonId);
  if (!installBtn) {
    return null;
  }

  const hideClasses = Array.isArray(hiddenClasses) ? hiddenClasses : [hiddenClasses];
  let deferredPrompt = null;
  let isPrompting = false;

  function hideInstallButton() {
    installBtn.hidden = true;
    installBtn.setAttribute('aria-hidden', 'true');
    for (const cls of hideClasses) {
      if (cls) installBtn.classList.add(cls);
    }
  }

  function showInstallButton() {
    if (isRunningAsStandalone(win)) {
      hideInstallButton();
      return;
    }
    installBtn.hidden = false;
    installBtn.removeAttribute('aria-hidden');
    for (const cls of hideClasses) {
      if (cls) installBtn.classList.remove(cls);
    }
  }

  // Ensure button is initially hidden until beforeinstallprompt fires
  hideInstallButton();

  // If already installed / running as standalone PWA, keep hidden
  if (isRunningAsStandalone(win)) {
    win.__pwaInstallInitialized = true;
    win.__deferredPwaPrompt = null;
    return {
      show: showInstallButton,
      hide: hideInstallButton,
      getDeferredPrompt: () => null,
      destroy: () => {}
    };
  }

  function handleBeforeInstallPrompt(event) {
    if (isRunningAsStandalone(win)) {
      hideInstallButton();
      return;
    }
    // Prevent the default mini-infobar so we can trigger the prompt from #install-btn
    if (typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    deferredPrompt = event;
    showInstallButton();
    if (typeof onPromptShown === 'function') {
      onPromptShown(event);
    }
  }

  async function handleInstallClick() {
    if (isPrompting) return;
    if (!deferredPrompt) {
      hideInstallButton();
      return;
    }

    const promptEvent = deferredPrompt;
    deferredPrompt = null;
    win.__deferredPwaPrompt = null;
    isPrompting = true;
    installBtn.disabled = true;

    try {
      if (typeof promptEvent.prompt === 'function') {
        await promptEvent.prompt();
      }
      const choiceResult = promptEvent.userChoice ? await promptEvent.userChoice : null;

      // Hide the install button whether the user accepted or dismissed the prompt
      hideInstallButton();

      if (choiceResult?.outcome === 'accepted') {
        if (typeof onAccepted === 'function') onAccepted(choiceResult);
      } else {
        if (typeof onDismissed === 'function') onDismissed(choiceResult);
      }
    } catch (err) {
      console.warn('[PWA] Install prompt failed:', err);
      hideInstallButton();
    } finally {
      isPrompting = false;
      installBtn.disabled = false;
    }
  }

  function handleAppInstalled(event) {
    deferredPrompt = null;
    win.__deferredPwaPrompt = null;
    hideInstallButton();
    if (typeof onAppInstalled === 'function') {
      onAppInstalled(event);
    }
  }

  let standaloneMediaQuery = null;
  function handleDisplayModeChange(e) {
    if (e?.matches) {
      deferredPrompt = null;
      win.__deferredPwaPrompt = null;
      hideInstallButton();
    }
  }

  win.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
  win.addEventListener('appinstalled', handleAppInstalled);
  installBtn.addEventListener('click', handleInstallClick);

  try {
    if (typeof win.matchMedia === 'function') {
      standaloneMediaQuery = win.matchMedia('(display-mode: standalone)');
      if (typeof standaloneMediaQuery?.addEventListener === 'function') {
        standaloneMediaQuery.addEventListener('change', handleDisplayModeChange);
      }
    }
  } catch {
    // Ignore unsupported matchMedia listeners
  }

  win.__pwaInstallInitialized = true;

  // Consume any beforeinstallprompt event captured before this module loaded
  if (win.__deferredPwaPrompt) {
    const earlyEvent = win.__deferredPwaPrompt;
    win.__deferredPwaPrompt = null;
    deferredPrompt = earlyEvent;
    showInstallButton();
    if (typeof onPromptShown === 'function') {
      onPromptShown(earlyEvent);
    }
  }

  function destroy() {
    win.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    win.removeEventListener('appinstalled', handleAppInstalled);
    installBtn.removeEventListener('click', handleInstallClick);
    if (standaloneMediaQuery && typeof standaloneMediaQuery.removeEventListener === 'function') {
      standaloneMediaQuery.removeEventListener('change', handleDisplayModeChange);
    }
  }

  return {
    show: showInstallButton,
    hide: hideInstallButton,
    getDeferredPrompt: () => deferredPrompt,
    destroy
  };
}
