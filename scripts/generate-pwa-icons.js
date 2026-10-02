import sharp from 'sharp';
import fs from 'fs';

async function generateBoldedOriginalAssets() {
  console.log('Restoring and enhancing original logo (bolded + enlarged)...');

  const inputWhite = 'scratch/original-logo-white.png';
  if (!fs.existsSync(inputWhite)) {
    throw new Error('Original logo not found');
  }

  const baseImg = await sharp(inputWhite).toBuffer();
  const meta = await sharp(inputWhite).metadata();

  // Multi-pass dilation (thickening strokes by ~2px evenly in all directions)
  const d = 2;
  const compositeOffsets = [
    { input: baseImg, top: -d, left: 0 },
    { input: baseImg, top: d, left: 0 },
    { input: baseImg, top: 0, left: -d },
    { input: baseImg, top: 0, left: d },
    { input: baseImg, top: -d, left: -d },
    { input: baseImg, top: -d, left: d },
    { input: baseImg, top: d, left: -d },
    { input: baseImg, top: d, left: d },
    { input: baseImg, top: 0, left: 0 }
  ];

  const paddedW = meta.width + 24;
  const paddedH = meta.height + 24;

  const dilatedBuffer = await sharp({
    create: {
      width: paddedW,
      height: paddedH,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 }
    }
  })
  .composite(compositeOffsets.map(o => ({
    input: o.input,
    top: 12 + o.top,
    left: 12 + o.left
  })))
  .png()
  .toBuffer();

  // 1. Generate Bolded White Logo (Transparent background)
  const { data: dataW, info: infoW } = await sharp(dilatedBuffer).raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < dataW.length; i += 4) {
    if (dataW[i + 3] > 25) {
      dataW[i] = 255;
      dataW[i + 1] = 255;
      dataW[i + 2] = 255;
      dataW[i + 3] = Math.min(255, Math.round(dataW[i + 3] * 1.35));
    }
  }

  const boldedWhitePng = await sharp(dataW, {
    raw: { width: infoW.width, height: infoW.height, channels: 4 }
  }).trim().png().toBuffer();

  fs.writeFileSync('public/images/logo-icon-white.png', boldedWhitePng);
  console.log('✓ Created public/images/logo-icon-white.png (bolded white, transparent)');

  // 2. Generate Bolded Black Logo (Transparent background for Navbar & light UI)
  const { data: dataB, info: infoB } = await sharp(boldedWhitePng).raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < dataB.length; i += 4) {
    dataB[i] = 0;
    dataB[i + 1] = 0;
    dataB[i + 2] = 0;
  }
  const boldedBlackPng = await sharp(dataB, {
    raw: { width: infoB.width, height: infoB.height, channels: 4 }
  }).trim().png().toBuffer();

  fs.writeFileSync('public/images/logo-icon.png', boldedBlackPng);
  console.log('✓ Created public/images/logo-icon.png (bolded black, transparent)');

  const bgDark = { r: 0, g: 0, b: 0, alpha: 1 }; // Pure pitch-black OLED background

  // 3. 512x512 maskable icon (safe zone circle 410px -> 0 pixels clipped on any phone launcher)
  const logo410 = await sharp(boldedWhitePng)
    .resize(410, 410, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: { width: 512, height: 512, channels: 4, background: bgDark }
  })
  .composite([{ input: logo410, gravity: 'center' }])
  .png()
  .toFile('public/images/pwa-maskable-512x512.png');
  console.log('✓ Created public/images/pwa-maskable-512x512.png (410px safe zone)');

  // 4. 512x512 standard icon (enlarged to 435x435 for maximum presence)
  const logo435 = await sharp(boldedWhitePng)
    .resize(435, 435, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: { width: 512, height: 512, channels: 4, background: bgDark }
  })
  .composite([{ input: logo435, gravity: 'center' }])
  .png()
  .toFile('public/images/pwa-512x512.png');
  console.log('✓ Created public/images/pwa-512x512.png (435px enlarged)');

  // 5. 192x192 icons (enlarged to 160x160 inside 192x192)
  const logo160 = await sharp(boldedWhitePng)
    .resize(160, 160, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: { width: 192, height: 192, channels: 4, background: bgDark }
  })
  .composite([{ input: logo160, gravity: 'center' }])
  .png()
  .toFile('public/images/pwa-192x192.png');
  fs.copyFileSync('public/images/pwa-192x192.png', 'public/images/icon-192.png');
  console.log('✓ Created public/images/pwa-192x192.png & public/images/icon-192.png');

  // 6. Apple touch icon (180x180, enlarged to 150x150)
  const logo150 = await sharp(boldedWhitePng)
    .resize(150, 150, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: { width: 180, height: 180, channels: 4, background: bgDark }
  })
  .composite([{ input: logo150, gravity: 'center' }])
  .png()
  .toFile('public/images/apple-touch-icon.png');
  console.log('✓ Created public/images/apple-touch-icon.png (180x180)');

  // 7. Favicons
  const logo108 = await sharp(boldedWhitePng)
    .resize(108, 108, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toBuffer();

  await sharp({
    create: { width: 128, height: 128, channels: 4, background: bgDark }
  })
  .composite([{ input: logo108, gravity: 'center' }])
  .png()
  .toFile('public/images/favicon.png');
  fs.copyFileSync('public/images/favicon.png', 'public/favicon.png');

  const icoBuffer = await sharp('public/favicon.png').resize(48, 48).toBuffer();
  fs.writeFileSync('public/favicon.ico', icoBuffer);
  console.log('✓ Created public/favicon.png and public/favicon.ico');

  // 8. Splash screen base64 image
  const splashThumb = await sharp(boldedWhitePng).resize(96, 96, { fit: 'contain' }).png().toBuffer();
  const splashBase64 = `data:image/png;base64,${splashThumb.toString('base64')}`;
  fs.writeFileSync('scratch/splash-base64.txt', splashBase64);
  console.log('✓ Generated base64 for splash screen');

  console.log('All original logo assets successfully bolded, enlarged, and rendered on pure black OLED background!');
}

generateBoldedOriginalAssets().catch(err => {
  console.error(err);
  process.exit(1);
});
