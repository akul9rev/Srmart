import sharp from 'sharp';
import fs from 'fs';
import path from 'path';

async function generateIcons() {
  const sourcePath = 'public/images/logo-icon-white.png';
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Source image not found: ${sourcePath}`);
  }

  const bgDark = { r: 15, g: 17, b: 13, alpha: 1 }; // #0f110d

  // 1. Generate 512x512 standard & maskable icon
  // Safe zone diameter = 409.6px (radius = 204.8px).
  // Cart size 400x400 fits mathematically to the maximum safe zone boundary with 0 pixels clipped.
  const logo400 = await sharp(sourcePath)
    .resize(400, 400, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

  // 512x512 maskable icon
  await sharp({
    create: {
      width: 512,
      height: 512,
      channels: 4,
      background: bgDark,
    },
  })
    .composite([{ input: logo400, gravity: 'center' }])
    .png()
    .toFile('public/images/pwa-maskable-512x512.png');
  console.log('✓ Created public/images/pwa-maskable-512x512.png (512x512, max logo 400x400)');

  // 512x512 standard icon (dark bg with max logo)
  await sharp({
    create: {
      width: 512,
      height: 512,
      channels: 4,
      background: bgDark,
    },
  })
    .composite([{ input: logo400, gravity: 'center' }])
    .png()
    .toFile('public/images/pwa-512x512.png');
  console.log('✓ Created public/images/pwa-512x512.png (512x512, max logo 400x400)');

  // 2. Generate 192x192 standard icon (dark bg, max cart 150x150)
  const logo150 = await sharp(sourcePath)
    .resize(150, 150, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: {
      width: 192,
      height: 192,
      channels: 4,
      background: bgDark,
    },
  })
    .composite([{ input: logo150, gravity: 'center' }])
    .png()
    .toFile('public/images/pwa-192x192.png');
  console.log('✓ Created public/images/pwa-192x192.png (192x192, max logo 150x150)');

  // Duplicate to icon-192.png
  fs.copyFileSync('public/images/pwa-192x192.png', 'public/images/icon-192.png');
  console.log('✓ Updated public/images/icon-192.png');

  // 3. Generate apple-touch-icon.png (180x180, dark bg, max cart 140x140)
  const logo140 = await sharp(sourcePath)
    .resize(140, 140, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: {
      width: 180,
      height: 180,
      channels: 4,
      background: bgDark,
    },
  })
    .composite([{ input: logo140, gravity: 'center' }])
    .png()
    .toFile('public/images/apple-touch-icon.png');
  console.log('✓ Created public/images/apple-touch-icon.png (180x180, max logo 140x140)');

  // 4. Generate favicon.png (128x128, dark bg, max cart 100x100)
  const logo100 = await sharp(sourcePath)
    .resize(100, 100, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: {
      width: 128,
      height: 128,
      channels: 4,
      background: bgDark,
    },
  })
    .composite([{ input: logo100, gravity: 'center' }])
    .png()
    .toFile('public/images/favicon.png');
  fs.copyFileSync('public/images/favicon.png', 'public/favicon.png');
  console.log('✓ Created public/favicon.png (128x128, max logo 100x100)');

  console.log('All PWA mobile icons generated successfully with solid dark background!');
}

generateIcons().catch((err) => {
  console.error('Error generating icons:', err);
  process.exit(1);
});
