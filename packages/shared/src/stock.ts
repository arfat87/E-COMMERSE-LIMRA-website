/**
 * @limra/shared — Pure TypeScript FIFO Stock Engine, Deficit Variance,
 * Low-Stock Detection & RBAC Cost/Profit Masking
 */

import { round2, safeNum } from "./billing.js";
import { normalizeBackendRole } from "./enums.js";

export const CATEGORIES = [
  "Bhusimal & Spices",
  "Dairy Items",
  "Cold Drinks",
  "Fresh Vegetables",
  "Ice Cream",
  "Packaging & Carry Bags",
  "Cleaning & Washings",
] as const;

export const CATEGORY_ICONS: Readonly<Record<string, string>> = Object.freeze({
  "Bhusimal & Spices": "🌾",
  "Dairy Items": "🥛",
  "Cold Drinks": "🥤",
  "Fresh Vegetables": "🥦",
  "Ice Cream": "🍦",
  "Packaging & Carry Bags": "📦",
  "Cleaning & Washings": "🧹",
  Other: "📋",
});

const EPS = 1e-9;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const FULL_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export function roundQty(n: unknown): number {
  return Math.round((safeNum(n) + Number.EPSILON) * 10000) / 10000;
}

export function inr(n: unknown): string {
  const v = round2(n);
  return "₹ " + v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function fmtQty(n: unknown): string {
  const v = Math.round(safeNum(n) * 1000) / 1000;
  return v.toLocaleString("en-IN", { maximumFractionDigits: 3 });
}

export function normalizeUnit(u: unknown): string {
  return String(u || "pcs").trim().toLowerCase();
}

export function parseEntryDate(dateStr?: string | null, createdAt?: string | null): Date {
  const raw = String(dateStr || createdAt || "").trim();
  if (!raw) return new Date();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    const datePart = raw.split("T")[0]?.split(" ")[0] ?? "";
    const p = datePart.split("-");
    const y = parseInt(p[0] ?? "1970", 10);
    const m = parseInt(p[1] ?? "1", 10) - 1;
    const d = parseInt(p[2] ?? "1", 10);
    return new Date(y, m, d);
  }
  if (/^\d{1,2}[-/]\d{1,2}[-/]\d{4}/.test(raw)) {
    const sep = raw.includes("-") ? "-" : "/";
    const p = raw.split(sep);
    const y = parseInt(p[2] ?? "1970", 10);
    const m = parseInt(p[1] ?? "1", 10) - 1;
    const d = parseInt(p[0] ?? "1", 10);
    return new Date(y, m, d);
  }
  const d = new Date(raw);
  if (!Number.isNaN(d.getTime())) return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const c = createdAt ? new Date(createdAt) : new Date();
  return Number.isNaN(c.getTime()) ? new Date() : new Date(c.getFullYear(), c.getMonth(), c.getDate());
}

