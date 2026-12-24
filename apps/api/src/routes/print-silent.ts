/**
 * /api/print-silent — Local-Only Thermal Printer Endpoint (501 on Vercel)
 */

import { createRoute, createRouter, StandardErrorSchema } from "../lib/openapi.js";
import { jsonError } from "../lib/responses.js";

const app = createRouter();

const printSilentRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Hardware"],
  summary: "Local silent thermal print bridge (501 on serverless)",
  responses: {
    501: {
      description: "Local-only endpoint",
      content: { "application/json": { schema: StandardErrorSchema } },
    },
  },
});

app.openapi(printSilentRoute, (c) => {
  return jsonError(c, {
    status: 501,
    code: "LOCAL_ONLY_ENDPOINT",
    message:
      "Silent thermal printing (/api/print-silent) is only available on the local restaurant POS bridge (127.0.0.1:3000) or Electron desktop app.",
  });
});

app.all("/", (c) => {
  return jsonError(c, {
    status: 501,
    code: "LOCAL_ONLY_ENDPOINT",
    message:
      "Silent thermal printing (/api/print-silent) is only available on the local restaurant POS bridge (127.0.0.1:3000) or Electron desktop app.",
  });
});

export default app;
