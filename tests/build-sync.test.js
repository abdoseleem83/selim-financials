// الملفات المبنية (app.js) لازم تكون ناتج المصدر بالظبط، وأرقام النسخة في
// index.html وsw.js لازم تساوي APP_VERSION في المصدر.
// ملاحظة مهمة: index.html مش ملف مولَّد — البناء بيعمل replace لرقم نسخة
// استدعاء app.js بس. اللي في index.html بالإيد (زينة الكريسماس مثلًا) مابيتمسحش،
// فمينفعش نقفل عليه hash ثابت: أي تعديل يدوي كان هيوقّع الاختبار من غير سبب.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, cpSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';

const at = f => new URL('../' + f, import.meta.url);
const read = f => readFileSync(at(f), 'utf8');

test('المصدر بيبني app.js نفسه، وأرقام النسخة متطابقة', () => {
  const src = read('app.src.jsx');
  const version = /const APP_VERSION = "([^"]+)"/.exec(src)?.[1];
  assert.ok(version, 'APP_VERSION مش موجود في app.src.jsx');

  // البناء في نسخة مؤقتة — الاختبار ما يلمسش شجرة العمل
  const dir = mkdtempSync(join(tmpdir(), 'selim-build-'));
  for (const f of ['build.mjs', 'app.src.jsx', 'src', 'index.html', 'sw.js']) {
    cpSync(at(f), join(dir, f), {recursive: true});
  }
  execFileSync(process.execPath, ['build.mjs'], {cwd: dir});

  const built = readFileSync(join(dir, 'app.js'), 'utf8');
  assert.equal(read('app.js'), built, 'app.js مش مطابق لناتج البناء — شغّل npm run build واعمل commit');
  assert.equal(/const APP_VERSION = "([^"]+)"/.exec(built)?.[1], version);

  const htmlVersion = /app\.js\?v=([^"]*)/.exec(read('index.html'))?.[1];
  assert.equal(htmlVersion, version, 'index.html بيستدعي app.js برقم نسخة مختلف عن المصدر');

  const swVersion = /const VERSION = "([^"]*)"/.exec(read('sw.js'))?.[1];
  assert.equal(swVersion, version, 'sw.js VERSION مختلف عن نسخة المصدر');
});
