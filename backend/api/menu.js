import { supabase } from "./lib/supabase.js";
import { authenticateUser, hasRequiredRole, hasSectionAccess } from "./lib/auth-middleware.js";
import { applyCorsAndHandleOptions } from "./lib/api-response.js";
import { menuItems } from "../../frontend/src/data/menu.js";

export default async function handler(req, res) {
  if (applyCorsAndHandleOptions(req, res)) return;
  try {
    // 1. GET: Public Menu Retrieval (Accessible to all guests and customers)
    if (req.method === "GET") {
      const { data: overrides, error } = await supabase
        .from("menu_overrides")
        .select("*")
        .order("id", { ascending: true });

      if (error) throw error;

      return res.status(200).json({
        success: true,
        count: overrides ? overrides.length : 0,
        data: overrides || []
      });
    }

    // 2. POST / UPSERT Menu Item Override (Admin/Manager/Owner or Data User with menu_edit)
    if (req.method === "POST") {
      const auth = await authenticateUser(req);
      if (!auth.user) {
        return res.status(401).json({
          success: false,
          error: auth.error || "Unauthorized. Please log in to perform this action."
        });
      }
      const canManageMenu =
        hasRequiredRole(auth.role, ["owner", "manager", "admin"]) ||
        (auth.role === "data_user" && hasSectionAccess(auth, "data_user.menu_edit"));
      if (!canManageMenu) {
        return res.status(403).json({
          success: false,
          error: `Forbidden. Role '${auth.role}' is not authorized to modify menu items.`
        });
      }

      const { id, price, mrp, available = true, featured = false, description = "" } = req.body || {};

      if (!id || price === undefined) {
        return res.status(400).json({ success: false, error: "Item id and price are required." });
      }

      const numPrice = Number(price);
      if (isNaN(numPrice) || numPrice < 0) {
        return res.status(400).json({ success: false, error: "Price must be a valid non-negative number." });
      }

      const payload = {
        id: Number(id),
        price: numPrice,
        mrp: mrp ? Math.max(0, Number(mrp)) : null,
        available: available !== false,
        featured: featured === true,
        description: String(description || "").slice(0, 4000),
        updated_at: new Date().toISOString()
      };

      const { data, error } = await supabase
        .from("menu_overrides")
        .upsert(payload)
        .select();

      if (error) throw error;

      return res.status(200).json({
        success: true,
        data: data ? data[0] : payload
      });
    }

    // 3. PATCH: Toggle availability or update stock/price/metadata (Manager/Owner, Data User, or Kitchen OOS toggle)
    if (req.method === "PATCH") {
      const auth = await authenticateUser(req);
      if (!auth.user) {
        return res.status(401).json({
          success: false,
          error: auth.error || "Unauthorized. Please log in to perform this action."
        });
      }

      const {
        id,
        available,
        price,
        mrp,
        featured,
        description,
        name,
        category,
        diet,
        image,
        gst_applicable,
        is_deleted
      } = req.body || {};

      const hasMetadataOverrides =
        name !== undefined ||
        category !== undefined ||
        diet !== undefined ||
        image !== undefined ||
        gst_applicable !== undefined ||
        is_deleted !== undefined;

      const isOnlyAvailabilityToggle =
        available !== undefined &&
        price === undefined &&
        mrp === undefined &&
        featured === undefined &&
        description === undefined &&
        !hasMetadataOverrides;

      const canPatchMenu =
        hasRequiredRole(auth.role, ["owner", "manager", "admin"]) ||
        (auth.role === "data_user" && hasSectionAccess(auth, "data_user.menu_edit")) ||
        (isOnlyAvailabilityToggle && auth.role === "kitchen" && hasSectionAccess(auth, "kitchen.oos_toggle"));

      if (!canPatchMenu) {
        return res.status(403).json({
          success: false,
          error: `Forbidden. Role '${auth.role}' is not authorized to update this menu item.`
        });
      }

      if (!id) {
        return res.status(400).json({ success: false, error: "Item id is required." });
      }

      const numericId = Number(id);
      if (!Number.isFinite(numericId)) {
        return res.status(400).json({ success: false, error: "Item id must be a valid number." });
      }

      const updatePayload = { updated_at: new Date().toISOString() };
      if (available !== undefined) updatePayload.available = available === true;
      if (price !== undefined) {
        const numPrice = Number(price);
        if (isNaN(numPrice) || numPrice < 0) {
          return res.status(400).json({ success: false, error: "Price must be a valid non-negative number." });
        }
        updatePayload.price = numPrice;
      }
      if (mrp !== undefined) updatePayload.mrp = mrp ? Math.max(0, Number(mrp)) : null;
      if (featured !== undefined) updatePayload.featured = featured === true;

      if (description !== undefined || hasMetadataOverrides) {
        let baseDesc = String(description !== undefined ? description : "")
          .replace(/\[NO_GST\]/g, "")
          .replace(/\[DELETED\]/g, "")
          .replace(/\[NAME:[^\]]*\]/g, "")
          .replace(/\[CAT:[^\]]*\]/g, "")
          .replace(/\[DIET:[^\]]*\]/g, "")
          .replace(/\[IMAGE:[^\]]*\]/g, "")
          .trim();

        const rawDescStr = String(description || "");
        const tags = [];
        if (gst_applicable === false || (gst_applicable === undefined && rawDescStr.includes("[NO_GST]"))) {
          tags.push("[NO_GST]");
        }
        if (is_deleted === true || (is_deleted === undefined && rawDescStr.includes("[DELETED]"))) {
          tags.push("[DELETED]");
        }
        const resolvedName = name !== undefined ? String(name || "").trim() : (rawDescStr.match(/\[NAME:(.*?)\]/)?.[1]?.trim() || "");
        const resolvedCat = category !== undefined ? String(category || "").trim() : (rawDescStr.match(/\[CAT:(.*?)\]/)?.[1]?.trim() || "");
        const resolvedDiet = diet !== undefined ? String(diet || "").trim() : (rawDescStr.match(/\[DIET:(.*?)\]/)?.[1]?.trim() || "");
        const resolvedImg = image !== undefined ? String(image || "").trim() : (rawDescStr.match(/\[IMAGE:(.*?)\]/)?.[1]?.trim() || "");

        if (resolvedName) tags.push(`[NAME:${resolvedName}]`);
        if (resolvedCat) tags.push(`[CAT:${resolvedCat}]`);
        if (resolvedDiet) tags.push(`[DIET:${resolvedDiet}]`);
        if (resolvedImg) tags.push(`[IMAGE:${resolvedImg}]`);

        updatePayload.description = (tags.length > 0 ? `${tags.join(" ")} ${baseDesc}`.trim() : baseDesc).slice(0, 4000);
      }

      const { data, error } = await supabase
        .from("menu_overrides")
        .update(updatePayload)
        .eq("id", numericId)
        .select();

      // Auto-UPSERT when editing any field (price, name, category, mrp, description, image, or available) on a legacy item without an existing override row
      if (!error && (!data || data.length === 0)) {
        const baseItem = menuItems.find((m) => Number(m.id) === numericId);
        const resolvedPrice = updatePayload.price !== undefined
          ? updatePayload.price
          : (baseItem ? Number(baseItem.price) : undefined);

        if (resolvedPrice !== undefined && Number.isFinite(resolvedPrice)) {
          const upsertPayload = {
            id: numericId,
            price: resolvedPrice,
            available: updatePayload.available !== undefined ? updatePayload.available : true,
            ...(updatePayload.mrp !== undefined ? { mrp: updatePayload.mrp } : {}),
            ...(updatePayload.featured !== undefined ? { featured: updatePayload.featured } : {}),
            ...(updatePayload.description !== undefined ? { description: updatePayload.description } : {}),
            updated_at: updatePayload.updated_at
          };
          const { data: upData, error: upErr } = await supabase
            .from("menu_overrides")
            .upsert(upsertPayload)
            .select();
          if (upErr) throw upErr;
          return res.status(200).json({
            success: true,
            message: "Menu item updated successfully",
            data: (upData && upData[0]) || upsertPayload
          });
        }
      }

      if (error || !data || data.length === 0) {
        return res.status(404).json({ success: false, error: "Menu item override not found." });
      }

      return res.status(200).json({
        success: true,
        message: "Menu item updated successfully",
        data: data[0]
      });
    }

    return res.status(405).json({ success: false, error: "Method not allowed" });
  } catch (error) {
    console.error("[Supabase Menu API Error]:", error);
    return res.status(500).json({
      success: false,
      error: error.message || "Internal server error"
    });
  }
}
