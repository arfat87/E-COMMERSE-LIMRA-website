import { assertTestEnvironment } from "./test-env-guard.mjs";
assertTestEnvironment({ runnerName: "Suite #66: Indian GST Rule 46 FY Invoice, SAC 996331, FSSAI & Receipts" });

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Razorpay from "razorpay";

import {
  calculateOrderBilling,
  CGST_RATE_PCT,
  computeDistanceDeliveryFee,
  formatFyInvoiceNumber,
  getIndianFinancialYearCode,
  GST_RATE_PCT,
  MenuItemUpsertDto,
  SAC_RESTAURANT_SERVICE,
  SGST_RATE_PCT,
  validateFssai,
  validateGstin,
} from "../../packages/shared/dist/index.js";
import { app } from "../../apps/api/dist/app.js";
import { setSupabaseClientForTesting } from "../../apps/api/dist/lib/supabase.js";
import { createTestDatabaseSandbox } from "../api/lib/test-guard.js";
import { buildEscPosBill } from "../../frontend/src/lib/escpos.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../../");

describe("Suite #66: M3 Indian GST Rule 46 FY Invoice, SAC 996331, GSTIN/FSSAI & Thermal Receipts", () => {
  it("1. getIndianFinancialYearCode & formatFyInvoiceNumber respect IST Apr 1 – Mar 31 boundaries", () => {
    assert.equal(getIndianFinancialYearCode("2026-04-01"), "26-27");
    assert.equal(formatFyInvoiceNumber(1, "2026-04-01"), "LIM/26-27/0001");

    // 2027-03-31 23:59 IST = 2027-03-31 18:29 UTC -> still FY 26-27
    assert.equal(getIndianFinancialYearCode("2027-03-31T23:59:00+05:30"), "26-27");
    assert.equal(formatFyInvoiceNumber(42, "2027-03-31T23:59:00+05:30"), "LIM/26-27/0042");

    // 2027-04-01 00:01 IST = 2027-03-31 18:31 UTC -> rolls over to FY 27-28!
    assert.equal(getIndianFinancialYearCode("2027-04-01T00:01:00+05:30"), "27-28");
    assert.equal(formatFyInvoiceNumber(1, "2027-04-01T00:01:00+05:30"), "LIM/27-28/0001");

    // Jan 15, 2026 IST -> FY 25-26
    assert.equal(getIndianFinancialYearCode("2026-01-15T12:00:00+05:30"), "25-26");
    assert.equal(formatFyInvoiceNumber(7, "2026-01-15T12:00:00+05:30"), "LIM/25-26/0007");

    // 5-digit sequence overflows padding cleanly
    assert.equal(formatFyInvoiceNumber(12345, "2026-04-01"), "LIM/26-27/12345");
  });

  it("2. validateGstin (15-char) and validateFssai (14-digit) enforce Indian regulatory formats", () => {
    // Valid West Bengal 15-char GSTIN & 14-digit FSSAI
    assert.equal(validateGstin("19AABCU9603R1ZM"), true);
    assert.equal(validateGstin(" 19AABCU9603R1Z5 "), true);
    assert.equal(validateFssai("12824019000123"), true);
    assert.equal(validateFssai(" 12824019000123 "), true);

    // Invalid GSTINs
    assert.equal(validateGstin(""), false);
    assert.equal(validateGstin("19AABCU9603R1Z"), false); // 14 chars
    assert.equal(validateGstin("19AABCU9603R1XM"), false); // missing Z at index 13
    assert.equal(validateGstin("19aabcu9603r1zm"), false); // lowercase

    // Invalid FSSAI numbers
    assert.equal(validateFssai(""), false);
    assert.equal(validateFssai("1282401900012"), false); // 13 digits
    assert.equal(validateFssai("128240190001234"), false); // 15 digits
    assert.equal(validateFssai("1282401900012A"), false); // non-digit
  });

  it("3. calculateOrderBilling computes SAC 996331, 5% GST (2.5% CGST + 2.5% SGST) & Section 15(3) proportional discount", () => {
    assert.equal(SAC_RESTAURANT_SERVICE, "996331");
    assert.equal(GST_RATE_PCT, 5);
    assert.equal(CGST_RATE_PCT, 2.5);
    assert.equal(SGST_RATE_PCT, 2.5);

    // Mixed basket: ₹800 taxable food + ₹200 MRP-exempt beverage, ₹100 flat discount
    // Section 15(3) proportional discount:
    //   taxableShare = 800 / 1000 = 80% -> taxableDiscount = ₹80 -> netTaxable = ₹720
    //   nonTaxableShare = 200 / 1000 = 20% -> nonTaxableDiscount = ₹20 -> netNonTaxable = ₹180
    //   CGST @ 2.5% of 720 = ₹18.00, SGST @ 2.5% of 720 = ₹18.00 -> totalGst = ₹36.00
    //   Grand Total = 1000 - 100 + 36 = ₹936
    const billing = calculateOrderBilling({
      items: [
        { name: "Mutton Biryani", price: 400, quantity: 2, gst_applicable: true },
        { name: "Packaged Water", price: 100, quantity: 2, gst_applicable: false },
      ],
      discountAmt: 100,
    });

    assert.equal(billing.sacCode, "996331");
    assert.equal(billing.subtotal, 1000);
    assert.equal(billing.taxableSubtotal, 800);
    assert.equal(billing.nonTaxableSubtotal, 200);
    assert.equal(billing.taxableDiscountAmt, 80);
    assert.equal(billing.nonTaxableDiscountAmt, 20);
    assert.equal(billing.taxableValue, 720);
    assert.equal(billing.cgstRate, 2.5);
    assert.equal(billing.sgstRate, 2.5);
    assert.equal(billing.cgstAmt, 18);
    assert.equal(billing.sgstAmt, 18);
    assert.equal(billing.totalGst, 36);
    assert.equal(billing.grandTotal, 936);
  });

  it("4. frontend/src/lib/escpos.js & apps/web/src/core/print-bridge.ts render GSTIN, FSSAI, SAC 996331, CGST/SGST split & FY invoice_number", () => {
    const sampleOrder = {
      id: "order-gst-46",
      order_number: 6601,
      invoice_number: "LIM/26-27/0001",
      sac_code: "996331",
      gstin: "19AABCU9603R1ZM",
      fssai: "12824019000123",
      order_type: "dine_in",
      table_number: 5,
      customer_name: "Anirban Roy",
      payment_method: "upi",
      payment_status: "paid",
      created_at: "2026-06-15T12:00:00+05:30",
    };
    const sampleItems = [{ item_name: "Chicken Dum Biryani", quantity: 2, unit_price: 250 }];
    const sampleSettings = {
      restaurant_name: "LIMRA RESTAURANT",
      restaurant_gstin: "19AABCU9603R1ZM",
      restaurant_fssai: "12824019000123",
      bill_paper_width: 80,
      cgst_rate: 2.5,
      sgst_rate: 2.5,
    };

    const escposOutput = buildEscPosBill(sampleOrder, sampleItems, sampleSettings);
    assert.match(escposOutput, /GSTIN:\s*19AABCU9603R1ZM/);
    assert.match(escposOutput, /FSSAI:\s*12824019000123/);
    assert.match(escposOutput, /SAC:\s*996331/);
    assert.match(escposOutput, /Inv:\s*LIM\/26-27\/0001/);
    assert.match(escposOutput, /CGST @ 2\.5%:\s*₹12\.50/);
    assert.match(escposOutput, /SGST @ 2\.5%:\s*₹12\.50/);
    assert.match(escposOutput, /GRAND TOTAL:\s*₹525\.00/);

    // Verify apps/web/src/core/print-bridge.ts renders the exact same Rule-46 regulatory fields in both ESC/POS and HTML receipts
    const printBridgeSrc = fs.readFileSync(
      path.join(ROOT_DIR, "apps/web/src/core/print-bridge.ts"),
      "utf8"
    );
    assert.match(printBridgeSrc, /SAC_RESTAURANT_SERVICE/);
    assert.match(printBridgeSrc, /validateGstin/);
    assert.match(printBridgeSrc, /validateFssai/);
    assert.match(printBridgeSrc, /formatFyInvoiceNumber/);
    assert.match(printBridgeSrc, /GSTIN:\s*\$\{reg\.gstin\}/);
    assert.match(printBridgeSrc, /FSSAI:\s*\$\{reg\.fssai\}/);
    assert.match(printBridgeSrc, /SAC:\s*\$\{reg\.sacCode\}/);
    assert.match(printBridgeSrc, /Inv:\s*\$\{reg\.invoiceNumber\}/);
    assert.match(printBridgeSrc, /CGST @ \$\{cgstRate\}%/);
    assert.match(printBridgeSrc, /SGST @ \$\{sgstRate\}%/);
    assert.match(printBridgeSrc, /GSTIN:\s*\$\{escapeHtml\(reg\.gstin\)\}/);
    assert.match(printBridgeSrc, /FSSAI:\s*\$\{escapeHtml\(reg\.fssai\)\}/);
    assert.match(printBridgeSrc, /SAC:\s*\$\{escapeHtml\(reg\.sacCode\)\}/);
    assert.match(printBridgeSrc, /<strong>\$\{escapeHtml\(reg\.invoiceNumber\)\}<\/strong>/);
  });

  it("5. computeDistanceDeliveryFee(15.01km) returns withinRange:false/rawDistanceKm:15.01, MenuItemUpsertDto normalizes 'nonveg'->'non-veg', and /api/verify-payment order-fetch fallback fails closed", async () => {
    // 1. Distance range check at 15.01 km
    const feeRes = computeDistanceDeliveryFee({ distanceKm: 15.01, subtotal: 2000 });
    assert.equal(feeRes.withinRange, false);
    assert.equal(feeRes.rawDistanceKm, 15.01);

    // 2. MenuItemUpsertDto diet normalization
    const parsedMenu = MenuItemUpsertDto.parse({ price: 100, diet: "nonveg" });
    assert.equal(parsedMenu.diet, "non-veg");

    // 3. POST /api/verify-payment order-fetch fallback fails closed on unpaid/non-INR/gateway failure
    const prevKeyId = process.env.RAZORPAY_KEY_ID;
    const prevViteKeyId = process.env.VITE_RAZORPAY_KEY_ID;
    const prevKeySecret = process.env.RAZORPAY_KEY_SECRET;
    const origAddResources = Razorpay.prototype.addResources;
    setSupabaseClientForTesting(createTestDatabaseSandbox(), true);

    const testKeyId = "rzp_test_failclosed_gate";
    const testKeySecret = "rzp_secret_failclosed_gate";
    process.env.RAZORPAY_KEY_ID = testKeyId;
    process.env.RAZORPAY_KEY_SECRET = testKeySecret;

    const sign = (orderId, paymentId) =>
      crypto.createHmac("sha256", testKeySecret).update(`${orderId}|${paymentId}`).digest("hex");

    try {
      // 3a. payments.fetch throws; orders.fetch returns status: "created" -> 400 PAYMENT_NOT_CAPTURED
      Razorpay.prototype.addResources = function () {
        this.payments = {
          fetch: async () => {
            throw new Error("payment lookup unavailable");
          },
        };
        this.orders = {
          fetch: async () => ({ amount: 50000, currency: "INR", status: "created" }),
        };
      };

      const createdRes = await app.request("/api/verify-payment", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.81" },
        body: JSON.stringify({
          razorpay_order_id: "order_fb_created",
          razorpay_payment_id: "pay_fb_created",
          razorpay_signature: sign("order_fb_created", "pay_fb_created"),
          amount: 500,
        }),
      });
      assert.equal(createdRes.status, 400);
      const createdBody = await createdRes.json();
      assert.equal(createdBody.code, "PAYMENT_NOT_CAPTURED");

      // 3b. payments.fetch throws; orders.fetch returns non-INR currency -> 400 CURRENCY_MISMATCH
      Razorpay.prototype.addResources = function () {
        this.payments = {
          fetch: async () => {
            throw new Error("payment lookup unavailable");
          },
        };
        this.orders = {
          fetch: async () => ({ amount: 50000, currency: "USD", status: "paid" }),
        };
      };

      const usdRes = await app.request("/api/verify-payment", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.82" },
        body: JSON.stringify({
          razorpay_order_id: "order_fb_usd",
          razorpay_payment_id: "pay_fb_usd",
          razorpay_signature: sign("order_fb_usd", "pay_fb_usd"),
          amount: 500,
        }),
      });
      assert.equal(usdRes.status, 400);
      const usdBody = await usdRes.json();
      assert.equal(usdBody.code, "CURRENCY_MISMATCH");

      // 3c. Both payments.fetch and orders.fetch throw -> 502 GATEWAY_VERIFICATION_FAILED
      Razorpay.prototype.addResources = function () {
        this.payments = {
          fetch: async () => {
            throw new Error("gateway down");
          },
        };
        this.orders = {
          fetch: async () => {
            throw new Error("gateway down");
          },
        };
      };

      const downRes = await app.request("/api/verify-payment", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.83" },
        body: JSON.stringify({
          razorpay_order_id: "order_fb_down",
          razorpay_payment_id: "pay_fb_down",
          razorpay_signature: sign("order_fb_down", "pay_fb_down"),
          amount: 500,
        }),
      });
      assert.equal(downRes.status, 502);
      const downBody = await downRes.json();
      assert.equal(downBody.code, "GATEWAY_VERIFICATION_FAILED");
    } finally {
      Razorpay.prototype.addResources = origAddResources;
      if (prevKeyId === undefined) delete process.env.RAZORPAY_KEY_ID;
      else process.env.RAZORPAY_KEY_ID = prevKeyId;
      if (prevViteKeyId === undefined) delete process.env.VITE_RAZORPAY_KEY_ID;
      else process.env.VITE_RAZORPAY_KEY_ID = prevViteKeyId;
      if (prevKeySecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
      else process.env.RAZORPAY_KEY_SECRET = prevKeySecret;
      setSupabaseClientForTesting(createTestDatabaseSandbox(), true);
    }
  });
});
