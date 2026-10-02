import sharp from 'sharp';
import fs from 'fs';
import path from 'path';

async function generateIcons() {
  const sourcePath = 'public/images/logo-icon-white.png';
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Source image not found: ${sourcePath}`);
  }

  const bgDark = { r: 15, g: 17, b: 13, alpha: 1 }; // #0f110d

  // 1. Generate 512x512 maskable icon with 20% safe zone padding
  // Canvas: 512x512, Logo inside: 360x360 centered
  const logo360 = await sharp(sourcePath)
    .resize(360, 360, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: {
      width: 512,
      height: 512,
      channels: 4,
      background: bgDark,
    },
  })
    .composite([{ input: logo360, gravity: 'center' }])
    .png()
    .toFile('public/images/pwa-maskable-512x512.png');
  console.log('✓ Created public/images/pwa-maskable-512x512.png (512x512)');

  // 2. Generate 512x512 standard icon (with safe margins on dark bg)
  const logo400 = await sharp(sourcePath)
    .resize(400, 400, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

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
  console.log('✓ Created public/images/pwa-512x512.png (512x512)');

  // 3. Generate 192x192 standard icon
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
  console.log('✓ Created public/images/pwa-192x192.png (192x192)');

  // 4. Duplicate to icon-192.png
  fs.copyFileSync('public/images/pwa-192x192.png', 'public/images/icon-192.png');
  console.log('✓ Updated public/images/icon-192.png');

  // 5. Generate apple-touch-icon.png (180x180)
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
  console.log('✓ Created public/images/apple-touch-icon.png (180x180)');

  // 6. Also create a favicon.png
  const logo96 = await sharp(sourcePath)
    .resize(96, 96, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: {
      width: 128,
      height: 128,
      channels: 4,
      background: bgDark,
    },
  })
    .composite([{ input: logo96, gravity: 'center' }])
    .png()
    .toFile('public/favicon.png');
  console.log('✓ Created public/favicon.png');

  console.log('All PWA mobile icons generated successfully!');
}

generateIcons().catch((err) => {
  console.error('Error generating icons:', err);
  process.exit(1);
});
