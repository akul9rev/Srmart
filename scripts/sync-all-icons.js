import sharp from 'sharp';
import fs from 'fs';
import path from 'path';

async function buildEverywhere() {
  const master = 'C:/Users/HP/.gemini/antigravity-ide/brain/447d6e57-ac19-46bd-b59b-edb76deed86e/icon_a212ce5.png';
  console.log('Using exact requested user master icon:', master);

  const masterBuf = fs.readFileSync(master);

  // 1. PWA 512x512 standard & maskable
  await sharp(masterBuf).resize(512, 512).png().toFile('public/images/pwa-512x512.png');
  await sharp(masterBuf).resize(512, 512).png().toFile('public/images/pwa-maskable-512x512.png');
  console.log('✓ pwa-512x512 and maskable');

  // 2. PWA 192x192 & icon-192
  await sharp(masterBuf).resize(192, 192).png().toFile('public/images/pwa-192x192.png');
  fs.copyFileSync('public/images/pwa-192x192.png', 'public/images/icon-192.png');
  console.log('✓ pwa-192x192 and icon-192');

  // 3. Apple Touch Icon 180x180
  await sharp(masterBuf).resize(180, 180).png().toFile('public/images/apple-touch-icon.png');
  console.log('✓ apple-touch-icon.png');

  // 4. Google SEO 48px, 96px, 192px
  await sharp(masterBuf).resize(48, 48).png().toFile('public/favicon-48x48.png');
  await sharp(masterBuf).resize(96, 96).png().toFile('public/favicon-96x96.png');
  await sharp(masterBuf).resize(192, 192).png().toFile('public/favicon-192x192.png');
  console.log('✓ Google SEO 48, 96, 192');

  // 5. Browser Favicons (128x128 PNG & 48x48 ICO)
  await sharp(masterBuf).resize(128, 128).png().toFile('public/favicon.png');
  fs.copyFileSync('public/favicon.png', 'public/images/favicon.png');

  const ico = await sharp(masterBuf).resize(48, 48).toBuffer();
  fs.writeFileSync('public/favicon.ico', ico);
  console.log('✓ favicon.png and favicon.ico');

  // 6. Favicon SVG
  const b64 = (await sharp(masterBuf).resize(192, 192).png().toBuffer()).toString('base64');
  const svg = `<svg width="192" height="192" viewBox="0 0 192 192" fill="none" xmlns="http://www.w3.org/2000/svg">
  <image href="data:image/png;base64,${b64}" width="192" height="192" />
</svg>\n`;
  fs.writeFileSync('public/favicon.svg', svg);
  console.log('✓ favicon.svg');

  console.log('🎉 ALL icons across favicon, PWA, and Google SEO are now 100% IDENTICAL to the user image!');
}

buildEverywhere().catch(err => {
  console.error(err);
  process.exit(1);
});
