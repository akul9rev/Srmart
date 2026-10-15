import sharp from 'sharp';
import fs from 'fs';

async function createWhatsAppAssets() {
  // 1. WhatsApp Community Icon: Emblem only (Optimal for 99% of communities so it's clear even as a 40px circle)
  const cartBuffer = await sharp('public/images/logo-icon-white.png')
    .resize(650, 622, { fit: 'contain' })
    .toBuffer();

  await sharp({
    create: {
      width: 1024,
      height: 1024,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 1 }
    }
  })
  .composite([
    {
      input: cartBuffer,
      top: Math.round((1024 - 622) / 2),
      left: Math.round((1024 - 650) / 2)
    }
  ])
  .png()
  .toFile('public/images/whatsapp-community-icon.png');

  console.log('✓ Created public/images/whatsapp-community-icon.png');

  // 2. WhatsApp Community with SRMART brand typography
  const cartSmallBuffer = await sharp('public/images/logo-icon-white.png')
    .resize(480, 460, { fit: 'contain' })
    .toBuffer();

  const svgText = Buffer.from(`
    <svg width="1024" height="200" xmlns="http://www.w3.org/2000/svg">
      <text x="512" y="130" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="105" font-weight="900" letter-spacing="10" fill="#FFFFFF">SR<tspan fill="#70D100">MART</tspan></text>
    </svg>
  `);

  await sharp({
    create: {
      width: 1024,
      height: 1024,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 1 }
    }
  })
  .composite([
    {
      input: cartSmallBuffer,
      top: 170,
      left: Math.round((1024 - 480) / 2)
    },
    {
      input: svgText,
      top: 660,
      left: 0
    }
  ])
  .png()
  .toFile('public/images/whatsapp-community-logo.png');

  console.log('✓ Created public/images/whatsapp-community-logo.png');
}

createWhatsAppAssets().catch(err => {
  console.error(err);
  process.exit(1);
});
