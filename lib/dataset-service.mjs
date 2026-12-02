import baseData from '../config/base-data.json' with { type: 'json' };
import importer from './import-parser.cjs';

export const LIMITS = Object.freeze({ bytes: 32 * 1024 * 1024, rows: 60000 });
export const LATEST_KEY = 'orders/latest.json';
const ADMIN_EMAIL = 'pean2km4@gmail.com';
const JSON_TYPE = 'application/json; charset=utf-8';
const READ_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'ETag',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff'
};
const seedMetadata = Object.freeze({
  revision: 'seed', importedAt: null, filename: 'ใบสั่ง69.xlsx',
  total: baseData.meta.sourceRecordCount, latestCreated: baseData.meta.latestCreated,
  asOf: baseData.meta.asOf
});

class ApiError extends Error {
  constructor(status, code, message) {
    super(message); this.status = status; this.code = code;
  }
}

export function canPublish(user) {
  return Boolean(user && typeof user.userId === 'string' && user.userId.length > 0
    && typeof user.email === 'string' && user.email.toLowerCase() === ADMIN_EMAIL);
}

function json(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status, headers: { 'Content-Type': JSON_TYPE, 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', ...headers }
  });
}

function errorResponse(error, read = false) {
  if (error instanceof ApiError) return json({ code: error.code, error: error.message, message: error.message }, error.status, read ? READ_HEADERS : {});
  console.error('Dataset service failure', error instanceof Error ? error.message : 'unknown error');
  return json({ code: 'DATA_SERVICE_ERROR', error: 'ระบบข้อมูลกลางไม่พร้อมใช้งาน กรุณาลองใหม่อีกครั้ง' }, 503, read ? READ_HEADERS : {});
}

function quoted(revision) { return '"' + revision + '"'; }

function publicMetadata(pointer) {
  if (!pointer) return { ...seedMetadata };
  return Object.fromEntries(['revision', 'importedAt', 'filename', 'total', 'latestCreated', 'asOf', 'sourceHash', 'driveSource']
    .filter(key => pointer[key] !== undefined).map(key => [key, pointer[key]]));
}

async function readPointer(bucket) {
  if (!bucket) throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'ยังไม่ได้เชื่อมพื้นที่เก็บข้อมูลกลาง');
  const object = await bucket.get(LATEST_KEY);
  if (!object) return null;
  const value = await object.json();
  if (!value || typeof value !== 'object' || !/^[a-zA-Z0-9-]{1,80}$/.test(value.revision || '')
    || typeof value.key !== 'string' || !/^orders\/versions\/[a-zA-Z0-9-]+\.json$/.test(value.key)) {
    throw new ApiError(503, 'INVALID_DATA_POINTER', 'ข้อมูลรุ่นล่าสุดไม่สมบูรณ์ กรุณาติดต่อผู้ดูแล');
  }
  return { ...value, pointerEtag: object.etag };
}

export async function handleDatasetGet(request, bucket) {
  try {
    const current = await readPointer(bucket);
    const metadata = publicMetadata(current);
    const headers = { ...READ_HEADERS, ETag: quoted(metadata.revision) };
    if (new URL(request.url).searchParams.get('metadata') === '1') return json(metadata, 200, headers);
    if (request.headers.get('If-None-Match') === quoted(metadata.revision)) return new Response(null, { status: 304, headers });
    if (!current) return json({ code: 'NO_SHARED_DATA', revision: 'seed', metadata }, 404, headers);
    const snapshot = await bucket.get(current.key);
    if (!snapshot || !snapshot.body) throw new ApiError(503, 'SNAPSHOT_UNAVAILABLE', 'ไม่พบข้อมูลรุ่นล่าสุด กรุณาติดต่อผู้ดูแล');
    return new Response(snapshot.body, { status: 200, headers: { ...headers, 'Content-Type': JSON_TYPE } });
  } catch (error) { return errorResponse(error, true); }
}

export function handleDatasetOptions() {
  return new Response(null, { status: 204, headers: { ...READ_HEADERS,
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': 'If-None-Match',
    'Access-Control-Max-Age': '600' } });
}

