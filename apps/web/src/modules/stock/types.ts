import type {
  PeriodTotals,
  StockDataset,
  StockInEntry,
  StockItemInput,
  StockOutEntry,
  StockStatus,
} from '@limra/shared';

export interface StockApiRow {
  key?: string;
  id?: string;
  sku?: string;
  name?: string;
  category?: string;
  unit?: string;
  min?: number;
  min_stock?: number;
  min_qty?: number;
  rate?: number | null;
  cost?: number | null;
  supplier?: string;
  orphan?: boolean;
  openQty?: number;
  inQty?: number;
  outQty?: number;
  closeQty?: number;
  qty?: number;
  storedQty?: number;
  openValue?: number | null;
  inValue?: number | null;
  outValue?: number | null;
  closeValue?: number | null;
  openDeficitQty?: number;
  openDeficitValue?: number | null;
  netOpenValue?: number | null;
  deficitQty?: number;
  deficitValue?: number | null;
  netCloseValue?: number | null;
  deficitCoveredQty?: number;
  deficitCoveredValue?: number | null;
  deficitVariance?: number | null;
  ledgerVariance?: number;
  hasDiscrepancy?: boolean;
  unitMismatch?: boolean;
  missingRate?: boolean;
  status?: StockStatus;
  hasMovement?: boolean;
  costMasked?: boolean;
}

export interface StockApiMovement {
  id?: string;
  key?: string;
  sku?: string;
  itemId?: string;
  name?: string;
  description?: string;
  unit?: string;
  qty: number;
  date?: string;
  createdAt?: string;
  entryDate?: string | Date;
  rate?: number | null;
  costPrice?: number | null;
  amount?: number | null;
  supplier?: string;
  usedBy?: string;
  notes?: string;
  isDeficit?: boolean;
  missingRate?: boolean;
  costMasked?: boolean;
}

export interface StockValuationSummary {
  totalItems: number;
  totalCostValue: number | null;
  totalRetailValue: number | null;
  totalPotentialProfit: number | null;
  overallMarginPct: number | null;
}

export interface StockApiResponse {
  costMasked?: boolean;
  period?: {
    start?: string;
    end?: string;
    balanced?: boolean;
  };
  rows?: StockApiRow[];
  ins?: StockApiMovement[];
  outs?: StockApiMovement[];
  totals?: Partial<Record<keyof PeriodTotals, number | null>>;
  valuation?: Partial<StockValuationSummary>;
  lowStockCount?: number;
  lowStock?: StockApiRow[];
}

export const MASKED_LABEL = 'Restricted';

export function formatStockInr(val: number | null | undefined, masked: boolean): string {
  if (masked || val === null || val === undefined || !Number.isFinite(Number(val))) {
    return MASKED_LABEL;
  }
  const rounded = Math.round((Number(val) + Number.EPSILON) * 100) / 100;
  return `₹ ${rounded.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function buildStockDatasetFromApi(resp: StockApiResponse | null): StockDataset {
  const rows = Array.isArray(resp?.rows) ? resp.rows : [];
  const ins = Array.isArray(resp?.ins) ? resp.ins : [];
  const outs = Array.isArray(resp?.outs) ? resp.outs : [];

  const items: StockItemInput[] = rows.map((r) => ({
    id: r.id || r.sku || r.key || '',
    sku: r.sku || r.key || r.id || '',
    name: r.name || r.sku || 'Stock Item',
    category: r.category || 'Other',
    unit: r.unit || 'pcs',
    min: Number(r.min ?? r.min_stock ?? r.min_qty ?? 0),
    cost: Number(r.rate ?? r.cost ?? 0),
    storedQty: Number(r.closeQty ?? r.storedQty ?? r.qty ?? 0),
    supplier: r.supplier || '',
  }));

  const normalizedIns: StockInEntry[] = ins.map((e) => ({
    id: e.id,
    date: e.date,
    sku: e.sku || e.key || e.itemId,
    itemId: e.itemId,
    description: e.name || e.description,
    unit: e.unit,
    qty: Number(e.qty || 0),
    costPrice: Number(e.costPrice ?? e.rate ?? 0),
    supplier: e.supplier,
    notes: e.notes,
    createdAt: e.createdAt,
  }));

  const normalizedOuts: StockOutEntry[] = outs.map((e) => ({
    id: e.id,
    date: e.date,
    sku: e.sku || e.key || e.itemId,
    itemId: e.itemId,
    description: e.name || e.description,
    unit: e.unit,
    qty: Number(e.qty || 0),
    usedBy: e.usedBy,
    notes: e.notes,
    createdAt: e.createdAt,
  }));

  return {
    items,
    ins: normalizedIns,
    outs: normalizedOuts,
  };
}
