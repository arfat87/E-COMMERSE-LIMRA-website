import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

console.log("\x1b[36m%s\x1b[0m", "==================================================");
console.log("\x1b[32m%s\x1b[0m", "🚀 STARTING LIMRA RESTAURANT (API + THERMAL BRIDGE + WEB)");
console.log("\x1b[36m%s\x1b[0m", "==================================================");
console.log("\x1b[33m%s\x1b[0m", "📍 Quick Access Links (Strict Loopback 127.0.0.1):");
console.log("\x1b[32m%s\x1b[0m", "   • Customer Storefront:     http://127.0.0.1:5173/");
console.log("\x1b[35m%s\x1b[0m", "   • Admin & POS Hub:         http://127.0.0.1:5173/admin");
console.log("\x1b[36m%s\x1b[0m", "   • Cashier POS:             http://127.0.0.1:5173/cashier");
console.log("\x1b[36m%s\x1b[0m", "   • Stock Manager (Ph. 1):   http://127.0.0.1:5173/stock-user");
console.log("\x1b[34m%s\x1b[0m", "   • Dine-In Table 1 QR:      http://127.0.0.1:5173/table?table=1");
console.log("\x1b[33m%s\x1b[0m", "   • Hono API Server:         http://127.0.0.1:3001/api/db-status");
console.log("\x1b[33m%s\x1b[0m", "   • Thermal Print Bridge:    ws://127.0.0.1:3000");
console.log("\x1b[36m%s\x1b[0m", "==================================================\n");

const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
const loopbackEnv = {
  ...process.env,
  HOST: "127.0.0.1"
};

let isShuttingDown = false;
let apiProcess = null;
let printBridgeProcess = null;
let webProcess = null;
let webRestartCount = 0;
let webRestartTimer = null;
const MAX_WEB_RESTARTS = 10;

// 1. Launch Hono API Server (127.0.0.1:3001)
function startApi() {
  apiProcess = spawn(npmCmd, ["run", "dev:api"], {
    cwd: ROOT_DIR,
    stdio: "inherit",
    shell: true,
    env: {
      ...loopbackEnv,
      API_PORT: process.env.API_PORT || "3001",
      PORT: process.env.API_PORT || "3001"
    }
  });

  apiProcess.on("exit", (code, signal) => {
    if (isShuttingDown) return;
    console.error(
      "\x1b[31m%s\x1b[0m",
      `[run-dev] Hono API process exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "none"}).`
    );
  });

  apiProcess.on("error", (err) => {
    if (isShuttingDown) return;
    console.error("\x1b[31m%s\x1b[0m", `[run-dev] Hono API spawn error: ${err?.message || err}`);
  });
}

// 2. Launch Local Thermal Print Bridge (backend/server.js on 127.0.0.1:3000)
function startPrintBridge() {
  printBridgeProcess = spawn(process.execPath, ["backend/server.js"], {
    cwd: ROOT_DIR,
    stdio: "inherit",
    env: {
      ...loopbackEnv,
      PORT: process.env.PRINT_BRIDGE_PORT || "3000"
    }
  });

  printBridgeProcess.on("exit", (code, signal) => {
    if (isShuttingDown) return;
    console.error(
      "\x1b[31m%s\x1b[0m",
      `[run-dev] Thermal print bridge exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "none"}).`
    );
  });

  printBridgeProcess.on("error", (err) => {
    if (isShuttingDown) return;
    console.error("\x1b[31m%s\x1b[0m", `[run-dev] Thermal print bridge spawn error: ${err?.message || err}`);
  });
}

// 3. Launch Web Vite Dev Server (apps/web on 127.0.0.1:5173)
function startWeb() {
  const startedAt = Date.now();
  webProcess = spawn(npmCmd, ["run", "dev:web"], {
    cwd: ROOT_DIR,
    stdio: "inherit",
    shell: true,
    env: {
      ...loopbackEnv,
      VITE_DEV_AUTO_LOGIN: process.env.VITE_DEV_AUTO_LOGIN ?? "true"
    }
  });

  webProcess.on("exit", (code, signal) => {
    if (isShuttingDown) return;
    console.error(
      "\x1b[31m%s\x1b[0m",
      `[run-dev] Web Vite dev server exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "none"}).`
    );

    if (Date.now() - startedAt > 30_000) {
      webRestartCount = 0;
    }

    if (webRestartCount >= MAX_WEB_RESTARTS) {
      console.error(
        "\x1b[31m%s\x1b[0m",
        `[run-dev] Web Vite server crashed ${MAX_WEB_RESTARTS} times consecutively. Stopping auto-restart.`
      );
      return;
    }

    webRestartCount += 1;
    const delayMs = Math.min(1500 * webRestartCount, 6000);
    console.log(
      "\x1b[33m%s\x1b[0m",
      `[run-dev] Auto-restarting web Vite server in ${delayMs}ms (attempt ${webRestartCount}/${MAX_WEB_RESTARTS})...`
    );
    webRestartTimer = setTimeout(() => {
      if (!isShuttingDown) startWeb();
    }, delayMs);
  });

  webProcess.on("error", (err) => {
    if (isShuttingDown) return;
    console.error("\x1b[31m%s\x1b[0m", `[run-dev] Web Vite spawn error: ${err?.message || err}`);
  });
}

startApi();
startPrintBridge();
startWeb();

function cleanup() {
  if (isShuttingDown) return;
  isShuttingDown = true;
  if (webRestartTimer) {
    clearTimeout(webRestartTimer);
    webRestartTimer = null;
  }
  console.log("\n\x1b[33m%s\x1b[0m", "Shutting down API, thermal print bridge, and web processes...");
  try {
    apiProcess?.kill();
  } catch {}
  try {
    printBridgeProcess?.kill();
  } catch {}
  try {
    webProcess?.kill();
  } catch {}
  process.exit(0);
}

process.on("SIGINT", cleanup);
process.on("SIGTERM", cleanup);
process.on("exit", cleanup);
