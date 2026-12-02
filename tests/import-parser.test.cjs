const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto, createHash } = require('node:crypto');

const root = path.resolve(__dirname, '..');
function loadUmd(file) {
  const module = { exports: {} };
  const context = { module, exports: module.exports, require, Buffer, Date, Uint8Array, ArrayBuffer, Intl, console, crypto: webcrypto, setTimeout, clearTimeout };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return module.exports;
}
const X = loadUmd(path.join(root, 'public/assets/xlsx.full.min.js'));
const P = loadUmd(path.join(root, 'public/import-parser.js'));
const baseContext = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(root, 'public/data/orders.js'), 'utf8'), baseContext);
const base = baseContext.window.ORDER_DATA;
const opts = { asOf: '2026-12-02', filename: 'ข้อมูลใหม่.xlsx', importedAt: '2026-12-02T05:00:00.000Z' };
function fixture(empty = false) {
  const workbook = X.utils.book_new();
  P.SHEETS.forEach((name, i) => {
    const row = Array(26).fill('');
    Object.assign(row, { 0: '20260101', 1: 46024, 2: String(1000000000 + i), 3: i === 0 ? 'CLSD TECO' : i === 1 ? 'TECO REL' : 'REL', 4: 'ทดสอบนำเข้า', 8: 0, 11: 46023, 13: 'B081', 14: 'T01', 15: base.offices[0].id + '001', 18: -23.15, 22: name.toUpperCase(), 24: '2026-01-01', 25: 0 });
    X.utils.book_append_sheet(workbook, X.utils.aoa_to_sheet(empty ? [Array.from(P.HEADERS)] : [Array.from(P.HEADERS), row]), name);
  });
  return workbook;
}
function expectCode(callback, code) { assert.throws(callback, error => error.code === code); }
function bytesOf(workbook) { return X.write(workbook, { type: 'array', bookType: 'xlsx' }); }

test('parser and server copy remain identical so import validation cannot drift', () => {
  const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  assert.equal(hash(path.join(root, 'public/import-parser.js')), hash(path.join(root, 'lib/import-parser.cjs')));
});

test('original workbook reconciles every normalized source row and keeps the fixed mapping and KPI', { timeout: 30000, skip: !fs.existsSync('D:/2569/OMS/Time/ใบสั่ง69.xlsx') }, async () => {
  const workbookPath = 'D:/2569/OMS/Time/ใบสั่ง69.xlsx';
  const result = await P.parseFile(fs.readFileSync(workbookPath), base, { ...opts, xlsx: X });
  assert.equal(result.summary.total, 27983);
  assert.equal(result.summary.createdInYear, 27050);
  assert.equal(result.summary.priorYears, 933);
  assert.equal(result.summary.latestCreated, '2026-11-30');
  assert.equal(result.summary.unknownOfficeCount, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(result.summary.stages)), { closed: 24731, technical: 2098, released: 220, created: 1, removed: 0, other: 0 });
  assert.equal(result.data.offices, base.offices);
  assert.equal(result.data.kpi, base.kpi);
  assert.equal(result.data.meta.sources[1].file, 'Data.xlsx');
  assert.match(result.data.meta.sourceHash, /^[a-f0-9]{64}$/);
  assert.equal(result.data.rows.length, base.rows.length);
  // Verify every field against the independent Python extraction, including prior-year records.
  for (let i = 0; i < base.rows.length; i++) {
    assert.deepEqual(JSON.parse(JSON.stringify(result.data.rows[i])), JSON.parse(JSON.stringify(base.rows[i])), `source row ${i + 1}`);
  }
});

test('mixed SAP text and Excel serial dates preserve blanks, zero money, negatives, and Thai text', () => {
  const workbook = fixture();
  workbook.Sheets.zw01.B2 = { t: 'z' };
  workbook.Sheets.zw01.S2 = { t: 'z' };
  const result = P.normalizeWorkbook(workbook, base, opts);
  const first = result.data.rows[0];
  assert.equal(first.start, '2026-01-01');
  assert.equal(first.created, '2026-01-01');
  assert.equal(first.due, null);
  assert.equal(first.actual, 0);
  assert.equal(first.plan, null);
  assert.equal(first.settlementTotal, 0);
  assert.equal(first.description, 'ทดสอบนำเข้า');
  assert.equal(result.data.rows[1].plan, -23.15);
});

test('dates reject malformed values and fake leap days; Excel 1904 dates remain explicit', () => {
  for (const input of ['20260230', '2026-13-01', '02/03/2026', '2026-01-01 25:00:00', 0, 60]) {
    expectCode(() => P.parseDate(input, false, 'zw03!L2'), 'INVALID_DATE');
  }
  assert.equal(P.parseDate(0, true, 'zw03!L2'), '1904-01-01');
  assert.equal(P.parseDate(1, false, 'zw03!L2'), '1900-01-01');
  assert.equal(P.parseDate(61, false, 'zw03!L2'), '1900-03-01');
  assert.equal(P.parseDate('20240229', false, 'zw03!L2'), '2024-02-29');
  assert.equal(P.parseDate('', false, 'zw03!L2'), null);
});

