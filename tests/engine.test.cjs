const test = require('node:test');
const assert = require('node:assert/strict');
const engineContext = {module:{exports:{}}}; require('node:vm').runInNewContext(require('node:fs').readFileSync(require('node:path').join(__dirname,'../public/engine.js'),'utf8'),engineContext); const E=engineContext.module.exports;

const offices = [
  { id: 'A', parent: 'เมืองน่าน' }, { id: 'B', parent: 'เมืองน่าน' },
  { id: 'C', parent: 'ปัว' }
];
const row = (id, office, status, created = '2026-01-01', extra = {}) => ({
  id, office, parent: offices.find(o => o.id === office)?.parent || null,
  type: 'ZW03', systemStatus: status, created, due: '2026-02-01', actual: 0, plan: 0, ...extra
});
const data = { offices, parents: ['เมืองน่าน', 'ปัว'], kpi: { scopeStart: '2026-01-01', scopeEnd: '2026-10-31' }, rows: [
  row('1', 'A', 'REL CLSD'), row('2', 'B', 'REL TECO'), row('3', 'B', 'REL'),
  row('4', 'C', 'CLSD'), row('5', 'A', 'CLSD', '2026-11-01'),
  row('6', 'A', 'CLSD', '2025-01-01'), row('7', 'A', 'REL', '2025-02-01'),
  row('8', 'A', 'CLSD', '2026-03-01', { type: 'ZW04' })
] };

test('status tokens are exact and CLSD completion takes priority over TECO and deletion flags', () => {
  assert.equal(E.classify({ systemStatus: 'UNCLSD REL' }).key, 'released');
  assert.equal(E.classify({ systemStatus: 'REL CLSD TECO DLFL' }).key, 'closed');
  assert.equal(E.classify({ systemStatus: 'REL TECO' }).key, 'technical');
  assert.equal(E.classify({ systemStatus: 'CRTD DLFL' }).key, 'removed');
  assert.equal(E.isClosed({ systemStatus: 'TECO' }, 'CLSD'), false);
  assert.equal(E.isClosed({ systemStatus: 'TECO' }, 'CLSD+TECO'), true);
});

test('checkbox selection changes details while KPI rolls up all children of the selected parent', () => {
  assert.deepEqual(E.filterRows(data, { selectedOfficeIds: ['A'], type: 'ZW03' }).map(r => r.id), ['1', '5']);
  const kpi = E.parentKpis(data, { selectedOfficeIds: ['A'] });
  assert.equal(kpi.parents.length, 1);
  assert.equal(kpi.parents[0].total, 3);
  assert.equal(kpi.parents[0].closed, 1);
  assert.equal(kpi.parents[0].technical, 1);
  assert.ok(Math.abs(kpi.parents[0].rate - 100 / 3) < 1e-10);
  assert.deepEqual(kpi.parents[0].officeIds, ['A', 'B']);
  assert.equal(E.parentKpis(data, { selectedOfficeIds: ['A'], closureMode: 'CLSD+TECO' }).parents[0].numerator, 2);
});

test('empty selection is distinct from all; no eligible data returns null rate rather than healthy zero', () => {
  assert.equal(E.filterRows(data, { selectedOfficeIds: [] }).length, 0);
  assert.equal(E.parentKpis(data, { selectedOfficeIds: [] }).parents.length, 0);
  assert.equal(E.parentKpis(data, { selectedOfficeIds: [] }).rate, null);
  assert.equal(E.parentKpis(data).parents.length, 2);
  assert.equal(E.summarize([]).closureRate, null);
});

test('year defaults to 2569 and carry-in includes only unclosed previous-year orders', () => {
  assert.equal(E.filterRows(data).length, 6);
  assert.equal(E.filterRows(data, { year: 2569 }).length, 6);
  assert.equal(E.filterRows(data, { includeCarryIn: true }).length, 7);
  assert.equal(E.filterRows(data, { year: 'all' }).length, 8);
  assert.deepEqual(E.filterRows(data, { month: 11 }).map(r => r.id), ['5']);
});

test('overdue uses valid planned due dates, excludes closed/deleted orders and flags invalid dates', () => {
  const rows = [
    row('1', 'A', 'REL', '2026-01-01', { due: '2026-02-28', actual: -50 }),
    row('2', 'A', 'REL', '2026-01-01', { due: '2026-03-01', plan: null }),
    row('3', 'A', 'REL', '2026-01-01', { due: '2026-02-30' }),
    row('4', 'A', 'CLSD'), row('5', 'A', 'REL DLFL'), row('6', 'A', 'TECO')
  ];
  const summary = E.summarize(rows, '2026-03-01');
  assert.equal(summary.overdue, 2);
  assert.equal(summary.open, 4);
  assert.equal(summary.removed, 1);
  assert.equal(summary.noDue, 1);
  assert.equal(summary.invalidDates, 1);
  assert.equal(summary.invalidDateFields.due, 1);
  assert.equal(summary.actual, -50);
  assert.equal(summary.planMissing, 1);
  assert.deepEqual(E.filterRows(rows, { stage: 'overdue', asOf: '2026-03-01' }).map(r => r.id), ['1', '6']);
});

test('KPI cohort boundaries are inclusive, aliases recognized, and unmapped rows are retained separately', () => {
  const sample = { ...data, rows: [row('1', 'A', 'CLSD', '2026-01-01'), row('2', 'A', 'REL', '2026-10-31'),
    row('3', 'A', 'CLSD', '2026-11-01'), row('4', null, 'CLSD', '2026-05-01', { type: 'WZ03' })] };
  const kpi = E.parentKpis(sample);
  assert.equal(kpi.total, 2);
  assert.equal(kpi.numerator, 1);
  assert.equal(kpi.unmapped, 1);
  assert.equal(kpi.provisional, true);
  assert.equal(E.parentKpis(sample, { cohortStart: '2026-11-01', cohortEnd: '2026-01-01' }).validRange, false);
});

test('CSV preserves Thai/newlines and defuses spreadsheet formulas without corrupting numeric negatives', () => {
  const output = E.csv([row('=HYPERLINK("x")', 'A', 'REL', '2026-01-01', { description: 'ทดสอบ,\nใหม่', actual: -50 })]);
  assert.equal(output.charCodeAt(0), 0xFEFF);
  assert.match(output, /"'=HYPERLINK\(""x""\)"/);
  assert.match(output, /"ทดสอบ,\nใหม่"/);
  assert.match(output, /,-50,/);
});
