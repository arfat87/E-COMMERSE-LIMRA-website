/**
 * @limra/api — Local Development Server (Strictly bound to 127.0.0.1)
 */

import dotenv from "dotenv";
dotenv.config();

import { serve } from "@hono/node-server";
import app from "./app.js";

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
