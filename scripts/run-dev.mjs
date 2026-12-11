import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

console.log("\x1b[36m%s\x1b[0m", "==================================================");
console.log("\x1b[32m%s\x1b[0m", "🚀 STARTING LIMRA RESTAURANT (FRONTEND + BACKEND)");
console.log("\x1b[36m%s\x1b[0m", "==================================================");
console.log("\x1b[33m%s\x1b[0m", "📍 Quick Access Links (Local Dev):");
console.log("\x1b[32m%s\x1b[0m", "   • Customer Storefront:     http://localhost:5173/");
console.log("\x1b[35m%s\x1b[0m", "   • Admin & POS Hub (Ph. 2): http://localhost:5173/admin.html");
console.log("\x1b[36m%s\x1b[0m", "   • Stock Manager in POS:    http://localhost:5173/admin.html#panel-stock");
console.log("\x1b[34m%s\x1b[0m", "   • Dine-In Table 1 QR:      http://localhost:5173/table/index.html?table=1");
console.log("\x1b[36m%s\x1b[0m", "==================================================\n");

const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
let isShuttingDown = false;
let backendProcess = null;
let frontendProcess = null;
let frontendRestartCount = 0;
let frontendRestartTimer = null;
const MAX_FRONTEND_RESTARTS = 10;

// 1. Launch Backend Server
function startBackend() {
  backendProcess = spawn(npmCmd, ["run", "dev", "--prefix", "backend"], {
    cwd: ROOT_DIR,
    stdio: "inherit",
    shell: true
  });

  backendProcess.on("exit", (code, signal) => {
    if (isShuttingDown) return;
    console.error(
      "\x1b[31m%s\x1b[0m",
      `[run-dev] Backend process exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "none"}).`
    );
  });

  backendProcess.on("error", (err) => {
    if (isShuttingDown) return;
    console.error("\x1b[31m%s\x1b[0m", `[run-dev] Backend spawn error: ${err?.message || err}`);
  });
}

// 2. Launch Frontend Dev Server (with local direct dev auto-login & crash auto-restart)
function startFrontend() {
  const startedAt = Date.now();
  frontendProcess = spawn(npmCmd, ["run", "dev", "--prefix", "frontend"], {
    cwd: ROOT_DIR,
    stdio: "inherit",
    shell: true,
    env: {
      ...process.env,
      VITE_DEV_AUTO_LOGIN: process.env.VITE_DEV_AUTO_LOGIN ?? "true"
    }
  });

  frontendProcess.on("exit", (code, signal) => {
    if (isShuttingDown) return;
    console.error(
      "\x1b[31m%s\x1b[0m",
      `[run-dev] Frontend Vite dev server exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "none"}).`
    );

    // Reset consecutive restart counter if Vite stayed healthy for >= 30s
    if (Date.now() - startedAt > 30_000) {
      frontendRestartCount = 0;
    }

    if (frontendRestartCount >= MAX_FRONTEND_RESTARTS) {
      console.error(
        "\x1b[31m%s\x1b[0m",
        `[run-dev] Frontend crashed ${MAX_FRONTEND_RESTARTS} times consecutively. Stopping auto-restart.`
      );
      return;
    }

    frontendRestartCount += 1;
    const delayMs = Math.min(1500 * frontendRestartCount, 6000);
    console.log(
      "\x1b[33m%s\x1b[0m",
      `[run-dev] Auto-restarting frontend Vite server in ${delayMs}ms (attempt ${frontendRestartCount}/${MAX_FRONTEND_RESTARTS})...`
    );
    frontendRestartTimer = setTimeout(() => {
      if (!isShuttingDown) startFrontend();
    }, delayMs);
  });

  frontendProcess.on("error", (err) => {
    if (isShuttingDown) return;
    console.error("\x1b[31m%s\x1b[0m", `[run-dev] Frontend spawn error: ${err?.message || err}`);
  });
}

startBackend();
startFrontend();

function cleanup() {
  if (isShuttingDown) return;
  isShuttingDown = true;
  if (frontendRestartTimer) {
    clearTimeout(frontendRestartTimer);
    frontendRestartTimer = null;
  }
  console.log("\n\x1b[33m%s\x1b[0m", "Shutting down frontend and backend processes...");
  try {
    backendProcess?.kill();
  } catch (e) {}
  try {
    frontendProcess?.kill();
  } catch (e) {}
  process.exit(0);
}

process.on("SIGINT", cleanup);
process.on("SIGTERM", cleanup);
process.on("exit", cleanup);
