// `tsc` only emits compiled .ts files. Static assets that handlers load next to their code
// (views/*.js, *.css, src/public/...) must be copied into dist/ after the build.
import { cpSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const SRC = 'src';
const DIST = 'dist';
const SKIP = (name) => name.endsWith('.ts') || name === '.gitkeep' || name.endsWith('.sql');

let copied = 0;
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const from = join(dir, entry.name);
    if (entry.isDirectory()) walk(from);
    else if (!SKIP(entry.name)) {
      const to = join(DIST, from.slice(SRC.length + 1));
      mkdirSync(dirname(to), { recursive: true });
      cpSync(from, to);
      copied += 1;
    }
  }
}
walk(SRC);
console.log(`copied ${copied} asset file(s) into ${DIST}/`);
