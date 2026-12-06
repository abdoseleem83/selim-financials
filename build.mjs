// Recovered source sync of deployed 7.99. UI is plain JS / React.createElement.
// No transpilation is needed. Preserve the deployed formatting byte-for-byte.
import { readFileSync, writeFileSync } from 'node:fs';
const files = ['src/calc.js', 'src/parse.js', 'app.src.jsx'];
const ui = readFileSync('app.src.jsx', 'utf8');
const version = ui.match(/const APP_VERSION = "([^"]+)"/)[1];
const source = files.map(file => readFileSync(file, 'utf8')
  .replace(/^import[^;]*;\n/gm, '')
  .replace(/^export (function |const )/gm, '$1')).join('');
new Function(source);
const header = '/* مُولَّد تلقائيًا من src/calc.js + src/parse.js + app.src.jsx — متعدلش هنا. شغّل: npm run build */\n';
writeFileSync('app.js', header + source);
for (const [file, pattern, replacement] of [
  ['index.html', /app\.js\?v=[^"]*/, 'app.js?v=' + version],
  ['sw.js', /const VERSION = "[^"]*"/, 'const VERSION = "' + version + '"']
]) writeFileSync(file, readFileSync(file, 'utf8').replace(pattern, replacement));
console.log('Recovered-source build complete: ' + version);
