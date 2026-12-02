const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const project = path.resolve(__dirname, '..');
const service = import(pathToFileURL(path.join(project, 'lib/dataset-service.mjs')).href);
const context = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(project, 'public/data/orders.js'), 'utf8'), context);
const baseline = JSON.parse(JSON.stringify(context.window.ORDER_DATA));
const user = { userId: 'site-owner-id', email: 'pean2km4@gmail.com', displayName: 'Owner' };
const now = () => new Date('2026-12-02T06:00:00Z');

class Bucket {
  constructor() { this.objects = new Map(); this.writes = 0; this.failSnapshot = false; }
  async get(key) {
    const value = this.objects.get(key);
    return value ? { etag: value.etag, httpEtag: '"' + value.etag + '"',
      body: new Blob([value.text]).stream(), json: async () => JSON.parse(value.text) } : null;
  }
  async put(key, text, options = {}) {
    if (this.failSnapshot && key.includes('/versions/')) throw new Error('Storage write failed');
    const existing = this.objects.get(key);
    const condition = options.onlyIf;
    if (condition instanceof Headers && condition.get('If-None-Match') === '*' && existing) return null;
    if (condition && !(condition instanceof Headers) && condition.etagMatches !== existing?.etag) return null;
    const etag = 'object-' + (++this.writes);
    this.objects.set(key, { text: String(text), etag });
    return { etag, httpEtag: '"' + etag + '"' };
  }
}

function payload() {
  // One valid source row from each required sheet keeps test fixtures source-grounded.
  const rows = baseline.meta.sourceSheets.map(sheet => structuredClone(baseline.rows.find(row => row.sheet === sheet.name)));
  return { rows, asOf: '2026-12-02', filename: 'ใบสั่ง69.xlsx', sourceHash: 'a'.repeat(64) };
}

function request(body = payload(), revision = 'seed', headers = {}) {
  return new Request('https://dashboard.example/api/dataset', { method: 'POST',
    headers: { Origin: 'https://dashboard.example', 'Content-Type': 'application/json', 'If-Match': '"' + revision + '"', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body) });
}

test('anonymous/public reads return seed metadata and do not require sign-in', async () => {
  const api = await service, bucket = new Bucket();
  const metadata = await api.handleDatasetGet(new Request('https://dashboard.example/api/dataset?metadata=1'), bucket);
  assert.equal(metadata.status, 200);
  assert.equal(metadata.headers.get('ETag'), '"seed"');
  assert.equal(metadata.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal((await metadata.json()).total, 27983);
  const missing = await api.handleDatasetGet(new Request('https://dashboard.example/api/dataset'), bucket);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'NO_SHARED_DATA');
  const session = await api.handleSession(new Request('https://dashboard.example/api/session'), bucket, null);
  const result = await session.json();
  assert.equal(result.canPublish, false); assert.equal(result.authenticated, false);
  assert.equal(result.dataset.revision, 'seed');
  const foreignSession = await api.handleSession(new Request('https://dashboard.example/api/session', { headers: { Origin: 'https://mirror.example' } }), bucket, user);
  const foreign = await foreignSession.json();
  assert.equal(foreign.canPublish, false); assert.equal(foreign.displayName, null);
});

test('publishing rejects anonymous, other accounts, foreign origins and absent revisions before storage writes', async () => {
  const api = await service, bucket = new Bucket();
  assert.equal((await api.handleDatasetPost(request(), bucket, null)).status, 401);
  assert.equal((await api.handleDatasetPost(request(), bucket, { ...user, email: 'other@example.com' })).status, 403);
  assert.equal((await api.handleDatasetPost(request(), bucket, { email: user.email })).status, 403);
  assert.equal((await api.handleDatasetPost(request(payload(), 'seed', { Origin: 'https://attacker.example' }), bucket, user)).status, 403);
  assert.equal((await api.handleDatasetPost(request(payload(), 'seed', { 'Sec-Fetch-Site': 'cross-site' }), bucket, user)).status, 403);
  assert.equal((await api.handleDatasetPost(request(payload(), 'seed', { 'If-Match': '' }), bucket, user)).status, 428);
  assert.equal(bucket.writes, 0);
});

test('payload validation protects fixed mapping/KPI and rejects malformed data without publishing', async () => {
  const api = await service, bucket = new Bucket();
  for (const body of [{ ...payload(), kpi: { targets: [0] } }, { ...payload(), rows: [] }, { ...payload(), asOf: '2026-02-30' },
    { ...payload(), filename: '../other.xlsx' }, { ...payload(), sourceHash: 'false' }, '{not-json']) {
    const response = await api.handleDatasetPost(request(body), bucket, user);
    assert.ok([400, 422].includes(response.status));
  }
  const duplicate = payload(); duplicate.rows.push(structuredClone(duplicate.rows[0]));
  assert.equal((await api.handleDatasetPost(request(duplicate), bucket, user)).status, 422);
  const invalidDate = payload(); invalidDate.rows[0].created = 'not-a-date';
  assert.equal((await api.handleDatasetPost(request(invalidDate), bucket, user)).status, 422);
  assert.equal(bucket.writes, 0);
});

