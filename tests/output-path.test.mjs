import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const run = (output) => spawnSync(process.execPath, ['scripts/build.mjs'], { cwd: root, encoding: 'utf8', env: { ...process.env, BUILD_OUTPUT: output, VOXLOOM_ANALYTICS: '' } });

test('build accepts a child of the actual os.tmpdir, never the temp root or source directories', () => {
  const owned = mkdtempSync(join(tmpdir(), 'voxloom-path-test-'));
  try {
    const valid = run(join(owned, 'output'));
    assert.equal(valid.status, 0, valid.stderr);
    for (const invalid of [tmpdir(), root, resolve(root, 'scripts'), resolve(root, 'tests'), resolve(root, 'assets'), resolve(root, 'index.html'), resolve(root, 'arbitrary'), '/Users', '/']) {
      const result = run(invalid);
      assert.notEqual(result.status, 0, `must refuse ${invalid}`);
      assert.match(result.stderr, /BUILD_OUTPUT/);
    }
    mkdirSync(join(owned, 'other'));
    symlinkSync(root, join(owned, 'repo-link'));
    assert.notEqual(run(join(owned, 'repo-link', 'scripts')).status, 0);
  } finally { rmSync(owned, { recursive: true, force: true }); }
});
