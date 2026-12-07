// Builds MedNova-Preview.html: a single self-contained file that runs the current
// front end against browser storage only (no server, no database).
// Usage: npm run build:preview
import { build } from 'esbuild';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pub = root + 'public/';

// Every image under public/assets/, keyed by the relative path the app uses.
const assets = {};
for (const name of (await readdir(pub + 'assets')).filter(n => n.endsWith('.webp')).sort()) {
  const data = await readFile(pub + 'assets/' + name);
  assets['assets/' + name] = 'data:image/webp;base64,' + data.toString('base64');
}
const inlineAssets = text =>
  text.replace(/assets\/[a-z0-9-]+\.webp/g, path => {
    if (!assets[path]) throw new Error('Missing preview asset: ' + path);
    return assets[path];
  });

let html = await readFile(pub + 'index.html', 'utf8');

// Inline each stylesheet in the order index.html links them.
const sheets = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)" \/>/g)];
if (!sheets.length) throw new Error('No stylesheets found in index.html');
for (const [tag, href] of sheets) {
  const css = inlineAssets(await readFile(pub + href, 'utf8'));
  html = html.replace(tag, () => `<style>\n${css}</style>`);
}

// Bundle the module scripts in the order index.html loads them.
const scripts = [...html.matchAll(/<script type="module" src="([^"]+)"><\/script>/g)];
if (!scripts.length) throw new Error('No module scripts found in index.html');
const bundle = await build({
  stdin: {
    contents: scripts.map(([, src]) => `import './${src}';`).join('\n'),
    resolveDir: pub,
    sourcefile: 'preview-entry.mjs',
  },
  bundle: true,
  format: 'iife',
  target: 'es2022',
  write: false,
  legalComments: 'none',
});
const js =
  'window.MEDNOVA_STATIC_DEMO = true;\n' +
  'window.MEDNOVA_PREVIEW_ASSETS = ' +
  JSON.stringify(assets) +
  ';\n' +
  bundle.outputFiles[0].text;
scripts.forEach(([tag], i) => {
  const replacement =
    i === 0 ? `<script>\n${js.replace(/<\/script/gi, '<\\/script')}</script>` : '';
  html = html.replace(tag, () => replacement);
});

// Static image references in the markup itself (e.g. the logo).
html = html.replace(/src="(assets\/[a-z0-9-]+\.webp)"/g, (_, path) => `src="${assets[path]}"`);

await writeFile(root + 'MedNova-Preview.html', html);
console.log(`MedNova-Preview.html: ${(html.length / 1024).toFixed(0)} KiB`);
