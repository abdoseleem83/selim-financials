import {test} from 'node:test';
import assert from 'node:assert/strict';
import {computeFigures, profitClosedInPartners, fileMonthKey} from '../src/calc.js';
import {buildFlatParsed, leavesToRows, buildZakatItems} from '../src/parse.js';
const row=(name,category,debit,credit,x={})=>({code:name,name,category,debit,credit,...x});

test('أرقام نصية في الملف المسطح', () => {
  const m={headerRow:0,code:0,name:1,debit:2,credit:3,openingDebit:-1,openingCredit:-1,closingDebit:-1,closingCredit:-1};
  const out=buildFlatParsed([[],['1','الاصول','',''],['11','خزينة','1,234.50',''],['12','بنك','(500)',''],['13','عهدة','١٠٠٠','']],m);
  assert.deepEqual(out.leaves.map(l=>l.closingValue),[1234.5,500,1000]);
});
test('مخزون تحت أب «المخازن» يدخل التكلفة والزكاة', () => {
  const rows=[row('خامات','asset_current',5000,0,{chain:[{code:'1',name:'المخازن'}]})];
  const f=computeFigures(rows);
  assert.equal(f.closingInventory,5000);
  assert.equal(buildZakatItems(f,rows,()=>1).filter(i=>i.group==='asset').reduce((s,i)=>s+i.amount,0),5000);
});
test('ربح صغير من غير حركة جاري مش مقفّل', () => {
  const p=[{category:'equity',name:'جاري احمد',opening:-5000}];
  assert.equal(profitClosedInPartners(p,[{name:'جاري احمد',amount:5000}],800,true).closed,false);
  assert.equal(profitClosedInPartners(p,[{name:'جاري احمد',amount:5800}],800,true).closed,true);
});
test('استهلاك الكهرباء مصروف مش إهلاك، والتكلفة مش متكررة', () => {
  const f=computeFigures([row('استهلاك كهرباء','opex',300,0),row('تكلفة البضاعة المباعة','opex',200,0),row('تكلفة بضاعة تحت التشغيل','asset_current',50,0)]);
  assert.deepEqual(f.opexRows.map(r=>r.name),['استهلاك كهرباء']);
  assert.equal(f.cogs,200);
});
test('مخزون أول المدة بالهمزة مستبعد', () => {
  const r=leavesToRows({leaves:[{code:'1',name:'مخزون أول المدة',chain:[],closingValue:900,nature:'debit'}]},{},{});
  assert.equal(r[0].category,'ignore');
});
test('ترتيب الشهور في الرفع المجمع', () => {
  assert.ok(fileMonthKey('ميزان يناير 2026.xlsx') < fileMonthKey('ميزان ابريل 2026.xlsx'));
  assert.ok(fileMonthKey('ميزان ديسمبر 2025.xlsx') < fileMonthKey('ميزان يناير 2026.xlsx'));
});
