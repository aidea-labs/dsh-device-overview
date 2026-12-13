import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'

const packageInfo = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))

await build({
  entryPoints: ['src/client/index.tsx'],
  outfile: 'dist/client.bundle.js',
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  target: 'es2022',
  jsx: 'automatic',
  loader: { '.css': 'text' },
  external: ['react', 'react/jsx-runtime'],
  legalComments: 'eof',
  banner: {
    js: `window.__ModuleLoader__.load({
  id: ${JSON.stringify(packageInfo.name)},
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;`,
  },
  footer: { js: 'return module.exports;\n  }\n});' },
})
