import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Database,
  RefreshCw,
  Server,
  ShieldAlert,
  Terminal,
} from 'lucide-react';
import { apiGet } from '../../core/api-client.js';
import { KpiGridSkeleton, TableSkeleton } from './AdminSkeletons.js';
import type { SystemHealthResponse } from './types.js';

export interface AdminSystemHealthSectionProps {
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function AdminSystemHealthSection({
  onToast,
}: AdminSystemHealthSectionProps): React.ReactElement {
  const [health, setHealth] = useState<SystemHealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [logLevelFilter, setLogLevelFilter] = useState<'all' | 'info' | 'warn' | 'error'>('all');

  const loadHealth = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGet<SystemHealthResponse>('/api/analytics', {
        query: { scope: 'health' },
      });
      setHealth(res || {});
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Unable to load system health telemetry.',
        'error',
      );
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  useEffect(() => {
    if (!autoRefresh) return undefined;
    const id = setInterval(() => {
      void loadHealth();
    }, 10_000);
    return () => clearInterval(id);
  }, [autoRefresh, loadHealth]);

  const globalStats = health?.telemetry?.global;
  const routeEntries = useMemo(
    () =>
      Object.entries(health?.telemetry?.routes || {}).sort(
        (a, b) => (b[1]?.p95 ?? 0) - (a[1]?.p95 ?? 0),
      ),
    [health],
  );

  const breakerList = useMemo(() => {
    const raw = health?.circuitBreakers;
    if (!raw) return [];
    if (Array.isArray(raw)) return raw;
    return Object.entries(raw).map(([name, val]) => ({ name, ...(val || {}) }));
  }, [health]);

  const filteredLogs = useMemo(() => {
    const list = health?.recentLogs || [];
    if (logLevelFilter === 'all') return list;
    return list.filter((l) => String(l.level || 'info').toLowerCase() === logLevelFilter);
  }, [health, logLevelFilter]);