export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function todayKey(): string {
  return dayKey(new Date());
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

export function endOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

export function dayName(d: Date): string {
  return DAYS[d.getDay()] ?? "Sun";
}

export function shortDate(d: Date): string {
  return `${d.getDate()} ${MONTHS[d.getMonth()] ?? "Jan"}`;
}

export interface WeekInfo {
  key: string;
  year: number;
  month: number;
  index: number;
  weeksInMonth: number;
  start: Date;
  end: Date;
  dayCount: number;
  title: string;
  rangeLabel: string;
  label: string;
}

export function getWeekInfo(input: Date | string): WeekInfo {
  const d = input instanceof Date ? input : parseEntryDate(input);
  const y = d.getFullYear();
  const m = d.getMonth();
  const dim = new Date(y, m + 1, 0).getDate();
  const index = Math.min(5, Math.floor((d.getDate() - 1) / 7) + 1);
  const startDay = (index - 1) * 7 + 1;
  const endDay = index === 5 ? dim : Math.min(index * 7, dim);
  const start = new Date(y, m, startDay, 0, 0, 0, 0);
  const end = new Date(y, m, endDay, 23, 59, 59, 999);
  const weeksInMonth = dim > 28 ? 5 : 4;
  const monthLabel = MONTHS[m] ?? "Jan";
  return {
    key: `${y}-${String(m + 1).padStart(2, "0")}-W${index}`,
    year: y,
    month: m,
    index,
    weeksInMonth,
    start,
    end,
    dayCount: endDay - startDay + 1,
    title: `Week ${index}`,
    rangeLabel: `${startDay}–${endDay} ${monthLabel} ${y}`,
    label: `Week ${index} · ${startDay}–${endDay} ${monthLabel} ${y}`,
  };
}

export function shiftWeek(week: WeekInfo, delta: number): WeekInfo {
  if (delta > 0) return getWeekInfo(new Date(week.year, week.month, week.end.getDate() + 1));
  return getWeekInfo(new Date(week.year, week.month, week.start.getDate() - 1));
}

export interface MonthInfo {
  key: string;
  year: number;
  month: number;
  start: Date;
  end: Date;
  label: string;
}

export function getMonthInfo(ym: string): MonthInfo {
  const parts = ym.split("-").map((n) => parseInt(n, 10));
  const y = parts[0] ?? 1970;
  const m = parts[1] ?? 1;
  const monthName = FULL_MONTHS[m - 1] ?? "January";
  return {
    key: ym,
    year: y,
    month: m - 1,
    start: new Date(y, m - 1, 1, 0, 0, 0, 0),
    end: new Date(y, m, 0, 23, 59, 59, 999),
    label: `${monthName} ${y}`,
  };
}

export interface StockItemInput {
  id?: string;
  sku?: string;
  name?: string;
  description?: string;
  category?: string;
  unit?: string;
  min?: number;
  min_stock?: number;
  min_qty?: number;
  cost?: number;
  storedQty?: number;
  qty?: number;
  supplier?: string;
}

export interface StockInEntry {
  id?: string;
  date?: string;
  sku?: string;
  itemId?: string;
  description?: string;
  unit?: string;
  qty: number;
  costPrice?: number;
  supplier?: string;
  notes?: string;
  createdAt?: string;
}

export interface StockOutEntry {
  id?: string;
  date?: string;
  sku?: string;
  itemId?: string;
  description?: string;
  unit?: string;
  qty: number;
  usedBy?: string;
  notes?: string;
  createdAt?: string;
}

export interface StockDataset {
  items?: readonly StockItemInput[];
  ins?: readonly StockInEntry[];
  outs?: readonly StockOutEntry[];
}

export type StockStatus = "Negative" | "Out" | "Low" | "OK";

export interface StockPeriodRow {
  key: string;
  id: string;
  sku: string;
  name: string;
  category: string;
  unit: string;
  min: number;
  rate: number;
  supplier: string;
  orphan: boolean;
  openQty: number;
  openValue: number;
  openDeficitQty: number;
  openDeficitValue: number;
  netOpenValue: number;
  inQty: number;
  inValue: number;
  outQty: number;
  outValue: number;
  closeQty: number;
  closeValue: number;
  deficitQty: number;
  deficitValue: number;
  netCloseValue: number;
  deficitCoveredQty: number;
  deficitCoveredValue: number;
  deficitVariance: number;
  ledgerVariance: number;
  hasDiscrepancy: boolean;
  unitMismatch: boolean;
  oldestLot: Date | null;
  missingRate: boolean;
  status: StockStatus;
  hasMovement?: boolean;
}

export interface PeriodInEntry extends StockInEntry {
  key: string;
  entryDate: Date;
  name: string;
  amount: number;
  rate: number;
  missingRate: boolean;
}

export interface PeriodOutEntry extends StockOutEntry {
  key: string;
  entryDate: Date;
  name: string;
  amount: number;
  rate: number;
  isDeficit: boolean;
}

export interface PeriodDaySummary {
  key: string;
  date: Date;
  ins: PeriodInEntry[];
  outs: PeriodOutEntry[];
  inValue: number;
  outValue: number;
  closeValue: number;
}

export interface PeriodTotals {
  openValue: number;
  closeValue: number;
  openDeficitValue: number;
  closeDeficitValue: number;
  netOpenValue: number;
  netCloseValue: number;
  deficitVariance: number;
  openItems: number;
  closeItems: number;
  inCount: number;
  outCount: number;
  inValue: number;
  outValue: number;
  adjustment: number;
}

export interface CategoryTotal {
  inValue: number;
  outValue: number;
  closeValue: number;
  count: number;
}

export interface ComputePeriodResult {
  start: Date;
  end: Date;
  rows: StockPeriodRow[];
  totals: PeriodTotals;
  byCategory: Record<string, CategoryTotal>;
  days: PeriodDaySummary[];
  ins: PeriodInEntry[];
  outs: PeriodOutEntry[];
  balanced: boolean;
}

interface InternalLot {
  qty: number;
  cost: number;
  t: Date;
  base?: boolean;
}

interface StockEvent {
  type: "IN" | "OUT";
  e: StockInEntry | StockOutEntry;
  key: string;
  t: Date;
  c: number;
  seq: number;
}

/**
 * Replays history (oldest -> newest) with strict FIFO lots and returns
 * opening / IN / OUT / closing / deficit variance for `[start, end]`.
 */
export function computePeriod(
  data: StockDataset,
  start: Date,
  end: Date
): ComputePeriodResult {
  const items = data.items || [];
  const ins = data.ins || [];
  const outs = data.outs || [];

  const rows = new Map<string, StockPeriodRow>();
  const mkRow = (key: string, src: StockItemInput = {}): StockPeriodRow => ({
    key,
    id: src.id || key,
    sku: src.sku || key,
    name: src.name || src.description || key,
    category: src.category || "Other",
    unit: normalizeUnit(src.unit || "pcs"),
    min: safeNum(src.min ?? src.min_stock ?? src.min_qty, 0),
    rate: safeNum(src.cost, 0),
    supplier: src.supplier || "",
    orphan: !src.id,
    openQty: 0,
    openValue: 0,
    openDeficitQty: 0,
    openDeficitValue: 0,
    netOpenValue: 0,
    inQty: 0,
    inValue: 0,
    outQty: 0,
    outValue: 0,
    closeQty: 0,
    closeValue: 0,
    deficitQty: 0,
    deficitValue: 0,
    netCloseValue: 0,
    deficitCoveredQty: 0,
    deficitCoveredValue: 0,
    deficitVariance: 0,
    ledgerVariance: 0,
    hasDiscrepancy: false,
    unitMismatch: false,
    oldestLot: null,
    missingRate: false,
    status: "OK",
  });

  items.forEach((it) => {
    const key = it.sku || it.id;
    if (key) rows.set(key, mkRow(key, it));
  });

  const ensure = (key: string, e: StockInEntry | StockOutEntry): StockPeriodRow => {
    let existing = rows.get(key);
    if (!existing) {
      existing = mkRow(key, {
        sku: e.sku,
        name: e.description,
        unit: e.unit,
        cost: (e as StockInEntry).costPrice,
      });
      rows.set(key, existing);
    }
    if (e.unit && normalizeUnit(e.unit) !== existing.unit) {
      existing.unitMismatch = true;
    }
    return existing;
  };

  const keyOf = (o: { sku?: string; itemId?: string }): string => o.sku || o.itemId || "";
  const createdMs = (o: { createdAt?: string }): number => Date.parse(o.createdAt || "") || 0;
  const events: StockEvent[] = [];

  ins.forEach((e, i) => {
    const key = keyOf(e);
    if (key) {
      events.push({
        type: "IN",
        e,
        key,
        t: parseEntryDate(e.date, e.createdAt),
        c: createdMs(e),
        seq: i,
      });
    }
  });

  outs.forEach((e, i) => {
    const key = keyOf(e);
    if (key) {
      events.push({
        type: "OUT",
        e,
        key,
        t: parseEntryDate(e.date, e.createdAt),
        c: createdMs(e),
        seq: i,
      });
    }
  });

  events.sort((a, b) => {
    const da = dayKey(a.t);
    const db = dayKey(b.t);
    if (da !== db) return da < db ? -1 : 1;
    if (a.type !== b.type) return a.type === "IN" ? -1 : 1;
    return a.c - b.c || a.seq - b.seq;
  });

  const lots = new Map<string, InternalLot[]>();
  const deficit = new Map<string, number>();
  const lastCost = new Map<string, number>();
  let total = 0;

  const lotsOf = (key: string): InternalLot[] => {
    let arr = lots.get(key);
    if (!arr) {
      arr = [];
      lots.set(key, arr);
    }
    return arr;
  };

  const sumIn: Record<string, number> = {};
  const sumOut: Record<string, number> = {};
  events.forEach((ev) => {
    if (ev.e?.id === "__preview__") return;
    const q = roundQty(ev.e.qty);
    if (ev.type === "IN") sumIn[ev.key] = roundQty((sumIn[ev.key] || 0) + q);
    else sumOut[ev.key] = roundQty((sumOut[ev.key] || 0) + q);
  });

  items.forEach((it) => {
    const key = it.sku || it.id;
    if (!key || it.storedQty === undefined) return;
    const netLedger = roundQty((sumIn[key] || 0) - (sumOut[key] || 0));
    const base = roundQty(safeNum(it.storedQty, 0) - netLedger);
    if (base > 0.001) {
      const cost = safeNum(it.cost, 0);
      lotsOf(key).push({ qty: base, cost, t: new Date(0), base: true });
      lastCost.set(key, cost);
      total += base * cost;
      if (cost <= 0) {
        const row = rows.get(key);
        if (row) row.missingRate = true;
      }
    } else if (base < -0.001) {
      const row = rows.get(key);
      if (row) {
        row.ledgerVariance = base;
        row.hasDiscrepancy = true;
      }
    }
  });

  const snapshot = (key: string): { q: number; v: number } => {
    const ls = lots.get(key) || [];
    const q = roundQty(ls.reduce((s, l) => s + l.qty, 0) - (deficit.get(key) || 0));
    const v = round2(ls.reduce((s, l) => s + l.qty * l.cost, 0));
    return { q, v };
  };

  let openCaptured = false;
  let openTotal = 0;
  let openDeficitTotal = 0;
  const captureOpen = (): void => {
    openTotal = total;
    openDeficitTotal = 0;
    rows.forEach((row, key) => {
      const s = snapshot(key);
      const defQty = deficit.get(key) || 0;
      const defRate = lastCost.get(key) ?? row.rate;
      const defVal = round2(defQty * defRate);
      row.openQty = roundQty(s.q);
      row.openValue = round2(s.v);
      row.openDeficitQty = roundQty(defQty);
      row.openDeficitValue = defVal;
      row.netOpenValue = round2(row.openValue - row.openDeficitValue);
      openDeficitTotal += defVal;
    });
    openCaptured = true;
  };

  const periodIns: PeriodInEntry[] = [];
  const periodOuts: PeriodOutEntry[] = [];
  const dayClose: Record<string, number> = {};
  let periodDeficitVariance = 0;

  for (const ev of events) {
    if (ev.t > end) break;
    if (!openCaptured && ev.t >= start) captureOpen();

    const row = ensure(ev.key, ev.e);
    const ls = lotsOf(ev.key);
    const qty = roundQty(ev.e.qty);
    const inPeriod = ev.t >= start;

    if (ev.type === "IN") {
      const inEntry = ev.e as StockInEntry;
      const cost = safeNum(inEntry.costPrice, row.rate);
      if (cost <= 0) {
        row.missingRate = true;
      }
      let remaining = qty;
      const d = deficit.get(ev.key) || 0;
      let settledDeficitQty = 0;
      let defVariance = 0;
      if (d > EPS) {
        settledDeficitQty = Math.min(d, remaining);
        const prevDefRate = lastCost.get(ev.key) ?? row.rate;
        defVariance = round2(settledDeficitQty * (cost - prevDefRate));
        deficit.set(ev.key, roundQty(d - settledDeficitQty));
        remaining = roundQty(remaining - settledDeficitQty);
      }
      if (remaining > EPS) {
        ls.push({ qty: remaining, cost, t: ev.t });
        total += remaining * cost;
      }
      lastCost.set(ev.key, cost);
      if (inPeriod) {
        row.inQty = roundQty(row.inQty + qty);
        row.inValue = round2(row.inValue + qty * cost);
        row.deficitCoveredQty = roundQty(row.deficitCoveredQty + settledDeficitQty);
        row.deficitCoveredValue = round2(row.deficitCoveredValue + settledDeficitQty * cost);
        row.deficitVariance = round2(row.deficitVariance + defVariance);
        periodDeficitVariance += defVariance;
        periodIns.push({
          ...inEntry,
          key: ev.key,
          entryDate: ev.t,
          name: row.name,
          amount: round2(qty * cost),
          rate: cost,
          missingRate: cost <= 0,
        });
      }
    } else {
      const outEntry = ev.e as StockOutEntry;
      let remaining = qty;
      let consumed = 0;
      while (remaining > EPS && ls.length > 0) {
        const lot = ls[0];
        if (!lot) break;
        const take = Math.min(lot.qty, remaining);
        consumed += take * lot.cost;
        lot.qty = roundQty(lot.qty - take);
        remaining = roundQty(remaining - take);
        if (lot.qty <= EPS) ls.shift();
      }
      let usage = consumed;
      if (remaining > EPS) {
        const fb = lastCost.get(ev.key) ?? row.rate;
        usage += remaining * fb;
        deficit.set(ev.key, roundQty((deficit.get(ev.key) || 0) + remaining));
      }
      total -= consumed;
      if (inPeriod) {
        row.outQty = roundQty(row.outQty + qty);
        row.outValue = round2(row.outValue + usage);
        periodOuts.push({
          ...outEntry,
          key: ev.key,
          entryDate: ev.t,
          name: row.name,
          amount: round2(usage),
          rate: qty > 0 ? round2(usage / qty) : 0,
          isDeficit: remaining > EPS,
        });
      }
    }
    if (inPeriod) dayClose[dayKey(ev.t)] = round2(total);
  }
  if (!openCaptured) captureOpen();
  const closeTotal = round2(total);

  let closeDeficitTotal = 0;
  rows.forEach((row, key) => {
    const s = snapshot(key);
    const defQty = deficit.get(key) || 0;
    const defRate = lastCost.get(key) ?? row.rate;
    const defVal = round2(defQty * defRate);
    row.closeQty = roundQty(s.q);
    row.closeValue = round2(s.v);
    row.deficitQty = roundQty(defQty);
    row.deficitValue = defVal;
    row.netCloseValue = round2(row.closeValue - row.deficitValue);
    closeDeficitTotal += defVal;

    const ls = lots.get(key) || [];
    const first = ls.find((l) => !l.base) || ls[0];
    row.oldestLot = first && !first.base ? first.t : null;
    if (ls.some((l) => l.qty > EPS && l.cost <= 0)) {
      row.missingRate = true;
    }
    row.status =
      row.closeQty < -EPS
        ? "Negative"
        : row.closeQty <= EPS
          ? "Out"
          : row.min > 0 && row.closeQty <= row.min
            ? "Low"
            : "OK";
    row.hasMovement = row.inQty > EPS || row.outQty > EPS;
  });

  const rowList = [...rows.values()]
    .filter((r) => !r.orphan || r.openQty !== 0 || r.inQty > 0 || r.outQty > 0 || r.closeQty !== 0)
    .sort((a, b) => a.name.localeCompare(b.name));

  const t: PeriodTotals = {
    openValue: round2(openTotal),
    closeValue: round2(closeTotal),
    openDeficitValue: round2(openDeficitTotal),
    closeDeficitValue: round2(closeDeficitTotal),
    netOpenValue: round2(openTotal - openDeficitTotal),
    netCloseValue: round2(closeTotal - closeDeficitTotal),
    deficitVariance: round2(periodDeficitVariance),
    openItems: 0,
    closeItems: 0,
    inCount: periodIns.length,
    outCount: periodOuts.length,
    inValue: 0,
    outValue: 0,
    adjustment: 0,
  };

  const byCategory: Record<string, CategoryTotal> = {};
  rowList.forEach((r) => {
    t.inValue += r.inValue;
    t.outValue += r.outValue;
    if (r.openQty > EPS) t.openItems += 1;
    if (r.closeQty > EPS) t.closeItems += 1;
    let c = byCategory[r.category];
    if (!c) {
      c = { inValue: 0, outValue: 0, closeValue: 0, count: 0 };
      byCategory[r.category] = c;
    }
    c.inValue += r.inValue;
    c.outValue += r.outValue;
    c.closeValue += r.closeValue;
    c.count += 1;
  });
  t.inValue = round2(t.inValue);
  t.outValue = round2(t.outValue);

  if (
    t.openDeficitValue <= EPS &&
    t.closeDeficitValue <= EPS &&
    Math.abs(t.deficitVariance) <= EPS
  ) {
    t.adjustment = round2(t.closeValue - (t.openValue + t.inValue - t.outValue));
  } else {
    t.adjustment = round2(
      t.netCloseValue - (t.netOpenValue + t.inValue - t.outValue - t.deficitVariance)
    );
  }

  const days: PeriodDaySummary[] = [];
  const dayMap: Record<string, PeriodDaySummary> = {};
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const key = dayKey(d);
    const day: PeriodDaySummary = {
      key,
      date: new Date(d),
      ins: [],
      outs: [],
      inValue: 0,
      outValue: 0,
      closeValue: 0,
    };
    dayMap[key] = day;
    days.push(day);
  }
  periodIns.forEach((e) => {
    const d = dayMap[dayKey(e.entryDate)];
    if (d) {
      d.ins.push(e);
      d.inValue += e.amount;
    }
  });
  periodOuts.forEach((e) => {
    const d = dayMap[dayKey(e.entryDate)];
    if (d) {
      d.outs.push(e);
      d.outValue += e.amount;
    }
  });
  let carry = openTotal;
  days.forEach((d) => {
    const closeForDay = dayClose[d.key];
    if (closeForDay !== undefined) carry = closeForDay;
    d.closeValue = carry;
  });

  return {
    start,
    end,
    rows: rowList,
    totals: t,
    byCategory,
    days,
    ins: periodIns.sort((a, b) => b.entryDate.getTime() - a.entryDate.getTime()),
    outs: periodOuts.sort((a, b) => b.entryDate.getTime() - a.entryDate.getTime()),
    balanced: Math.abs(t.adjustment) < 0.05,
  };
}

