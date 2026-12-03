import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

test('only Android builds put the viewport inside the system bars', async context => {
  const previousDirectory = process.cwd();
  context.after(() => process.chdir(previousDirectory));
  // Tailwind resolves its configuration from the working directory.
  process.chdir(fileURLToPath(new URL('..', import.meta.url)));
  for (const [mode, viewportFit] of [['production', 'cover'], ['android', 'contain'], ['android-debug', 'contain']]) {
    const result = await build({ mode, logLevel: 'silent', build: { write: false } });
    assert.ok(!Array.isArray(result) && 'output' in result);
    const html = result.output.find(file => file.fileName === 'index.html');
    assert.ok(html?.type === 'asset');
    const viewport = String(html.source).match(/<meta name="viewport" content="([^"]+)"/);
    assert.equal(viewport?.[1], `width=device-width,initial-scale=1,viewport-fit=${viewportFit}`, mode);
  }
});
