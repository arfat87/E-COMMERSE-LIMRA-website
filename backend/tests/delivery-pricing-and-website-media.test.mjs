import "./test-env-guard.mjs";
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_DELIVERY_PRICING,
  DEFAULT_WEBSITE_MEDIA,
  computeHaversineKm,
  isLateNightIst,
  normalizeDeliveryPricingConfig,
  normalizeWebsiteMedia,
  computeDistanceDeliveryFee,
  evaluateDistanceMinimumOrder,
  resetRuntimePricingMediaState
} from "../api/lib/delivery-pricing.js";
import {
  evaluateDistanceMinimumOrder as frontendEvaluateDistanceMinimumOrder
} from "../../frontend/src/lib/customer-account-location.js";
import alertsHandler from "../api/alerts.js";
import customerProfileHandler from "../api/customer-profile.js";
import ordersHandler from "../api/orders.js";
import deliveryHandler from "../api/delivery.js";
import uploadHandler from "../api/upload.js";
import createOrderHandler from "../api/create-order.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../../");

function createMockReqRes({
  method = "GET",
  url = "/",
  headers = {},
  body = {},
  query = {},
  user = null,
  role = null,
  staffId = null
} = {}) {
  const resData = { statusCode: 200, headers: {}, body: null };
  const req = {
    method,
    url,
    headers: { ...headers },
    body,
    query,
    ...(user ? { user } : {}),
    ...(role ? { role } : {}),
    ...(staffId ? { staffId } : {})
  };
  const res = {
    setHeader(k, v) {
      resData.headers[String(k).toLowerCase()] = v;
    },
    getHeader(k) {
      return resData.headers[String(k).toLowerCase()];
    },
    status(code) {
      resData.statusCode = code;
      return this;
    },
    json(data) {
      resData.body = data;
      return this;
    },
    send(data) {
      resData.body = data;
      return this;
    },
    end() {
      return this;
    }
  };
  return { req, res, resData };
}

