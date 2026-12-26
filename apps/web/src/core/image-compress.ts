/**
 * apps/web/src/core/image-compress.ts
 *
 * Client-side Canvas auto-compressor so any phone/DSLR photo (2–15 MB) is
 * resized & encoded cleanly to crisp WebP/JPEG <= 350 KB before uploading to /api/upload.
 */

export interface CompressOptions {
  maxWidth?: number;
  maxHeight?: number;
  maxBytes?: number;
  initialQuality?: number;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Invalid or corrupted image'));
    img.src = src;
  });
}

function approxDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  const b64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  return Math.floor((b64.length * 3) / 4);
}

export async function compressImageForUpload(
  file: File,
  opts: CompressOptions = {},
): Promise<{ dataUrl: string; filename: string; sizeKB: number }> {
  const maxBytes = opts.maxBytes ?? 350 * 1024;
  const maxWidth = opts.maxWidth ?? 1600;
  const maxHeight = opts.maxHeight ?? 1200;

  const rawDataUrl = await readFileAsDataUrl(file);
  // If already small enough and standard web image, send directly
  if (
    file.size <= maxBytes &&
    /^image\/(png|jpeg|jpg|webp)$/i.test(file.type || '')
  ) {
    return {
      dataUrl: rawDataUrl,
      filename: file.name,
      sizeKB: Number((file.size / 1024).toFixed(1)),
    };
  }

  if (typeof document === 'undefined') {
    return {
      dataUrl: rawDataUrl,
      filename: file.name,
      sizeKB: Number((file.size / 1024).toFixed(1)),
    };
  }

  const img = await loadImage(rawDataUrl);
  let targetW = img.naturalWidth || img.width || 1200;
  let targetH = img.naturalHeight || img.height || 800;

  const ratio = Math.min(1, maxWidth / targetW, maxHeight / targetH);
  targetW = Math.max(1, Math.round(targetW * ratio));
  targetH = Math.max(1, Math.round(targetH * ratio));

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      dataUrl: rawDataUrl,
      filename: file.name,
      sizeKB: Number((file.size / 1024).toFixed(1)),
    };
  }

  const isPngLogo = file.type === 'image/png' && targetW <= 600 && targetH <= 600;
  let mime = isPngLogo ? 'image/webp' : 'image/webp';
  let quality = opts.initialQuality ?? 0.84;
  let output = rawDataUrl;

  for (let attempt = 0; attempt < 6; attempt++) {
    canvas.width = targetW;
    canvas.height = targetH;
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    output = canvas.toDataURL(mime, quality);
    if (!output.startsWith('data:image/webp')) {
      mime = 'image/jpeg';
      output = canvas.toDataURL(mime, quality);
    }

    if (approxDataUrlBytes(output) <= maxBytes) {
      break;
    }

    quality = Math.max(0.45, quality - 0.12);
    if (attempt >= 2) {
      targetW = Math.max(320, Math.round(targetW * 0.8));
      targetH = Math.max(240, Math.round(targetH * 0.8));
    }
  }

  const ext = mime === 'image/webp' ? '.webp' : '.jpg';
  const baseName = file.name.replace(/\.[^/.]+$/, '') || 'photo';
  const finalBytes = approxDataUrlBytes(output);

  return {
    dataUrl: output,
    filename: `${baseName}${ext}`,
    sizeKB: Number((finalBytes / 1024).toFixed(1)),
  };
}
