import React from 'react';

/**
 * Phase-2 Feature Flag: Waiter (/waiter) and Kitchen KDS (/kitchen) remain
 * gated in Phase 1 and excluded from primary Phase-1 navigation.
 */
export const PHASE2_KITCHEN_WAITER_ENABLED = false;

export interface Phase2DisabledScreenProps {
  surfaceName?: string;
  routePath?: string;
  onBack?: () => void;
}

export function Phase2DisabledScreen({
  surfaceName,
  routePath,
  onBack,
}: Phase2DisabledScreenProps): React.ReactElement {
  const cleanRoute = String(routePath || '').toLowerCase();
  const resolvedName =
    surfaceName ||
    (cleanRoute.includes('kitchen')
      ? 'Kitchen Display System (KDS)'
      : cleanRoute.includes('waiter')
        ? 'Waiter Service Portal'
        : 'Phase-2 Operations Portal');

  const handleBack = () => {
    if (typeof onBack === 'function') {
      onBack();
      return;
    }
    if (typeof window !== 'undefined') {
      window.location.assign('/');
    }
  };

  return React.createElement(
    'div',
    {
      className:
        'min-h-screen flex items-center justify-center p-6 bg-[var(--bg-canvas,#FAF8F5)] text-[var(--text-primary,#1C1917)]',
    },
    React.createElement(
      'div',
      {
        className:
          'w-full max-w-md rounded-2xl bg-white border border-[#E7E0D6] shadow-lg p-7 text-center space-y-4',
      },
      React.createElement(
        'div',
        {
          className:
            'mx-auto w-14 h-14 rounded-2xl bg-[#FEF8EE] border border-[#FDE68A] flex items-center justify-center text-2xl',
          'aria-hidden': 'true',
        },
        '🔒',
      ),
      React.createElement(
        'span',
        {
          className:
            'inline-block px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider bg-amber-50 text-amber-800 border border-amber-200',
        },
        'Phase 2 Feature Gate',
      ),
      React.createElement(
        'h1',
        { className: 'text-xl font-extrabold tracking-tight text-stone-900' },
        `${resolvedName} is Disabled in Phase 1`,
      ),
      React.createElement(
        'p',
        { className: 'text-sm text-stone-600 leading-relaxed' },
        'This surface is reserved for Phase 2 rollout (PHASE2_KITCHEN_WAITER_ENABLED = false). Active Phase-1 operations run through Cashier POS, Admin Hub, Delivery Partner, Stock Manager, Storefront, and Table QR.',
      ),
      React.createElement(
        'div',
        { className: 'flex flex-wrap items-center justify-center gap-2.5 pt-2' },
        React.createElement(
          'button',
          {
            type: 'button',
            onClick: handleBack,
            className:
              'px-4 py-2.5 rounded-xl bg-[#C8860A] hover:bg-[#A16207] text-white text-sm font-bold transition-colors cursor-pointer',
          },
          'Go to Storefront',
        ),
        React.createElement(
          'a',
          {
            href: '/cashier',
            className:
              'px-4 py-2.5 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 text-stone-800 text-sm font-semibold transition-colors no-underline',
          },
          'Cashier POS',
        ),
        React.createElement(
          'a',
          {
            href: '/admin',
            className:
              'px-4 py-2.5 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 text-stone-800 text-sm font-semibold transition-colors no-underline',
          },
          'Admin Hub',
        ),
      ),
    ),
  );
}
