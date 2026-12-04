import { describe, it, expect } from 'vitest';
import { createHash as nodeHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from '../visualizer/crypto-shim.js';
import { renderPage } from '../scripts/build-visualizer.mjs';

const root = join(__dirname, '..');

describe('browser SHA-256 shim', () => {
  it('matches node:crypto for strings and bytes of every awkward length', () => {
    const inputs: Array<string | Uint8Array> = [
      '',
      'abc',
      'é☃𝄞',
      'x'.repeat(55),
      'x'.repeat(56),
      'x'.repeat(64),
      'x'.repeat(1000),
    ];
    for (let n = 0; n < 200; n += 7) inputs.push(new Uint8Array(randomBytes(n)));
    for (const input of inputs) {
      expect(createHash('sha256').update(input).digest('hex')).toBe(
        nodeHash('sha256').update(input).digest('hex')
      );
    }
  });

  it('supports chained updates and reads 32-bit words like a Buffer', () => {
    const d = createHash('sha256').update('ab').update('c').digest() as Uint8Array & {
      readUInt32BE(o: number): number;
    };
    const n = nodeHash('sha256').update('abc').digest();
    expect(d.readUInt32BE(8)).toBe(n.readUInt32BE(8));
    expect(() => createHash('md5')).toThrow();
  });
});

describe('docs/tonnetz-visualizer.html', () => {
  it('is up to date with visualizer/ and src/tonnetz (run `npm run build:visualizer`)', async () => {
    expect(readFileSync(join(root, 'docs', 'tonnetz-visualizer.html'), 'utf-8')).toBe(
      await renderPage()
    );
  });

  it('is self-contained: no external URLs, no remote fonts, a locked-down CSP', () => {
    const page = readFileSync(join(root, 'docs', 'tonnetz-visualizer.html'), 'utf-8');
    expect(page).not.toMatch(/https?:\/\//);
    expect(page).toContain("default-src 'none'");
  });
});
