import type {
  CanonicalDeliveryStatus,
  CanonicalOrderStatus,
  PaymentMethod,
  PaymentStatus,
  StaffRole,
  TicketStatus,
} from '@limra/shared';

export interface ModuleRouteProps {
  /** Normalized pathname (e.g. '/', '/admin', '/cashier', '/table', '/table/qr-admin', '/privacy') */
  routePath: string;
  /** Current URL hash (e.g. '#panel=stock') */
  routeHash: string;
  /** Navigate helper using History API + app route state sync */
  navigate: (to: string) => void;
}

export interface StaffAccessProfile {
  authenticated: boolean;
  userId: string | null;
  email: string | null;
  name: string | null;
  role: StaffRole | 'customer' | string;
  staffId: string | null;
  isActive: boolean;
  sectionToggles: Record<string, boolean | number>;
  sectionOverrides: Record<string, boolean | number>;
  posPermissions: Record<string, unknown>;
  backofficePermissions: Record<string, unknown>;
  portalPath: string | null;
}

export interface OrderItemRecord {
  id?: string | number;
  order_id?: string | number;
  menu_item_id?: number | null;
  item_name: string;
  name?: string;
  quantity: number;
  qty?: number;
  unit_price: number;
  price?: number;
  line_total?: number;
  gst_applicable?: boolean;
  notes?: string | null;
}

export interface OrderRecord {
  id: string;
  order_number?: number | string | null;
  invoice_number?: string | null;
  sac_code?: string | null;
  gstin?: string | null;
  fssai?: string | null;
  order_type?: string | null;
  table_number?: number | null;
  table_zone?: string | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  delivery_address?: string | null;
  landmark?: string | null;
  delivery_notes?: string | null;
  rider_notes?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  distance_km?: number | null;
  delivery_fee?: number | null;
  late_night_fee?: number | null;
  subtotal?: number | null;
  discount_amount?: number | null;
  cgst_amount?: number | null;
  sgst_amount?: number | null;
  igst_amount?: number | null;
  total_amount?: number | null;
  status?: CanonicalOrderStatus | string | null;
  ticket_status?: TicketStatus | string | null;
  payment_status?: PaymentStatus | string | null;
  payment_method?: PaymentMethod | string | null;
  payment_mode?: string | null;
  delivery_status?: CanonicalDeliveryStatus | string | null;
  delivery_payment_mode?: string | null;
  assigned_delivery_partner_id?: string | null;
  payment_confirmed_by_cashier?: boolean;
  txn_ref?: string | null;
  notes?: string | null;
  current_round?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
  settled_at?: string | null;
  items?: OrderItemRecord[];
  order_items?: OrderItemRecord[];
}

export interface PrinterSettingsRecord {
  restaurant_name?: string;
  restaurant_address?: string;
  restaurant_phone?: string;
  restaurant_logo?: string;
  logo_url?: string;
  bill_logo_url?: string;
  restaurant_gstin?: string;
  restaurant_fssai?: string;
  gstin?: string;
  fssai?: string;
  fssai_number?: string;
  sac_code?: string;
  bill_upi_id?: string;
  upi_id?: string;
  bill_upi_payee_name?: string;
  upi_name?: string;
  bill_qr_size?: 'small' | 'medium' | 'large' | 'none' | string;
  auto_silent_print?: boolean;
  bill_paper_width?: 58 | 80 | number;
  kot_paper_width?: 58 | 80 | number;
  bill_printer_name?: string;
  kot_printer_name?: string;
  cgst_rate?: number;
  sgst_rate?: number;
  bill_copies?: number;
  kot_copies?: number;
  bill_show_logo?: boolean;
  bill_show_tax_summary?: boolean;
  bill_show_upi_qr?: boolean;
  bill_show_review_qr?: boolean;
  bill_header_text?: string;
  bill_review_heading?: string;
  bill_review_subtext?: string;
  bill_review_url?: string;
  bill_footer_message?: string;
  bill_bottom_feed?: number;
  kot_bottom_feed?: number;
  bill_auto_cut?: 'partial' | 'full' | string;
  kot_auto_cut?: 'partial' | 'full' | string;
  bill_font_size?: number;
  bill_font_weight?: string;
  bill_density?: 'ultra-compact' | 'compact' | 'comfortable' | string;
  kot_font_size?: 'medium' | 'large' | 'xlarge' | string;
}

export type PrintJobType = 'BILL' | 'KOT' | 'KOT_AND_BILL';
