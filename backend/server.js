import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { WebSocketServer } from "ws";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT || 3000;

// Resolve static dist directory from frontend/dist
const CANDIDATE_DIST_DIRS = [
  path.join(__dirname, "../frontend/dist"),
  path.join(__dirname, "dist"),
  path.join(__dirname, "../dist")
];

let DIST_DIR = CANDIDATE_DIST_DIRS.find(dir => fs.existsSync(dir)) || path.join(__dirname, "../frontend/dist");
const FRONTEND_DIR = path.join(__dirname, "../frontend");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf"
};

const apiHandlers = {
  "/api/db": () => import("./api/db.js"),
  "/api/orders": () => import("./api/orders.js"),
  "/api/menu": () => import("./api/menu.js"),
  "/api/upload": () => import("./api/upload.js"),
  "/api/upload-image": () => import("./api/upload.js"),
  "/api/db-status": () => import("./api/db-status.js"),
  "/api/verify-payment": () => import("./api/verify-payment.js"),
  "/api/create-order": () => import("./api/create-order.js"),
  "/api/webhook": () => import("./api/webhook.js"),
  "/api/razorpay-webhook": () => import("./api/webhook.js"),
  "/api/analytics": () => import("./api/analytics.js"),
  "/api/auth": () => import("./api/auth.js"),
  "/api/print-silent": () => import("./api/print-silent.js"),
  "/api/rbac": () => import("./api/rbac.js"),
  "/api/delivery": () => import("./api/delivery.js"),
  "/api/customer-profile": () => import("./api/customer-profile.js"),
  "/api/alerts": () => import("./api/alerts.js"),
  "/api/cron-watchdog": () => import("./api/cron-watchdog.js")
};

async function parseBody(req) {
  return new Promise((resolve) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
      return resolve({ body: {}, rawBody: "" });
    }
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString();
      if (!rawBody) return resolve({ body: {}, rawBody: "" });
      try {
        resolve({ body: JSON.parse(rawBody), rawBody });
      } catch (e) {
        resolve({ body: rawBody, rawBody });
      }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = reqUrl.pathname.replace(/\/+$/, "") || "/";

  const reqOrigin = req.headers.origin;
  if (reqOrigin) {
    res.setHeader("Access-Control-Allow-Origin", reqOrigin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-Idempotency-Key"
  );
  res.setHeader("Access-Control-Allow-Private-Network", "true");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");

  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    res.statusCode = 204;
    return res.end();
  }

  // 1. API ROUTES DISPATCHER
  if (pathname.startsWith("/api/")) {
    const handlerLoader = apiHandlers[pathname] || (pathname.startsWith("/api/auth") ? apiHandlers["/api/auth"] : null);
    if (handlerLoader) {
      try {
        const { default: handler } = await handlerLoader();
        const { body, rawBody } = await parseBody(req);
        
        const mockReq = {
          method: req.method,
          url: req.url,
          query: Object.fromEntries(reqUrl.searchParams.entries()),
          body,
          rawBody,
          headers: req.headers
        };

        const mockRes = {
          statusCode: 200,
          setHeader: (k, v) => res.setHeader(k, v),
          getHeader: (k) => res.getHeader(k),
          status(code) {
            res.statusCode = code;
            return this;
          },
          json(data) {
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify(data));
            return this;
          },
          send(data) {
            res.end(typeof data === "string" ? data : JSON.stringify(data));
            return this;
          },
          end(data) {
            res.end(data);
            return this;
          }
        };

        return await handler(mockReq, mockRes);
      } catch (err) {
        console.error(`[API Error ${pathname}]:`, err);
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify({ error: err.message || "Internal Server Error" }));
      }
    } else {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ error: `API route ${pathname} not found` }));
    }
  }

  // 2. STATIC FILE SERVING
  const STAFF_PORTAL_PATHS = new Set(["/cashier", "/waiter", "/delivery", "/kitchen", "/stock-user"]);
  let relativePath = pathname === "/" ? "index.html" : pathname.slice(1);
  if (STAFF_PORTAL_PATHS.has(pathname.replace(/\/+$/, ""))) relativePath = "portal.html";
  let filePath = path.join(DIST_DIR, relativePath);

  if (!fs.existsSync(filePath) && fs.existsSync(filePath + ".html")) {
    filePath = filePath + ".html";
  }

  // If filePath is a directory, check for index.html inside it
  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    const dirIndex = path.join(filePath, "index.html");
    if (fs.existsSync(dirIndex)) {
      filePath = dirIndex;
    }
  }

  // Fallback to frontend raw directory if dist is not yet built
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    let rawPath = path.join(FRONTEND_DIR, relativePath);
    if (!fs.existsSync(rawPath) && fs.existsSync(rawPath + ".html")) {
      rawPath = rawPath + ".html";
    }
    if (fs.existsSync(rawPath) && fs.statSync(rawPath).isDirectory()) {
      const rawDirIndex = path.join(rawPath, "index.html");
      if (fs.existsSync(rawDirIndex)) {
        rawPath = rawDirIndex;
      }
    }
    if (fs.existsSync(rawPath) && fs.statSync(rawPath).isFile()) {
      filePath = rawPath;
    }
  }

  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    res.statusCode = 200;
    res.setHeader("Content-Type", contentType);
    return fs.createReadStream(filePath).pipe(res);
  }

  const fallbackIndex = path.join(DIST_DIR, "index.html");
  if (fs.existsSync(fallbackIndex)) {
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return fs.createReadStream(fallbackIndex).pipe(res);
  }

  res.statusCode = 404;
  res.end("404 Not Found");
});

