/**
 * @limra/shared — Canonical Zod v4 DTOs & Validation Schemas
 */

import { z } from "zod";
import {
  CANONICAL_DELIVERY_STATUSES,
  CANONICAL_ORDER_STATUSES,
  FSSAI_REGEX,
  GSTIN_REGEX,
  HOLD_SETTLE_PAYMENT_METHODS,
  STAFF_ROLES,
  UTR_12_DIGIT_REGEX,
  VALID_PAYMENT_STATUSES,
  VALID_TICKET_STATUSES,
} from "./enums.js";

/**
 * Mandatory Hold-Bill Cash vs Online/UPI Settlement Gate:
 * - NO `.default()` on `payment_method` (cashier MUST explicitly pick a payment mode)
 * - `payment_confirmed_by_cashier` MUST be literal `true`
 */
export const HoldBillSettleSchema = z.object({
  payment_method: z.enum(HOLD_SETTLE_PAYMENT_METHODS),
  payment_confirmed_by_cashier: z.literal(true),
  txn_ref: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  idempotency_key: z.string().trim().min(1).max(120).optional().nullable(),
});
export type HoldBillSettleInput = z.infer<typeof HoldBillSettleSchema>;

export const OrderLineItemInputSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  menu_item_id: z.coerce.number().int().positive().optional().nullable(),
  combo_id: z.coerce.number().int().positive().optional().nullable(),
  name: z.string().trim().min(1).max(120).optional(),
  item_name: z.string().trim().min(1).max(120).optional(),
  quantity: z.coerce.number().positive().optional(),
  qty: z.coerce.number().positive().optional(),
  price: z.coerce.number().nonnegative().optional(),
  unit_price: z.coerce.number().nonnegative().optional(),
  gst_applicable: z.boolean().optional(),
  notes: z.string().max(400).optional().nullable(),
});

export const CreateOrderDto = z
  .object({
    customerName: z.string().trim().max(120).optional(),
    customer_name: z.string().trim().max(120).optional(),
    customerPhone: z.string().trim().max(30).optional(),
    customer_phone: z.string().trim().max(30).optional(),
    items: z.array(OrderLineItemInputSchema).min(1, "Order must contain at least one item."),
    notes: z.string().max(2000).optional().nullable(),
    orderType: z.enum(["delivery", "pickup", "takeaway", "table", "dine_in"]).optional(),
    order_type: z.enum(["delivery", "pickup", "takeaway", "table", "dine_in"]).optional(),
    tableNumber: z.coerce.number().int().min(1).max(99).optional().nullable(),
    table_number: z.coerce.number().int().min(1).max(99).optional().nullable(),
    tableZone: z.enum(["indoor", "outdoor"]).optional().nullable(),
    table_zone: z.enum(["indoor", "outdoor"]).optional().nullable(),
    latitude: z.number().min(-90).max(90).optional().nullable(),
    longitude: z.number().min(-180).max(180).optional().nullable(),
    distanceKm: z.number().nonnegative().optional().nullable(),
    distance_km: z.number().nonnegative().optional().nullable(),
    deliveryFee: z.number().nonnegative().optional().nullable(),
    delivery_fee: z.number().nonnegative().optional().nullable(),
    landmark: z.string().max(160).optional().nullable(),
    deliveryAddress: z.string().max(400).optional().nullable(),
    delivery_address: z.string().max(400).optional().nullable(),
    deliveryNotes: z.string().max(200).optional().nullable(),
    delivery_notes: z.string().max(200).optional().nullable(),
    locationVerified: z.boolean().optional(),
    location_verified: z.boolean().optional(),
    couponCode: z.string().trim().max(40).optional().nullable(),
    coupon_code: z.string().trim().max(40).optional().nullable(),
    paymentMethod: z
      .enum(["cash", "upi", "card", "mixed", "razorpay", "cod", "online", "pay_later"])
      .optional(),
    payment_method: z
      .enum(["cash", "upi", "card", "mixed", "razorpay", "cod", "online", "pay_later"])
      .optional(),
    paymentStatus: z.enum(VALID_PAYMENT_STATUSES).optional(),
    payment_status: z.enum(VALID_PAYMENT_STATUSES).optional(),
    txnRef: z.string().trim().max(120).optional().nullable(),
    txn_ref: z.string().trim().max(120).optional().nullable(),
    idempotencyKey: z.string().trim().max(120).optional().nullable(),
    idempotency_key: z.string().trim().max(120).optional().nullable(),
  })
  .superRefine((val, ctx) => {
    const tableNum = val.tableNumber ?? val.table_number ?? null;
    const type = val.orderType ?? val.order_type ?? (tableNum ? "table" : "delivery");
    if (type === "delivery") {
      const name = String(val.customerName ?? val.customer_name ?? "").trim();
      const phone = String(val.customerPhone ?? val.customer_phone ?? "").trim();
      if (!name) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["customerName"],
          message: "Customer name is required for delivery orders.",
        });
      }
      if (!phone) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["customerPhone"],
          message: "Customer phone is required for delivery orders.",
        });
      }
    }
  });
