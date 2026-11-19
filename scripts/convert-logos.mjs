import sharp from "sharp";
import { writeFileSync } from "node:fs";

const files = [
  ["public/lumber-logo-mint-black.avif", "public/lumber-logo-mint-black.png"],
  ["public/lumber-logo-white-text.avif", "public/lumber-logo-white-text.png"],
];

for (const [src, dest] of files) {
  try {
    const buf = await sharp(src).png({ compressionLevel: 6 }).toBuffer();
    writeFileSync(dest, buf);
    const meta = await sharp(dest).metadata();
    console.log(`✓ ${dest}  ${meta.width}x${meta.height}  ${buf.length} bytes`);
  } catch (e) {
    console.error(`✗ ${src}: ${e.message}`);
    process.exit(1);
  }
}
