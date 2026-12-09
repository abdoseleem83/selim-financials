import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
test('source rebuilds exact running 8.7 shell and runtime twice',()=>{
 const expected={'app.js':'a39b641730778cad4620c6b96feaf7d8a073618d41c7f37cc9109bdfc051c0e1','index.html':'1707980458f12d3e5c5af38b68e5e850eb0c76c6edf18a903b0ac1994037fa4e','sw.js':'aefccda50f62cf9b30aacfa59ce1a42683aa8570d466e17aae328f06fcd44331'};
 for(let n=0;n<2;n++){
  execFileSync(process.execPath,['build.mjs'],{cwd:new URL('..',import.meta.url)});
  for(const [file,hash] of Object.entries(expected))assert.equal(crypto.createHash('sha256').update(fs.readFileSync(new URL('../'+file,import.meta.url))).digest('hex'),hash,file);
 }
});