export async function handleSession(request, bucket, user) {
  try {
    const pointer = await readPointer(bucket);
    const origin = request.headers.get('Origin');
    const sessionUser = origin && origin !== new URL(request.url).origin ? null : user;
    return json({ authenticated: Boolean(sessionUser), canPublish: canPublish(sessionUser),
      displayName: sessionUser?.displayName || null, revision: pointer?.revision || 'seed',
      signInUrl: '/signin-with-chatgpt?return_to=%2F%23import',
      signOutUrl: '/signout-with-chatgpt?return_to=%2F',
      dataset: publicMetadata(pointer), maxBytes: LIMITS.bytes, maxRows: LIMITS.rows }, 200, READ_HEADERS);
  } catch (error) { return errorResponse(error); }
}

function assertWriteRequest(request, user) {
  if (!user) throw new ApiError(401, 'SIGN_IN_REQUIRED', 'กรุณาเข้าสู่ระบบก่อนอัปเดตข้อมูลกลาง');
  if (!canPublish(user)) throw new ApiError(403, 'PUBLISH_FORBIDDEN', 'บัญชีนี้ไม่มีสิทธิ์อัปเดตข้อมูลกลาง');
  const origin = request.headers.get('Origin');
  if (!origin || origin !== new URL(request.url).origin) throw new ApiError(403, 'ORIGIN_FORBIDDEN', 'กรุณานำเข้าข้อมูลจากหน้าเว็บไซต์นี้');
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (fetchSite && fetchSite !== 'same-origin') throw new ApiError(403, 'ORIGIN_FORBIDDEN', 'กรุณานำเข้าข้อมูลจากหน้าเว็บไซต์นี้');
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || ''))
    throw new ApiError(415, 'JSON_REQUIRED', 'รูปแบบการส่งข้อมูลไม่ถูกต้อง');
  const expected = request.headers.get('If-Match');
  if (!expected) throw new ApiError(428, 'REVISION_REQUIRED', 'กรุณาโหลดข้อมูลรุ่นล่าสุดก่อนนำเข้า');
  if (!/^"[a-zA-Z0-9-]{1,80}"$/.test(expected)) throw new ApiError(400, 'INVALID_REVISION', 'รหัสรุ่นข้อมูลไม่ถูกต้อง');
  return expected.slice(1, -1);
}

async function readBoundedJson(request) {
  const length = Number(request.headers.get('Content-Length'));
  if (length > LIMITS.bytes) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'ข้อมูลมีขนาดเกิน 32 MB');
  if (!request.body) throw new ApiError(400, 'EMPTY_PAYLOAD', 'ไม่พบข้อมูลใบสั่ง');
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const parts = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > LIMITS.bytes) { await reader.cancel(); throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'ข้อมูลมีขนาดเกิน 32 MB'); }
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
    if (!bytes) throw new ApiError(400, 'EMPTY_PAYLOAD', 'ไม่พบข้อมูลใบสั่ง');
    try { return JSON.parse(parts.join('')); }
    catch { throw new ApiError(400, 'INVALID_JSON', 'ข้อมูลที่ส่งไม่ใช่ JSON ที่อ่านได้'); }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, 'INVALID_PAYLOAD', 'ข้อมูลที่ส่งไม่สมบูรณ์หรืออ่านไม่ได้');
  } finally { reader.releaseLock(); }
}

function validateEnvelope(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new ApiError(422, 'INVALID_PAYLOAD', 'โครงสร้างข้อมูลนำเข้าไม่ถูกต้อง');
  const allowed = new Set(['rows', 'asOf', 'filename', 'sourceHash']);
  if (Object.keys(payload).some(key => !allowed.has(key))) throw new ApiError(422, 'CONFIG_NOT_ALLOWED', 'การนำเข้าเปลี่ยนได้เฉพาะรายการใบสั่ง ไม่เปลี่ยนตาราง Data หรือเกณฑ์ KPI');
  if (!Array.isArray(payload.rows) || !payload.rows.length) throw new ApiError(422, 'EMPTY_ROWS', 'ไฟล์ไม่มีรายการใบสั่ง');
  if (payload.rows.length > LIMITS.rows) throw new ApiError(422, 'TOO_MANY_ROWS', 'นำเข้าได้สูงสุด 60,000 รายการต่อครั้ง');
  if (typeof payload.filename !== 'string' || !payload.filename.trim() || payload.filename.length > 200
    || /[\u0000-\u001f\/\\]/.test(payload.filename)) throw new ApiError(422, 'INVALID_FILENAME', 'ชื่อไฟล์นำเข้าไม่ถูกต้อง');
  if (typeof payload.asOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(payload.asOf)
    || !Number.isFinite(Date.parse(payload.asOf + 'T00:00:00Z'))
    || new Date(payload.asOf + 'T00:00:00Z').toISOString().slice(0, 10) !== payload.asOf)
    throw new ApiError(422, 'INVALID_AS_OF', 'วันที่อ้างอิงไม่ถูกต้อง');
  if (payload.sourceHash != null && (typeof payload.sourceHash !== 'string' || !/^[a-f0-9]{64}$/i.test(payload.sourceHash)))
    throw new ApiError(422, 'INVALID_SOURCE_HASH', 'รหัสตรวจสอบไฟล์ไม่ถูกต้อง');
}