export type CreateOrderInput = z.infer<typeof CreateOrderDto>;

export const PatchOrderDto = z
  .object({
    id: z.union([z.string().trim().min(1), z.number().int().positive()]).optional(),
    order_number: z.coerce.number().int().positive().optional(),
    status: z.enum(CANONICAL_ORDER_STATUSES).optional(),
    payment_status: z.enum(VALID_PAYMENT_STATUSES).optional(),
    payment_method: z.enum(["cash", "upi", "card", "mixed", "razorpay", "pay_later"]).optional(),
    payment_confirmed_by_cashier: z.boolean().optional(),
    ticket_status: z.enum(VALID_TICKET_STATUSES).optional(),
    delivery_status: z.enum(CANONICAL_DELIVERY_STATUSES).optional(),
    txn_ref: z.string().trim().max(120).optional().nullable(),
    notes: z.string().max(2000).optional().nullable(),
    action: z.enum(["void", "amend", "settle"]).optional(),
    reason: z.string().trim().min(3).max(500).optional(),
    manager_pin: z.string().trim().min(4).max(12).optional(),
    updated_items: z.array(z.record(z.string(), z.unknown())).optional(),
    updated_fields: z.record(z.string(), z.unknown()).optional(),
    idempotency_key: z.string().trim().max(120).optional().nullable(),
  })
  .refine((d) => Boolean(d.id || d.order_number), "Order id or order_number is required.");
export type PatchOrderInput = z.infer<typeof PatchOrderDto>;

export const RiderLocationDto = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy: z.number().nonnegative().optional().nullable(),
  heading: z.number().min(0).max(360).optional().nullable(),
  speed: z.number().nonnegative().optional().nullable(),
  orderId: z.string().trim().min(1).optional().nullable(),
  order_id: z.string().uuid().optional().nullable(),
  rider_id: z.string().trim().min(1).optional(),
});
export type RiderLocationInput = z.infer<typeof RiderLocationDto>;

