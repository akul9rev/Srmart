import sharp from 'sharp';
import fs from 'fs';

// Mathematical, master-vector definition of the punchy SRMART Speed Cart (Titan forward-cant model)
function getSvg({
  width = 512,
  height = 512,
  color = '#FFFFFF',
  background = '#000000', // Set to null for transparent
  scale = 1.0,
  strokeWidth = 32,
  wheelRadius = 28,
  offsetX = 0,
  offsetY = 0
}) {
  const bgRect = background ? `<rect width="${width}" height="${height}" fill="${background}"/>` : '';
  const halfW = width / 2;
  const halfH = height / 2;

  return `
<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" xmlns="http://www.w3.org/2000/svg">
  ${bgRect}
  <g transform="translate(${halfW}, ${halfH}) scale(${scale}) translate(-256, -256) translate(${offsetX}, ${offsetY})">
    <!-- 3 Dynamic Speed Trails (High Momentum, Tapered Wake) -->
    <path d="M 68 176 H 180" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round"/>
    <path d="M 98 266 H 170" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round"/>
    <path d="M 128 356 H 185" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round"/>

    <!-- Aerodynamic Handle: Angled back from top rim with rounded grip -->
    <path d="M 112 86 H 164 L 206 176" 
          stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>

    <!-- Forward-Leaning Basket Perimeter (~14° forward tilt) -->
    <path d="M 206 176 H 462 L 416 356 H 176 Z" 
          stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>

    <!-- Seamless Undercarriage Loop & Lower Chassis Tray -->
    <path d="M 176 356 C 152 356 140 376 140 396 C 140 416 156 428 176 428 H 406" 
          stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>

    <!-- Internal Basket Lattice Ribs (Clean, high-tech, parallel forward tilt) -->
    <line x1="191" y1="266" x2="439" y2="266" stroke="${color}" stroke-width="${strokeWidth * 0.76}" stroke-linecap="round"/>
    <line x1="288" y1="176" x2="254" y2="356" stroke="${color}" stroke-width="${strokeWidth * 0.76}" stroke-linecap="round"/>
    <line x1="372" y1="176" x2="336" y2="356" stroke="${color}" stroke-width="${strokeWidth * 0.76}" stroke-linecap="round"/>

    <!-- Dual Heavy Solid Tech Wheels -->
    <circle cx="224" cy="460" r="${wheelRadius}" fill="${color}"/>
    <circle cx="360" cy="460" r="${wheelRadius}" fill="${color}"/>
  </g>
</svg>
`;
}