// ═════════════════════════════════════════════════════════════════════════════
// LOCAL THERMAL PRINT BRIDGE — WEBSOCKET SERVER (Port 3000 Loopback Channel)
// Zero-preflight, bi-directional channel directly accessible from HTTPS POS
// ═════════════════════════════════════════════════════════════════════════════
const wss = new WebSocketServer({ server });

wss.on("connection", (ws) => {
  ws.on("message", async (data) => {
    let msg = {};
    try {
      msg = JSON.parse(data.toString());
    } catch (parseErr) {
      return ws.send(JSON.stringify({ success: false, error: "Invalid JSON message" }));
    }

    if (msg.action === "ping") {
      return ws.send(JSON.stringify({
        status: "ok",
        service: "limra-thermal-bridge",
        printer: "RP3200 plus(U) 1",
        model: "TVS RP 3200 Plus",
        timestamp: Date.now()
      }));
    }

    if (msg.action === "print") {
      try {
        const {
          getWindowsPrinters,
          resolvePrinterNameFromList,
          printHtmlViaWorker,
          sendToWindowsSpooler,
          convertEscPosToPlainText,
          convertHtmlToPlainText,
          resolveElectronBinary,
          isDuplicateJob
        } = await import("./api/print-silent.js");

        const { html, escposText, plainText, printerName, paperWidth, jobId } = msg;

        if (typeof isDuplicateJob === 'function' && isDuplicateJob(jobId, html || escposText || plainText)) {
          return ws.send(JSON.stringify({
            success: true,
            action: "print_result",
            jobId: jobId || null,
            hardware_confirmed: true,
            deduplicated: true,
            deviceName: printerName || "RP3200 plus(U) 1"
          }));
        }
        const printers = await getWindowsPrinters();
        const resolvedDevice = resolvePrinterNameFromList(printerName || "RP3200 plus(U) 1", printers);

        let printResult = null;
        const electronBin = resolveElectronBinary();
        if (html && process.platform === "win32" && electronBin) {
          try {
            printResult = await printHtmlViaWorker(html, resolvedDevice, paperWidth || 80);
          } catch (workerErr) {
            console.warn("[WS Print] Worker error, falling back to direct spooler:", workerErr.message);
          }
        }

        if (!printResult) {
          let textToPrint = "";
          if (escposText) textToPrint = convertEscPosToPlainText(escposText);
          else if (plainText) textToPrint = String(plainText);
          else if (html) textToPrint = convertHtmlToPlainText(html);

          if (!textToPrint) {
            return ws.send(JSON.stringify({
              success: false,
              action: "print_result",
              jobId: jobId || null,
              error: "No printable content provided in print job"
            }));
          }

          if (!textToPrint.endsWith("\r\n\r\n")) {
            textToPrint += "\r\n\r\n";
          }
          printResult = await sendToWindowsSpooler(textToPrint, resolvedDevice);
        }

        return ws.send(JSON.stringify({
          success: true,
          action: "print_result",
          jobId: jobId || null,
          hardware_confirmed: Boolean(printResult?.hardware_confirmed || printResult?.simulated),
          deviceName: resolvedDevice,
          paperWidth: paperWidth || 80,
          method: printResult?.method || "windows_spooler"
        }));
      } catch (printErr) {
        console.error("[WS Print Error]:", printErr);
        return ws.send(JSON.stringify({
          success: false,
          action: "print_result",
          jobId: msg?.jobId || null,
          error: printErr.message
        }));
      }
    }
  });

  ws.on("error", (err) => {
    console.warn("[WS Bridge Connection Error]:", err.message);
  });
});

server.listen(PORT, async () => {
  console.log(`\n==================================================`);
  console.log(`🚀 LIMRA RESTAURANT — BACKEND API SERVER RUNNING`);
  console.log(`📍 Local URL:       http://localhost:${PORT}`);
  console.log(`🖨️ Thermal Bridge: ws://127.0.0.1:${PORT} (TVS RP 3200 Plus)`);
  console.log(`📊 Admin Login:     http://localhost:${PORT}/admin-login.html`);
  console.log(`🍽️ Table Order:     http://localhost:${PORT}/table/index.html`);
  console.log(`📦 Stock Inventory: http://localhost:${PORT}/admin.html#panel-stock`);
  console.log(`==================================================\n`);

  try {
    const { validateStartupConfig } = await import("./api/lib/env-validator.js");
    validateStartupConfig();
  } catch (valErr) {
    console.warn("⚠️ [Config Validator Notice]:", valErr.message);
  }

  try {
    const { pingDatabase } = await import("./api/lib/supabase.js");
    const ping = await pingDatabase();
    console.log(`✅ Supabase PostgreSQL Connection Status:`, ping);
  } catch (err) {
    console.error(`❌ Supabase Connection Notice:`, err.message);
  }

  // Pre-warm the persistent background Electron thermal print worker daemon on Windows for instant 0ms first print
  if (process.platform === "win32") {
    import("./api/print-silent.js").then(({ getOrStartPrintDaemon }) => {
      if (typeof getOrStartPrintDaemon === "function") {
        getOrStartPrintDaemon().catch(e => console.warn("⚠️ [PrintDaemon Warmup Notice]:", e.message));
      }
    }).catch(() => {});
  }
});
