import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
test('recovered source rebuilds exact deployed 7.99 shell and runtime twice',()=>{
 const expected={'app.js':'233a5bf3855ccdf5910d67249ddc373b60b660796d6a320628f5f42dd8408713','index.html':'7ce990dbd1fbbc1d37c9a39c1b7c418b5d663bd452d43425caabb8d1a1e9630c','sw.js':'7f4145e37416796fed01f24d68bb56031c092dee28d80a499010986e4248ff9f'};
 for(let n=0;n<2;n++){
  execFileSync(process.execPath,['build.mjs'],{cwd:new URL('..',import.meta.url)});
  for(const [file,hash] of Object.entries(expected))assert.equal(crypto.createHash('sha256').update(fs.readFileSync(new URL('../'+file,import.meta.url))).digest('hex'),hash,file);
 }
});