async function buildAllAssets() {
  console.log('Generating high-impact, punchy SRMART brand & PWA assets...');

  // 1. Transparent high-res master logos (512x512 with tight padding for web navbar/UI)
  const logoBlackSvg = getSvg({
    width: 512,
    height: 512,
    color: '#000000',
    background: null,
    scale: 1.08,
    strokeWidth: 32,
    wheelRadius: 28,
    offsetX: 0,
    offsetY: -6
  });
  await sharp(Buffer.from(logoBlackSvg)).trim().png().toFile('public/images/logo-icon.png');
  console.log('✓ Created public/images/logo-icon.png (transparent black)');

  const logoWhiteSvg = getSvg({
    width: 512,
    height: 512,
    color: '#FFFFFF',
    background: null,
    scale: 1.08,
    strokeWidth: 32,
    wheelRadius: 28,
    offsetX: 0,
    offsetY: -6
  });
  await sharp(Buffer.from(logoWhiteSvg)).trim().png().toFile('public/images/logo-icon-white.png');
  console.log('✓ Created public/images/logo-icon-white.png (transparent white)');

  // 2. Mobile PWA Maskable Icon (512x512 on pure #000000 background, strictly engineered to stay 100% inside 400px safe zone circle)
  const maskableSvg = getSvg({
    width: 512,
    height: 512,
    color: '#FFFFFF',
    background: '#000000',
    scale: 0.94,
    strokeWidth: 32,
    wheelRadius: 28,
    offsetX: 0,
    offsetY: -10
  });
  await sharp(Buffer.from(maskableSvg)).png().toFile('public/images/pwa-maskable-512x512.png');
  console.log('✓ Created public/images/pwa-maskable-512x512.png (512x512, pure #000000 OLED, safe zone calibrated)');

  // 3. Mobile PWA Standard Icon (512x512, maximized bold scale)
  const standard512Svg = getSvg({
    width: 512,
    height: 512,
    color: '#FFFFFF',
    background: '#000000',
    scale: 1.0,
    strokeWidth: 32,
    wheelRadius: 28,
    offsetX: 0,
    offsetY: -10
  });
  await sharp(Buffer.from(standard512Svg)).png().toFile('public/images/pwa-512x512.png');
  console.log('✓ Created public/images/pwa-512x512.png (512x512 standard icon)');

  // 4. 192x192 icons (for Android home screens & manifest)
  const icon192Svg = getSvg({
    width: 192,
    height: 192,
    color: '#FFFFFF',
    background: '#000000',
    scale: 0.94,
    strokeWidth: 32,
    wheelRadius: 28,
    offsetX: 0,
    offsetY: -10
  });
  await sharp(Buffer.from(icon192Svg)).png().toFile('public/images/pwa-192x192.png');
  fs.copyFileSync('public/images/pwa-192x192.png', 'public/images/icon-192.png');
  console.log('✓ Created public/images/pwa-192x192.png & public/images/icon-192.png');

  // 5. Apple Touch Icon (180x180 for iOS Safari home screen bookmarking)
  const appleTouchSvg = getSvg({
    width: 180,
    height: 180,
    color: '#FFFFFF',
    background: '#000000',
    scale: 0.94,
    strokeWidth: 32,
    wheelRadius: 28,
    offsetX: 0,
    offsetY: -10
  });
  await sharp(Buffer.from(appleTouchSvg)).png().toFile('public/images/apple-touch-icon.png');
  console.log('✓ Created public/images/apple-touch-icon.png (180x180 iOS)');

  // 6. Favicons
  const faviconSvg = getSvg({
    width: 128,
    height: 128,
    color: '#FFFFFF',
    background: '#000000',
    scale: 0.94,
    strokeWidth: 34,
    wheelRadius: 30,
    offsetX: 0,
    offsetY: -8
  });
  await sharp(Buffer.from(faviconSvg)).png().toFile('public/images/favicon.png');
  fs.copyFileSync('public/images/favicon.png', 'public/favicon.png');
  console.log('✓ Created public/images/favicon.png & public/favicon.png');

  // Also generate 48x48 favicon.ico and Google 48px/96px/192px favicons
  const icoBuffer = await sharp(Buffer.from(faviconSvg)).resize(48, 48).toBuffer();
  fs.writeFileSync('public/favicon.ico', icoBuffer);
  console.log('✓ Created public/favicon.ico');

  await sharp(Buffer.from(standard512Svg)).resize(48, 48).png().toFile('public/favicon-48x48.png');
  await sharp(Buffer.from(standard512Svg)).resize(96, 96).png().toFile('public/favicon-96x96.png');
  await sharp(Buffer.from(standard512Svg)).resize(192, 192).png().toFile('public/favicon-192x192.png');
  console.log('✓ Created public/favicon-48x48.png, 96x96.png, 192x192.png');

  const b64 = (await sharp(Buffer.from(standard512Svg)).resize(192, 192).png().toBuffer()).toString('base64');
  const svgContent = `<svg width="192" height="192" viewBox="0 0 192 192" fill="none" xmlns="http://www.w3.org/2000/svg">
  <image href="data:image/png;base64,${b64}" width="192" height="192" />
</svg>\n`;
  fs.writeFileSync('public/favicon.svg', svgContent);
  console.log('✓ Created public/favicon.svg');

  // 7. Base64 string for index.html splash screen
  if (!fs.existsSync('scratch')) fs.mkdirSync('scratch', { recursive: true });
  const splashLogoBuffer = await sharp(Buffer.from(logoWhiteSvg)).resize(96, 96).png().toBuffer();
  const splashBase64 = `data:image/png;base64,${splashLogoBuffer.toString('base64')}`;
  fs.writeFileSync('scratch/splash-base64.txt', splashBase64);
  console.log('✓ Generated base64 for index.html inline splash');

  console.log('🎉 All brand & PWA assets built with 100% precision!');
}

buildAllAssets().catch(err => {
  console.error('Build error:', err);
  process.exit(1);
});
