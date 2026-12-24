import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.js';
import { flushOutbox, recoverInflightOutbox } from './core/offline-db.js';
import './core/styles.css';

async function bootstrapOfflineAndPwa(): Promise<void> {
  try {
    await recoverInflightOutbox();
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      flushOutbox().catch(() => {});
    }
  } catch {
    // Non-fatal offline DB boot fallback
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => {
      flushOutbox().catch(() => {});
    });

    if ('serviceWorker' in navigator && import.meta.env.PROD) {
      window.addEventListener('load', () => {
        navigator.serviceWorker
          .register('/sw.js')
          .then(() => navigator.serviceWorker.ready)
          .then((reg) => {
            if (reg?.active) {
              const urls = Array.from(
                document.querySelectorAll('script[src], link[rel="stylesheet"][href]'),
              )
                .map((el) => el.getAttribute('src') || el.getAttribute('href'))
                .filter((u): u is string => Boolean(u));
              reg.active.postMessage({ type: 'CACHE_URLS', urls });
            }
          })
          .catch(() => {});
      });
    }
  }
}

void bootstrapOfflineAndPwa();

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