  const redisMode = String(health?.redis?.mode || 'memory_lru');
  const redisHitRate = Number(health?.redis?.hitRate ?? 0);

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
        <div>
          <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#0c831f]" />
            System Health, P95/P99 Latency, Redis Cache &amp; Circuit Breakers
          </h3>
          <p className="text-xs text-slate-500">
            Live telemetry from `/api/analytics?scope=health` · Uptime:{' '}
            {health?.uptimeSec != null ? `${Math.floor(health.uptimeSec / 60)}m ${Math.floor(health.uptimeSec % 60)}s` : '—'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-700 font-bold cursor-pointer">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="accent-[#0c831f]"
            />
            Auto-Refresh (10s)
          </label>
          <button
            type="button"
            onClick={() => void loadHealth()}
            className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Latency & Redis KPI Grid */}
      {loading && !health ? (
        <KpiGridSkeleton count={4} />
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="bg-white border border-slate-200/80 rounded-xl p-5">
            <p className="text-[11px] font-bold uppercase text-slate-500">Global P50 / P95</p>
            <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
              {globalStats ? `${Math.round(globalStats.p50)} / ${Math.round(globalStats.p95)} ms` : '—'}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Samples: {globalStats?.count ?? 0}
            </p>
          </div>
          <div className="bg-white border border-slate-200/80 rounded-xl p-5">
            <p className="text-[11px] font-bold uppercase text-slate-500">Global P99 Latency</p>
            <p
              className={`text-2xl font-black mt-1 tabular-nums ${
                (globalStats?.p99 ?? 0) > 1500 ? 'text-red-600' : 'text-[#0c831f]'
              }`}
            >
              {globalStats ? `${Math.round(globalStats.p99)} ms` : '—'}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Error rate: {globalStats ? `${(globalStats.errorRate * 100).toFixed(2)}%` : '0%'}
            </p>
          </div>
          <div className="bg-white border border-slate-200/80 rounded-xl p-5">
            <p className="text-[11px] font-bold uppercase text-slate-500 flex items-center gap-1">
              <Database className="w-3.5 h-3.5 text-[#0c831f]" /> Redis Cache Mode
            </p>
            <p className="text-xl font-black text-slate-900 mt-1 uppercase">{redisMode}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Hits: {health?.redis?.hits ?? 0} · Misses: {health?.redis?.misses ?? 0}
            </p>
          </div>
          <div className="bg-white border border-slate-200/80 rounded-xl p-5">
            <p className="text-[11px] font-bold uppercase text-slate-500">Cache Hit Ratio</p>
            <p className="text-2xl font-black text-[#0c831f] mt-1 tabular-nums">
              {Number.isFinite(redisHitRate) ? `${(redisHitRate <= 1 ? redisHitRate * 100 : redisHitRate).toFixed(1)}%` : '0.0%'}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Active Breakers: {breakerList.length}
            </p>
          </div>
        </div>
      )}

      {/* Circuit Breakers */}
      <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-3">
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
          <ShieldAlert className="w-3.5 h-3.5 text-[#0c831f]" />
          External Dependency Circuit Breakers
        </h4>
        {breakerList.length === 0 ? (
          <p className="text-xs text-slate-500">
            All circuit breakers initialized in healthy standby (Razorpay, Upstash Redis, Resend Mailer).
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            {breakerList.map((cb) => {
              const st = String(cb.state || 'CLOSED').toUpperCase();
              const badgeCls =
                st === 'CLOSED'
                  ? 'bg-[#f0fdf4] text-[#0c831f] border-emerald-200'
                  : st === 'HALF_OPEN'
                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                    : 'bg-red-50 text-red-700 border-red-200';
              return (
                <div
                  key={cb.name}
                  className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex items-center justify-between gap-2"
                >
                  <div>
                    <p className="font-extrabold text-slate-900 uppercase">{cb.name}</p>
                    <p className="text-[11px] text-slate-500">
                      Failures: {cb.failures ?? 0}
                      {cb.failureThreshold ? ` / ${cb.failureThreshold}` : ''}
                    </p>
                  </div>
                  <span className={`px-2.5 py-1 rounded-full border text-[10px] font-black ${badgeCls}`}>
                    {st}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Per-Route Latency Table */}
      {loading && !health ? (
        <TableSkeleton rows={5} columns={6} />
      ) : (
        <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center gap-2">
            <Server className="w-4 h-4 text-[#0c831f]" />
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
              Per-Route Latency Percentiles ({routeEntries.length} routes)
            </h4>
          </div>
          <div className="overflow-x-auto max-h-80">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase sticky top-0">
                <tr>
                  <th className="px-4 py-2.5 font-bold">Route</th>
                  <th className="px-4 py-2.5 font-bold text-right">Requests</th>
                  <th className="px-4 py-2.5 font-bold text-right">P50</th>
                  <th className="px-4 py-2.5 font-bold text-right">P95</th>
                  <th className="px-4 py-2.5 font-bold text-right">P99</th>
                  <th className="px-4 py-2.5 font-bold text-right">Error %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {routeEntries.map(([route, stats]) => (
                  <tr key={route} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2 font-mono font-bold text-slate-900">{route}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-slate-700">{stats.count}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-slate-700">{Math.round(stats.p50)} ms</td>
                    <td className="px-4 py-2 text-right font-bold tabular-nums text-slate-900">
                      {Math.round(stats.p95)} ms
                    </td>
                    <td className="px-4 py-2 text-right font-bold tabular-nums text-slate-900">
                      {Math.round(stats.p99)} ms
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums text-slate-700">
                      {(Number(stats.errorRate || 0) * 100).toFixed(2)}%
                    </td>
                  </tr>
                ))}
                {routeEntries.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                      No API route samples recorded in this worker process yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Structured Log Viewer */}
      <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
            <Terminal className="w-3.5 h-3.5 text-[#0c831f]" />
            Structured Event &amp; Error Logs ({filteredLogs.length})
          </h4>
          <div className="flex gap-1 text-[11px]">
            {(['all', 'info', 'warn', 'error'] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => setLogLevelFilter(lvl)}
                className={`px-2.5 py-1 rounded-lg uppercase cursor-pointer transition-colors ${
                  logLevelFilter === lvl
                    ? 'bg-emerald-50/80 text-[#0c831f] font-semibold'
                    : 'text-slate-600 hover:bg-slate-100 font-medium'
                }`}
              >
                {lvl}
              </button>
            ))}
          </div>
        </div>
        <div className="max-h-80 overflow-y-auto divide-y divide-slate-800 bg-slate-900 text-slate-200 font-mono text-[11px]">
          {filteredLogs.map((lg, idx) => {
            const lvl = String(lg.level || 'info').toLowerCase();
            const lvlCls =
              lvl === 'error'
                ? 'text-red-400'
                : lvl === 'warn'
                  ? 'text-amber-400'
                  : 'text-emerald-400';
            return (
              <div key={`${lg.timestamp || idx}-${idx}`} className="px-4 py-2 flex flex-wrap items-center gap-2">
                <span className="text-slate-500">
                  {lg.timestamp ? new Date(lg.timestamp).toLocaleTimeString('en-IN') : '—'}
                </span>
                <span className={`font-black uppercase ${lvlCls}`}>[{lvl}]</span>
                {lg.method && lg.path && (
                  <span className="text-emerald-300">
                    {lg.method} {lg.path}
                  </span>
                )}
                {lg.status != null && <span className="text-slate-400">({lg.status})</span>}
                {lg.durationMs != null && (
                  <span className="text-slate-400">{Math.round(lg.durationMs)}ms</span>
                )}
                <span className="text-slate-100 flex-1 min-w-0 truncate">{lg.message || '—'}</span>
                {lg.traceId && (
                  <span className="text-[10px] text-slate-500">trace:{lg.traceId.slice(0, 8)}</span>
                )}
              </div>
            );
          })}
          {filteredLogs.length === 0 && (
            <div className="px-4 py-6 text-center text-slate-400">
              No structured logs matching filter &ldquo;{logLevelFilter}&rdquo;.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