test('size/row limits are enforced and wrong content types cannot write', async () => {
  const api = await service, bucket = new Bucket();
  const tooLarge = request(payload(), 'seed', { 'Content-Length': String(api.LIMITS.bytes + 1) });
  assert.equal((await api.handleDatasetPost(tooLarge, bucket, user)).status, 413);
  assert.equal((await api.handleDatasetPost(request(payload(), 'seed', { 'Content-Type': 'text/plain' }), bucket, user)).status, 415);
  const tooMany = payload(); tooMany.rows = Array(api.LIMITS.rows + 1).fill({ id: '1' });
  assert.equal((await api.handleDatasetPost(request(tooMany), bucket, user)).status, 422);
  assert.equal(bucket.writes, 0);
});

test('owner publish recomputes fixed parent mapping and exposes a shared immutable snapshot', async () => {
  const api = await service, bucket = new Bucket(), body = payload();
  body.rows[0].office = 'forged'; body.rows[0].parent = 'forged parent';
  const response = await api.handleDatasetPost(request(body), bucket, user, { now, uuid: () => 'revision-one' });
  assert.equal(response.status, 201);
  const metadata = await response.json(); assert.equal(metadata.revision, 'revision-one'); assert.equal(metadata.total, 8);
  const pointer = JSON.parse(bucket.objects.get(api.LATEST_KEY).text);
  assert.equal(pointer.importedByUserId, user.userId);
  const snapshot = await api.handleDatasetGet(new Request('https://dashboard.example/api/dataset'), bucket);
  assert.equal(snapshot.status, 200); assert.equal(snapshot.headers.get('ETag'), '"revision-one"');
  const data = await snapshot.json();
  assert.equal(data.rows[0].office, baseline.rows.find(row => row.sheet === baseline.meta.sourceSheets[0].name).office);
  assert.deepEqual(data.offices, baseline.offices); assert.deepEqual(data.kpi.targets, [87, 89, 91, 93, 95]);
  assert.equal(data.meta.sharedRevision, 'revision-one'); assert.equal(data.meta.asOf, body.asOf);
  const notModified = await api.handleDatasetGet(new Request('https://dashboard.example/api/dataset', { headers: { 'If-None-Match': '"revision-one"' } }), bucket);
  assert.equal(notModified.status, 304);
  const publicMeta = await (await api.handleDatasetGet(new Request('https://dashboard.example/api/dataset?metadata=1'), bucket)).json();
  assert.equal(publicMeta.importedByUserId, undefined);
});

test('stale revisions cannot overwrite a newer dataset and prior versions are retained', async () => {
  const api = await service, bucket = new Bucket();
  assert.equal((await api.handleDatasetPost(request(), bucket, user, { now, uuid: () => 'revision-one' })).status, 201);
  const stale = await api.handleDatasetPost(request(), bucket, user, { now, uuid: () => 'stale' });
  assert.equal(stale.status, 409);
  assert.equal((await api.handleDatasetPost(request(payload(), 'revision-one'), bucket, user, { now, uuid: () => 'revision-two' })).status, 201);
  assert.ok(bucket.objects.has('orders/versions/revision-one.json'));
  assert.ok(bucket.objects.has('orders/versions/revision-two.json'));
  assert.equal(JSON.parse(bucket.objects.get(api.LATEST_KEY).text).revision, 'revision-two');
});

test('concurrent first imports commit only one conditional latest pointer', async () => {
  const api = await service, bucket = new Bucket();
  const responses = await Promise.all([
    api.handleDatasetPost(request(), bucket, user, { now, uuid: () => 'concurrent-one' }),
    api.handleDatasetPost(request(), bucket, user, { now, uuid: () => 'concurrent-two' })
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
  const pointer = JSON.parse(bucket.objects.get(api.LATEST_KEY).text);
  assert.ok(['concurrent-one', 'concurrent-two'].includes(pointer.revision));
});

test('failed snapshot writes never move latest pointer or replace prior data', async () => {
  const api = await service, bucket = new Bucket();
  assert.equal((await api.handleDatasetPost(request(), bucket, user, { now, uuid: () => 'good' })).status, 201);
  const originalPointer = bucket.objects.get(api.LATEST_KEY).text;
  bucket.failSnapshot = true;
  const failed = await api.handleDatasetPost(request(payload(), 'good'), bucket, user, { now, uuid: () => 'failed' });
  assert.equal(failed.status, 503);
  assert.equal(bucket.objects.get(api.LATEST_KEY).text, originalPointer);
});
