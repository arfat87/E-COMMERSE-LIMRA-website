/**
 * @limra/api — Local Development Server (Strictly bound to 127.0.0.1)
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../../..");

dotenv.config({ path: path.join(ROOT_DIR, ".env") });
dotenv.config({ path: path.join(ROOT_DIR, "backend", ".env") });

import { serve } from "@hono/node-server";

const { default: app } = await import("./app.js");

const HOST = "127.0.0.1";
const PORT = Number(process.env["API_PORT"] || 3001);

serve(
  {
    fetch: app.fetch,
    hostname: HOST,
    port: PORT,
  },
  (info) => {
    console.log(`🚀 @limra/api Hono server listening on http://${HOST}:${info.port}`);
  }
);
