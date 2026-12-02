#!/usr/bin/env node
/** Convert a downloaded Drive XLSX into the dashboard's validated publish envelope.
 * This helper never accesses the network and never publishes data by itself.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { createHash, randomUUID, webcrypto } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const FLAGS = Object.freeze(['workbook', 'base', 'xlsx', 'parser', 'filename', 'as-of', 'out']);
const MAX_WORKBOOK_BYTES = 40 * 1024 * 1024;
const MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;
const MAX_ROWS = 60000;

function failure(code, message) {
  return Object.assign(new Error(message), { code });
}

export function parseArguments(argv) {
  if (argv.length === 1 && argv[0] === '--help') return { help: true };
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (!/^--[a-z-]+$/.test(flag || '') || !FLAGS.includes(flag.slice(2))) {
      throw failure('INVALID_ARGUMENT', 'Unknown command argument. Use --help for the supported flags.');
    }
    const key = flag.slice(2);
    if (Object.hasOwn(options, key)) throw failure('DUPLICATE_ARGUMENT', `Argument --${key} was provided more than once.`);
    const value = argv[index + 1];
    if (typeof value !== 'string' || !value || value.startsWith('--')) {
      throw failure('MISSING_ARGUMENT_VALUE', `Argument --${key} requires a value.`);
    }
    options[key] = value;
  }
  for (const key of FLAGS) if (!Object.hasOwn(options, key)) throw failure('MISSING_ARGUMENT', `Argument --${key} is required.`);
  return options;
}

async function readFile(file, label) {
  try { return await fs.readFile(file); }
  catch (error) { throw failure('FILE_READ_FAILED', `Cannot read ${label} (${error.code || 'read error'}).`); }
}

/** Load only the vetted app-owned parser libraries, never executable workbook data. */
export async function loadUmd(file) {
  const source = await readFile(file, 'parser dependency');
  const module = { exports: {} };
  const context = {
    module, exports: module.exports, require: createRequire(pathToFileURL(path.resolve(file))),
    Buffer, Date, Uint8Array, ArrayBuffer, Intl, TextDecoder, TextEncoder,
    crypto: webcrypto, setTimeout, clearTimeout,
  };
  vm.runInNewContext(source.toString('utf8'), context, { filename: path.basename(file), timeout: 10000 });
  return module.exports;
}

export async function createImportPayload(options) {
  if (!path.isAbsolute(options.workbook)) throw failure('WORKBOOK_PATH', 'The downloaded workbook path must be absolute.');
  const inputPaths = ['workbook', 'base', 'xlsx', 'parser'].map(key => path.resolve(options[key]));
  const outputPath = path.resolve(options.out);
  if (inputPaths.includes(outputPath)) throw failure('OUTPUT_OVERLAPS_INPUT', 'The output file must be separate from the workbook and helper inputs.');
  const filename = options.filename;
  if (typeof filename !== 'string' || !filename.trim() || filename.length > 200
    || /[\u0000-\u001f\/\\]/.test(filename) || !/\.xlsx$/i.test(filename)) {
    throw failure('INVALID_FILENAME', 'Use the actual Drive XLSX file name, with no directory separators or control characters.');
  }
  const asOf = options['as-of'];
  if (typeof asOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)
    || !Number.isFinite(Date.parse(asOf + 'T00:00:00Z'))
    || new Date(asOf + 'T00:00:00Z').toISOString().slice(0, 10) !== asOf) {
    throw failure('INVALID_AS_OF', 'The reference date must be a valid YYYY-MM-DD date.');
  }
  let workbookSize;
  try { workbookSize = (await fs.stat(inputPaths[0])).size; }
  catch (error) { throw failure('FILE_READ_FAILED', `Cannot read workbook (${error.code || 'read error'}).`); }
  if (!workbookSize || workbookSize > MAX_WORKBOOK_BYTES) throw failure('FILE_SIZE', 'The workbook must contain data and be no larger than 40 MB.');
  const [workbook, baseBytes, xlsx, parser] = await Promise.all([
    readFile(inputPaths[0], 'workbook'), readFile(inputPaths[1], 'fixed Data/KPI configuration'),
    loadUmd(inputPaths[2]), loadUmd(inputPaths[3]),
  ]);
  let base;
  try { base = JSON.parse(baseBytes.toString('utf8').replace(/^\uFEFF/, '')); }
  catch { throw failure('INVALID_BASE_JSON', 'The fixed Data/KPI configuration is not readable JSON.'); }
  if (typeof parser?.parseFile !== 'function' || typeof xlsx?.read !== 'function') {
    throw failure('INVALID_DEPENDENCY', 'The downloaded app-owned parser dependencies are incomplete.');
  }
  const sourceHash = createHash('sha256').update(workbook).digest('hex');
  const sourceMd5 = createHash('md5').update(workbook).digest('hex');
  const parsed = await parser.parseFile(workbook, base, { asOf, filename, sourceHash, xlsx });
  if (!parsed?.data?.rows?.length) throw failure('EMPTY_ROWS', 'The workbook did not produce any valid order rows.');
  if (parsed.data.rows.length > MAX_ROWS) throw failure('TOO_MANY_ROWS', 'The shared dashboard accepts no more than 60,000 rows per import.');
  const payload = { rows: parsed.data.rows, asOf, filename, sourceHash };
  const encoded = JSON.stringify(payload);
  const payloadBytes = Buffer.byteLength(encoded, 'utf8');
  if (payloadBytes > MAX_PAYLOAD_BYTES) throw failure('PAYLOAD_TOO_LARGE', 'The validated shared-data payload is larger than 32 MB.');
  const temporaryPath = outputPath + '.' + randomUUID() + '.tmp';
  try {
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(temporaryPath, encoded, { encoding: 'utf8', flag: 'wx' });
    await fs.rename(temporaryPath, outputPath);
  } catch (error) {
    await fs.rm(temporaryPath, { force: true }).catch(() => {});
    throw failure('OUTPUT_WRITE_FAILED', `Cannot save validated payload (${error.code || 'write error'}).`);
  }
  return {
    ok: true, total: payload.rows.length,
    createdInYear: parsed.summary.createdInYear, priorYears: parsed.summary.priorYears,
    latestCreated: parsed.summary.latestCreated, asOf, sourceHash, sourceMd5, payloadBytes,
    unknownOfficeCount: parsed.summary.unknownOfficeCount,
    warnings: parsed.summary.warnings || [],
  };
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const options = parseArguments(argv);
    if (options.help) {
      process.stdout.write('node drive-import.mjs --workbook ABSOLUTE_XLSX --base BASE_JSON --xlsx SHEETJS_UMD --parser IMPORT_PARSER_UMD --filename DRIVE_FILENAME.xlsx --as-of YYYY-MM-DD --out PAYLOAD_JSON\n');
      return;
    }
    process.stdout.write(JSON.stringify(await createImportPayload(options)) + '\n');
  } catch (error) {
    process.stderr.write(JSON.stringify({ ok: false, code: error.code || 'IMPORT_FAILED', message: error.message || 'Import validation failed.' }) + '\n');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
