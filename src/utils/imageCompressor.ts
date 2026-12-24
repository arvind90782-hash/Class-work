export interface PreparedNotebookImage {
  id: string;
  file: File;
  previewUrl: string;
  originalName: string;
  originalSize: number;
  compressedSize: number;
  width: number;
  height: number;
  rotation: 0 | 90 | 180 | 270;
}

const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_INPUT_BYTES = 15 * 1024 * 1024; // 15 MB raw camera file
const MAX_DIMENSION = 1120; // Crisp A4 notebook handwriting with ultra-fast mobile & web uploads

function inferImageMimeType(file: File): string {
  const rawType = (file.type || '').toLowerCase();
  if (ALLOWED_TYPES.has(rawType)) return rawType;
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.jfif')) return 'image/jpeg';
  // Android gallery content providers sometimes omit both file.type and extension
  if (!rawType || rawType.startsWith('image/')) return 'image/jpeg';
  return rawType;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image file.'));
    img.src = src;
  });
}

/**
 * Validates and gently compresses a notebook photograph without harming handwriting legibility.
 * Robustly handles Android/Chrome `createImageBitmap` failures by falling back to `<img>` decoding
 * and (if the browser cannot re-encode) passing through valid files cleanly instead of aborting the batch.
 */
export async function prepareNotebookImage(file: File): Promise<PreparedNotebookImage> {
  const effectiveType = inferImageMimeType(file);
  if (!ALLOWED_TYPES.has(effectiveType)) {
    throw new Error(
      `"${file.name}" is not a supported image format. Use JPEG, PNG, or WebP notebook photos.`
    );
  }

  // Keep original Blob bytes untouched when file.type is already valid — avoids Chromium re-wrap decode issues
  const normalizedFile =
    file.type === effectiveType
      ? file
      : new File([file], file.name, { type: effectiveType, lastModified: file.lastModified });

  if (normalizedFile.size > MAX_INPUT_BYTES) {
    throw new Error(`"${normalizedFile.name}" exceeds the 15 MB file size limit.`);
  }

  let natW = 0;
  let natH = 0;
  let bitmap: ImageBitmap | null = null;
  let imgEl: HTMLImageElement | null = null;
  const tempUrl = URL.createObjectURL(normalizedFile);

  try {
    // Attempt 1: single createImageBitmap call (no duplicate resize decode which fails on some Chromium/WebView builds)
    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(file.size > 0 ? file : normalizedFile);
        natW = bitmap.width || 1200;
        natH = bitmap.height || 1600;
      } catch {
        bitmap?.close();
        bitmap = null;
      }
    }

    // Attempt 2: classic HTMLImageElement decoding fallback
    if (!bitmap) {
      try {
        imgEl = await loadImageElement(tempUrl);
        natW = imgEl.naturalWidth || 1200;
        natH = imgEl.naturalHeight || 1600;
      } catch {
        // Attempt 3: pass through original file if already within server upload size (never silently drop user pages)
        if (normalizedFile.size <= 4 * 1024 * 1024) {
          return {
            id: crypto.randomUUID(),
            file: normalizedFile,
            previewUrl: tempUrl,
            originalName: normalizedFile.name,
            originalSize: normalizedFile.size,
            compressedSize: normalizedFile.size,
            width: 1200,
            height: 1600,
            rotation: 0,
          };
        }
        throw new Error(
          `"${normalizedFile.name}" could not be decoded by this browser. Try converting it to JPG or PNG.`
        );
      }
    }

    const longest = Math.max(natW, natH);
    const scale = longest > MAX_DIMENSION ? MAX_DIMENSION / longest : 1;
    const targetW = Math.max(1, Math.round(natW * scale));
    const targetH = Math.max(1, Math.round(natH * scale));

    // If file is already compact and within resolution, preserve original crisp bytes
    if (longest <= MAX_DIMENSION && normalizedFile.size <= 240 * 1024) {
      bitmap?.close();
      if (imgEl) imgEl.src = '';
      return {
        id: crypto.randomUUID(),
        file: normalizedFile,
        previewUrl: tempUrl,
        originalName: normalizedFile.name,
        originalSize: normalizedFile.size,
        compressedSize: normalizedFile.size,
        width: natW,
        height: natH,
        rotation: 0,
      };
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap?.close();
      if (imgEl) imgEl.src = '';
      return {
        id: crypto.randomUUID(),
        file: normalizedFile,
        previewUrl: tempUrl,
        originalName: normalizedFile.name,
        originalSize: normalizedFile.size,
        compressedSize: normalizedFile.size,
        width: natW,
        height: natH,
        rotation: 0,
      };
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (bitmap) {
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);
      bitmap.close();
      bitmap = null;
    } else if (imgEl) {
      ctx.drawImage(imgEl, 0, 0, targetW, targetH);
      imgEl.src = '';
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.74)
    );
    // Explicitly free canvas backing store on mobile WebViews
    canvas.width = 0;
    canvas.height = 0;

    if (!blob || blob.size >= normalizedFile.size) {
      return {
        id: crypto.randomUUID(),
        file: normalizedFile,
        previewUrl: tempUrl,
        originalName: normalizedFile.name,
        originalSize: normalizedFile.size,
        compressedSize: normalizedFile.size,
        width: natW,
        height: natH,
        rotation: 0,
      };
    }

    const baseName = normalizedFile.name.replace(/\.[^.]+$/, '');
    const compressedFile = new File([blob], `${baseName}.jpg`, {
      type: 'image/jpeg',
      lastModified: Date.now(),
    });
    URL.revokeObjectURL(tempUrl);
    const compressedPreviewUrl = URL.createObjectURL(compressedFile);

    return {
      id: crypto.randomUUID(),
      file: compressedFile,
      previewUrl: compressedPreviewUrl,
      originalName: normalizedFile.name,
      originalSize: normalizedFile.size,
      compressedSize: compressedFile.size,
      width: targetW,
      height: targetH,
      rotation: 0,
    };
  } catch (err) {
    bitmap?.close();
    if (imgEl) imgEl.src = '';
    URL.revokeObjectURL(tempUrl);
    throw err;
  }
}