export interface ActiveLot {
  id?: string;
  date: Date;
  dateStr: string;
  qty: number;
  cost: number;
  total?: number;
  base?: boolean;
  supplier?: string;
  notes?: string;
}

export interface LotTimelineEntry {
  id?: string;
  type: "IN" | "OUT";
  date: Date;
  qty: number;
  rate: number;
  amount: number;
  party: string;
  notes: string;
  deficitCoveredQty?: number;
  deficitVariance?: number;
  missingRate?: boolean;
  consumedBatches?: Array<{
    dateStr: string;
    cost: number;
    qty: number;
    amount: number;
    isDeficit?: boolean;
  }>;
}

export interface ItemLotsResult {
  sku: string;
  name: string;
  unit: string;
  totalQty: number;
  totalValue: number;
  deficit: number;
  deficitQty: number;
  deficitValue: number;
  netTotalValue: number;
  avgRate: number;
  activeLots: Array<ActiveLot & { total: number }>;
  ledgerVariance: number;
  hasDiscrepancy: boolean;
  missingRate: boolean;
  timeline: LotTimelineEntry[];
}

export function getItemLots(data: StockDataset, sku: string): ItemLotsResult {
  const items = data.items || [];
  const ins = data.ins || [];
  const outs = data.outs || [];

  const it = items.find((i) => (i.sku || i.id) === sku);
  const name = it?.name || sku;
  const unit = normalizeUnit(it ? it.unit : "pcs");
  const defaultCost = safeNum(it?.cost, 0);

  const itemIns = ins.filter((e) => (e.sku || e.itemId) === sku);
  const itemOuts = outs.filter((e) => (e.sku || e.itemId) === sku);

  const createdMs = (o: { createdAt?: string }): number => Date.parse(o.createdAt || "") || 0;
  const events: Array<{
    type: "IN" | "OUT";
    e: StockInEntry | StockOutEntry;
    t: Date;
    c: number;
    seq: number;
  }> = [];

  itemIns.forEach((e, i) => {
    events.push({
      type: "IN",
      e,
      t: parseEntryDate(e.date, e.createdAt),
      c: createdMs(e),
      seq: i,
    });
  });
  itemOuts.forEach((e, i) => {
    events.push({
      type: "OUT",
      e,
      t: parseEntryDate(e.date, e.createdAt),
      c: createdMs(e),
      seq: i,
    });
  });

  events.sort((a, b) => {
    const da = dayKey(a.t);
    const db = dayKey(b.t);
    if (da !== db) return da < db ? -1 : 1;
    if (a.type !== b.type) return a.type === "IN" ? -1 : 1;
    return a.c - b.c || a.seq - b.seq;
  });

  const lots: ActiveLot[] = [];
  let deficit = 0;
  let lastRate = defaultCost;

  let sumIn = 0;
  let sumOut = 0;
  events.forEach((ev) => {
    if (ev.e?.id === "__preview__") return;
    const q = roundQty(ev.e.qty);
    if (ev.type === "IN") sumIn = roundQty(sumIn + q);
    else sumOut = roundQty(sumOut + q);
  });

  let ledgerVariance = 0;
  if (it && it.storedQty !== undefined) {
    const base = roundQty(safeNum(it.storedQty, 0) - (sumIn - sumOut));
    if (base > 0.001) {
      lots.push({
        id: "opening_base",
        date: new Date(0),
        dateStr: "Opening Stock",
        qty: base,
        cost: defaultCost,
        base: true,
        supplier: "Initial Balance",
      });
    } else if (base < -0.001) {
      ledgerVariance = base;
    }
  }

  const timeline: LotTimelineEntry[] = [];

  for (const ev of events) {
    if (ev.e?.id === "__preview__") continue;
    const qty = roundQty(ev.e.qty);
    if (ev.type === "IN") {
      const inEntry = ev.e as StockInEntry;
      const prevRate = lastRate;
      const cost = safeNum(inEntry.costPrice, lastRate);
      lastRate = cost;
      let remaining = qty;
      let defSettled = 0;
      let defVariance = 0;
      if (deficit > EPS) {
        defSettled = Math.min(deficit, remaining);
        defVariance = round2(defSettled * (cost - prevRate));
        deficit = roundQty(deficit - defSettled);
        remaining = roundQty(remaining - defSettled);
      }
      if (remaining > EPS) {
        lots.push({
          id: inEntry.id,
          date: ev.t,
          dateStr: dayKey(ev.t),
          qty: remaining,
          cost,
          supplier: inEntry.supplier || "",
          notes: inEntry.notes || "",
        });
      }
      timeline.push({
        id: inEntry.id,
        type: "IN",
        date: ev.t,
        qty,
        rate: cost,
        amount: round2(qty * cost),
        party: inEntry.supplier || "",
        notes: inEntry.notes || "",
        deficitCoveredQty: defSettled,
        deficitVariance: defVariance,
        missingRate: cost <= 0,
      });
    } else {
      const outEntry = ev.e as StockOutEntry;
      let remaining = qty;
      let consumed = 0;
      const consumedBatches: NonNullable<LotTimelineEntry["consumedBatches"]> = [];
      while (remaining > EPS && lots.length > 0) {
        const lot = lots[0];
        if (!lot) break;
        const take = Math.min(lot.qty, remaining);
        consumed += take * lot.cost;
        lot.qty = roundQty(lot.qty - take);
        remaining = roundQty(remaining - take);
        consumedBatches.push({
          dateStr: lot.dateStr,
          cost: lot.cost,
          qty: take,
          amount: round2(take * lot.cost),
        });
        if (lot.qty <= EPS) lots.shift();
      }
      let usageCost = consumed;
      if (remaining > EPS) {
        usageCost += remaining * lastRate;
        deficit = roundQty(deficit + remaining);
        consumedBatches.push({
          dateStr: "Deficit (Estimated)",
          cost: lastRate,
          qty: remaining,
          amount: round2(remaining * lastRate),
          isDeficit: true,
        });
      }
      timeline.push({
        id: outEntry.id,
        type: "OUT",
        date: ev.t,
        qty,
        rate: qty > 0 ? round2(usageCost / qty) : lastRate,
        amount: round2(usageCost),
        party: outEntry.usedBy || "Kitchen Prep",
        notes: outEntry.notes || "",
        consumedBatches,
      });
    }
  }

  const activeLots = lots
    .filter((l) => l.qty > EPS)
    .map((l) => ({
      ...l,
      total: round2(l.qty * l.cost),
    }));

  const totalQty = roundQty(activeLots.reduce((s, l) => s + l.qty, 0) - deficit);
  const totalValue = round2(activeLots.reduce((s, l) => s + l.total, 0));
  const deficitValue = round2(deficit * lastRate);

  return {
    sku,
    name,
    unit,
    totalQty,
    totalValue,
    deficit,
    deficitQty: deficit,
    deficitValue,
    netTotalValue: round2(totalValue - deficitValue),
    avgRate: totalQty > 0 ? round2(totalValue / totalQty) : lastRate,
    activeLots,
    ledgerVariance,
    hasDiscrepancy: ledgerVariance < -0.001,
    missingRate: activeLots.some((l) => l.cost <= 0),
    timeline: timeline.reverse(),
  };
}

