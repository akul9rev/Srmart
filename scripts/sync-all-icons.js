import sharp from 'sharp';
import fs from 'fs';
import path from 'path';

async function syncAllIcons() {
  const master = 'public/images/pwa-512x512.png';
  console.log('Generating all icons from master original PWA:', master);

  if (!fs.existsSync(master)) {
    throw new Error('Master icon not found at: ' + master);
  }

  // 1. Google 48px favicons (multiples of 48px required by Google Search)
  await sharp(master).resize(48, 48).png().toFile('public/favicon-48x48.png');
  await sharp(master).resize(96, 96).png().toFile('public/favicon-96x96.png');
  await sharp(master).resize(192, 192).png().toFile('public/favicon-192x192.png');
  console.log('✓ Google search favicons generated (48x48, 96x96, 192x192)');

  // 2. Standard Favicon PNGs & ICO
  await sharp(master).resize(128, 128).png().toFile('public/favicon.png');
  fs.copyFileSync('public/favicon.png', 'public/images/favicon.png');

  const ico48 = await sharp(master).resize(48, 48).toBuffer();
  fs.writeFileSync('public/favicon.ico', ico48);
  console.log('✓ Favicon PNGs and ICO generated');

  // 3. Apple touch icon
  await sharp(master).resize(180, 180).png().toFile('public/images/apple-touch-icon.png');
  console.log('✓ Apple touch icon (180x180) generated');

  // 4. PWA 192x192 & icon-192
  await sharp(master).resize(192, 192).png().toFile('public/images/pwa-192x192.png');
  fs.copyFileSync('public/images/pwa-192x192.png', 'public/images/icon-192.png');
  console.log('✓ PWA 192x192 & icon-192 generated');

  // 5. SVG favicon
  const b64 = (await sharp(master).resize(192, 192).png().toBuffer()).toString('base64');
  const svg = `<svg width="192" height="192" viewBox="0 0 192 192" fill="none" xmlns="http://www.w3.org/2000/svg">
  <image href="data:image/png;base64,${b64}" width="192" height="192" />
</svg>\n`;
  fs.writeFileSync('public/favicon.svg', svg);
  console.log('✓ SVG favicon generated');

  console.log('🎉 All icons synchronized across Google search, website, and PWA!');
}

syncAllIcons().catch(err => {
  console.error(err);
  process.exit(1);
});
