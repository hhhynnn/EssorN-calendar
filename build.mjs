import { build } from 'esbuild';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';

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
  loader: { '.md': 'text' },
  external: ['obsidian', '@codemirror/state', '@codemirror/view', '@codemirror/language', '@codemirror/commands'],
  format: 'cjs',
  target: 'es2022',
  footer: { js: '/* lunar-typescript\n' + await readFile('node_modules/lunar-typescript/LICENSE', 'utf8') + '\n*/' },
  legalComments: 'eof',
});
await copyFile('manifest.json', 'dist/manifest.json');
const styles = await Promise.all(['styles.css', 'src/note-agenda.css', 'src/arrange.css', 'src/journal-settings.css', 'src/pomodoro/styles.css'].map(file => readFile(file, 'utf8')));
await writeFile('dist/styles.css', styles.join('\n'));
