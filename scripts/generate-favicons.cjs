const path = require('path');
const fs = require('fs');
const sharp = require('sharp');

async function main() {
  const rootDir = path.resolve(__dirname, '..');
  const logoWhitePath = path.join(rootDir, 'public/images/logo-icon-white.png');
  const pubDir = path.join(rootDir, 'public');
  const imgDir = path.join(rootDir, 'public/images');

  console.log('Generating circular black badge favicon with white cart from:', logoWhitePath);

  // Helper to create circular black badge at arbitrary square dimension with transparent outer corners
  async function createBadge(size) {
    const radius = Math.round(size * (92 / 192));
    const innerSize = Math.round(size * (168 / 192));

    const circleSvg = Buffer.from(
      `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg">
        <circle cx="${size / 2}" cy="${size / 2}" r="${radius}" fill="#000000" />
      </svg>`
    );

    const innerLogo = await sharp(logoWhitePath)
      .resize(innerSize, innerSize, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .toBuffer();

    return sharp(circleSvg)
      .composite([{ input: innerLogo, gravity: 'center' }])
      .png();
  }

  // 1. 192x192 icons (for Android & standard high-DPI favicons)
  const badge192 = await createBadge(192);
  const buf192 = await badge192.toBuffer();
  fs.writeFileSync(path.join(imgDir, 'pwa-192x192.png'), buf192);
  fs.writeFileSync(path.join(imgDir, 'icon-192.png'), buf192);
  console.log('✓ Created pwa-192x192.png & icon-192.png');

  // 2. 512x512 icon
  const badge512 = await createBadge(512);
  const buf512 = await badge512.toBuffer();
  fs.writeFileSync(path.join(imgDir, 'pwa-512x512.png'), buf512);
  fs.writeFileSync(path.join(imgDir, 'pwa-maskable-512x512.png'), buf512);
  console.log('✓ Created pwa-512x512.png & pwa-maskable-512x512.png');

  // 3. 180x180 Apple Touch Icon
  const badge180 = await createBadge(180);
  const buf180 = await badge180.toBuffer();
  fs.writeFileSync(path.join(imgDir, 'apple-touch-icon.png'), buf180);
  console.log('✓ Created apple-touch-icon.png');

  // 4. 128x128 Favicon PNG
  const badge128 = await createBadge(128);
  const buf128 = await badge128.toBuffer();
  fs.writeFileSync(path.join(pubDir, 'favicon.png'), buf128);
  fs.writeFileSync(path.join(imgDir, 'favicon.png'), buf128);
  console.log('✓ Created public/favicon.png & public/images/favicon.png');

  // 5. 48x48 Favicon ICO
  const badge48 = await createBadge(48);
  const buf48 = await badge48.toBuffer();
  fs.writeFileSync(path.join(pubDir, 'favicon.ico'), buf48);
  console.log('✓ Created public/favicon.ico (48x48)');

  // 6. SVG Favicon with base64 embedded badge
  const base64_192 = buf192.toString('base64');
  const svgFavicon = `<svg width="192" height="192" viewBox="0 0 192 192" fill="none" xmlns="http://www.w3.org/2000/svg">
  <image href="data:image/png;base64,${base64_192}" width="192" height="192" />
</svg>`;
  fs.writeFileSync(path.join(pubDir, 'favicon.svg'), svgFavicon);
  console.log('✓ Created public/favicon.svg');

  console.log('All favicon assets generated successfully with circular black badge and white cart on transparent background!');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