export function computeNow(data: StockDataset): ComputePeriodResult {
  const now = new Date();
  return computePeriod(data, startOfDay(now), endOfDay(now));
}

export interface PreviewOutResult {
  available: number;
  cost: number;
  unit: string;
  lastRate?: number;
  effectiveRate?: number;
  lotsUsed: Array<{
    dateStr: string;
    qty: number;
    cost: number;
    amount: number;
    isDeficit?: boolean;
  }>;
}

export function previewOut(data: StockDataset, sku: string, qty: number): PreviewOutResult {
  const res = computeNow(data);
  const row = res.rows.find((r) => r.key === sku);
  if (!row) return { available: 0, cost: 0, unit: "", lotsUsed: [] };

  const virtual: StockDataset = {
    ...data,
    outs: [
      ...(data.outs || []),
      {
        id: "__preview__",
        sku,
        qty,
        date: todayKey(),
        createdAt: "9999-12-31T00:00:00.000Z",
      },
    ],
  };
  const r2 = computeNow(virtual);
  const pv = r2.outs.find((o) => o.id === "__preview__");

  const itemInfo = getItemLots(data, sku);
  let rem = safeNum(qty, 0);
  const lotsUsed: PreviewOutResult["lotsUsed"] = [];
  for (const lot of itemInfo.activeLots) {
    if (rem <= EPS) break;
    const take = Math.min(lot.qty, rem);
    lotsUsed.push({
      dateStr: lot.dateStr,
      qty: take,
      cost: lot.cost,
      amount: round2(take * lot.cost),
    });
    rem -= take;
  }
  if (rem > EPS) {
    lotsUsed.push({
      dateStr: "Beyond Current Stock (Estimated)",
      qty: rem,
      cost: row.rate,
      amount: round2(rem * row.rate),
      isDeficit: true,
    });
  }

  return {
    available: row.closeQty,
    cost: pv ? pv.amount : 0,
    unit: row.unit,
    lastRate: row.rate,
    effectiveRate: qty > 0 && pv ? round2(pv.amount / qty) : row.rate,
    lotsUsed,
  };
}

