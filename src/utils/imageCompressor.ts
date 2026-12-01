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
const MAX_DIMENSION = 2000; // Keeps fine pencil/pen handwriting sharp on A4

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image file.'));
    img.src = src;
  });
}

/**
 * Validates and gently compresses a notebook photograph without harming handwriting legibility.
 */
export async function prepareNotebookImage(file: File): Promise<PreparedNotebookImage> {
  if (!ALLOWED_TYPES.has(file.type)) {
    throw new Error(
      `"${file.name}" is not a supported image format. Use JPEG, PNG, or WebP notebook photos.`
    );
  }
  if (file.size > MAX_INPUT_BYTES) {
    throw new Error(`"${file.name}" exceeds the 15 MB file size limit.`);
  }

  const tempUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(tempUrl);
    const natW = img.naturalWidth || 1200;
    const natH = img.naturalHeight || 1600;

    let targetW = natW;
    let targetH = natH;
    const longest = Math.max(natW, natH);
    if (longest > MAX_DIMENSION) {
      const scale = MAX_DIMENSION / longest;
      targetW = Math.round(natW * scale);
      targetH = Math.round(natH * scale);
    }

    // If file is already compact and within resolution, preserve original crisp bytes
    if (longest <= MAX_DIMENSION && file.size <= 900 * 1024) {
      return {
        id: crypto.randomUUID(),
        file,
        previewUrl: tempUrl,
        originalName: file.name,
        originalSize: file.size,
        compressedSize: file.size,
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
      return {
        id: crypto.randomUUID(),
        file,
        previewUrl: tempUrl,
        originalName: file.name,
        originalSize: file.size,
        compressedSize: file.size,
        width: natW,
        height: natH,
        rotation: 0,
      };
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.86)
    );

    if (!blob || blob.size >= file.size) {
      return {
        id: crypto.randomUUID(),
        file,
        previewUrl: tempUrl,
        originalName: file.name,
        originalSize: file.size,
        compressedSize: file.size,
        width: natW,
        height: natH,
        rotation: 0,
      };
    }

    const baseName = file.name.replace(/\.[^.]+$/, '');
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
      originalName: file.name,
      originalSize: file.size,
      compressedSize: compressedFile.size,
      width: targetW,
      height: targetH,
      rotation: 0,
    };
  } catch (err) {
    URL.revokeObjectURL(tempUrl);
    throw err;
  }
}
