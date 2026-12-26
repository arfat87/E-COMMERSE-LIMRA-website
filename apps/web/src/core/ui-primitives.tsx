/**
 * apps/web/src/core/ui-primitives.tsx
 *
 * Structured UI primitives in the unified /table Emerald-Slate theme, shared
 * cleanly across Storefront, Admin Command Center, Cashier POS, Delivery Partner,
 * and Stock Manager without introducing any cross-module imports.
 */

import React from 'react';
import { Award, ChefHat, MapPin, QrCode, ShieldCheck } from 'lucide-react';

export interface SectionHeaderProps {
  kicker?: string;
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  accentColor?: string;
}

export function SectionHeader({
  kicker,
  title,
  subtitle,
  action,
  accentColor = '#0c831f',
}: SectionHeaderProps): React.ReactElement {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="space-y-0.5 min-w-0">
        {kicker && (
          <p
            className="text-[11px] font-extrabold uppercase tracking-[0.12em]"
            style={{ color: accentColor }}
          >
            {kicker}
          </p>
        )}
        <h2 className="font-display text-xl sm:text-2xl font-extrabold text-[#0f172a] tracking-tight leading-snug">
          {title}
        </h2>
        {subtitle && <p className="text-xs sm:text-sm text-[#64748b] max-w-2xl">{subtitle}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export interface MetricBentoCardProps {
  label: string;
  value: string | number;
  subtext?: string;
  icon: React.ComponentType<{ className?: string }>;
  tone?: 'emerald' | 'craving' | 'amber' | 'crimson' | 'slate';
  onClick?: () => void;
}

const TONE_STYLES: Record<
  NonNullable<MetricBentoCardProps['tone']>,
  { badge: string; value: string; border: string }
> = {
  emerald: {
    badge: 'bg-[#f0fdf4] text-[#0c831f] border-[#bbf7d0]',
    value: 'text-[#0f172a]',
    border: 'hover:border-[#bbf7d0]',
  },
  craving: {
    badge: 'bg-orange-50 text-[#ea580c] border-orange-200',
    value: 'text-[#0f172a]',
    border: 'hover:border-orange-300',
  },
  amber: {
    badge: 'bg-amber-50 text-[#d97706] border-amber-200',
    value: 'text-[#0f172a]',
    border: 'hover:border-amber-300',
  },
  crimson: {
    badge: 'bg-red-50 text-[#dc2626] border-red-200',
    value: 'text-[#dc2626]',
    border: 'hover:border-red-300',
  },
  slate: {
    badge: 'bg-slate-100 text-slate-700 border-slate-200',
    value: 'text-[#0f172a]',
    border: 'hover:border-slate-300',
  },
};

export function MetricBentoCard({
  label,
  value,
  subtext,
  icon: Icon,
  tone = 'emerald',
  onClick,
}: MetricBentoCardProps): React.ReactElement {
  const style = TONE_STYLES[tone];
  const Wrapper = onClick ? 'button' : 'div';
  return (
    <Wrapper
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`limra-bento-card p-4 text-left flex flex-col justify-between gap-3 ${style.border} ${
        onClick ? 'cursor-pointer w-full' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-[#64748b]">
          {label}
        </span>
        <span
          className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${style.badge}`}
        >
          <Icon className="w-4 h-4" />
        </span>
      </div>
      <div>
        <p className={`text-2xl font-black tracking-tight tabular-nums leading-none ${style.value}`}>
          {value}
        </p>
        {subtext && <p className="text-[11px] font-medium text-[#64748b] mt-1.5">{subtext}</p>}
      </div>
    </Wrapper>
  );
}

export interface StatusPillProps {
  label: string;
  tone?: 'success' | 'danger' | 'warning' | 'neutral';
  pulse?: boolean;
}

export function StatusPill({
  label,
  tone = 'neutral',
  pulse = false,
}: StatusPillProps): React.ReactElement {
  const palette =
    tone === 'success'
      ? 'bg-[#f0fdf4] text-[#0c831f] border-[#bbf7d0]'
      : tone === 'danger'
        ? 'bg-red-50 text-[#dc2626] border-red-200'
        : tone === 'warning'
          ? 'bg-amber-50 text-[#b45309] border-amber-200'
          : 'bg-slate-100 text-slate-700 border-slate-200';
  const dot =
    tone === 'success'
      ? 'bg-[#0c831f]'
      : tone === 'danger'
        ? 'bg-[#dc2626]'
        : tone === 'warning'
          ? 'bg-[#d97706]'
          : 'bg-slate-400';

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-bold ${palette}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${dot} ${pulse ? 'animate-pulse' : ''}`} />
      <span>{label}</span>
    </span>
  );
}

export interface EmptyStateCardProps {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}

export function EmptyStateCard({
  icon: Icon,
  title,
  description,
  actionLabel,
  onAction,
}: EmptyStateCardProps): React.ReactElement {
  return (
    <div className="rounded-3xl bg-white border border-dashed border-[#cbd5e1] p-10 text-center space-y-3">
      <div className="w-12 h-12 rounded-2xl bg-[#f0fdf4] border border-[#bbf7d0] text-[#0c831f] mx-auto flex items-center justify-center">
        <Icon className="w-5 h-5" />
      </div>
      <div className="space-y-1 max-w-sm mx-auto">
        <h3 className="text-sm font-extrabold text-[#0f172a]">{title}</h3>
        <p className="text-xs text-[#64748b] leading-relaxed">{description}</p>
      </div>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="px-4 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-bold cursor-pointer transition-colors"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

export interface StorefrontTrustTexts {
  trust_card_1_title?: string;
  trust_card_1_desc?: string;
  trust_card_2_title?: string;
  trust_card_2_desc?: string;
  trust_card_3_title?: string;
  trust_card_3_desc?: string;
  trust_card_4_title?: string;
  trust_card_4_desc?: string;
}

export interface StorefrontTrustBentoProps {
  dishCount: number;
  maxKm: number;
  onOpenLocation: () => void;
  onOpenTableQr: () => void;
  showTableQr?: boolean;
  trustTexts?: StorefrontTrustTexts;
}

export function StorefrontTrustBento({
  dishCount,
  maxKm,
  onOpenLocation,
  onOpenTableQr,
  showTableQr = true,
  trustTexts,
}: StorefrontTrustBentoProps): React.ReactElement {
  const card1Title = trustTexts?.trust_card_1_title?.trim() || `${dishCount}+ Fresh Dishes`;
  const card1Desc =
    trustTexts?.trust_card_1_desc?.trim() || 'Handi Dum Biryani, Charcoal Kebabs & Wok Chinese';

  const card2Title = trustTexts?.trust_card_2_title?.trim() || 'Live Egra GPS Delivery';
  const card2Desc =
    trustTexts?.trust_card_2_desc?.trim() || `Up to ${maxKm} km radius · Transparent ₹10/km rate`;

  const card3QrTitle = trustTexts?.trust_card_3_title?.trim() || 'Contactless Table QR';
  const card3QrDesc =
    trustTexts?.trust_card_3_desc?.trim() || 'Scan & order live rounds right at Tables 1–19';

  const card3FallbackTitle = trustTexts?.trust_card_3_title?.trim() || 'Kitchen Quality First';
  const card3FallbackDesc =
    trustTexts?.trust_card_3_desc?.trim() || 'Hygienic preparation & hot sealed packaging';

  const card4Title = trustTexts?.trust_card_4_title?.trim() || 'GST & Razorpay Verified';
  const card4Desc =
    trustTexts?.trust_card_4_desc?.trim() || '5% GST (SAC 996331) · Safe UPI, Cards & COD';

  return (
    <section aria-label="LIMRA Hospitality Highlights" className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div className="limra-bento-card p-3.5 sm:p-4 flex items-start gap-3">
        <span className="w-10 h-10 rounded-xl bg-orange-50 border border-orange-200 text-[#ea580c] flex items-center justify-center shrink-0">
          <ChefHat className="w-5 h-5" />
        </span>
        <div className="min-w-0">
          <p className="text-xs sm:text-sm font-extrabold text-[#0f172a] leading-snug">
            {card1Title}
          </p>
          <p className="text-[11px] text-[#64748b] mt-0.5 leading-snug">{card1Desc}</p>
        </div>
      </div>

      <button
        type="button"
        onClick={onOpenLocation}
        className="limra-bento-card p-3.5 sm:p-4 flex items-start gap-3 text-left cursor-pointer"
      >
        <span className="w-10 h-10 rounded-xl bg-[#f0fdf4] border border-[#bbf7d0] text-[#0c831f] flex items-center justify-center shrink-0">
          <MapPin className="w-5 h-5" />
        </span>
        <div className="min-w-0">
          <p className="text-xs sm:text-sm font-extrabold text-[#0f172a] leading-snug">
            {card2Title}
          </p>
          <p className="text-[11px] text-[#64748b] mt-0.5 leading-snug">{card2Desc}</p>
        </div>
      </button>

      {showTableQr ? (
        <button
          type="button"
          onClick={onOpenTableQr}
          className="limra-bento-card p-3.5 sm:p-4 flex items-start gap-3 text-left cursor-pointer"
        >
          <span className="w-10 h-10 rounded-xl bg-[#f0fdf4] border border-[#bbf7d0] text-[#0c831f] flex items-center justify-center shrink-0">
            <QrCode className="w-5 h-5" />
          </span>
          <div className="min-w-0">
            <p className="text-xs sm:text-sm font-extrabold text-[#0f172a] leading-snug">
              {card3QrTitle}
            </p>
            <p className="text-[11px] text-[#64748b] mt-0.5 leading-snug">{card3QrDesc}</p>
          </div>
        </button>
      ) : (
        <div className="limra-bento-card p-3.5 sm:p-4 flex items-start gap-3">
          <span className="w-10 h-10 rounded-xl bg-[#f0fdf4] border border-[#bbf7d0] text-[#0c831f] flex items-center justify-center shrink-0">
            <Award className="w-5 h-5" />
          </span>
          <div className="min-w-0">
            <p className="text-xs sm:text-sm font-extrabold text-[#0f172a] leading-snug">
              {card3FallbackTitle}
            </p>
            <p className="text-[11px] text-[#64748b] mt-0.5 leading-snug">{card3FallbackDesc}</p>
          </div>
        </div>
      )}

      <div className="limra-bento-card p-3.5 sm:p-4 flex items-start gap-3">
        <span className="w-10 h-10 rounded-xl bg-slate-100 border border-slate-200 text-[#0f172a] flex items-center justify-center shrink-0">
          <ShieldCheck className="w-5 h-5" />
        </span>
        <div className="min-w-0">
          <p className="text-xs sm:text-sm font-extrabold text-[#0f172a] leading-snug">
            {card4Title}
          </p>
          <p className="text-[11px] text-[#64748b] mt-0.5 leading-snug">{card4Desc}</p>
        </div>
      </div>
    </section>
  );
}