export interface ValuedStockRow {
  id?: string;
  name?: string;
  qty: number;
  unitCost: number;
  retailUnit: number;
  costValue: number;
  retailValue: number;
  potentialProfit: number;
  marginPct: number;
  [key: string]: unknown;
}

export interface InventoryValuationResult {
  rows: ValuedStockRow[];
  summary: {
    totalItems: number;
    totalCostValue: number;
    totalRetailValue: number;
    totalPotentialProfit: number;
    overallMarginPct: number;
  };
}

export function computeInventoryValuation(
  rows: readonly Record<string, unknown>[] = [],
  retailPriceMap: Record<string, number> = {}
): InventoryValuationResult {
  let totalCostValue = 0;
  let totalRetailValue = 0;

  const valuedRows: ValuedStockRow[] = (Array.isArray(rows) ? rows : []).map((r) => {
    const qty = Math.max(0, Number(r["closeQty"] ?? r["current_qty"] ?? r["qty"] ?? 0));
    const unitCost = Number(r["avgRate"] ?? r["rate"] ?? r["cost"] ?? 0);
    const idKey = String(r["id"] ?? "");
    const nameKey = String(r["name"] ?? "").toLowerCase();
    const retailUnit = Number(retailPriceMap[idKey] ?? retailPriceMap[nameKey] ?? unitCost * 1.4);
    const costValue = round2(qty * unitCost);
    const retailValue = round2(qty * retailUnit);
    const potentialProfit = round2(retailValue - costValue);
    const marginPct = retailValue > 0 ? round2((potentialProfit / retailValue) * 100) : 0;

    totalCostValue = round2(totalCostValue + costValue);
    totalRetailValue = round2(totalRetailValue + retailValue);

    return {
      ...r,
      qty,
      unitCost,
      retailUnit: round2(retailUnit),
      costValue,
      retailValue,
      potentialProfit,
      marginPct,
    };
  });

  const totalPotentialProfit = round2(totalRetailValue - totalCostValue);
  const overallMarginPct =
    totalRetailValue > 0 ? round2((totalPotentialProfit / totalRetailValue) * 100) : 0;

  return {
    rows: valuedRows,
    summary: {
      totalItems: valuedRows.length,
      totalCostValue,
      totalRetailValue,
      totalPotentialProfit,
      overallMarginPct,
    },
  };
}

