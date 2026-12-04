import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSite } from './site-build.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

function outputDir() {
  return resolve(root, process.env.BUILD_OUTPUT || 'public');
}

await buildSite({
  root,
  output: outputDir(),
  flag: process.env.VOXLOOM_ANALYTICS,
});
