/**
 * Client-Side HTML5 Canvas Image Compressor
 * Resizes images to max dimension and converts to WebP/JPEG blob (~35-50KB)
 * Prevents exceeding Supabase Storage free-tier 1GB limit.
 * 
 * IMPORTANT: Falls back to JPEG on browsers that don't support WebP (older iOS Safari, etc.)
 */
export async function compressImage(file, maxWidth = 850, quality = 0.72) {
  if (!file || typeof file !== 'object' || !(file instanceof Blob) || (typeof file.type === 'string' && !file.type.startsWith('image/'))) {
    return file;
  }

  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);

    reader.onload = (event) => {
      const img = new Image();

      img.onload = () => {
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
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        // Try WebP first, fall back to JPEG if canvas.toBlob returns null
        const tryExport = (format, ext, q) => {
          canvas.toBlob(
            (blob) => {
              if (blob && blob.size > 0) {
                const baseName = (file && typeof file.name === 'string' && file.name)
                  ? file.name.replace(/\.[^/.]+$/, '')
                  : `image_${Date.now()}`;
                const compressedFile = new File(
                  [blob],
                  `${baseName}.${ext}`,
                  { type: format, lastModified: Date.now() }
                );
                resolve(compressedFile);
              } else if (format === 'image/webp') {
                // WebP not supported — fallback to JPEG
                tryExport('image/jpeg', 'jpg', quality);
              } else {
                // Both WebP and JPEG failed — return original file
                console.warn('[compressImage] Canvas export failed, returning original file');
                resolve(file);
              }
            },
            format,
            q
          );
        };

        tryExport('image/webp', 'webp', quality);
      };

      img.onerror = () => resolve(file);
      img.src = event.target.result;
    };

    reader.onerror = () => resolve(file);
  });
}
