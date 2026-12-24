import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { ArrowLeft, Copy, Download, Lock, Printer, QrCode, ShieldAlert } from 'lucide-react';
import { TABLE_COUNT } from '@limra/shared';
import { apiGet } from '../../core/api-client.js';
import { fetchMyAccess, hasRequiredRole } from '../../core/auth.js';

interface QrTableConfigItem {
  tableNumber: number;
  zone: 'indoor' | 'outdoor';
  label: string;
  enabled: boolean;
}

interface GeneratedQrCard extends QrTableConfigItem {
  scanUrl: string;
  dataUrl: string;
}

interface TableQrAdminViewProps {
  navigate: (to: string) => void;
}

const ADMIN_LOGIN_REDIRECT = '/admin-login?redirect=%2Ftable%2Fqr-admin';

export const TableQrAdminView: React.FC<TableQrAdminViewProps> = ({ navigate }) => {
  const [authState, setAuthState] = useState<'checking' | 'authorized' | 'denied'>('checking');
  const [authError, setAuthError] = useState<string>('');
  const [cards, setCards] = useState<GeneratedQrCard[]>([]);
  const [printingTable, setPrintingTable] = useState<number | null>(null);
  const [copiedTable, setCopiedTable] = useState<number | null>(null);

  useEffect(() => {
    let active = true;

    async function verifyAndLoad() {
      try {
        const access = await fetchMyAccess();
        const allowed =
          access.authenticated &&
          access.isActive &&
          hasRequiredRole(access.role, ['owner', 'admin', 'manager']);

        if (!allowed) {
          if (!active) return;
          setAuthState('denied');
          setAuthError(
            `Access denied for role '${access.role || 'guest'}'. Owner, Admin, or Manager authentication required.`,
          );
          if (typeof window !== 'undefined') {
            window.location.replace(ADMIN_LOGIN_REDIRECT);
          }
          return;
        }

        if (!active) return;
        setAuthState('authorized');

        let tableConfigs: QrTableConfigItem[] = Array.from({ length: TABLE_COUNT }, (_, idx) => {
          const n = idx + 1;
          return {
            tableNumber: n,
            zone: n <= 9 ? 'indoor' : 'outdoor',
            label: `Table ${n}`,
            enabled: true,
          };
        });

        try {
          const res = await apiGet<{ tables?: Array<Partial<QrTableConfigItem>> }>('/api/tables', {
            query: { qrConfig: 'true' },
          });
          if (Array.isArray(res?.tables) && res.tables.length > 0) {
            tableConfigs = res.tables.map((t, idx) => {
              const n = Number(t.tableNumber || idx + 1);
              return {
                tableNumber: n,
                zone: t.zone === 'outdoor' ? 'outdoor' : n <= 9 ? 'indoor' : 'outdoor',
                label: String(t.label || `Table ${n}`),
                enabled: t.enabled !== false,
              };
            });
          }
        } catch {
          // Use default 1..19 table configs
        }

        const origin =
          typeof window !== 'undefined' ? window.location.origin : 'https://limraresturent.in';

        const generated = await Promise.all(
          tableConfigs.map(async (cfg) => {
            const scanUrl = `${origin}/table?table=${cfg.tableNumber}&zone=${cfg.zone}`;
            const dataUrl = await QRCode.toDataURL(scanUrl, {
              width: 320,
              margin: 2,
              color: { dark: '#111827', light: '#ffffff' },
            });
            return { ...cfg, scanUrl, dataUrl };
          }),
        );

        if (active) setCards(generated);
      } catch {
        if (!active) return;
        setAuthState('denied');
        setAuthError('Staff session not found. Redirecting to Admin Login…');
        if (typeof window !== 'undefined') {
          window.location.replace(ADMIN_LOGIN_REDIRECT);
        }
      }
    }

    verifyAndLoad();
    return () => {
      active = false;
    };
  }, []);

  if (authState === 'checking') {
    return (
      <div className="min-h-screen bg-stone-950 text-stone-300 flex flex-col items-center justify-center gap-3 p-6">
        <div className="w-9 h-9 rounded-full border-3 border-amber-500/30 border-t-[#c8860a] animate-spin" />
        <p className="text-sm font-semibold">Verifying Owner / Admin / Manager session…</p>
      </div>
    );
  }

  if (authState === 'denied') {
    return (
      <div className="min-h-screen bg-stone-950 text-stone-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-3xl bg-stone-900 border border-stone-800 p-7 text-center space-y-4 shadow-2xl">
          <div className="w-14 h-14 rounded-2xl bg-red-500/15 border border-red-500/30 text-red-400 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-7 h-7" />
          </div>
          <h1 className="text-xl font-extrabold">Admin Authentication Required</h1>
          <p className="text-xs text-stone-400 leading-relaxed">
            {authError ||
              'Only authenticated Owner, Admin, or Manager accounts can access printable table QR labels.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => navigate(ADMIN_LOGIN_REDIRECT)}
              className="px-5 py-2.5 rounded-xl bg-[#c8860a] hover:bg-[#a16207] text-stone-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Sign In at Admin Login</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/table')}
              className="px-4 py-2.5 rounded-xl border border-stone-700 text-stone-300 text-xs font-bold cursor-pointer"
            >
              Back to Table Menu
            </button>
          </div>
        </div>
      </div>
    );
  }

  const handlePrintAll = () => {
    setPrintingTable(null);
    setTimeout(() => window.print(), 50);
  };

  const handlePrintSingle = (tableNumber: number) => {
    setPrintingTable(tableNumber);
    setTimeout(() => {
      window.print();
      setPrintingTable(null);
    }, 80);
  };

  const handleCopyUrl = async (tableNumber: number, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedTable(tableNumber);
      setTimeout(() => setCopiedTable((prev) => (prev === tableNumber ? null : prev)), 1500);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div className="min-h-screen bg-[#111827] text-stone-100">
      <header className="no-print sticky top-0 z-30 bg-[#111827]/95 backdrop-blur-md border-b border-white/10 px-4 sm:px-8 py-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <img
            src="/images/logo.png"
            alt="LIMRA Logo"
            className="w-9 h-9 rounded-full border border-[#c8860a]"
          />
          <div>
            <h1 className="text-base font-extrabold tracking-wide text-[#c8860a]">
              LIMRA <span className="text-white">TABLE QR ADMIN</span>
            </h1>
            <p className="text-[11px] text-stone-400">
              Printable QR Standees for Tables 1–{TABLE_COUNT} (Indoor &amp; Outdoor)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/admin')}
            className="px-3.5 py-2 rounded-xl border border-white/15 hover:bg-white/5 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Admin</span>
          </button>
          <button
            type="button"
            onClick={handlePrintAll}
            className="px-4 py-2 rounded-xl bg-[#c8860a] hover:bg-[#a16207] text-stone-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print All Labels</span>
          </button>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-8 py-6">
        <div className="no-print mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-extrabold text-white flex items-center gap-2">
              <QrCode className="w-5 h-5 text-[#c8860a]" />
              <span>Generated Table QR Labels ({cards.length})</span>
            </h2>
            <p className="text-xs text-stone-400 mt-0.5">
              Each QR encodes direct table &amp; zone routing (`/table?table=N&amp;zone=indoor|outdoor`).
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
          {cards.map((card) => {
            const hideInSinglePrint =
              printingTable !== null && printingTable !== card.tableNumber;
            return (
              <div
                key={card.tableNumber}
                className={`rounded-3xl bg-[#1f2937] border border-white/10 p-5 text-center space-y-3 shadow-lg break-inside-avoid ${
                  hideInSinglePrint ? 'no-print hidden print:hidden' : ''
                }`}
              >
                <div className="w-44 h-44 mx-auto rounded-2xl bg-white p-2.5 border-2 border-[#c8860a] flex items-center justify-center">
                  <img
                    src={card.dataUrl}
                    alt={`Table ${card.tableNumber} QR Code`}
                    className="w-full h-full object-contain"
                  />
                </div>

                <div>
                  <h3 className="text-lg font-extrabold text-[#e8a020]">{card.label}</h3>
                  <span
                    className={`inline-block mt-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border ${
                      card.zone === 'indoor'
                        ? 'bg-blue-500/10 text-blue-300 border-blue-400/30'
                        : 'bg-amber-500/10 text-amber-300 border-amber-400/30'
                    }`}
                  >
                    {card.zone === 'indoor' ? '🪑 Indoor Zone' : '🌿 Outdoor Zone'}
                  </span>
                </div>

                <p className="text-[10px] font-mono text-stone-400 break-all">{card.scanUrl}</p>

                <div className="no-print grid grid-cols-3 gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => handlePrintSingle(card.tableNumber)}
                    className="py-2 px-2 rounded-xl border border-white/15 hover:bg-white/10 text-[11px] font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Printer className="w-3 h-3" />
                    <span>Print</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopyUrl(card.tableNumber, card.scanUrl)}
                    className="py-2 px-2 rounded-xl border border-white/15 hover:bg-white/10 text-[11px] font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    <span>{copiedTable === card.tableNumber ? 'Copied' : 'Copy'}</span>
                  </button>
                  <a
                    href={card.dataUrl}
                    download={`limra-table-${card.tableNumber}-qr.png`}
                    className="py-2 px-2 rounded-xl bg-[#c8860a] hover:bg-[#a16207] text-stone-950 text-[11px] font-extrabold inline-flex items-center justify-center gap-1 no-underline"
                  >
                    <Download className="w-3 h-3" />
                    <span>PNG</span>
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      </main>
    </div>
  );
};
