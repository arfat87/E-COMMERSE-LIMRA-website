import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { supabase } from "./lib/supabase.js";
import { requireRole } from "./lib/auth-middleware.js";
import { checkRateLimit } from "./lib/rate-limiter.js";
import { applyCorsAndHandleOptions } from "./lib/api-response.js";

const MENU_STORAGE_BUCKET = process.env.SUPABASE_MENU_BUCKET || "menu-images";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PUBLIC_UPLOADS_DIR = path.join(__dirname, "../../frontend/public/uploads/menu");
const DIST_UPLOADS_DIR = path.join(__dirname, "../../frontend/dist/uploads/menu");

// Ensure directories exist
try {
  if (!fs.existsSync(PUBLIC_UPLOADS_DIR)) {
    fs.mkdirSync(PUBLIC_UPLOADS_DIR, { recursive: true });
  }
} catch (e) {
  console.warn("[Upload Init] Warning creating public uploads dir:", e.message);
}

try {
  if (!fs.existsSync(DIST_UPLOADS_DIR)) {
    fs.mkdirSync(DIST_UPLOADS_DIR, { recursive: true });
  }
} catch (e) {
  // dist may not exist before build, ignore
}

export default async function handler(req, res) {
  if (applyCorsAndHandleOptions(req, res)) return;
  try {
    if (req.method !== "POST") {
      return res.status(405).json({ success: false, error: "Method Not Allowed. Use POST." });
    }

    const rl = checkRateLimit(req, { windowMs: 60000, maxRequests: 30, keyPrefix: "upload_image" });
    if (!rl.allowed) {
      return res.status(429).json({
        success: false,
        error: `Too many upload requests. Please try again in ${rl.resetInSeconds} seconds.`
      });
    }

    const auth = await requireRole(req, res, ["owner", "manager", "admin"]);
    if (!auth) return;

    const { image, filename } = req.body || {};

    if (!image) {
      return res.status(400).json({ success: false, error: "No image payload provided." });
    }

    let buffer;
    let extension = ".webp";
    let mimeType = "image/webp";

    if (typeof image === "string") {
      // Check if data URL
      const matches = image.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (matches) {
        const mime = matches[1].toLowerCase();
        extension = mime === "png" ? ".png" : (mime === "jpeg" || mime === "jpg") ? ".jpg" : ".webp";
        mimeType = mime === "png" ? "image/png" : (mime === "jpeg" || mime === "jpg") ? "image/jpeg" : "image/webp";
        buffer = Buffer.from(matches[2], "base64");
      } else {
        // Assume raw base64
        buffer = Buffer.from(image, "base64");
      }
    } else {
      return res.status(400).json({ success: false, error: "Invalid image format. Expected base64 string." });
    }

    // Strict safety check: Reject if over 256 KB (our client compresses to <= 150 KB)
    if (buffer.length > 256 * 1024) {
      return res.status(413).json({
        success: false,
        error: `Payload too large (${(buffer.length / 1024).toFixed(1)} KB). Maximum allowed is 150 KB.`
      });
    }

    // Clean safe filename
    const safeBase = (filename || "dish_photo")
      .replace(/\.[^/.]+$/, "")
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, 50);

    const targetFileName = `${safeBase}_${Date.now()}${extension}`;

    // On Vercel (or read-only serverless FS), upload to Supabase Storage instead of stuffing base64 blobs into Postgres
    let publicUrl = `/uploads/menu/${targetFileName}`;
    let storageMode = "local_disk";

    const uploadToSupabaseStorage = async () => {
      if (!supabase?.storage || typeof supabase.storage.from !== "function") {
        throw new Error(
          `Supabase Storage is not configured for bucket '${MENU_STORAGE_BUCKET}'. ` +
          `Configure SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and a public '${MENU_STORAGE_BUCKET}' bucket.`
        );
      }
      const storagePath = `menu/${targetFileName}`;
      const { error: uploadError } = await supabase.storage
        .from(MENU_STORAGE_BUCKET)
        .upload(storagePath, buffer, {
          contentType: mimeType,
          upsert: true
        });
      if (uploadError) {
        throw new Error(
          `Supabase Storage upload failed for bucket '${MENU_STORAGE_BUCKET}': ${uploadError.message}. ` +
          `Ensure the public '${MENU_STORAGE_BUCKET}' bucket exists and SUPABASE_SERVICE_ROLE_KEY is configured.`
        );
      }
      const { data: pubData } = supabase.storage.from(MENU_STORAGE_BUCKET).getPublicUrl(storagePath);
      if (!pubData?.publicUrl) {
        throw new Error(`Supabase Storage did not return a public URL for '${storagePath}'.`);
      }
      return pubData.publicUrl;
    };

    if (process.env.VERCEL) {
      try {
        publicUrl = await uploadToSupabaseStorage();
        storageMode = "supabase_storage";
      } catch (storageErr) {
        console.error("[Upload API] Supabase Storage error on Vercel:", storageErr.message);
        return res.status(503).json({
          success: false,
          error: storageErr.message
        });
      }
    } else {
      try {
        if (!fs.existsSync(PUBLIC_UPLOADS_DIR)) {
          fs.mkdirSync(PUBLIC_UPLOADS_DIR, { recursive: true });
        }
        const publicPath = path.join(PUBLIC_UPLOADS_DIR, targetFileName);
        fs.writeFileSync(publicPath, buffer);

        try {
          if (fs.existsSync(DIST_UPLOADS_DIR)) {
            const distPath = path.join(DIST_UPLOADS_DIR, targetFileName);
            fs.writeFileSync(distPath, buffer);
          }
        } catch {}
      } catch (fsErr) {
        if (fsErr?.code === "EROFS" || fsErr?.code === "EACCES" || fsErr?.code === "ENOENT") {
          try {
            publicUrl = await uploadToSupabaseStorage();
            storageMode = "supabase_storage";
          } catch (storageErr) {
            console.error("[Upload API] Storage fallback failed:", storageErr.message);
            return res.status(503).json({
              success: false,
              error: storageErr.message
            });
          }
        } else {
          throw fsErr;
        }
      }
    }

    return res.status(200).json({
      success: true,
      url: publicUrl,
      filename: targetFileName,
      storageMode,
      sizeBytes: buffer.length,
      sizeKB: Number((buffer.length / 1024).toFixed(1))
    });
  } catch (err) {
    console.error("[Upload API Error]:", err);
    return res.status(500).json({ success: false, error: err.message || "Failed to upload image." });
  }
}