export const DeliveryActionDto = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("accept_order"),
    orderId: z.string().trim().min(1),
    partnerId: z.string().trim().min(1).optional().nullable(),
  }),
  z.object({
    action: z.literal("update_rider_location"),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    accuracy: z.number().nonnegative().optional().nullable(),
    heading: z.number().min(0).max(360).optional().nullable(),
    speed: z.number().nonnegative().optional().nullable(),
    orderId: z.string().trim().min(1).optional().nullable(),
  }),
  z.object({
    action: z.literal("set_default_partner"),
    partnerId: z.string().trim().min(1).nullable(),
  }),
  z.object({
    action: z.literal("assign_partner"),
    orderId: z.string().trim().min(1),
    partnerId: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal("update_status"),
    orderId: z.string().trim().min(1),
    status: z.enum(["accepted", "picked_up", "out_for_delivery", "delivered"]),
    notes: z.string().trim().max(500).optional().nullable(),
    partnerId: z.string().trim().min(1).optional().nullable(),
  }),
  z.object({
    action: z.literal("create_doorstep_payment_link"),
    orderId: z.string().trim().min(1),
  }),
  z
    .object({
      action: z.literal("collect_payment"),
      orderId: z.string().trim().min(1),
      paymentMode: z.enum(["cash", "upi"]),
      amount: z.number().positive().optional(),
      txnRef: z.string().trim().max(100).optional().nullable(),
    })
    .superRefine((val, ctx) => {
      if (val.paymentMode === "upi") {
        const ref = String(val.txnRef || "").trim();
        const valid = UTR_12_DIGIT_REGEX.test(ref) || /^pay_[A-Za-z0-9]{6,}$/.test(ref);
        if (!valid) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["txnRef"],
            message: "A valid 12-digit UPI UTR / Transaction Reference is required for UPI collection.",
          });
        }
      }
    }),
  z.object({
    action: z.literal("settle_handover"),
    riderId: z.string().trim().min(1),
  }),
]);
export type DeliveryActionInput = z.infer<typeof DeliveryActionDto>;

export const MenuItemUpsertDto = z.object({
  id: z.coerce.number().int().positive().optional(),
  name: z.string().trim().min(1).max(120).optional(),
  category: z.string().trim().min(1).max(80).optional(),
  diet: z.preprocess((v) => (v === "nonveg" ? "non-veg" : v), z.enum(["veg", "non-veg", "egg", "vegan"])).optional(),
  price: z.number().nonnegative(),
  mrp: z.number().nonnegative().optional().nullable(),
  description: z.string().max(4000).optional(),
  image: z.string().trim().max(500).optional(),
  available: z.boolean().optional(),
  featured: z.boolean().optional(),
  gst_applicable: z.boolean().optional(),
  sac_code: z.string().trim().regex(/^[0-9]{4,8}$/).optional(),
  is_combo: z.boolean().optional(),
  combo_items: z.array(z.record(z.string(), z.unknown())).optional(),
  is_deleted: z.boolean().optional(),
  sort_order: z.number().int().optional(),
});
export type MenuItemUpsertInput = z.infer<typeof MenuItemUpsertDto>;

export const CreateStaffDto = z.object({
  action: z.literal("create_staff").optional(),
  name: z.string().trim().min(1, "Staff name is required.").max(120),
  email: z
    .string()
    .trim()
    .email("A valid staff email is required.")
    .transform((s) => s.toLowerCase()),
  phone: z.string().trim().max(30).optional().default(""),
  role: z.enum(STAFF_ROLES),
  password: z.string().min(8, "Password must be at least 8 characters.").max(128).optional(),
  shift: z.string().trim().max(80).optional(),
  sectionOverrides: z.record(z.string(), z.union([z.boolean(), z.number()])).optional(),
});
export type CreateStaffInput = z.infer<typeof CreateStaffDto>;

export const PatchRbacDto = z
  .object({
    roleId: z.string().trim().min(1).optional(),
    staffId: z.string().trim().min(1).optional(),
    sectionToggles: z.record(z.string(), z.union([z.boolean(), z.number()])).optional(),
    sectionOverrides: z.record(z.string(), z.union([z.boolean(), z.number()])).optional(),
    posPermissions: z.record(z.string(), z.unknown()).optional(),
    backofficePermissions: z.record(z.string(), z.unknown()).optional(),
    cashierGuardrails: z
      .object({
        max_discount_pct: z.number().min(0).max(100).optional(),
        require_pin_for_void_refund: z.boolean().optional(),
        sales_days_limit: z.number().int().min(0).max(365).optional(),
      })
      .optional(),
    maxDiscountPct: z.number().min(0).max(100).optional(),
    salesDaysLimit: z.number().int().min(0).max(365).optional(),
    role: z.enum(STAFF_ROLES).optional(),
    isActive: z.boolean().optional(),
    shift: z.string().trim().max(80).optional(),
    phone: z.string().trim().max(30).optional(),
    name: z.string().trim().max(120).optional(),
  })
  .refine((d) => Boolean(d.roleId || d.staffId), "Either roleId or staffId is required.");