/** Low-stock detection for both raw DB items (`qty`/`min_stock`) and FIFO `StockPeriodRow` (`closeQty`/`min`). */
export function isLowStockItem(item: Record<string, unknown> | null | undefined): boolean {
  if (!item || typeof item !== "object") return false;
  const qty = Number(item["closeQty"] ?? item["current_qty"] ?? item["qty"] ?? item["storedQty"] ?? 0);
  const minQty = Number(item["min"] ?? item["min_stock"] ?? item["min_qty"] ?? 0);
  if (qty <= 0) return true;
  if (minQty > 0 && qty <= minQty) return true;
  return false;
}

export function detectLowStockItems<T extends Record<string, unknown>>(items: readonly T[]): T[] {
  return (items || []).filter((item) => isLowStockItem(item));
}

export type StockPermissionsInput =
  | {
      role?: string | null;
      sectionToggles?: Record<string, boolean | number> | null;
      toggles?: Record<string, boolean | number> | null;
      [key: string]: unknown;
    }
  | Record<string, boolean | number | string | null | undefined>
  | null
  | undefined;

/**
 * Determines whether unit cost, inventory valuation, and profit margins MUST be masked.
 * Masks when:
 *  - `data_user.finance === false` (or `role === 'data_user'` without `data_user.finance === true`)
 *  - `cashier.stock_view === true && !full_sales` (or `role === 'cashier'` without `cashier.full_sales === true`)
 */
