import { existsSync, realpathSync, lstatSync } from 'node:fs';
import { dirname, basename, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';

// Resolve existing ancestors too: a symlink must not turn a safe path into source.
function physical(path) {
  if (existsSync(path)) return realpathSync(path);
  return join(physical(dirname(path)), basename(path));
}
const child = (path, parent) => path.startsWith(`${parent}${sep}`);

export function safeOutput(root, output = resolve(root, 'public')) {
  const source = physical(resolve(root));
  const dest = resolve(output);
  const target = physical(dest);
  const temporary = physical(tmpdir());
  const publicDir = join(source, 'public');
  const isPublic = target === publicDir && (!existsSync(dest) || !lstatSync(dest).isSymbolicLink());
  if ((!isPublic && (!child(target, temporary) || child(target, source))) ||
      target === source || child(source, target) || target === temporary) {
    throw new Error('BUILD_OUTPUT must be public/ or a strict child of os.tmpdir(), outside repository source.');
  }
  return dest;
}
