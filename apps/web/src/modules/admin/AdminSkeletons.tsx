import React from 'react';

export interface KpiGridSkeletonProps {
  count?: number;
  columnsClassName?: string;
}

export function KpiGridSkeleton({
  count = 4,
  columnsClassName = 'grid-cols-2 lg:grid-cols-4',
}: KpiGridSkeletonProps): React.ReactElement {
  return (
    <div
      className={`grid ${columnsClassName} gap-4`}
      aria-busy="true"
      aria-label="Loading summary metrics"
    >
      {Array.from({ length: count }, (_, idx) => (
        <div
          key={idx}
          className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-2.5 animate-pulse"
        >
          <div className="h-3 w-20 rounded bg-slate-100" />
          <div className="h-7 w-24 rounded bg-slate-200/80" />
          <div className="h-2.5 w-16 rounded bg-slate-100" />
        </div>
      ))}
    </div>
  );
}

export interface TableSkeletonProps {
  rows?: number;
  columns?: number;
}

export function TableSkeleton({
  rows = 6,
  columns = 5,
}: TableSkeletonProps): React.ReactElement {
  return (
    <div
      className="bg-white border border-slate-200/80 rounded-xl overflow-hidden animate-pulse"
      aria-busy="true"
      aria-label="Loading table data"
    >
      <div className="bg-slate-50/70 border-b border-slate-200/70 px-4 py-3 flex gap-4">
        {Array.from({ length: columns }, (_, cIdx) => (
          <div key={cIdx} className="h-3 flex-1 rounded bg-slate-200/80" />
        ))}
      </div>
      <div className="divide-y divide-slate-100">
        {Array.from({ length: rows }, (_, rIdx) => (
          <div key={rIdx} className="px-4 py-3.5 flex items-center gap-4">
            {Array.from({ length: columns }, (_, cIdx) => (
              <div
                key={cIdx}
                className={`h-3 flex-1 rounded ${
                  cIdx === 0 ? 'bg-slate-200/80' : 'bg-slate-100'
                }`}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export interface ChartSkeletonProps {
  heightClassName?: string;
  label?: string;
}

export function ChartSkeleton({
  heightClassName = 'h-64',
  label = 'Loading chart analytics',
}: ChartSkeletonProps): React.ReactElement {
  const barHeights = ['h-24', 'h-36', 'h-20', 'h-44', 'h-32', 'h-40', 'h-28', 'h-36'];
  return (
    <div
      className={`bg-white border border-slate-200/80 rounded-xl p-5 flex flex-col justify-between ${heightClassName} animate-pulse`}
      aria-busy="true"
      aria-label={label}
    >
      <div className="flex items-center justify-between">
        <div className="h-3.5 w-36 rounded bg-slate-200/80" />
        <div className="h-3 w-16 rounded bg-slate-100" />
      </div>
      <div className="flex items-end gap-2.5 flex-1 pt-6 pb-2">
        {barHeights.map((hCls, i) => (
          <div
            key={i}
            className={`flex-1 rounded-t-md ${hCls} ${
              i % 2 === 0 ? 'bg-emerald-100/70' : 'bg-slate-100'
            }`}
          />
        ))}
      </div>
      <div className="h-2.5 w-full rounded bg-slate-100" />
    </div>
  );
}
