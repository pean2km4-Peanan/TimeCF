const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { createHash, webcrypto } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '..');
const helperPath = path.join(root, 'public/sync/drive-import.mjs');
const helper = import(pathToFileURL(helperPath).href);
const xlsxPath = path.join(root, 'public/assets/xlsx.full.min.js');
const parserPath = path.join(root, 'public/import-parser.js');

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'timecf-drive-helper-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const { loadUmd } = await helper;
  const X = await loadUmd(xlsxPath);
  const P = await loadUmd(parserPath);
  const base = JSON.parse(await fs.readFile(path.join(root, 'config/base-data.json'), 'utf8'));
  const workbook = X.utils.book_new();
  for (const [index, sheet] of P.SHEETS.entries()) {
    const row = Array(26).fill('');
    Object.assign(row, { 0: '20260101', 1: '20261201', 2: String(2000000000 + index), 3: index === 0 ? 'CLSD TECO' : index === 1 ? 'TECO' : 'REL', 4: 'ข้อมูลจาก Google Drive', 8: 0, 11: '20260101', 15: base.offices[0].id + '001', 18: -12.5, 22: sheet.toUpperCase(), 24: '20260101' });
    X.utils.book_append_sheet(workbook, X.utils.aoa_to_sheet([Array.from(P.HEADERS), row]), sheet);
  }
  const workbookPath = path.join(temp, 'input.xlsx');
  const basePath = path.join(temp, 'base.json');
  const bytes = Buffer.from(X.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
  await fs.writeFile(workbookPath, bytes);
  await fs.writeFile(basePath, JSON.stringify(base));
  return { temp, workbook, X, base, bytes, options: { workbook: workbookPath, base: basePath, xlsx: xlsxPath, parser: parserPath, filename: 'ใบสั่งล่าสุด.xlsx', 'as-of': '2026-12-02', out: path.join(temp, 'payload.json') } };
}

test('CLI arguments require explicit source, helpers, reference date and separate output', async () => {
  const { parseArguments } = await helper;
  assert.deepEqual(parseArguments(['--help']), { help: true });
  assert.throws(() => parseArguments(['--unknown', 'value']), error => error.code === 'INVALID_ARGUMENT');
  assert.throws(() => parseArguments(['--workbook']), error => error.code === 'MISSING_ARGUMENT_VALUE');
  assert.throws(() => parseArguments(['--workbook', 'a', '--workbook', 'b']), error => error.code === 'DUPLICATE_ARGUMENT');
});

test('downloaded workbook becomes only the validated shared-data envelope with a byte-derived checksum', async t => {
  const data = await fixture(t);
  const { createImportPayload } = await helper;
  const summary = await createImportPayload(data.options);
  const payload = JSON.parse(await fs.readFile(data.options.out, 'utf8'));
  assert.deepEqual(Object.keys(payload), ['rows', 'asOf', 'filename', 'sourceHash']);
  assert.equal(payload.rows.length, 8);
  assert.equal(summary.total, 8);
  assert.equal(summary.createdInYear, 8);
  assert.equal(payload.rows[0].actual, 0);
  assert.equal(payload.rows[0].plan, -12.5);
  assert.equal(payload.rows[0].parent, data.base.offices[0].parent);
  assert.equal(payload.filename, 'ใบสั่งล่าสุด.xlsx');
  assert.equal(payload.sourceHash, createHash('sha256').update(data.bytes).digest('hex'));
  assert.equal(summary.sourceHash, payload.sourceHash);
  assert.equal(summary.sourceMd5, createHash('md5').update(data.bytes).digest('hex'));
  assert.equal(JSON.stringify(summary).includes(data.temp), false);
});

test('invalid workbook or metadata never replaces an existing validated payload', async t => {
  const data = await fixture(t);
  const { createImportPayload } = await helper;
  await fs.writeFile(data.options.out, 'keep prior payload');
  await assert.rejects(createImportPayload({ ...data.options, 'as-of': '2026-02-30' }), error => error.code === 'INVALID_AS_OF');
  await assert.rejects(createImportPayload({ ...data.options, workbook: 'relative.xlsx' }), error => error.code === 'WORKBOOK_PATH');
  await assert.rejects(createImportPayload({ ...data.options, filename: '../fake.xlsx' }), error => error.code === 'INVALID_FILENAME');
  await assert.rejects(createImportPayload({ ...data.options, out: data.options.workbook }), error => error.code === 'OUTPUT_OVERLAPS_INPUT');
  data.workbook.SheetNames.pop();
  await fs.writeFile(data.options.workbook, Buffer.from(data.X.write(data.workbook, { type: 'buffer', bookType: 'xlsx' })));
  await assert.rejects(createImportPayload(data.options), error => error.code === 'INVALID_SHEETS');
  assert.equal(await fs.readFile(data.options.out, 'utf8'), 'keep prior payload');
  assert.deepEqual((await fs.readdir(data.temp)).filter(name => name.endsWith('.tmp')), []);
});

test('standalone helper emits compact summary JSON and writes the payload without network access', async t => {
  const data = await fixture(t);
  const args = Object.entries(data.options).flatMap(([key, value]) => ['--' + key, value]);
  const child = spawnSync(process.execPath, [helperPath, ...args], { encoding: 'utf8', timeout: 30000 });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stderr, '');
  const summary = JSON.parse(child.stdout);
  assert.equal(summary.ok, true);
  assert.equal(summary.total, 8);
  assert.equal(child.stdout.includes(data.temp), false);
  assert.equal(JSON.parse(await fs.readFile(data.options.out, 'utf8')).rows.length, 8);
});