export function shouldMaskStockCost(permissions: StockPermissionsInput): boolean {
  if (!permissions || typeof permissions !== "object") return true;

  const rec = permissions as Record<string, unknown>;
  const rawRole = typeof rec["role"] === "string" ? normalizeBackendRole(rec["role"]) : "";
  if (["owner", "admin", "manager"].includes(rawRole)) {
    return false;
  }

  const nestedToggles =
    (rec["sectionToggles"] && typeof rec["sectionToggles"] === "object"
      ? (rec["sectionToggles"] as Record<string, unknown>)
      : null) ??
    (rec["toggles"] && typeof rec["toggles"] === "object"
      ? (rec["toggles"] as Record<string, unknown>)
      : null) ??
    rec;

  if (nestedToggles["data_user.finance"] === false) {
    return true;
  }
  if (rawRole === "data_user" && nestedToggles["data_user.finance"] !== true) {
    return true;
  }

  const hasCashierStockView = nestedToggles["cashier.stock_view"] === true;
  const hasCashierFullSales = nestedToggles["cashier.full_sales"] === true;
  if (hasCashierStockView && !hasCashierFullSales) {
    return true;
  }
  if (rawRole === "cashier" && !hasCashierFullSales) {
    return true;
  }

  return false;
}

const SENSITIVE_COST_PROFIT_KEYS = [
  "cost",
  "costPrice",
  "cost_price",
  "unitCost",
  "unit_cost",
  "rate",
  "avgRate",
  "avg_rate",
  "lastRate",
  "last_rate",
  "effectiveRate",
  "openValue",
  "open_value",
  "inValue",
  "in_value",
  "outValue",
  "out_value",
  "closeValue",
  "close_value",
  "totalValue",
  "total_value",
  "netOpenValue",
  "netCloseValue",
  "netTotalValue",
  "openDeficitValue",
  "deficitValue",
  "deficitCoveredValue",
  "deficitVariance",
  "costValue",
  "cost_value",
  "retailValue",
  "retail_value",
  "retailUnit",
  "retail_unit",
  "potentialProfit",
  "potential_profit",
  "marginPct",
  "margin_pct",
  "profit",
  "profitMargin",
  "profit_margin",
  "amount",
  "total",
] as const;

