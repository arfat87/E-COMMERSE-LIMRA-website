/**
 * Resolves relative `/api/...` paths against an optional absolute backend origin
 * for packaged shells (Android/Capacitor). Leaves URLs relative on same-origin web.
 */
export function resolveApiUrl(url) {
  const raw = String(url || '');
  if (!raw.startsWith('/')) return raw;
  const override =
    (typeof globalThis !== 'undefined' && globalThis.__LIMRA_API_BASE_URL__) ||
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) ||
    '';
  const base = String(override).trim().replace(/\/+$/, '');
  return base ? `${base}${raw}` : raw;
}
