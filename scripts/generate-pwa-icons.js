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
  // Safe zone diameter = 409.6px. Cart size: 310x310 for perfect visual weight & padding.
  const logo310 = await sharp(sourcePath)
    .resize(310, 310, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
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
    .composite([{ input: logo310, gravity: 'center' }])
    .png()
    .toFile('public/images/pwa-maskable-512x512.png');
  console.log('✓ Created public/images/pwa-maskable-512x512.png (512x512, dark bg)');

  // 512x512 standard icon (also with dark bg so Android/MIUI never places it on a white square)
  await sharp({
    create: {
      width: 512,
      height: 512,
      channels: 4,
      background: bgDark,
    },
  })
    .composite([{ input: logo310, gravity: 'center' }])
    .png()
    .toFile('public/images/pwa-512x512.png');
  console.log('✓ Created public/images/pwa-512x512.png (512x512, dark bg)');

  // 2. Generate 192x192 standard icon (dark bg, cart 116x116)
  const logo116 = await sharp(sourcePath)
    .resize(116, 116, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: {
      width: 192,
      height: 192,
      channels: 4,
      background: bgDark,
    },
  })
    .composite([{ input: logo116, gravity: 'center' }])
    .png()
    .toFile('public/images/pwa-192x192.png');
  console.log('✓ Created public/images/pwa-192x192.png (192x192, dark bg)');

  // Duplicate to icon-192.png
  fs.copyFileSync('public/images/pwa-192x192.png', 'public/images/icon-192.png');
  console.log('✓ Updated public/images/icon-192.png');

  // 3. Generate apple-touch-icon.png (180x180, dark bg, cart 110x110)
  const logo110 = await sharp(sourcePath)
    .resize(110, 110, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: {
      width: 180,
      height: 180,
      channels: 4,
      background: bgDark,
    },
  })
    .composite([{ input: logo110, gravity: 'center' }])
    .png()
    .toFile('public/images/apple-touch-icon.png');
  console.log('✓ Created public/images/apple-touch-icon.png (180x180, dark bg)');

  // 4. Generate favicon.png (128x128, dark bg, cart 78x78)
  const logo78 = await sharp(sourcePath)
    .resize(78, 78, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: {
      width: 128,
      height: 128,
      channels: 4,
      background: bgDark,
    },
  })
    .composite([{ input: logo78, gravity: 'center' }])
    .png()
    .toFile('public/images/favicon.png');
  fs.copyFileSync('public/images/favicon.png', 'public/favicon.png');
  console.log('✓ Created public/favicon.png (128x128, dark bg)');

  console.log('All PWA mobile icons generated successfully with solid dark background!');
}

generateIcons().catch((err) => {
  console.error('Error generating icons:', err);
  process.exit(1);
});