export type PatchRbacInput = z.infer<typeof PatchRbacDto>;

export const AuthRequestDto = z.object({
  action: z
    .enum([
      "send_otp",
      "verify_otp",
      "send_email_otp",
      "verify_email_otp",
      "login",
      "register",
      "sync_session",
      "sync-session",
      "logout",
    ])
    .optional(),
  method: z.enum(["phone", "email"]).optional(),
  phone: z.string().trim().max(30).optional(),
  email: z.string().trim().email().optional(),
  otp: z.string().trim().regex(/^\d{4,8}$/, "OTP must be 4–8 digits.").optional(),
  password: z.string().min(6).max(128).optional(),
  name: z.string().trim().max(120).optional(),
});
export type AuthRequestInput = z.infer<typeof AuthRequestDto>;

export const CustomerAddressDto = z.object({
  id: z.string().trim().max(64).optional(),
  label: z.enum(["Home", "Work", "Other"]).optional(),
  address_line: z.string().trim().max(300).optional(),
  address: z.string().trim().max(300).optional(),
  landmark: z.string().trim().max(160).optional(),
  delivery_area: z.string().trim().max(120).optional(),
  delivery_notes: z.string().trim().max(200).optional(),
  latitude: z.number().min(-90).max(90).optional().nullable(),
  longitude: z.number().min(-180).max(180).optional().nullable(),
  location_verified: z.boolean().optional(),
  is_default: z.boolean().optional(),
});

export const CustomerProfileDto = z.object({
  name: z.string().trim().max(120).optional().nullable(),
  email: z.string().trim().email().optional().nullable(),
  phone: z.string().trim().regex(/^\d{10}$/, "Phone must be 10 digits.").optional().nullable(),
  addresses: z.array(CustomerAddressDto).max(10).optional(),
  default_address_id: z.string().trim().max(64).optional().nullable(),
  privacy_prefs: z
    .object({
      save_addresses: z.boolean().optional(),
      order_updates: z.boolean().optional(),
      promo_offers: z.boolean().optional(),
      share_live_location: z.boolean().optional(),
    })
    .optional(),
  favorite_items: z.array(z.union([z.string(), z.number()])).optional(),
});
export type CustomerProfileInput = z.infer<typeof CustomerProfileDto>;

export const StockMovementDto = z
  .object({
    type: z.enum(["IN", "OUT", "ADJUSTMENT"]),
    sku: z.string().trim().min(1).max(64).optional(),
    itemId: z.string().trim().min(1).max(64).optional(),
    date: z.string().trim().min(8).max(32).optional(),
    qty: z.number().positive(),
    costPrice: z.number().nonnegative().optional(),
    supplier: z.string().trim().max(120).optional(),
    usedBy: z.string().trim().max(120).optional(),
    unit: z.string().trim().max(32).optional(),
    notes: z.string().trim().max(500).optional(),
  })
  .refine((d) => Boolean(d.sku || d.itemId), "Either sku or itemId is required.");
export type StockMovementInput = z.infer<typeof StockMovementDto>;