describe("Sprint #53: Distance Delivery Pricing (₹10/km + Late-Night IST) & Admin Website Media", () => {
  beforeEach(() => {
    resetRuntimePricingMediaState();
  });

  afterEach(() => {
    resetRuntimePricingMediaState();
  });

  it("1. computeDistanceDeliveryFee calculates ₹10/km, min fee, free threshold, and out-of-range check", () => {
    const dayIst = new Date("2026-12-10T08:00:00Z"); // 13:30 IST (daytime)

    // 3.4 km * ₹10/km = ₹34
    const mid = computeDistanceDeliveryFee({
      distanceKm: 3.4,
      subtotal: 400,
      nowDate: dayIst,
      config: DEFAULT_DELIVERY_PRICING
    });
    assert.equal(mid.distanceKm, 3.4);
    assert.equal(mid.distanceFee, 34);
    assert.equal(mid.isLateNight, false);
    assert.equal(mid.lateNightFee, 0);
    assert.equal(mid.totalDeliveryFee, 34);
    assert.equal(mid.withinRange, true);

    // 0.4 km -> ₹4 clamped up to min_delivery_fee ₹10
    const short = computeDistanceDeliveryFee({
      distanceKm: 0.4,
      subtotal: 200,
      nowDate: dayIst,
      config: DEFAULT_DELIVERY_PRICING
    });
    assert.equal(short.totalDeliveryFee, 10);

    // 18 km exceeds max_delivery_distance_km (15 km)
    const far = computeDistanceDeliveryFee({
      distanceKm: 18,
      subtotal: 500,
      nowDate: dayIst,
      config: DEFAULT_DELIVERY_PRICING
    });
    assert.equal(far.withinRange, false);

    // Free delivery above ₹999
    const free = computeDistanceDeliveryFee({
      distanceKm: 5,
      subtotal: 1200,
      nowDate: dayIst,
      config: { ...DEFAULT_DELIVERY_PRICING, free_delivery_above: 999 }
    });
    assert.equal(free.freeDeliveryApplied, true);
    assert.equal(free.totalDeliveryFee, 0);

    // Haversine coordinates distance check (~4.3 km from origin)
    const dKm = computeHaversineKm(21.8603074, 87.4793798, 21.899, 87.4793798);
    assert.ok(dKm > 4.0 && dKm < 4.6, `Expected ~4.3km, got ${dKm}`);
  });

  it("2. isLateNightIst handles overnight wrap (22:00 -> 05:00 IST) accurately and adds surcharge", () => {
    // 23:00 IST = 17:30 UTC -> Late Night TRUE
    const lateEvening = new Date("2026-12-10T17:30:00Z");
    assert.equal(isLateNightIst(lateEvening, 22, 5), true);

    // 02:30 IST = 21:00 UTC (previous day) -> Late Night TRUE
    const pastMidnight = new Date("2026-12-10T21:00:00Z");
    assert.equal(isLateNightIst(pastMidnight, 22, 5), true);

    // 05:00 IST = 23:30 UTC -> Boundary endHour exclusive -> FALSE
    const fiveAmIst = new Date("2026-12-10T23:30:00Z");
    assert.equal(isLateNightIst(fiveAmIst, 22, 5), false);

    // 14:00 IST = 08:30 UTC -> Daytime FALSE
    const afternoonIst = new Date("2026-12-10T08:30:00Z");
    assert.equal(isLateNightIst(afternoonIst, 22, 5), false);

    // Late night fee calculation: 3.4 km * ₹10 + ₹25 = ₹59
    const nightCalc = computeDistanceDeliveryFee({
      distanceKm: 3.4,
      subtotal: 350,
      nowDate: lateEvening,
      config: DEFAULT_DELIVERY_PRICING
    });
    assert.equal(nightCalc.isLateNight, true);
    assert.equal(nightCalc.lateNightFee, 25);
    assert.equal(nightCalc.totalDeliveryFee, 59);
    assert.ok(nightCalc.breakdownLabel.includes("Late Night +₹25"));
  });

  it("3. PUT /api/alerts updates delivery_pricing & website_media and GET /api/customer-profile?publicConfig=maps serves them", async () => {
    const putCall = createMockReqRes({
      method: "PUT",
      user: { id: "owner-1", email: "owner@limra.in" },
      role: "owner",
      body: {
        delivery_pricing: {
          per_km_rate: 12,
          min_delivery_fee: 15,
          late_night_surcharge: 30,
          late_night_start_hour: 22,
          late_night_end_hour: 5
        },
        website_media: {
          hero_bg_url: "https://cdn.example.com/limra-hero-biryani.webp",
          profile_photo_url: "https://cdn.example.com/limra-logo.png",
          hero_headline: "Royal Charcoal Biryani & Kebabs"
        }
      }
    });
    await alertsHandler(putCall.req, putCall.res);
    assert.equal(putCall.resData.statusCode, 200);
    assert.equal(putCall.resData.body.data.delivery_pricing.per_km_rate, 12);
    assert.equal(putCall.resData.body.data.delivery_pricing.late_night_surcharge, 30);
    assert.equal(putCall.resData.body.data.website_media.hero_bg_url, "https://cdn.example.com/limra-hero-biryani.webp");

    // Verify publicConfig=maps returns updated deliveryPricing & websiteMedia
    const mapsCall = createMockReqRes({
      method: "GET",
      query: { publicConfig: "maps" }
    });
    await customerProfileHandler(mapsCall.req, mapsCall.res);
    assert.equal(mapsCall.resData.statusCode, 200);
    assert.equal(mapsCall.resData.body.data.deliveryPricing.per_km_rate, 12);
    assert.equal(mapsCall.resData.body.data.deliveryPricing.min_delivery_fee, 15);
    assert.equal(mapsCall.resData.body.data.websiteMedia.hero_bg_url, "https://cdn.example.com/limra-hero-biryani.webp");
    assert.equal(mapsCall.resData.body.data.websiteMedia.hero_headline, "Royal Charcoal Biryani & Kebabs");

    // Restore defaults cleanly
    const resetCall = createMockReqRes({
      method: "PUT",
      user: { id: "owner-1", email: "owner@limra.in" },
      role: "owner",
      body: {
        delivery_pricing: DEFAULT_DELIVERY_PRICING,
        website_media: DEFAULT_WEBSITE_MEDIA
      }
    });
    await alertsHandler(resetCall.req, resetCall.res);
    assert.equal(resetCall.resData.statusCode, 200);
  });

  it("4. POST /api/orders computes distance_km & delivery_fee from GPS coords and GET /api/delivery returns delivery_pricing_breakdown", async () => {
    const createOrder = createMockReqRes({
      method: "POST",
      body: {
        customerName: "Sayan Das",
        customerPhone: "9876543210",
        orderType: "delivery",
        latitude: 21.8963074, // ~4.0 km north of restaurant
        longitude: 87.4793798,
        notes: "[SOURCE: website]",
        items: [{ name: "Chicken Dum Biryani", quantity: 1, price: 280 }]
      }
    });
    await ordersHandler(createOrder.req, createOrder.res);
    assert.equal(createOrder.resData.statusCode, 201);
    assert.ok(createOrder.resData.body.data.distance_km >= 3.8 && createOrder.resData.body.data.distance_km <= 4.3);
    assert.ok(createOrder.resData.body.data.delivery_fee >= 40, "Delivery fee must reflect ₹10/km distance rate");

    const riderGet = createMockReqRes({
      method: "GET",
      user: { id: "u-rider" },
      role: "delivery",
      staffId: "rider-1"
    });
    await deliveryHandler(riderGet.req, riderGet.res);
    assert.equal(riderGet.resData.statusCode, 200);
    assert.equal(riderGet.resData.body.data.deliveryPricing.per_km_rate, 10);
    const matchingOrder = riderGet.resData.body.data.orders.find((o) => o.id === createOrder.resData.body.data.id);
    assert.ok(matchingOrder, "Delivery order must be visible to rider");
    assert.ok(matchingOrder.delivery_pricing_breakdown, "Order must include delivery_pricing_breakdown");
    assert.equal(matchingOrder.delivery_pricing_breakdown.perKmRate, 10);

    // Sanity check normalizers
    assert.equal(normalizeDeliveryPricingConfig({ per_km_rate: -5 }).per_km_rate, 0);
    assert.equal(normalizeWebsiteMedia({ hero_bg_url: "javascript:alert(1)" }).hero_bg_url, DEFAULT_WEBSITE_MEDIA.hero_bg_url);
  });

  it("5. Vercel vs Local parity: sole api/index.ts & apps/api/src/app.ts mount /api/upload & /api/upload-image within Hobby 12-function limit and upload enforces Supabase Storage (503 when unconfigured, never inline base64) on Vercel", async () => {
    const apiFiles = fs.readdirSync(path.join(ROOT_DIR, "api")).filter((f) => /\.(js|mjs|cjs|ts)$/i.test(f));
    assert.equal(apiFiles.length, 1, `api/ must contain sole index.ts function (found ${apiFiles.join(", ")})`);
    assert.equal(apiFiles[0], "index.ts", "api/index.ts must be the sole Vercel serverless function");
    const routerSrc = fs.readFileSync(path.join(ROOT_DIR, "api/index.ts"), "utf8");
    assert.ok(routerSrc.includes("../apps/api/src/app"), "api/index.ts must import apps/api/src/app");
    const appSrc = fs.readFileSync(path.join(ROOT_DIR, "apps/api/src/app.ts"), "utf8");
    assert.ok(appSrc.includes("./routes/upload"), "apps/api/src/app.ts must import ./routes/upload");
    assert.ok(appSrc.includes('"/api/upload"') && appSrc.includes('"/api/upload-image"'), "apps/api/src/app.ts must mount both /api/upload and /api/upload-image");
    const serverSrc = fs.readFileSync(path.join(ROOT_DIR, "backend/server.js"), "utf8");
    assert.ok(serverSrc.includes('"/api/upload"'), "server.js must mount /api/upload");
    assert.ok(serverSrc.includes('"/api/upload-image"'), "server.js must mount /api/upload-image");

    const prevVercel = process.env.VERCEL;
    process.env.VERCEL = "1";
    try {
      // Tiny 1x1 PNG base64
      const tinyPng =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
      const uploadCall = createMockReqRes({
        method: "POST",
        user: { id: "owner-1", email: "owner@limra.in" },
        role: "owner",
        body: { image: tinyPng, filename: "hero_test.png" }
      });
      await uploadHandler(uploadCall.req, uploadCall.res);
      assert.equal(uploadCall.resData.statusCode, 503);
      assert.equal(uploadCall.resData.body.success, false);
      assert.notEqual(uploadCall.resData.body.storageMode, "inline_data_url");
      assert.match(String(uploadCall.resData.body.error || ""), /storage|bucket/i);
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
    }
  });

  it("6. orders.js extracts [GPS: lat,lng] fallback & persists location_verified; create-order.js computes Razorpay distance delivery fee", async () => {
    // 1. Order with [GPS: lat,lng] only inside notes
    const gpsOrder = createMockReqRes({
      method: "POST",
      body: {
        customerName: "Ankit Sen",
        customerPhone: "9876543219",
        orderType: "delivery",
        notes: "[SOURCE: website] [GPS: 21.8963074,87.4793798]",
        items: [{ name: "Mutton Biryani", quantity: 1, price: 320 }]
      }
    });
    await ordersHandler(gpsOrder.req, gpsOrder.res);
    assert.equal(gpsOrder.resData.statusCode, 201);
    assert.equal(gpsOrder.resData.body.data.location_verified, true);
    assert.equal(gpsOrder.resData.body.data.latitude, 21.8963074);
    assert.ok(gpsOrder.resData.body.data.distance_km >= 3.8);

    // 2. Razorpay create-order with GPS coords & simulator mode computes authoritative distance fee
    const prevKey = process.env.RAZORPAY_KEY_ID;
    const prevSecret = process.env.RAZORPAY_KEY_SECRET;
    const prevSim = process.env.ALLOW_PAYMENT_SIMULATION;
    process.env.RAZORPAY_KEY_ID = "";
    process.env.RAZORPAY_KEY_SECRET = "";
    process.env.ALLOW_PAYMENT_SIMULATION = "true";
    try {
      const rzpCall = createMockReqRes({
        method: "POST",
        body: {
          orderType: "delivery",
          latitude: 21.8963074,
          longitude: 87.4793798,
          items: [{ name: "Chicken Biryani", quantity: 1, price: 280 }]
        }
      });
      await createOrderHandler(rzpCall.req, rzpCall.res);
      assert.equal(rzpCall.resData.statusCode, 200);
      assert.equal(rzpCall.resData.body.success, true);
      // 280 item + >=40 delivery fee = >= 32000 paise
      assert.ok(rzpCall.resData.body.amount >= 32000, `Expected >= 32000 paise, got ${rzpCall.resData.body.amount}`);
    } finally {
      if (prevKey === undefined) delete process.env.RAZORPAY_KEY_ID;
      else process.env.RAZORPAY_KEY_ID = prevKey;
      if (prevSecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
      else process.env.RAZORPAY_KEY_SECRET = prevSecret;
      if (prevSim === undefined) delete process.env.ALLOW_PAYMENT_SIMULATION;
      else process.env.ALLOW_PAYMENT_SIMULATION = prevSim;
    }
  });

  it("7. evaluateDistanceMinimumOrder enforces >5 km (₹500) and >10 km (₹1500) food-only tiers on backend & frontend", () => {
    for (const evalFn of [evaluateDistanceMinimumOrder, frontendEvaluateDistanceMinimumOrder]) {
      // No distance / within 5 km (inclusive of 5.0 km) -> no minimum
      assert.equal(evalFn({ distanceKm: null, foodSubtotal: 120 }).allowed, true);
      assert.equal(evalFn({ distanceKm: null, foodSubtotal: 120 }).requiredMin, 0);
      assert.equal(evalFn({ distanceKm: 5.0, foodSubtotal: 120 }).allowed, true);
      assert.equal(evalFn({ distanceKm: 5.0, foodSubtotal: 120 }).requiredMin, 0);

      // 5.1 km .. 10.0 km -> ₹500 food subtotal required
      const midBlocked = evalFn({ distanceKm: 7.2, foodSubtotal: 450 });
      assert.equal(midBlocked.allowed, false);
      assert.equal(midBlocked.requiredMin, 500);
      assert.equal(midBlocked.shortfall, 50);
      assert.equal(midBlocked.distanceKm, 7.2);

      const midBoundaryBlocked = evalFn({ distanceKm: 10.0, foodSubtotal: 499 });
      assert.equal(midBoundaryBlocked.allowed, false);
      assert.equal(midBoundaryBlocked.requiredMin, 500);
      assert.equal(midBoundaryBlocked.shortfall, 1);

      const midOk = evalFn({ distanceKm: 10.0, foodSubtotal: 500 });
      assert.equal(midOk.allowed, true);
      assert.equal(midOk.requiredMin, 500);
      assert.equal(midOk.shortfall, 0);

      // > 10 km -> ₹1,500 food subtotal required
      const farBlocked = evalFn({ distanceKm: 10.1, foodSubtotal: 1499 });
      assert.equal(farBlocked.allowed, false);
      assert.equal(farBlocked.requiredMin, 1500);
      assert.equal(farBlocked.shortfall, 1);

      const farOk = evalFn({ distanceKm: 12.5, foodSubtotal: 1500 });
      assert.equal(farOk.allowed, true);
      assert.equal(farOk.requiredMin, 1500);
      assert.equal(farOk.shortfall, 0);

      // Admin-configured custom thresholds
      const customCfg = { min_order_above_5km: 600, min_order_above_10km: 1200 };
      const customMid = evalFn({ distanceKm: 6.5, foodSubtotal: 550, config: customCfg });
      assert.equal(customMid.allowed, false);
      assert.equal(customMid.requiredMin, 600);
      assert.equal(customMid.shortfall, 50);

      const customFar = evalFn({ distanceKm: 11.5, foodSubtotal: 1200, config: customCfg });
      assert.equal(customFar.allowed, true);
      assert.equal(customFar.requiredMin, 1200);
    }
  });

  it("8. POST /api/orders & POST /api/create-order reject unmet >5km / >10km food minimums (excluding delivery fee) & respect admin config", async () => {
    // ~7.0 km north of LIMRA (21.8603074 + 0.063 = 21.9233074). Food subtotal ₹450 + ₹70 delivery = ₹520 total, MUST still fail ₹500 food min!
    const lowMidOrder = createMockReqRes({
      method: "POST",
      body: {
        customerName: "Rohan Roy",
        customerPhone: "9876543201",
        orderType: "delivery",
        latitude: 21.9233074,
        longitude: 87.4793798,
        items: [{ name: "Chicken Roll", quantity: 3, price: 150 }]
      }
    });
    await ordersHandler(lowMidOrder.req, lowMidOrder.res);
    assert.equal(lowMidOrder.resData.statusCode, 400);
    assert.equal(lowMidOrder.resData.body.code, "MIN_ORDER_DISTANCE_NOT_MET");
    assert.equal(lowMidOrder.resData.body.details.requiredMin, 500);
    assert.equal(lowMidOrder.resData.body.details.currentSubtotal, 450);
    assert.equal(lowMidOrder.resData.body.details.shortfall, 50);
    assert.match(lowMidOrder.resData.body.error, /excluding delivery charge/i);

    // Same ~7.0 km with ₹500 food subtotal -> accepted (201)
    const okMidOrder = createMockReqRes({
      method: "POST",
      body: {
        customerName: "Rohan Roy",
        customerPhone: "9876543201",
        orderType: "delivery",
        latitude: 21.9233074,
        longitude: 87.4793798,
        items: [{ name: "Special Biryani", quantity: 2, price: 250 }]
      }
    });
    await ordersHandler(okMidOrder.req, okMidOrder.res);
    assert.equal(okMidOrder.resData.statusCode, 201);

    // ~12.0 km north (21.8603074 + 0.108 = 21.9683074) with ₹1200 food subtotal -> rejected (requires ₹1500)
    const lowFarOrder = createMockReqRes({
      method: "POST",
      body: {
        customerName: "Rohan Roy",
        customerPhone: "9876543201",
        orderType: "delivery",
        latitude: 21.9683074,
        longitude: 87.4793798,
        items: [{ name: "Family Biryani Pack", quantity: 2, price: 600 }]
      }
    });
    await ordersHandler(lowFarOrder.req, lowFarOrder.res);
    assert.equal(lowFarOrder.resData.statusCode, 400);
    assert.equal(lowFarOrder.resData.body.code, "MIN_ORDER_DISTANCE_NOT_MET");
    assert.equal(lowFarOrder.resData.body.details.requiredMin, 1500);
    assert.equal(lowFarOrder.resData.body.details.shortfall, 300);

    // Same ~12.0 km with ₹1500 food subtotal -> accepted (201)
    const okFarOrder = createMockReqRes({
      method: "POST",
      body: {
        customerName: "Rohan Roy",
        customerPhone: "9876543201",
        orderType: "delivery",
        latitude: 21.9683074,
        longitude: 87.4793798,
        items: [{ name: "Family Feast Pack", quantity: 3, price: 500 }]
      }
    });
    await ordersHandler(okFarOrder.req, okFarOrder.res);
    assert.equal(okFarOrder.resData.statusCode, 201);

    // POST /api/create-order also rejects unmet distance minimum
    const rzpBlocked = createMockReqRes({
      method: "POST",
      body: {
        orderType: "delivery",
        distance_km: 8.5,
        delivery_fee: 85,
        items: [{ name: "Chicken Biryani", quantity: 1, price: 420 }]
      }
    });
    await createOrderHandler(rzpBlocked.req, rzpBlocked.res);
    assert.equal(rzpBlocked.resData.statusCode, 400);
    assert.equal(rzpBlocked.resData.body.code, "MIN_ORDER_DISTANCE_NOT_MET");
    assert.equal(rzpBlocked.resData.body.details.requiredMin, 500);
    assert.equal(rzpBlocked.resData.body.details.shortfall, 80);

    // Admin customizes thresholds via PUT /api/alerts & GET /api/customer-profile?publicConfig=maps exposes them
    const putCfg = createMockReqRes({
      method: "PUT",
      user: { id: "owner-1", email: "owner@limra.in" },
      role: "owner",
      body: {
        delivery_pricing: {
          min_order_above_5km: 600,
          min_order_above_10km: 1200
        }
      }
    });
    await alertsHandler(putCfg.req, putCfg.res);
    assert.equal(putCfg.resData.statusCode, 200);
    assert.equal(putCfg.resData.body.data.delivery_pricing.min_order_above_5km, 600);
    assert.equal(putCfg.resData.body.data.delivery_pricing.min_order_above_10km, 1200);

    const mapsRes = createMockReqRes({ method: "GET", query: { publicConfig: "maps" } });
    await customerProfileHandler(mapsRes.req, mapsRes.res);
    assert.equal(mapsRes.resData.statusCode, 200);
    assert.equal(mapsRes.resData.body.data.deliveryPricing.min_order_above_5km, 600);
    assert.equal(mapsRes.resData.body.data.deliveryPricing.min_order_above_10km, 1200);
    assert.equal(mapsRes.resData.body.data.min_order_above_5km, 600);
    assert.equal(mapsRes.resData.body.data.min_order_above_10km, 1200);

    // Restore defaults cleanly
    const resetCfg = createMockReqRes({
      method: "PUT",
      user: { id: "owner-1", email: "owner@limra.in" },
      role: "owner",
      body: { delivery_pricing: DEFAULT_DELIVERY_PRICING }
    });
    await alertsHandler(resetCfg.req, resetCfg.res);
    assert.equal(resetCfg.resData.statusCode, 200);
  });

  it("9. GET /api/orders?trackId=&phone= provides RLS-safe guest live tracking with zero PII leak", async () => {
    // 1. Place a guest delivery order (user_id = null, phone with +91 prefix)
    const placed = createMockReqRes({
      method: "POST",
      body: {
        customerName: "Guest Priya",
        customerPhone: "+91 9830011223",
        orderType: "delivery",
        delivery_address: "123 Secret Street, Egra",
        items: [{ name: "Paneer Tikka", quantity: 1, price: 240 }]
      }
    });
    await ordersHandler(placed.req, placed.res);
    assert.equal(placed.resData.statusCode, 201);
    const orderId = placed.resData.body.data.id;

    // 2. Guest fetches live status with matching 10-digit phone -> 200 with ONLY safe fields
    const trackOk = createMockReqRes({
      method: "GET",
      query: { trackId: orderId, phone: "9830011223" }
    });
    await ordersHandler(trackOk.req, trackOk.res);
    assert.equal(trackOk.resData.statusCode, 200);
    assert.equal(trackOk.resData.body.success, true);
    assert.equal(trackOk.resData.body.data.id, orderId);
    assert.equal(trackOk.resData.body.data.status, "pending");
    assert.equal(trackOk.resData.body.data.customer_phone, undefined);
    assert.equal(trackOk.resData.body.data.customer_name, undefined);
    assert.equal(trackOk.resData.body.data.delivery_address, undefined);
    assert.equal(trackOk.resData.headers["cache-control"], "no-store");

    // 3. Admin accepts the order -> guest tracker immediately sees status: confirmed + accepted_at
    const acceptCall = createMockReqRes({
      method: "PATCH",
      user: { id: "admin-1", email: "admin@limra.in" },
      role: "admin",
      body: { id: orderId, status: "confirmed" }
    });
    await ordersHandler(acceptCall.req, acceptCall.res);
    assert.equal(acceptCall.resData.statusCode, 200);

    const trackAccepted = createMockReqRes({
      method: "GET",
      query: { trackId: orderId, phone: "9830011223" }
    });
    await ordersHandler(trackAccepted.req, trackAccepted.res);
    assert.equal(trackAccepted.resData.statusCode, 200);
    assert.equal(trackAccepted.resData.body.data.status, "confirmed");
    assert.ok(trackAccepted.resData.body.data.accepted_at, "accepted_at must be populated when confirmed");

    // 4. Wrong phone -> 404 (no enumeration / no PII)
    const trackWrongPhone = createMockReqRes({
      method: "GET",
      query: { trackId: orderId, phone: "9999999999" }
    });
    await ordersHandler(trackWrongPhone.req, trackWrongPhone.res);
    assert.equal(trackWrongPhone.resData.statusCode, 404);

    // 5. Non-UUID trackId -> 404
    const trackBadUuid = createMockReqRes({
      method: "GET",
      query: { trackId: "not-a-uuid", phone: "9830011223" }
    });
    await ordersHandler(trackBadUuid.req, trackBadUuid.res);
    assert.equal(trackBadUuid.resData.statusCode, 404);

    // 6. Missing phone (guest) -> falls through to auth guard -> 401
    const trackMissingPhone = createMockReqRes({
      method: "GET",
      query: { trackId: orderId }
    });
    await ordersHandler(trackMissingPhone.req, trackMissingPhone.res);
    assert.equal(trackMissingPhone.resData.statusCode, 401);
  });
});
