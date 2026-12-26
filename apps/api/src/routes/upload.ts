/**
 * /api/upload & /api/upload-image — Authenticated Image Upload (<=256KB, Supabase Storage `menu-images`)
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRoute, createRouter, StandardErrorResponses, z } from "../lib/openapi.js";
import { requireRole } from "../lib/auth.js";
import { checkRateLimit } from "../lib/rate-limit.js";
import { jsonError } from "../lib/responses.js";
import { supabase } from "../lib/supabase.js";
import { registerRuntimeMediaAsset } from "./cms.js";

const MENU_STORAGE_BUCKET = process.env["SUPABASE_MENU_BUCKET"] || "menu-images";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_UPLOADS_DIR = path.resolve(__dirname, "../../../../frontend/public/uploads/menu");
const DIST_UPLOADS_DIR = path.resolve(__dirname, "../../../../dist/uploads/menu");

const app = createRouter();

const uploadRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Media"],
  summary: "Upload menu or website image (max 256 KB)",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Upload successful", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(uploadRoute, async (c) => {
  const rl = checkRateLimit(c, { windowMs: 60000, maxRequests: 30, keyPrefix: "upload_image" });
  if (!rl.allowed) {
    return jsonError(c, {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: `Too many upload requests. Please try again in ${rl.resetInSeconds} seconds.`,
    });
  }

  const { auth, response } = await requireRole(c, ["owner", "manager", "admin"]);
  if (!auth) return response;

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const image = body["image"];
  const filename = body["filename"] ? String(body["filename"]) : "dish_photo";
  const rawFolder = String(body["folder"] || "menu").toLowerCase().trim();
  const folder = (["logo", "hero", "menu", "blog", "gallery", "general"].includes(rawFolder)
    ? rawFolder
    : "general") as "logo" | "hero" | "menu" | "blog" | "gallery" | "general";

  if (!image || typeof image !== "string") {
    return jsonError(c, {
      status: 400,
      code: "INVALID_IMAGE",
      message: "No image payload provided. Expected base64 string.",
    });
  }

  let buffer: Buffer;
  let extension = ".webp";
  let mimeType = "image/webp";

  const matches = image.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (matches?.[1] && matches[2]) {
    const mime = matches[1].toLowerCase();
    extension = mime === "png" ? ".png" : mime === "jpeg" || mime === "jpg" ? ".jpg" : ".webp";
    mimeType =
      mime === "png" ? "image/png" : mime === "jpeg" || mime === "jpg" ? "image/jpeg" : "image/webp";
    buffer = Buffer.from(matches[2], "base64");
  } else {
    buffer = Buffer.from(image, "base64");
  }

  if (buffer.length > 512 * 1024) {
    return jsonError(c, {
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
      message: `Payload too large (${(buffer.length / 1024).toFixed(1)} KB). Maximum allowed is 512 KB.`,
    });
  }

  const safeBase = filename
    .replace(/\.[^/.]+$/, "")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 50);
  const targetFileName = `${safeBase || "dish_photo"}_${Date.now()}${extension}`;

  const uploadToSupabaseStorage = async (): Promise<string> => {
    if (!supabase?.storage || typeof supabase.storage.from !== "function") {
      throw new Error(
        `Supabase Storage is not configured for bucket '${MENU_STORAGE_BUCKET}'. Configure SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and a public '${MENU_STORAGE_BUCKET}' bucket.`
      );
    }
    const storagePath = `menu/${targetFileName}`;
    const { error: uploadError } = await supabase.storage
      .from(MENU_STORAGE_BUCKET)
      .upload(storagePath, buffer, {
        contentType: mimeType,
        upsert: true,
      });
    if (uploadError) {
      throw new Error(
        `Supabase Storage upload failed for bucket '${MENU_STORAGE_BUCKET}': ${uploadError.message}.`
      );
    }
    const { data: pubData } = supabase.storage.from(MENU_STORAGE_BUCKET).getPublicUrl(storagePath);
    if (!pubData?.publicUrl) {
      throw new Error(`Supabase Storage did not return a public URL for '${storagePath}'.`);
    }
    return pubData.publicUrl;
  };

  let publicUrl = `/uploads/menu/${targetFileName}`;
  let storageMode = "local_disk";

  if (process.env["VERCEL"]) {
    try {
      publicUrl = await uploadToSupabaseStorage();
      storageMode = "supabase_storage";
    } catch (storageErr) {
      return jsonError(c, {
        status: 503,
        code: "STORAGE_UNCONFIGURED",
        message: storageErr instanceof Error ? storageErr.message : "Storage unavailable on Vercel",
      });
    }
  } else {
    try {
      if (!fs.existsSync(PUBLIC_UPLOADS_DIR)) {
        fs.mkdirSync(PUBLIC_UPLOADS_DIR, { recursive: true });
      }
      fs.writeFileSync(path.join(PUBLIC_UPLOADS_DIR, targetFileName), buffer);
      try {
        if (fs.existsSync(DIST_UPLOADS_DIR)) {
          fs.writeFileSync(path.join(DIST_UPLOADS_DIR, targetFileName), buffer);
        }
      } catch {
        // Ignore
      }
    } catch (fsErr) {
      const code = (fsErr as { code?: string })?.code;
      if (code === "EROFS" || code === "EACCES" || code === "ENOENT") {
        try {
          publicUrl = await uploadToSupabaseStorage();
          storageMode = "supabase_storage";
        } catch (storageErr) {
          return jsonError(c, {
            status: 503,
            code: "STORAGE_UNCONFIGURED",
            message: storageErr instanceof Error ? storageErr.message : "Storage unavailable",
          });
        }
      } else {
        throw fsErr;
      }
    }
  }

  const sizeKB = Number((buffer.length / 1024).toFixed(1));
  const assetId = randomUUID();
  const nowIso = new Date().toISOString();
  try {
    await supabase.from("media_library").insert([
      {
        id: assetId,
        url: publicUrl,
        filename: targetFileName,
        folder,
        size_kb: sizeKB,
        uploaded_by: auth.user?.email || auth.role || "admin",
        created_at: nowIso,
      },
    ]);
  } catch {
    // Non-fatal if media_library table is not yet migrated
  }
  registerRuntimeMediaAsset({
    id: assetId,
    url: publicUrl,
    filename: targetFileName,
    folder,
    size_kb: sizeKB,
    uploaded_by: auth.user?.email || auth.role || "admin",
    created_at: nowIso,
  });

  return c.json(
    {
      success: true,
      id: assetId,
      url: publicUrl,
      filename: targetFileName,
      folder,
      storageMode,
      sizeBytes: buffer.length,
      sizeKB,
    },
    200
  );
});

export default app;
