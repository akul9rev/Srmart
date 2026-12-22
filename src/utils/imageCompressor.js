/**
 * High-Definition Balanced Client-Side HTML5 Canvas Image Compressor
 * - Resizes images to max 1600px and converts to visually lossless WebP (~100-180 KB).
 * - Multi-pass ceiling: if initial output exceeds 300 KB, gently tightens quality while maintaining >= 0.76.
 * - Delivers crisp, retina-ready display across mobile and desktop without compression artifacts.
 * - Drastically conserves Supabase Storage while preventing image degradation.
 * - Automatically falls back to JPEG on legacy browsers without WebP support.
 */
export async function compressImage(file, maxWidth = 1600, quality = 0.85, maxSizeBytes = 300000) {
  if (!file || typeof file !== 'object' || !(file instanceof Blob)) {
    throw new Error('Please choose a valid image file.');
  }
  if (file.size === 0) {
    throw new Error('Selected image file appears empty (0 bytes). Please choose another photo.');
  }
  if (typeof file.type === 'string' && file.type && !file.type.startsWith('image/')) {
    throw new Error('Unsupported file format. Please select a JPG, PNG, or WebP photo.');
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let objectUrl = null;
    let timeoutId = null;

    const revokeObjectUrl = () => {
      if (objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch (e) {}
        objectUrl = null;
      }
    };

    const cleanup = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      revokeObjectUrl();
    };

    const fail = (message) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(message));
    };

    const succeed = (resultFile) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(resultFile);
    };

    timeoutId = setTimeout(() => {
      fail('Image processing timed out. Please try a smaller photo.');
    }, 15000);

    const processSrc = (src) => {
      const img = new Image();

      img.onload = () => {
        try {
          revokeObjectUrl();
          let width = img.naturalWidth || img.width;
          let height = img.naturalHeight || img.height;

          if (!width || !height) {
            fail('This image could not be read or appears corrupted. Please choose another photo.');
            return;
          }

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

          const freeCanvas = () => {
            try {
              canvas.width = 0;
              canvas.height = 0;
            } catch (e) {}
          };

          const ctx = canvas.getContext('2d');
          if (!ctx) {
            freeCanvas();
            // Browser memory/canvas exhausted — reject cleanly rather than hanging forever
            fail('Unable to process this image on your device right now. Please try a smaller photo.');
            return;
          }

          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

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
                  succeed(compressedFile);
                } else if (format === 'image/webp') {
                  // WebP not supported — fallback to JPEG
                  tryExport('image/jpeg', 'jpg', quality);
                } else {
                  freeCanvas();
                  fail('Could not encode this image. Please choose a standard JPG or PNG photo.');
                }
              },
              format,
              q
            );
          };

          tryExport('image/webp', 'webp', quality);
        } catch {
          fail('Could not process this image. Please choose another photo.');
        }
      };

      img.onerror = () => {
        fail('This image appears invalid or corrupted. Please pick a JPG, PNG, or WebP photo.');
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
    reader.onerror = () => fail('Could not read the selected image file. Please try again.');
    reader.readAsDataURL(file);
  });
}

