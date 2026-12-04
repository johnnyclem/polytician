#!/usr/bin/env node
// Builds docs/tonnetz-visualizer.html: one self-contained page whose script is
// visualizer/app.ts bundled with the real engine in src/tonnetz. With --check,
// writes nothing and exits 1 if the committed page is out of date.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'docs', 'tonnetz-visualizer.html');

export async function renderPage() {
  const result = await build({
    entryPoints: [join(root, 'visualizer', 'app.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    minify: true,
    legalComments: 'none',
    alias: { 'node:crypto': join(root, 'visualizer', 'crypto-shim.ts') },
    logLevel: 'warning',
  });
  const script = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const template = readFileSync(join(root, 'visualizer', 'index.template.html'), 'utf-8');
  return template.replace('/*__BUNDLE__*/', () => script);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const page = await renderPage();
  if (process.argv.includes('--check')) {
    let current = '';
    try {
      current = readFileSync(out, 'utf-8');
    } catch {}
    if (current !== page) {
      console.error('docs/tonnetz-visualizer.html is out of date: run `npm run build:visualizer`');
      process.exit(1);
    }
  } else {
    writeFileSync(out, page);
    console.log(`wrote ${out} (${(page.length / 1024).toFixed(0)} KiB)`);
  }
}