export const TableActionDto = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("transfer"),
      from_table: z.coerce.number().int().min(1).max(19),
      to_table: z.coerce.number().int().min(1).max(19),
      order_id: z.string().uuid().optional(),
    })
    .refine((d) => d.from_table !== d.to_table, "Source and target tables must be different."),
  z
    .object({
      action: z.literal("swap"),
      table_a: z.coerce.number().int().min(1).max(19),
      table_b: z.coerce.number().int().min(1).max(19),
    })
    .refine((d) => d.table_a !== d.table_b, "Tables to swap must be different."),
  z.object({
    action: z.literal("request_service"),
    table_number: z.coerce.number().int().min(1).max(19),
    service_type: z.enum(["water", "cutlery", "bill", "waiter", "clean"]),
    notes: z.string().trim().max(300).optional(),
  }),
  z.object({
    action: z.literal("place_round"),
    table_number: z.coerce.number().int().min(1).max(19),
    table_zone: z.enum(["indoor", "outdoor"]).optional(),
    items: z.array(OrderLineItemInputSchema).min(1),
    notes: z.string().trim().max(1000).optional(),
  }),
]);
export type TableActionInput = z.infer<typeof TableActionDto>;

const optionalGstinSchema = z
  .preprocess(
    (v) => (typeof v === "string" ? v.trim().toUpperCase() : v),
    z.union([
      z.literal(""),
      z.string().regex(GSTIN_REGEX, "Invalid 15-character Indian GSTIN format."),
    ])
  )
  .optional()
  .nullable();

const optionalFssaiSchema = z
  .preprocess(
    (v) => (typeof v === "string" ? v.trim() : v),
    z.union([
      z.literal(""),
      z.string().regex(FSSAI_REGEX, "Invalid 14-digit FSSAI license number."),
    ])
  )
  .optional()
  .nullable();

const paperWidthSchema = z.coerce
  .number()
  .refine((v) => v === 58 || v === 80, "Paper width must be 58 or 80 mm.");

export const PrinterSettingsUpdateDto = z.object({
  restaurant_name: z.string().trim().min(1).max(160).optional(),
  restaurant_address: z.string().trim().max(400).optional().nullable(),
  restaurant_phone: z.string().trim().max(40).optional().nullable(),
  restaurant_gstin: optionalGstinSchema,
  gstin: optionalGstinSchema,
  restaurant_fssai: optionalFssaiSchema,
  fssai: optionalFssaiSchema,
  sac_code: z.string().trim().regex(/^[0-9]{4,8}$/, "SAC code must be 4–8 digits.").optional().nullable(),
  bill_upi_id: z.string().trim().max(120).optional().nullable(),
  cgst_rate: z.coerce.number().min(0).max(50).optional(),
  sgst_rate: z.coerce.number().min(0).max(50).optional(),
  auto_silent_print: z.boolean().optional(),
  bill_printer_name: z.string().trim().max(160).optional().nullable(),
  kot_printer_name: z.string().trim().max(160).optional().nullable(),
  bill_paper_width: paperWidthSchema.optional(),
  kot_paper_width: paperWidthSchema.optional(),
  bill_auto_cut: z.enum(["partial", "full"]).optional(),
  kot_auto_cut: z.enum(["partial", "full"]).optional(),
  bill_bottom_feed: z.coerce.number().int().min(0).max(10).optional(),
  kot_bottom_feed: z.coerce.number().int().min(0).max(10).optional(),
  bill_copies: z.coerce.number().int().min(1).max(5).optional(),
  kot_copies: z.coerce.number().int().min(1).max(5).optional(),
  bill_show_logo: z.boolean().optional(),
  bill_show_tax_summary: z.boolean().optional(),
  bill_show_upi_qr: z.boolean().optional(),
  bill_show_review_qr: z.boolean().optional(),
  bill_header_text: z.string().max(300).optional().nullable(),
  bill_footer_message: z.string().max(300).optional().nullable(),
  bill_review_heading: z.string().max(160).optional().nullable(),
  bill_review_subtext: z.string().max(240).optional().nullable(),
  bill_review_url: z.string().trim().max(500).optional().nullable(),
});
export type PrinterSettingsUpdateInput = z.infer<typeof PrinterSettingsUpdateDto>;

export const SetStaffPinDto = z.object({
  staffId: z.string().trim().min(1, "staffId is required."),
  pin: z.string().regex(/^\d{4,8}$/, "PIN must be 4–8 digits."),
});
export type SetStaffPinInput = z.infer<typeof SetStaffPinDto>;
