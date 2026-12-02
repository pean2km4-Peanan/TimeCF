const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const project = path.resolve(__dirname, '..');
const apiPromise = import(pathToFileURL(path.join(project, 'lib/drive-sync-service.mjs')).href);
const context = { window: {} }; vm.runInNewContext(fs.readFileSync(path.join(project, 'public/data/orders.js'), 'utf8'), context);
const baseline = JSON.parse(JSON.stringify(context.window.ORDER_DATA));
const user = { userId: 'owner-site-id', email: 'pean2km4@gmail.com', displayName: 'Owner' };
const raw = new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3, 4]);
const hash = createHash('sha256').update(raw).digest('hex');
const folderId = '10GVTrzEPG2EaNrsEKVbEKwrWyrhluE4u';

class Bucket {
  constructor() { this.objects = new Map(); this.sequence = 0; this.failLive = false; }
  async get(key, options) {
    const value = this.objects.get(key); if (!value) return null;
    this.lastRange = options?.range;
    const bytes = options?.range ? value.bytes.slice(options.range.offset, options.range.offset + options.range.length) : value.bytes;
    return { etag: value.etag, size: bytes.length, body: new Blob([bytes]).stream(), json: async () => JSON.parse(new TextDecoder().decode(bytes)) };
  }
  async head(key) { const value = this.objects.get(key); return value ? { etag: value.etag, size: value.bytes.length } : null; }
  async put(key, value, options = {}) {
    if (this.failLive && key === 'orders/latest.json') throw new Error('live pointer unavailable');
    const previous = this.objects.get(key), condition = options.onlyIf;
    if (condition instanceof Headers && condition.get('If-None-Match') === '*' && previous) return null;
    if (condition && !(condition instanceof Headers) && condition.etagMatches !== previous?.etag) return null;
    const etag = 'etag-' + (++this.sequence);
    const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value);
    this.objects.set(key, { bytes, etag }); return { etag };
  }
  async list({ prefix }) { return { objects: [...this.objects.keys()].filter(key => key.startsWith(prefix)).sort().map(key => ({ key })), truncated: false }; }
}
function runtime() { let sequence = 0; return { now: () => new Date('2026-12-02T10:30:00Z'), uuid: () => '00000000-0000-4000-8000-' + String(++sequence).padStart(12, '0') }; }
function rows() { return baseline.meta.sourceSheets.map(sheet => structuredClone(baseline.rows.find(row => row.sheet === sheet.name))); }
function rawRequest(options = {}) { return new Request('https://dashboard.example/api/drive-uploads?filename=' + encodeURIComponent('ใบสั่ง69.xlsx') + '&asOf=2026-12-02', { method: 'POST', headers: { Origin: 'https://dashboard.example', 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'If-Match': '"seed"', 'X-Source-Hash': hash, ...(options.headers || {}) }, body: options.body || raw }); }
function jsonRequest(url, body, expected = 'seed') { return new Request(url, { method: 'POST', headers: { Origin: 'https://dashboard.example', 'Content-Type': 'application/json', 'If-Match': '"' + expected + '"' }, body: JSON.stringify(body) }); }
const mcpRequest = () => new Request('https://dashboard.example/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
function payload(filename = 'ใบสั่ง69.xlsx') { return { rows: rows(), asOf: '2026-12-02', filename, sourceHash: hash }; }
function driveFile(name = 'direct.xlsx', modifiedTime = '2026-12-02T10:31:00Z', fileId = 'driveFile001') { return { fileId, name, modifiedTime, folderId }; }
async function queued(api, bucket, clock) { const uploaded = await api.handleRawUpload(rawRequest(), bucket, user, clock); assert.equal(uploaded.status, 201); const job = await uploaded.json(); const staged = await api.handleStageUpload(jsonRequest('https://dashboard.example/api/drive-uploads/' + job.jobId, payload()), bucket, user, job.jobId, clock); assert.equal(staged.status, 202); return job; }

test('raw XLSX staging requires owner/origin/revision and checks magic, size, and actual SHA-256', async () => {
  const api = await apiPromise, bucket = new Bucket(), clock = runtime();
  assert.equal((await api.handleRawUpload(rawRequest(), bucket, null, clock)).status, 401);
  assert.equal((await api.handleRawUpload(rawRequest(), bucket, { ...user, email: 'other@example.com' }, clock)).status, 403);
  assert.equal((await api.handleRawUpload(rawRequest({ headers: { Origin: 'https://foreign.example' } }), bucket, user, clock)).status, 403);
  assert.equal((await api.handleRawUpload(rawRequest({ headers: { 'If-Match': '"stale"' } }), bucket, user, clock)).status, 409);
  assert.equal((await api.handleRawUpload(rawRequest({ headers: { 'X-Source-Hash': '0'.repeat(64) } }), bucket, user, clock)).status, 422);
  assert.equal((await api.handleRawUpload(rawRequest({ body: new Uint8Array([1, 2, 3, 4]) }), bucket, user, clock)).status, 422);
  assert.equal((await api.handleRawUpload(rawRequest({ headers: { 'Content-Length': String(40 * 1024 * 1024 + 1) } }), bucket, user, clock)).status, 413);
  assert.equal(bucket.objects.size, 0);
});

test('valid workbook data queues privately and does not change the public latest pointer', async () => {
  const api = await apiPromise, bucket = new Bucket(), clock = runtime(), job = await queued(api, bucket, clock);
  assert.equal(bucket.objects.has('orders/latest.json'), false);
  const status = await (await api.handleDriveStatus(new Request('https://dashboard.example/api/drive-status'), bucket)).json();
  assert.equal(status.pendingCount, 1); assert.equal(status.activeDriveSource, null); assert.equal(status.syncCadenceMinutes, 15);
  assert.equal(status.pending, undefined); assert.equal(status.rawKey, undefined);
  const privateStatus = await api.syncStatus(bucket, user);
  assert.equal(privateStatus.pending[0].jobId, job.jobId); assert.ok(privateStatus.pending[0].archiveName.includes(job.jobId));
});

test('stage binds normalized rows to the original upload and rejects malformed data without queueing', async () => {
  const api = await apiPromise, bucket = new Bucket(), clock = runtime();
  const job = await (await api.handleRawUpload(rawRequest(), bucket, user, clock)).json();
  const wrong = payload(); wrong.sourceHash = 'f'.repeat(64);
  assert.equal((await api.handleStageUpload(jsonRequest('https://dashboard.example/api/drive-uploads/' + job.jobId, wrong), bucket, user, job.jobId, clock)).status, 422);
  const bad = payload(); bad.rows[0].created = '2026-02-30';
  assert.equal((await api.handleStageUpload(jsonRequest('https://dashboard.example/api/drive-uploads/' + job.jobId, bad), bucket, user, job.jobId, clock)).status, 422);
  const jobState = await (await bucket.get('drive/jobs/' + job.jobId + '.json')).json();
  assert.equal(jobState.status, 'uploaded'); assert.equal(bucket.objects.has('orders/latest.json'), false);
});

test('archive tickets are scoped to one owner/file, expire, reject tampering and cannot authorize import', async () => {
  const api = await apiPromise, bucket = new Bucket(), clock = runtime(), job = await queued(api, bucket, clock);
  await assert.rejects(api.archiveTicket(mcpRequest(), bucket, { ...user, userId: 'another' }, job.jobId, clock));
  const ticket = await api.archiveTicket(mcpRequest(), bucket, user, job.jobId, clock);
  const token = new URL(ticket.downloadUrl).pathname.split('/').at(-1);
  const download = await api.handleTicketDownload(new Request(ticket.downloadUrl), bucket, token, clock);
  assert.equal(download.status, 200); assert.deepEqual(new Uint8Array(await download.arrayBuffer()), raw);
  assert.equal((await api.handleTicketDownload(new Request(ticket.downloadUrl + 'x'), bucket, token + 'x', clock)).status, 404);
  const expired = { ...clock, now: () => new Date('2026-12-02T10:46:00Z') };
  assert.equal((await api.handleTicketDownload(new Request(ticket.downloadUrl), bucket, token, expired)).status, 410);
  assert.equal((await api.handleTicketUpload(jsonRequest(ticket.downloadUrl, payload()), bucket, token, clock)).status, 403);
});

test('confirmed Drive archive publishes staged rows once and exposes only safe Drive source metadata', async () => {
  const api = await apiPromise, bucket = new Bucket(), clock = runtime(), job = await queued(api, bucket, clock);
  const input = { jobId: job.jobId, file: driveFile(job.archiveName) };
  const published = await api.completeArchive(mcpRequest(), bucket, user, input, clock);
  assert.equal(published.ok, true); assert.equal(published.driveSource.fileId, 'driveFile001');
  const pointer = await (await bucket.get('orders/latest.json')).json(); assert.equal(pointer.driveSource.jobId, job.jobId);
  const snapshot = await (await bucket.get(pointer.key)).json(); assert.equal(snapshot.rows.length, 8); assert.equal(snapshot.meta.driveSource.folderId, folderId);
  const again = await api.completeArchive(mcpRequest(), bucket, user, input, clock); assert.equal(again.alreadyCompleted, true); assert.equal(again.revision, published.revision);
  const status = await (await api.handleDriveStatus(new Request('https://dashboard.example/api/drive-status'), bucket)).json();
  assert.equal(status.pendingCount, 0); assert.equal(status.activeDriveSource.url, 'https://drive.google.com/file/d/driveFile001/view');
  assert.equal(status.activeDriveSource.ownerUserId, undefined);
});

test('direct Drive import tickets bind folder/name/source and consume idempotently after publication', async () => {
  const api = await apiPromise, bucket = new Bucket(), clock = runtime();
  await assert.rejects(api.prepareDriveImport(mcpRequest(), bucket, user, { ...driveFile(), folderId: 'wrong-folder' }, clock));
  const ticket = await api.prepareDriveImport(mcpRequest(), bucket, user, driveFile(), clock), token = new URL(ticket.uploadUrl).pathname.split('/').at(-1);
  assert.equal(ticket.configUrl, 'https://dashboard.example/sync/base-data.json');
  const wrong = await api.handleTicketUpload(jsonRequest(ticket.uploadUrl, payload('other.xlsx')), bucket, token, clock); assert.equal(wrong.status, 422);
  const good = await api.handleTicketUpload(jsonRequest(ticket.uploadUrl, payload('direct.xlsx')), bucket, token, clock); assert.equal(good.status, 201);
  const original = await good.json();
  const retry = await api.handleTicketUpload(jsonRequest(ticket.uploadUrl, payload('direct.xlsx')), bucket, token, clock); assert.equal(retry.status, 200); assert.equal((await retry.json()).revision, original.revision);
  const pointer = await (await bucket.get('orders/latest.json')).json(); assert.equal(pointer.driveSource.sourceHash, hash);
});

test('older Drive files and failed archive publication preserve the existing live dataset', async () => {
  const api = await apiPromise, bucket = new Bucket(), clock = runtime();
  const first = await api.prepareDriveImport(mcpRequest(), bucket, user, driveFile(), clock), firstToken = new URL(first.uploadUrl).pathname.split('/').at(-1);
  assert.equal((await api.handleTicketUpload(jsonRequest(first.uploadUrl, payload('direct.xlsx')), bucket, firstToken, clock)).status, 201);
  const original = await (await bucket.get('orders/latest.json')).json();
  await assert.rejects(api.prepareDriveImport(mcpRequest(), bucket, user, driveFile('old.xlsx', '2026-12-01T00:00:00Z', 'oldFile001'), clock), error => error.code === 'OLDER_DRIVE_FILE');
  const newer = await api.prepareDriveImport(mcpRequest(), bucket, user, driveFile('new.xlsx', '2026-12-03T00:00:00Z', 'newFile001'), clock), newerToken = new URL(newer.uploadUrl).pathname.split('/').at(-1);
  bucket.failLive = true;
  assert.equal((await api.handleTicketUpload(jsonRequest(newer.uploadUrl, payload('new.xlsx'), original.revision), bucket, newerToken, clock)).status, 503);
  assert.equal((await (await bucket.get('orders/latest.json')).json()).revision, original.revision);
  const status = await (await api.handleDriveStatus(new Request('https://dashboard.example/api/drive-status'), bucket)).json(); assert.equal(status.status, 'error'); assert.ok(status.lastError);
});

test('a fresh ticket for the same Drive version/hash does not publish a second dataset revision', async () => {
  const api = await apiPromise, bucket = new Bucket(), clock = runtime();
  const first = await api.prepareDriveImport(mcpRequest(), bucket, user, driveFile(), clock);
  const token = new URL(first.uploadUrl).pathname.split('/').at(-1);
  const initial = await (await api.handleTicketUpload(jsonRequest(first.uploadUrl, payload('direct.xlsx')), bucket, token, clock)).json();
  const second = await api.prepareDriveImport(mcpRequest(), bucket, user, driveFile(), clock);
  const secondToken = new URL(second.uploadUrl).pathname.split('/').at(-1);
  const unchanged = await api.handleTicketUpload(jsonRequest(second.uploadUrl, payload('direct.xlsx')), bucket, secondToken, clock);
  assert.equal(unchanged.status, 200);
  const result = await unchanged.json(); assert.equal(result.alreadyCurrent, true); assert.equal(result.revision, initial.revision);
  const versions = [...bucket.objects.keys()].filter(key => key.startsWith('orders/versions/'));
  assert.equal(versions.length, 1);
});

test('a queued archive with an older Drive timestamp cannot replace a newer direct Drive dataset', async () => {
  const api = await apiPromise, bucket = new Bucket(), clock = runtime(), job = await queued(api, bucket, clock);
  const newer = await api.prepareDriveImport(mcpRequest(), bucket, user, driveFile('newest.xlsx', '2026-12-03T00:00:00Z', 'newestFile001'), clock);
  const token = new URL(newer.uploadUrl).pathname.split('/').at(-1);
  const newest = await (await api.handleTicketUpload(jsonRequest(newer.uploadUrl, payload('newest.xlsx')), bucket, token, clock)).json();
  await assert.rejects(api.completeArchive(mcpRequest(), bucket, user, { jobId: job.jobId, file: driveFile(job.archiveName, '2026-12-02T10:31:00Z', 'olderArchive001') }, clock), error => error.code === 'OLDER_DRIVE_FILE');
  const pointer = await (await bucket.get('orders/latest.json')).json(); assert.equal(pointer.revision, newest.revision); assert.equal(pointer.driveSource.fileId, 'newestFile001');
});

test('MCP discovery is anonymous but all tool execution is owner-only and health hides capability URLs', async () => {
  const api = await apiPromise, bucket = new Bucket(), clock = runtime();
  const rpc = (method, params) => jsonRequest('https://dashboard.example/mcp', { jsonrpc: '2.0', id: 1, method, params });
  const discovered = await (await api.handleMcp(rpc('server/discover'), bucket, null, clock)).json(); assert.deepEqual(discovered.result.supportedVersions, ['2026-07-28']);
  const listed = await (await api.handleMcp(rpc('tools/list'), bucket, null, clock)).json(); assert.equal(listed.result.tools.length, 8);
  const denied = await (await api.handleMcp(rpc('tools/call', { name: 'drive_sync_status' }), bucket, null, clock)).json(); assert.equal(denied.result.isError, true);
  const recorded = await (await api.handleMcp(rpc('tools/call', { name: 'record_drive_sync', arguments: { status: 'error', message: 'failed https://dashboard.example/api/drive-sync/secret-ticket Bearer abc', cadenceMinutes: 5 } }), bucket, user, clock)).json(); assert.equal(recorded.result.isError, undefined);
  const status = await (await api.handleDriveStatus(new Request('https://dashboard.example/api/drive-status'), bucket)).json(); assert.equal(status.syncCadenceMinutes, 5); assert.ok(!status.lastError.includes('secret-ticket')); assert.ok(!status.lastError.includes('abc')); assert.ok(status.lastCheckedAt);
});

test('native MCP transfer parts enforce owner, byte/index bounds, expiry, tamper detection, and idempotency', async () => {
  const api = await apiPromise, bucket = new Bucket(), clock = runtime();
  const transfer = await api.prepareDriveImport(mcpRequest(), bucket, user, driveFile(), clock);
  assert.equal(transfer.maxTransferParts, 160); assert.equal(transfer.transferPartBytes, 262144);
  const input = { transferId: transfer.transferId, index: 0, content: '{"value":"ไทย"}' };
  await assert.rejects(api.writeTransferPart(bucket, null, input, clock), error => error.status === 401);
  await assert.rejects(api.writeTransferPart(bucket, { ...user, userId: 'another-owner-id' }, input, clock), error => error.status === 403);
  await assert.rejects(api.writeTransferPart(bucket, user, { ...input, transferId: input.transferId + 'x' }, clock), error => error.status === 404);
  await assert.rejects(api.writeTransferPart(bucket, user, { ...input, index: 160 }, clock), error => error.code === 'INVALID_PART_INDEX');
  await assert.rejects(api.writeTransferPart(bucket, user, { ...input, content: 'ก'.repeat(90000) }, clock), error => error.code === 'TRANSFER_PART_TOO_LARGE');
  await assert.rejects(api.writeTransferPart(bucket, user, { ...input, content: '\uD800' }, clock), error => error.code === 'INVALID_PART_TEXT');
  const first = await api.writeTransferPart(bucket, user, input, clock); assert.equal(first.idempotent, false);
  const retry = await api.writeTransferPart(bucket, user, input, clock); assert.equal(retry.idempotent, true); assert.equal(first.sha256, retry.sha256);
  await assert.rejects(api.writeTransferPart(bucket, user, { ...input, content: 'changed' }, clock), error => error.code === 'TRANSFER_PART_CONFLICT');
  await assert.rejects(api.writeTransferPart(bucket, user, input, { ...clock, now: () => new Date('2026-12-02T10:46:00Z') }), error => error.status === 410);
  assert.equal(bucket.objects.has('orders/latest.json'), false);
});

test('native transfer finish waits for every part, streams in order, and returns the same receipt on replay', async () => {
  const api = await apiPromise, bucket = new Bucket(), clock = runtime();
  const transfer = await api.prepareDriveImport(mcpRequest(), bucket, user, driveFile(), clock);
  const text = JSON.stringify(payload('direct.xlsx')), split = Math.floor(text.length / 2);
  await api.writeTransferPart(bucket, user, { transferId: transfer.transferId, index: 0, content: text.slice(0, split) }, clock);
  await assert.rejects(api.finishTransfer(mcpRequest(), bucket, user, { transferId: transfer.transferId, parts: 2 }, clock), error => error.code === 'TRANSFER_PART_MISSING');
  assert.equal(bucket.objects.has('orders/latest.json'), false);
  await api.writeTransferPart(bucket, user, { transferId: transfer.transferId, index: 1, content: text.slice(split) }, clock);
  const published = await api.finishTransfer(mcpRequest(), bucket, user, { transferId: transfer.transferId, parts: 2 }, clock);
  assert.equal(published.ok, true); assert.equal(published.driveSource.fileId, 'driveFile001');
  const again = await api.finishTransfer(mcpRequest(), bucket, user, { transferId: transfer.transferId, parts: 2 }, clock);
  assert.equal(again.revision, published.revision);
  const pointer = await (await bucket.get('orders/latest.json')).json();
  const snapshot = await (await bucket.get(pointer.key)).json(); assert.equal(snapshot.rows.length, 8);
  await assert.rejects(api.writeTransferPart(bucket, user, { transferId: transfer.transferId, index: 2, content: 'ignored' }, clock), error => error.code === 'TRANSFER_CLOSED');
});

test('native raw-file part reads use bounded R2 ranges and reject other owners or invalid ranges', async () => {
  const api = await apiPromise, bucket = new Bucket(), clock = runtime(), job = await queued(api, bucket, clock);
  const part = await api.readDriveUploadPart(bucket, user, { jobId: job.jobId, offset: 2, length: 3 });
  assert.deepEqual(bucket.lastRange, { offset: 2, length: 3 });
  assert.deepEqual(new Uint8Array(Buffer.from(part.base64, 'base64')), raw.slice(2, 5)); assert.equal(part.nextOffset, 5); assert.equal(part.total, raw.length);
  const end = await api.readDriveUploadPart(bucket, user, { jobId: job.jobId, offset: 5, length: 192 * 1024 }); assert.equal(end.nextOffset, null); assert.equal(end.length, 3);
  await assert.rejects(api.readDriveUploadPart(bucket, { ...user, userId: 'other' }, { jobId: job.jobId, offset: 0, length: 3 }), error => error.status === 403);
  for (const input of [{ offset: -1, length: 1 }, { offset: 8, length: 1 }, { offset: 0, length: 196609 }, { offset: 0, length: 0 }]) await assert.rejects(api.readDriveUploadPart(bucket, user, { jobId: job.jobId, ...input }), error => error.status === 416);
});

test('MCP accepts bounded transfer content larger than the old discovery request limit', async () => {
  const api = await apiPromise, bucket = new Bucket(), clock = runtime();
  const transfer = await api.prepareDriveImport(mcpRequest(), bucket, user, driveFile(), clock);
  const rpc = jsonRequest('https://dashboard.example/mcp', { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'write_drive_transfer_part', arguments: { transferId: transfer.transferId, index: 0, content: ' '.repeat(120000) } } });
  const result = await (await api.handleMcp(rpc, bucket, user, clock)).json();
  assert.equal(result.result.isError, undefined); assert.equal(result.result.structuredContent.bytes, 120000);
});
