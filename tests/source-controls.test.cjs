const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const engineContext = {module:{exports:{}}}; require('node:vm').runInNewContext(require('node:fs').readFileSync(require('node:path').join(__dirname,'../public/engine.js'),'utf8'),engineContext); const E=engineContext.module.exports;
const context = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/data/orders.js'), 'utf8'), context);
const data = context.window.ORDER_DATA;

test('all source rows and default year reconcile with independently prepared source controls', () => {
  const controls = JSON.parse(fs.readFileSync(path.join(__dirname, '../public/data/analysis.json'), 'utf8'));
  assert.equal(data.rows.length, 27983);
  assert.equal(new Set(data.rows.map(r => r.id)).size, data.rows.length);
  const rows = E.filterRows(data);
  const summary = E.summarize(rows, data.meta.asOf);
  assert.equal(summary.total, controls.created2026.total);
  for (const [key, token] of [['closed', 'CLSD'], ['technical', 'TECO'], ['released', 'REL'], ['created', 'CRTD']]) {
    assert.equal(summary.stages[key], controls.created2026.stages[token]);
  }
  assert.equal(summary.invalidDates, 0);
  assert.ok(Math.abs(summary.actual - controls.created2026.actual) < 0.001);
  assert.ok(Math.abs(summary.plan - controls.created2026.plan) < 0.001);
});

test('actual ZW03 provisional cohort reconciles and each child checkbox retains full parent denominator', () => {
  const result = E.parentKpis(data, { asOf: data.meta.asOf });
  assert.equal(result.total, 961);
  assert.equal(result.numerator, 950);
  const expected = { 'กฟส.เมืองน่าน': [434, 443], 'กฟส.เวียงสา': [106, 106], 'กฟส.ปัว': [410, 412] };
  for (const office of data.offices) {
    const selected = E.parentKpis(data, { selectedOfficeIds: [office.id], asOf: data.meta.asOf });
    assert.equal(selected.parents.length, 1);
    assert.equal(selected.parents[0].numerator, expected[office.parent][0]);
    assert.equal(selected.parents[0].total, expected[office.parent][1]);
  }
  const sameParentIds = data.offices.filter(o => o.parent === 'กฟส.เมืองน่าน').map(o => o.id);
  assert.equal(E.parentKpis(data, { selectedOfficeIds: sameParentIds }).total, 443);
});
