// Makes the PNG and ICO files from the SVG files that generate.mjs wrote. Runs in the image of
// e2e/gallery, which has sharp; see generate.sh.
import { Buffer } from 'node:buffer';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

// Not a dependency of this repository, so it is looked up in NODE_PATH.
const sharp = createRequire(import.meta.url)('sharp');
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const at = (path) => join(ROOT, path);

/** Drawn at four times the size and made smaller, which keeps thin lines even. */
function png(svg, size) {
  const [, , width] = /viewBox="([^"]+)"/
    .exec(readFileSync(at(svg), 'utf8'))[1]
    .split(' ')
    .map(Number);
  return sharp(at(svg), { density: (72 * size * 4) / width })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/** An ICO file is a directory in front of PNG files. */
async function ico(svg, sizes) {
  const images = await Promise.all(sizes.map((size) => png(svg, size)));
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((image, index) => {
    const entry = 6 + 16 * index;
    header.writeUInt8(sizes[index], entry);
    header.writeUInt8(sizes[index], entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(image.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += image.length;
  });
  return Buffer.concat([header, ...images]);
}

const FAVICON = 'apps/web/public/favicon.svg';
const outputs = {
  'apps/web/public/favicon.ico': await ico(FAVICON, [16, 32, 48]),
  'apps/web/public/apple-touch-icon.png': await png('assets/brand/app-icon-square.svg', 180),
  'apps/web/public/icon-192.png': await png('assets/brand/app-icon.svg', 192),
  'apps/web/public/icon-512.png': await png('assets/brand/app-icon.svg', 512),
  'apps/web/public/icon-maskable-512.png': await png('assets/brand/app-icon-maskable.svg', 512),
  // The page has only this one for light and dark, so it is the icon with a background of its own.
  'deploy/dex/theme/favicon.png': await png('assets/brand/app-icon.svg', 64),
  // The size that previews of links use, in 256 colours: the picture is flat.
  'apps/web/public/social-banner.png': await sharp(at('assets/brand/source/social-banner@2x.png'))
    .resize(1200, 600)
    .png({ palette: true, compressionLevel: 9 })
    .toBuffer(),
};
for (const [path, content] of Object.entries(outputs)) {
  writeFileSync(at(path), content);
  console.log(`${path}: ${content.length} bytes`);
}
