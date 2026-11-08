/**
 * High-Definition Balanced Client-Side HTML5 Canvas Image Compressor
 * - Resizes images to max 1600px and converts to visually lossless WebP (~100-180 KB).
 * - Multi-pass ceiling: if initial output exceeds 300 KB, gently tightens quality while maintaining >= 0.76.
 * - Delivers crisp, retina-ready display across mobile and desktop without compression artifacts.
 * - Drastically conserves Supabase Storage while preventing image degradation.
 * - Automatically falls back to JPEG on legacy browsers without WebP support.
 */
export async function compressImage(file, maxWidth = 1600, quality = 0.85, maxSizeBytes = 300000) {
  if (!file || typeof file !== 'object' || !(file instanceof Blob) || (typeof file.type === 'string' && !file.type.startsWith('image/'))) {
    return file;
  }

  return new Promise((resolve) => {
    let objectUrl = null;
    const cleanup = () => {
      if (objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch (e) {}
        objectUrl = null;
      }
    };

    const processSrc = (src) => {
      const img = new Image();

      img.onload = () => {
        cleanup();
        let width = img.width;
        let height = img.height;

        if (width > maxWidth || height > maxWidth) {
          if (width > height) {
            height = Math.round((height * maxWidth) / width);
            width = maxWidth;
          } else {
            width = Math.round((width * maxWidth) / height);
            height = maxWidth;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(10, width);
        canvas.height = Math.max(10, height);

        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const freeCanvas = () => {
          try {
            canvas.width = 0;
            canvas.height = 0;
          } catch (e) {}
        };

        // Try WebP first, fall back to JPEG if canvas.toBlob returns null
        const tryExport = (format, ext, q) => {
          canvas.toBlob(
            (blob) => {
              if (blob && blob.size > 0) {
                // If the compressed output exceeds maxSizeBytes (e.g. 300KB), gently tighten without dropping below crisp 0.76 floor
                if (blob.size > maxSizeBytes && q > 0.78) {
                  tryExport(format, ext, Math.max(0.76, q - 0.06));
                  return;
                }

                const baseName = (file && typeof file.name === 'string' && file.name)
                  ? file.name.replace(/\.[^/.]+$/, '')
                  : `image_${Date.now()}`;
                const compressedFile = new File(
                  [blob],
                  `${baseName}.${ext}`,
                  { type: format, lastModified: Date.now() }
                );
                freeCanvas();
                resolve(compressedFile);
              } else if (format === 'image/webp') {
                // WebP not supported — fallback to JPEG
                tryExport('image/jpeg', 'jpg', quality);
              } else {
                // Both WebP and JPEG failed — return original file
                console.warn('[compressImage] Canvas export failed, returning original file');
                freeCanvas();
                resolve(file);
              }
            },
            format,
            q
          );
        };

        tryExport('image/webp', 'webp', quality);
      };

      img.onerror = () => {
        cleanup();
        resolve(file);
      };

      img.src = src;
    };

    // Use zero-copy object URL when available to prevent multi-megabyte Base64 memory allocations
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      try {
        objectUrl = URL.createObjectURL(file);
        processSrc(objectUrl);
        return;
      } catch (objErr) {
        // Fallback to FileReader below
      }
    }

    const reader = new FileReader();
    reader.onload = (event) => processSrc(event.target.result);
    reader.onerror = () => resolve(file);
    reader.readAsDataURL(file);
  });
}