/**
 * Masks unit cost, valuation, and profit margin fields on a stock item/row
 * while keeping SKU, quantities, and low-stock flags intact.
 */
export function maskStockCostForRole<T extends Record<string, unknown>>(
  item: T,
  permissions: StockPermissionsInput
): T & { costMasked: boolean } {
  if (!shouldMaskStockCost(permissions)) {
    return { ...item, costMasked: false };
  }

  const masked: Record<string, unknown> = { ...item, costMasked: true };
  for (const key of SENSITIVE_COST_PROFIT_KEYS) {
    if (key in masked) {
      masked[key] = null;
    }
  }

  if (Array.isArray(masked["activeLots"])) {
    masked["activeLots"] = (masked["activeLots"] as Record<string, unknown>[]).map((lot) => ({
      ...lot,
      cost: null,
      total: null,
    }));
  }
  if (Array.isArray(masked["lotsUsed"])) {
    masked["lotsUsed"] = (masked["lotsUsed"] as Record<string, unknown>[]).map((lot) => ({
      ...lot,
      cost: null,
      amount: null,
    }));
  }
  if (Array.isArray(masked["consumedBatches"])) {
    masked["consumedBatches"] = (masked["consumedBatches"] as Record<string, unknown>[]).map(
      (b) => ({
        ...b,
        cost: null,
        amount: null,
      })
    );
  }

  return masked as T & { costMasked: boolean };
}

export function maskStockRowsForRole<T extends Record<string, unknown>>(
  items: readonly T[],
  permissions: StockPermissionsInput
): Array<T & { costMasked: boolean }> {
  return (items || []).map((it) => maskStockCostForRole(it, permissions));
}
