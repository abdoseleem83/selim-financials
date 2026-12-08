import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
test('source rebuilds exact running 8.5 shell and runtime twice',()=>{
 const expected={'app.js':'bbcae0ab9d71007548ddf24aa013bc8b21c8150fb9e2aa7156f824e0a6cb0975','index.html':'3ffd0e5391d22411ad38d9e089ce4db34669881cdc812b789bfddc5c37ca338b','sw.js':'04ae6965ea8ab82ef18b238cf39ff44cd4777217f42161acdc941b86833aa461'};
 for(let n=0;n<2;n++){
  execFileSync(process.execPath,['build.mjs'],{cwd:new URL('..',import.meta.url)});
  for(const [file,hash] of Object.entries(expected))assert.equal(crypto.createHash('sha256').update(fs.readFileSync(new URL('../'+file,import.meta.url))).digest('hex'),hash,file);
 }
});
