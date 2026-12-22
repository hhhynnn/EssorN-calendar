import { build } from 'esbuild';
import { copyFile, mkdir, readFile } from 'node:fs/promises';

const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
const versions = JSON.parse(await readFile('versions.json', 'utf8'));
const project = JSON.parse(await readFile('package.json', 'utf8'));
if (manifest.version !== project.version || versions[manifest.version] !== manifest.minAppVersion) {
  throw new Error('The package, plugin manifest, and compatibility table must agree.');
}

await mkdir('dist', { recursive: true });
await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.js',
  bundle: true,
  external: ['obsidian'],
  format: 'cjs',
  target: 'es2022',
  footer: { js: '/* lunar-typescript\n' + await readFile('node_modules/lunar-typescript/LICENSE', 'utf8') + '\n*/' },
  legalComments: 'eof',
});
await Promise.all(['manifest.json', 'styles.css'].map((name) => copyFile(name, `dist/${name}`)));