test('partial, extra, reordered-header, and empty workbooks are rejected rather than silently replacing data', () => {
  const missing = fixture(); missing.SheetNames.pop(); delete missing.Sheets.zpm4;
  expectCode(() => P.normalizeWorkbook(missing, base, opts), 'INVALID_SHEETS');
  const extra = fixture(); X.utils.book_append_sheet(extra, X.utils.aoa_to_sheet([['x']]), 'other');
  expectCode(() => P.normalizeWorkbook(extra, base, opts), 'INVALID_SHEETS');
  const badHeader = fixture(); badHeader.Sheets.zw01.C1.v = 'เลขรายการ';
  expectCode(() => P.normalizeWorkbook(badHeader, base, opts), 'INVALID_HEADERS');
  const swapped = fixture(); [swapped.Sheets.zw01.A1, swapped.Sheets.zw01.B1] = [swapped.Sheets.zw01.B1, swapped.Sheets.zw01.A1];
  expectCode(() => P.normalizeWorkbook(swapped, base, opts), 'INVALID_HEADERS');
  expectCode(() => P.normalizeWorkbook(fixture(true), base, opts), 'EMPTY_WORKBOOK');
});

test('duplicates across sheets, missing IDs, incompatible types, formulas and Excel errors are explicit blocking errors', () => {
  const duplicate = fixture(); duplicate.Sheets.zw03.C2.v = duplicate.Sheets.zw01.C2.v;
  expectCode(() => P.normalizeWorkbook(duplicate, base, opts), 'DUPLICATE_ID');
  const noId = fixture(); delete noId.Sheets.zw01.C2;
  expectCode(() => P.normalizeWorkbook(noId, base, opts), 'MISSING_ID');
  const badType = fixture(); badType.Sheets.zw01.W2.v = 'ZW03';
  expectCode(() => P.normalizeWorkbook(badType, base, opts), 'INVALID_TYPE');
  const formula = fixture(); formula.Sheets.zw01.I2.f = '1+1';
  expectCode(() => P.normalizeWorkbook(formula, base, opts), 'FORMULA_CELL');
  const error = fixture(); error.Sheets.zw01.I2 = { t: 'e', v: 23 };
  expectCode(() => P.normalizeWorkbook(error, base, opts), 'ERROR_CELL');
});

test('server normalization remaps untrusted parent fields, strips extra fields, and can reuse request rows', () => {
  const fixtureRows = P.normalizeWorkbook(fixture(), base, opts).data.rows;
  const rows = JSON.parse(JSON.stringify(fixtureRows));
  const first = rows[0]; first.parent = 'ผู้ส่งกำหนดเอง'; first.office = 'wrong'; first.secret = { x: 1 };
  const result = P.normalizeRows(rows, base, { ...opts, reuseRows: true });
  assert.equal(result.data.rows[0], first);
  assert.equal(first.office, base.offices[0].id);
  assert.equal(first.parent, base.offices[0].parent);
  assert.equal(Object.hasOwn(first, 'secret'), false);
  first.actual = '100.00';
  expectCode(() => P.normalizeRows(rows, base, opts), 'INVALID_AMOUNT');
});

test('unknown centers stay unmapped and metadata warnings are recalculated without changing base data', () => {
  const workbook = fixture(); workbook.Sheets.zw01.P2.v = 'UNKNOWN123'; workbook.Sheets.zw01.L2.v = 46357;
  const originalLatest = base.meta.latestCreated;
  const result = P.normalizeWorkbook(workbook, base, opts);
  assert.equal(result.data.rows[0].office, null);
  assert.equal(result.data.rows[0].parent, null);
  assert.equal(result.summary.unknownOfficeCount, 1);
  assert.equal(base.meta.latestCreated, originalLatest);
  assert.ok(result.summary.warnings.some(message => message.includes('ศูนย์ต้นทุน')));
  assert.ok(result.data.meta.limitations.some(message => message.includes('ข้อมูลเปิดใบสั่งถึง')));
  assert.ok(!result.data.meta.limitations.some(message => message.includes('30 พฤศจิกายน 2569')));
});

test('file-size, format, corrupted archives, and row-size limits guard the import boundary', async () => {
  await assert.rejects(P.parseFile(new Uint8Array(), base, { ...opts, xlsx: X }), error => error.code === 'FILE_SIZE');
  await assert.rejects(P.parseFile(new Uint8Array(P.MAX_FILE_BYTES + 1), base, { ...opts, xlsx: X }), error => error.code === 'FILE_SIZE');
  await assert.rejects(P.parseFile(new Uint8Array([1, 2, 3, 4]), base, { ...opts, xlsx: X }), error => error.code === 'INVALID_FILE');
  await assert.rejects(P.parseFile(new Uint8Array([0x50, 0x4b, 3, 4, 1]), base, { ...opts, xlsx: X }), error => error.code === 'UNREADABLE_FILE');
  const workbook = fixture(); workbook.Sheets.zw01['!ref'] = 'A1:Z150002';
  expectCode(() => P.normalizeWorkbook(workbook, base, opts), 'TOO_MANY_ROWS');
});

test('a valid XLSX generated in memory passes the same parseFile path used by browser uploads', async () => {
  const result = await P.parseFile(bytesOf(fixture()), base, { ...opts, xlsx: X });
  assert.equal(result.summary.total, 8);
  assert.equal(result.summary.createdInYear, 8);
  assert.equal(result.summary.stages.closed, 1);
  assert.equal(result.summary.stages.technical, 1);
  assert.equal(result.summary.stages.released, 6);
  assert.equal(result.summary.sheets.length, 8);
});
