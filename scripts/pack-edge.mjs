import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve('dist');
const workerPath = path.resolve('edge/edge-worker.mjs');
const outPath = path.resolve('edge/edge-bundle.js');

function collectFiles(dir, prefix = '') {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = {};
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      Object.assign(files, collectFiles(full, rel));
    } else if (entry.isFile()) {
      // Skip quickjs-eval.wasm & sourcemaps not needed in edge static bundle
      if (entry.name.endsWith('.map') || entry.name === 'quickjs-eval.wasm' || entry.name === 'quickjs-eval.js') {
        continue;
      }
      files[rel] = fs.readFileSync(full).toString('base64');
    }
  }
  return files;
}

const filesMap = collectFiles(distDir);
const workerCode = fs.readFileSync(workerPath, 'utf8');

const bundle = `// Auto-generated self-contained WinterJS edge bundle for Digital-Lib
globalThis.__STATIC_FILES__ = ${JSON.stringify(filesMap)};
${workerCode}
`;

fs.writeFileSync(outPath, bundle, 'utf8');
console.log(`Packed ${Object.keys(filesMap).length} static files into ${outPath} (${(Buffer.byteLength(bundle) / 1024 / 1024).toFixed(2)} MB)`);
