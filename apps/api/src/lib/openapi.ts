/**
 * @limra/api — OpenAPIHono Factory & Shared OpenAPI Schemas
 */

import { OpenAPIHono, z } from "@hono/zod-openapi";
import { jsonError } from "./responses.js";
import type { AppEnv } from "./types.js";

export function createRouter(): OpenAPIHono<AppEnv> {
  return new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        const firstIssue = result.error.issues[0];
        const msg = firstIssue
          ? `${firstIssue.path.join(".") || "payload"}: ${firstIssue.message}`
          : "Validation failed";
        return jsonError(c, {
          status: 400,
          code: "VALIDATION_ERROR",
          message: msg,
          details: result.error.issues,
        });
      }
      return undefined;
    },
  });
}

export const StandardSuccessSchema = z.object({
  success: z.literal(true),
  data: z.unknown(),
  error: z.null().optional(),
  message: z.string().optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
});

export const StandardErrorSchema = z.object({
  success: z.literal(false),
  data: z.null().optional(),
  code: z.string().optional(),
  error: z.union([
    z.object({
      code: z.string(),
      message: z.string(),
      details: z.unknown().optional(),
    }),
    z.string(),
  ]),
  message: z.string().optional(),
});

export const AnyJsonBodySchema = z.record(z.string(), z.unknown());

export const StandardErrorResponses = {
  400: { description: "Bad request / validation error", content: { "application/json": { schema: StandardErrorSchema } } },
  401: { description: "Unauthorized", content: { "application/json": { schema: StandardErrorSchema } } },
  403: { description: "Forbidden", content: { "application/json": { schema: StandardErrorSchema } } },
  404: { description: "Not found", content: { "application/json": { schema: StandardErrorSchema } } },
  409: { description: "Conflict", content: { "application/json": { schema: StandardErrorSchema } } },
  410: { description: "Gone / retired endpoint", content: { "application/json": { schema: StandardErrorSchema } } },
  413: { description: "Payload too large", content: { "application/json": { schema: StandardErrorSchema } } },
  429: { description: "Too many requests", content: { "application/json": { schema: StandardErrorSchema } } },
  500: { description: "Internal server error", content: { "application/json": { schema: StandardErrorSchema } } },
  502: { description: "Upstream gateway error", content: { "application/json": { schema: StandardErrorSchema } } },
  503: { description: "Service unavailable", content: { "application/json": { schema: StandardErrorSchema } } },
};

export { createRoute, z } from "@hono/zod-openapi";