function trustedSourceSheets(rows) {
  const lastRows = new Map(baseData.meta.sourceSheets.map(source => [source.name, 1]));
  for (const row of rows) if (lastRows.has(row?.sheet) && Number.isInteger(row.sourceRow))
    lastRows.set(row.sheet, Math.max(lastRows.get(row.sheet), row.sourceRow));
  return baseData.meta.sourceSheets.map(source => ({ ...source, sourceRange: 'A1:Z' + lastRows.get(source.name) }));
}

export async function handleDatasetPost(request, bucket, user, runtime = {}) {
  try {
    const expected = assertWriteRequest(request, user);
    if (!bucket) throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'ยังไม่ได้เชื่อมพื้นที่เก็บข้อมูลกลาง');
    const current = await readPointer(bucket);
    if ((current?.revision || 'seed') !== expected) throw new ApiError(409, 'DATA_CHANGED', 'มีข้อมูลรุ่นใหม่แล้ว กรุณาโหลดหน้าใหม่และตรวจตัวอย่างก่อนนำเข้าอีกครั้ง');
    const payload = await readBoundedJson(request);
    validateEnvelope(payload);
    const importedAt = (runtime.now || (() => new Date()))().toISOString();
    let prepared;
    try {
      prepared = importer.normalizeRows(payload.rows, baseData, { asOf: payload.asOf,
        filename: payload.filename.trim(), sourceHash: payload.sourceHash?.toLowerCase() || null,
        importedAt, sourceSheets: trustedSourceSheets(payload.rows), reuseRows: true });
    } catch (error) {
      throw new ApiError(422, 'INVALID_ROWS', String(error?.message || 'รายการใบสั่งไม่ถูกต้อง').slice(0, 1200));
    }
    const data = prepared?.data;
    if (!data || !Array.isArray(data.rows) || data.rows.length !== payload.rows.length)
      throw new ApiError(422, 'INVALID_ROWS', 'รายการใบสั่งไม่ครบถ้วน');
    const revision = (runtime.uuid || (() => crypto.randomUUID()))();
    if (!/^[a-zA-Z0-9-]{1,80}$/.test(revision)) throw new Error('Invalid generated revision');
    const key = `orders/versions/${revision}.json`;
    data.meta.sharedRevision = revision;
    data.meta.importedAt = importedAt;
    if (typeof runtime.decorateData === 'function') await runtime.decorateData(data);
    const pointer = { version: 1, revision, key, importedAt, filename: payload.filename.trim(),
      total: data.rows.length, latestCreated: data.meta.latestCreated, asOf: data.meta.asOf,
      sourceHash: payload.sourceHash?.toLowerCase() || null,
      ...(data.meta.driveSource ? { driveSource: data.meta.driveSource } : {}),
      importedByUserId: user.userId, previousRevision: current?.revision || 'seed' };
    const snapshot = await bucket.put(key, JSON.stringify(data), {
      onlyIf: new Headers({ 'If-None-Match': '*' }), httpMetadata: { contentType: JSON_TYPE, cacheControl: 'no-store' }
    });
    if (!snapshot) throw new ApiError(409, 'VERSION_COLLISION', 'สร้างรุ่นข้อมูลไม่สำเร็จ กรุณาลองใหม่');
    const condition = current ? { etagMatches: current.pointerEtag } : new Headers({ 'If-None-Match': '*' });
    const published = await bucket.put(LATEST_KEY, JSON.stringify(pointer), {
      onlyIf: condition, httpMetadata: { contentType: JSON_TYPE, cacheControl: 'no-store' }
    });
    if (!published) throw new ApiError(409, 'DATA_CHANGED', 'มีข้อมูลรุ่นใหม่แล้ว ข้อมูลเดิมของคุณยังไม่ถูกแทนที่ กรุณาโหลดหน้าใหม่แล้วตรวจอีกครั้ง');
    return json({ ok: true, ...publicMetadata(pointer), summary: prepared.summary }, 201, { ETag: quoted(revision) });
  } catch (error) { return errorResponse(error); }
}
