import { canPublish, handleDatasetGet, handleDatasetPost, LATEST_KEY } from './dataset-service.mjs';

export const DRIVE_FOLDER_ID = '10GVTrzEPG2EaNrsEKVbEKwrWyrhluE4u';
export const DRIVE_FOLDER_URL = 'https://drive.google.com/drive/folders/' + DRIVE_FOLDER_ID;
const JOB_PREFIX = 'drive/jobs/';
const HEALTH_KEY = 'drive/sync-status.json';
const TICKET_TTL = 15 * 60 * 1000;
const RAW_LIMIT = 40 * 1024 * 1024;
export const TRANSFER_LIMITS = Object.freeze({ partBytes: 256 * 1024, parts: 160, rawPartBytes: 192 * 1024 });
const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const CORS_HEADERS = { 'Access-Control-Allow-Origin': '*', ...JSON_HEADERS };
const OWNER_EMAIL = 'pean2km4@gmail.com';

class SyncError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const nowDate = runtime => (runtime?.now || (() => new Date()))();
const uid = runtime => (runtime?.uuid || (() => crypto.randomUUID()))();
const response = (value, status = 200, extra = {}) => new Response(JSON.stringify(value), { status, headers: { ...JSON_HEADERS, ...extra } });
function safeMessage(value) { return String(value || '').replace(/https?:\/\/\S+/gi, '[ลิงก์]').replace(/Bearer\s+\S+/gi, 'Bearer [ปิดบัง]').replace(/[\u0000-\u001f]/g, ' ').slice(0, 500); }
function failure(error, cors = false) { const known = error instanceof SyncError; return response({ code: known ? error.code : 'DRIVE_SYNC_ERROR', error: known ? error.message : 'ระบบจัดเก็บและซิงก์ข้อมูลไม่พร้อม กรุณาลองใหม่', message: known ? error.message : 'ระบบจัดเก็บและซิงก์ข้อมูลไม่พร้อม กรุณาลองใหม่' }, known ? error.status : 503, cors ? CORS_HEADERS : {}); }
function requireOwner(user) { if (!user) throw new SyncError(401, 'SIGN_IN_REQUIRED', 'กรุณาเข้าสู่ระบบก่อนนำเข้าข้อมูล'); if (!canPublish(user)) throw new SyncError(403, 'OWNER_REQUIRED', 'บัญชีนี้ไม่มีสิทธิ์จัดการข้อมูล'); }
function requireBrowser(request, user) { requireOwner(user); if (request.headers.get('Origin') !== new URL(request.url).origin || (request.headers.get('Sec-Fetch-Site') && request.headers.get('Sec-Fetch-Site') !== 'same-origin')) throw new SyncError(403, 'ORIGIN_FORBIDDEN', 'กรุณานำเข้าจากหน้าเว็บไซต์นี้'); }
function requireBucket(bucket) { if (!bucket) throw new SyncError(503, 'STORAGE_UNAVAILABLE', 'พื้นที่เก็บไฟล์ยังไม่พร้อม'); }
function validId(value, label = 'รหัสงาน') { if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(value)) throw new SyncError(400, 'INVALID_ID', label + 'ไม่ถูกต้อง'); return value; }
function fileName(value) { if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\u0000-\u001f\/\\]/.test(value) || !/\.xlsx$/i.test(value)) throw new SyncError(422, 'INVALID_FILENAME', 'กรุณาใช้ไฟล์ .xlsx ที่มีชื่อถูกต้อง'); return value.trim(); }
function dateOnly(value) { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value + 'T00:00:00Z')) || new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value) throw new SyncError(422, 'INVALID_AS_OF', 'วันอ้างอิงไม่ถูกต้อง'); return value; }
function sourceHash(value) { if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value)) throw new SyncError(422, 'INVALID_SOURCE_HASH', 'ไม่พบ SHA-256 ของไฟล์ที่ถูกต้อง'); return value.toLowerCase(); }
function revision(request) { const value = request.headers.get('If-Match'); if (!value || !/^"[a-zA-Z0-9-]{1,80}"$/.test(value)) throw new SyncError(428, 'REVISION_REQUIRED', 'กรุณาโหลดข้อมูลรุ่นล่าสุดก่อนนำเข้า'); return value.slice(1, -1); }
async function sha256(bytes) { const digest = await crypto.subtle.digest('SHA-256', bytes); return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join(''); }
async function readBytes(request, limit) {
  if (Number(request.headers.get('Content-Length')) > limit) throw new SyncError(413, 'FILE_TOO_LARGE', 'ไฟล์มีขนาดเกินที่กำหนด');
  if (!request.body) throw new SyncError(400, 'EMPTY_BODY', 'ไม่พบไฟล์ที่ส่ง');
  const reader = request.body.getReader(), parts = []; let length = 0;
  try { while (true) { const { value, done } = await reader.read(); if (done) break; length += value.byteLength; if (length > limit) { await reader.cancel(); throw new SyncError(413, 'FILE_TOO_LARGE', 'ไฟล์มีขนาดเกินที่กำหนด'); } parts.push(value); } }
  finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0; for (const part of parts) { bytes.set(part, offset); offset += part.length; } return bytes;
}
async function readJson(request, limit = 32 * 1024 * 1024) { try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readBytes(request, limit))); } catch (error) { if (error instanceof SyncError) throw error; throw new SyncError(400, 'INVALID_JSON', 'โครงสร้างข้อมูลไม่ถูกต้อง'); } }
async function latest(bucket) { const result = await handleDatasetGet(new Request('https://state.internal/api/dataset?metadata=1'), bucket); const body = await result.json(); if (!result.ok) throw new SyncError(result.status, body.code || 'DATA_UNAVAILABLE', body.message || body.error); return body; }
async function readJob(bucket, id) { validId(id); const object = await bucket.get(JOB_PREFIX + id + '.json'); if (!object) throw new SyncError(404, 'JOB_NOT_FOUND', 'ไม่พบรายการนำเข้า'); return { job: await object.json(), etag: object.etag }; }
async function saveJob(bucket, job, etag) { const saved = await bucket.put(JOB_PREFIX + job.jobId + '.json', JSON.stringify(job), { ...(etag ? { onlyIf: { etagMatches: etag } } : { onlyIf: new Headers({ 'If-None-Match': '*' }) }), httpMetadata: { contentType: JSON_HEADERS['Content-Type'] } }); if (!saved) throw new SyncError(409, 'JOB_CHANGED', 'รายการนำเข้าเปลี่ยนแปลงแล้ว กรุณาโหลดสถานะใหม่'); }
function publicJob(job) { return { jobId: job.jobId, status: job.status, filename: job.filename, archiveName: job.archiveName, createdAt: job.createdAt, asOf: job.asOf, sourceHash: job.sourceHash }; }
function stageBucket(bucket, id) { const map = key => key === LATEST_KEY ? `drive/stages/${id}/latest.json` : key.startsWith('orders/versions/') ? `drive/stages/${id}/versions/${key.slice('orders/versions/'.length)}` : key; return { get: key => bucket.get(map(key)), put: (key, body, options) => bucket.put(map(key), body, options) }; }
function internalRequest(url, body, expected) { return new Request(new URL('/api/dataset', url), { method: 'POST', headers: { Origin: new URL(url).origin, 'Content-Type': 'application/json', 'If-Match': '"' + expected + '"' }, body: typeof body === 'string' ? body : JSON.stringify(body) }); }
function streamedRequest(url, body, expected) { return new Request(new URL('/api/dataset', url), { method: 'POST', headers: { Origin: new URL(url).origin, 'Content-Type': 'application/json', 'If-Match': '"' + expected + '"' }, body, duplex: 'half' }); }
function stagedEnvelopeStream(body, metadata) {
  const marker = new TextEncoder().encode(',"rows":['), prefix = new TextEncoder().encode(JSON.stringify(metadata).slice(0, -1) + ',"rows":[');
  const reader = body.getReader(); let found = false, buffered = new Uint8Array();
  return new ReadableStream({ async pull(controller) {
    try {
      if (found) { const chunk = await reader.read(); if (chunk.done) { controller.close(); reader.releaseLock(); } else controller.enqueue(chunk.value); return; }
      while (!found) {
        const chunk = await reader.read(); if (chunk.done) throw new Error('Staged snapshot has no rows');
        const next = new Uint8Array(buffered.length + chunk.value.length); next.set(buffered); next.set(chunk.value, buffered.length); buffered = next;
        let at = -1;
        search: for (let i = 0; i <= buffered.length - marker.length; i++) { for (let j = 0; j < marker.length; j++) if (buffered[i + j] !== marker[j]) continue search; at = i; break; }
        if (at >= 0) { controller.enqueue(prefix); controller.enqueue(buffered.slice(at + marker.length)); buffered = null; found = true; return; }
        if (buffered.length > 256 * 1024) throw new Error('Staged snapshot header is too large');
      }
    } catch (error) { controller.error(error); await reader.cancel().catch(() => {}); }
  }, cancel(reason) { return reader.cancel(reason); } });
}
async function apiResult(result) { const body = await result.json(); if (!result.ok) throw new SyncError(result.status, body.code || 'PUBLISH_FAILED', body.message || body.error || 'บันทึกข้อมูลไม่สำเร็จ'); return body; }

export async function handleRawUpload(request, bucket, user, runtime = {}) {
  try {
    requireBrowser(request, user); requireBucket(bucket);
    if (!/^(?:application\/octet-stream|application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet)(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) throw new SyncError(415, 'XLSX_REQUIRED', 'กรุณาส่งไฟล์ Excel .xlsx');
    const url = new URL(request.url), filename = fileName(url.searchParams.get('filename')), asOf = dateOnly(url.searchParams.get('asOf'));
    const expectedRevision = revision(request), suppliedHash = sourceHash(request.headers.get('X-Source-Hash'));
    if ((await latest(bucket)).revision !== expectedRevision) throw new SyncError(409, 'DATA_CHANGED', 'มีข้อมูลรุ่นใหม่แล้ว กรุณาโหลดหน้าใหม่ก่อนนำเข้า');
    const bytes = await readBytes(request, RAW_LIMIT);
    if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 3 || bytes[3] !== 4) throw new SyncError(422, 'INVALID_XLSX', 'ไฟล์ไม่ใช่ Excel .xlsx ที่ถูกต้อง');
    const actualHash = await sha256(bytes); if (actualHash !== suppliedHash) throw new SyncError(422, 'HASH_MISMATCH', 'ไฟล์ที่ส่งไม่ตรงกับไฟล์ที่ตรวจสอบ กรุณาเลือกไฟล์ใหม่');
    const jobId = validId(uid(runtime)), createdAt = nowDate(runtime).toISOString();
    const job = { jobId, ownerUserId: user.userId, status: 'uploaded', filename, archiveName: filename.replace(/\.xlsx$/i, '') + '__' + jobId + '.xlsx', asOf, sourceHash: actualHash, bytes: bytes.length, currentRevision: expectedRevision, createdAt, rawKey: `drive/raw/${jobId}.xlsx` };
    await bucket.put(job.rawKey, bytes, { onlyIf: new Headers({ 'If-None-Match': '*' }), httpMetadata: { contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } });
    await saveJob(bucket, job); return response(publicJob(job), 201);
  } catch (error) { return failure(error); }
}

export async function handleStageUpload(request, bucket, user, jobId, runtime = {}) {
  try {
    requireBrowser(request, user); requireBucket(bucket); const { job, etag } = await readJob(bucket, jobId);
    if (job.ownerUserId !== user.userId) throw new SyncError(403, 'JOB_FORBIDDEN', 'ไม่สามารถแก้ไขรายการนำเข้าของผู้อื่น');
    if (job.status === 'queued' || job.status === 'done') return response({ queued: job.status === 'queued', ...publicJob(job), message: job.status === 'done' ? 'ข้อมูลรายการนี้เผยแพร่แล้ว' : 'ไฟล์อยู่ในคิวจัดเก็บ Google Drive แล้ว' }, 202);
    const expected = revision(request); if (expected !== job.currentRevision || (await latest(bucket)).revision !== expected) throw new SyncError(409, 'DATA_CHANGED', 'มีข้อมูลรุ่นใหม่แล้ว กรุณาโหลดหน้าใหม่และเลือกไฟล์อีกครั้ง');
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) throw new SyncError(415, 'JSON_REQUIRED', 'โครงสร้างข้อมูลนำเข้าไม่ถูกต้อง');
    let bindingError;
    const stagedResponse = await handleDatasetPost(streamedRequest(request.url, request.body, 'seed'), stageBucket(bucket, jobId), user, { ...runtime, decorateData: data => {
      if (data.meta.importFilename !== job.filename || data.meta.asOf !== job.asOf || data.meta.sourceHash !== job.sourceHash) { bindingError = new SyncError(422, 'UPLOAD_MISMATCH', 'ข้อมูลที่ตรวจสอบไม่ตรงกับไฟล์ที่ส่ง กรุณาเลือกไฟล์ใหม่'); throw bindingError; }
    } });
    if (bindingError) throw bindingError;
    const staged = await apiResult(stagedResponse);
    job.status = 'queued'; job.queuedAt = nowDate(runtime).toISOString(); job.stageRevision = staged.revision;
    await saveJob(bucket, job, etag);
    return response({ queued: true, ...publicJob(job), message: 'ตรวจสอบไฟล์แล้ว กำลังรอจัดเก็บใน Google Drive ก่อนอัปเดตข้อมูลให้ทุกคน' }, 202);
  } catch (error) { return failure(error); }
}

async function listJobs(bucket) {
  const jobs = []; let cursor;
  do { const page = await bucket.list({ prefix: JOB_PREFIX, limit: 1000, ...(cursor ? { cursor } : {}) });
    for (let start = 0; start < page.objects.length; start += 20) { const batch = await Promise.all(page.objects.slice(start, start + 20).map(async entry => { const object = await bucket.get(entry.key); return object ? object.json() : null; })); jobs.push(...batch.filter(Boolean)); }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return jobs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
async function health(bucket) { return await (await bucket.get(HEALTH_KEY))?.json() || {}; }
async function recordHealth(bucket, status, message, runtime = {}, cadenceMinutes) { const at = nowDate(runtime).toISOString(), previous = await health(bucket); const value = { ...previous, lastCheckedAt: at, status, lastError: status === 'error' ? safeMessage(message) : null, ...(status === 'ok' ? { lastSync: at } : {}), ...([5, 15, 60].includes(cadenceMinutes) ? { cadenceMinutes } : {}) }; await bucket.put(HEALTH_KEY, JSON.stringify(value), { httpMetadata: { contentType: JSON_HEADERS['Content-Type'] } }); return value; }

export async function handleDriveStatus(request, bucket) {
  try { requireBucket(bucket); const [jobs, current, state] = await Promise.all([listJobs(bucket), latest(bucket), health(bucket)]); const pendingCount = jobs.filter(job => job.status === 'queued').length; return response({ folderId: DRIVE_FOLDER_ID, folderUrl: DRIVE_FOLDER_URL, syncCadenceMinutes: state.cadenceMinutes || 15, pendingCount, activeDriveSource: current.driveSource || null, driveSource: current.driveSource || null, lastSync: state.lastSync || null, lastCheckedAt: state.lastCheckedAt || null, lastError: state.lastError || null, status: state.status || (pendingCount ? 'queued' : 'not_synced') }, 200, CORS_HEADERS); }
  catch (error) { return failure(error, true); }
}

function driveMetadata(input) {
  if (!input || typeof input !== 'object') throw new SyncError(422, 'INVALID_DRIVE_FILE', 'ไม่พบข้อมูลไฟล์จาก Google Drive');
  const fileId = validId(input.fileId, 'รหัสไฟล์ Drive');
  if (input.folderId !== DRIVE_FOLDER_ID || (input.parents && (!Array.isArray(input.parents) || !input.parents.includes(DRIVE_FOLDER_ID)))) throw new SyncError(422, 'WRONG_DRIVE_FOLDER', 'ไฟล์ต้องอยู่ในโฟลเดอร์ Google Drive ที่กำหนด');
  const name = fileName(input.name), modified = Date.parse(input.modifiedTime);
  if (typeof input.modifiedTime !== 'string' || !Number.isFinite(modified)) throw new SyncError(422, 'INVALID_DRIVE_TIME', 'วันแก้ไขไฟล์ใน Drive ไม่ถูกต้อง');
  return { fileId, name, modifiedTime: new Date(modified).toISOString(), folderId: DRIVE_FOLDER_ID, url: `https://drive.google.com/file/d/${fileId}/view` };
}
function rejectOlder(source, current) { if (current?.driveSource && Date.parse(source.modifiedTime) < Date.parse(current.driveSource.modifiedTime)) throw new SyncError(409, 'OLDER_DRIVE_FILE', 'ไฟล์ใน Drive เก่ากว่าไฟล์ที่ใช้อยู่ จึงคงข้อมูลปัจจุบันไว้'); }
function isCurrentSource(source, current, hash) { return current?.driveSource?.fileId === source.fileId && current.driveSource.modifiedTime === source.modifiedTime && (!hash || current.sourceHash === hash); }
async function ticketKey(ticket) { if (typeof ticket !== 'string' || !/^[a-zA-Z0-9-]{32,200}$/.test(ticket)) throw new SyncError(404, 'TICKET_NOT_FOUND', 'ไม่พบสิทธิ์ส่งไฟล์นี้'); return 'drive/tickets/' + await sha256(new TextEncoder().encode(ticket)) + '.json'; }
async function createTicket(bucket, detail, request, runtime) { const token = uid(runtime) + '-' + uid(runtime); const key = await ticketKey(token); const createdAt = nowDate(runtime), expiresAt = new Date(createdAt.getTime() + TICKET_TTL).toISOString(); await bucket.put(key, JSON.stringify({ ...detail, createdAt: createdAt.toISOString(), expiresAt, status: 'active' }), { onlyIf: new Headers({ 'If-None-Match': '*' }) }); return { token, key, expiresAt, url: new URL('/api/drive-sync/' + token, request.url).href }; }
async function loadTicket(bucket, token, runtime) { const key = await ticketKey(token), object = await bucket.get(key); if (!object) throw new SyncError(404, 'TICKET_NOT_FOUND', 'ไม่พบสิทธิ์ส่งไฟล์นี้'); const ticket = await object.json(); if (Date.parse(ticket.expiresAt) <= nowDate(runtime).getTime()) throw new SyncError(410, 'TICKET_EXPIRED', 'สิทธิ์ส่งไฟล์หมดอายุ กรุณาสร้างรายการใหม่'); return { key, ticket, etag: object.etag }; }

export async function handleTicketDownload(request, bucket, token, runtime = {}) {
  try { requireBucket(bucket); const { ticket } = await loadTicket(bucket, token, runtime); if (ticket.purpose !== 'archive') throw new SyncError(403, 'WRONG_TICKET_PURPOSE', 'สิทธิ์นี้ใช้ดาวน์โหลดไฟล์ไม่ได้'); const { job } = await readJob(bucket, ticket.jobId); if (job.ownerUserId !== ticket.ownerUserId) throw new SyncError(403, 'TICKET_OWNER_MISMATCH', 'สิทธิ์ไฟล์ไม่ตรงกับเจ้าของ'); const raw = await bucket.get(job.rawKey); if (!raw?.body) throw new SyncError(404, 'RAW_FILE_NOT_FOUND', 'ไม่พบไฟล์ต้นฉบับ'); return new Response(raw.body, { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(job.archiveName), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } }); }
  catch (error) { return failure(error); }
}

export async function handleTicketUpload(request, bucket, token, runtime = {}) {
  let record;
  try {
    requireBucket(bucket); record = await loadTicket(bucket, token, runtime); const { ticket, key, etag } = record;
    if (ticket.purpose !== 'import') throw new SyncError(403, 'WRONG_TICKET_PURPOSE', 'สิทธิ์นี้ใช้อัปเดตข้อมูลไม่ได้');
    if (ticket.status === 'consumed') return response(ticket.result);
    if (ticket.status !== 'active') throw new SyncError(409, 'TICKET_BUSY', 'รายการนี้กำลังดำเนินการ กรุณารอสักครู่');
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) throw new SyncError(415, 'JSON_REQUIRED', 'กรุณาส่งรายการใบสั่งรูปแบบ JSON');
    const current = await latest(bucket); rejectOlder(ticket.driveSource, current);
    const sameSource = isCurrentSource(ticket.driveSource, current);
    if (current.revision !== ticket.expectedRevision && !sameSource) throw new SyncError(409, 'DATA_CHANGED', 'ข้อมูลกลางเปลี่ยนแปลงแล้ว กรุณาตรวจ Drive และสร้างสิทธิ์ส่งไฟล์ใหม่');
    const claimed = await bucket.put(key, JSON.stringify({ ...ticket, status: 'processing' }), { onlyIf: { etagMatches: etag } }); if (!claimed) throw new SyncError(409, 'TICKET_BUSY', 'รายการนี้กำลังดำเนินการ');
    record.claimedEtag = claimed.etag;
    const actor = { userId: ticket.ownerUserId, email: OWNER_EMAIL, displayName: 'Drive sync' };
    let bindingError, actualHash, alreadyCurrent;
    const publishedResponse = await handleDatasetPost(streamedRequest(request.url, request.body, current.revision), bucket, actor, { ...runtime, decorateData: data => {
      if (data.meta.importFilename !== ticket.driveSource.name) { bindingError = new SyncError(422, 'DRIVE_FILENAME_MISMATCH', 'ชื่อไฟล์นำเข้าไม่ตรงกับไฟล์ใน Drive'); throw bindingError; }
      try { actualHash = sourceHash(data.meta.sourceHash); } catch (error) { bindingError = error; throw error; }
      if (isCurrentSource(ticket.driveSource, current, actualHash)) { alreadyCurrent = { ok: true, alreadyCurrent: true, ...current }; throw new Error('Already current'); }
      if (sameSource && current.revision !== ticket.expectedRevision) { bindingError = new SyncError(409, 'SOURCE_CONTENT_CHANGED', 'เนื้อหาไฟล์ไม่ตรงกับรุ่น Drive ที่ใช้อยู่ กรุณาตรวจวันแก้ไขไฟล์'); throw bindingError; }
      data.meta.driveSource = { ...ticket.driveSource, sourceHash: actualHash };
    } });
    if (bindingError) throw bindingError;
    if (alreadyCurrent) { await bucket.put(key, JSON.stringify({ ...ticket, status: 'consumed', result: alreadyCurrent }), { onlyIf: { etagMatches: claimed.etag } }); return response(alreadyCurrent); }
    const published = await apiResult(publishedResponse);
    const result = { ...published, driveSource: { ...ticket.driveSource, sourceHash: actualHash } };
    await bucket.put(key, JSON.stringify({ ...ticket, status: 'consumed', result }), { onlyIf: { etagMatches: claimed.etag } });
    await recordHealth(bucket, 'ok', null, runtime); return response(result, 201);
  } catch (error) {
    if (record?.claimedEtag) await bucket.put(record.key, JSON.stringify({ ...record.ticket, status: 'active', lastError: safeMessage(error.message) }), { onlyIf: { etagMatches: record.claimedEtag } }).catch(() => {});
    if (bucket && record) await recordHealth(bucket, 'error', error.message, runtime).catch(() => {});
    return failure(error);
  }
}

export async function syncStatus(bucket, user) { requireOwner(user); requireBucket(bucket); const [jobs, current, state] = await Promise.all([listJobs(bucket), latest(bucket), health(bucket)]); return { folderId: DRIVE_FOLDER_ID, folderUrl: DRIVE_FOLDER_URL, current, health: state, pending: jobs.filter(job => job.status === 'queued').slice(0, 10).map(publicJob), pendingCount: jobs.filter(job => job.status === 'queued').length }; }
export async function archiveTicket(request, bucket, user, jobId, runtime = {}) { requireOwner(user); requireBucket(bucket); const { job } = await readJob(bucket, jobId); if (job.ownerUserId !== user.userId) throw new SyncError(403, 'JOB_FORBIDDEN', 'ไม่สามารถอ่านไฟล์ของผู้อื่น'); if (job.status !== 'queued') throw new SyncError(409, 'JOB_NOT_QUEUED', 'รายการยังไม่อยู่ในคิวจัดเก็บ Drive'); const ticket = await createTicket(bucket, { purpose: 'archive', jobId, ownerUserId: user.userId }, request, runtime); return { jobId, filename: job.filename, archiveName: job.archiveName, folderId: DRIVE_FOLDER_ID, folderUrl: DRIVE_FOLDER_URL, sourceHash: job.sourceHash, downloadUrl: ticket.url, expiresAt: ticket.expiresAt }; }

export async function completeArchive(request, bucket, user, input, runtime = {}) {
  requireOwner(user); requireBucket(bucket); const { job, etag } = await readJob(bucket, input.jobId);
  if (job.ownerUserId !== user.userId) throw new SyncError(403, 'JOB_FORBIDDEN', 'ไม่สามารถแก้ไขรายการของผู้อื่น');
  if (job.status === 'done') return { ok: true, alreadyCompleted: true, jobId: job.jobId, ...(await latest(bucket)) };
  if (job.status !== 'queued') throw new SyncError(409, 'JOB_NOT_QUEUED', 'รายการยังไม่ผ่านการตรวจไฟล์');
  const source = driveMetadata(input.file || input.driveFile || input); if (source.name !== job.archiveName) throw new SyncError(422, 'ARCHIVE_NAME_MISMATCH', 'ชื่อไฟล์ใน Drive ไม่ตรงกับรายการที่จัดเก็บ');
  const current = await latest(bucket); rejectOlder(source, current);
  let result;
  if (isCurrentSource(source, current, job.sourceHash)) result = { ok: true, alreadyCurrent: true, ...current };
  else {
    const staging = stageBucket(bucket, job.jobId), pointerObject = await staging.get(LATEST_KEY); if (!pointerObject) throw new SyncError(409, 'STAGE_NOT_FOUND', 'ไม่พบข้อมูลที่ผ่านการตรวจสอบ');
    const pointer = await pointerObject.json(), snapshot = await staging.get(pointer.key); if (!snapshot) throw new SyncError(409, 'STAGE_NOT_FOUND', 'ไม่พบข้อมูลที่ผ่านการตรวจสอบ');
    const body = stagedEnvelopeStream(snapshot.body, { asOf: job.asOf, filename: job.filename, sourceHash: job.sourceHash });
    result = await apiResult(await handleDatasetPost(streamedRequest(request.url, body, current.revision), bucket, user, { ...runtime, decorateData: draft => { draft.meta.driveSource = { ...source, sourceHash: job.sourceHash, jobId: job.jobId }; } }));
  }
  job.status = 'done'; job.completedAt = nowDate(runtime).toISOString(); job.driveSource = { ...source, sourceHash: job.sourceHash }; job.publishedRevision = result.revision;
  await saveJob(bucket, job, etag); await recordHealth(bucket, 'ok', null, runtime); return { ...result, jobId: job.jobId, driveSource: job.driveSource };
}

export async function prepareDriveImport(request, bucket, user, input, runtime = {}) { requireOwner(user); requireBucket(bucket); const source = driveMetadata(input.file || input.driveFile || input), current = await latest(bucket); rejectOlder(source, current); const ticket = await createTicket(bucket, { purpose: 'import', ownerUserId: user.userId, driveSource: source, expectedRevision: current.revision }, request, runtime); return { transferId: ticket.token, transferPartBytes: TRANSFER_LIMITS.partBytes, maxTransferParts: TRANSFER_LIMITS.parts, uploadUrl: ticket.url, expiresAt: ticket.expiresAt, expectedRevision: current.revision, file: source, folderId: DRIVE_FOLDER_ID, configUrl: new URL('/sync/base-data.json', request.url).href, helperUrl: new URL('/sync/drive-import.mjs', request.url).href, xlsxUrl: new URL('/assets/xlsx.full.min.js', request.url).href, parserUrl: new URL('/import-parser.js', request.url).href }; }

async function ownerTransfer(bucket, user, transferId, runtime) {
  requireOwner(user); requireBucket(bucket); const record = await loadTicket(bucket, transferId, runtime);
  if (record.ticket.purpose !== 'import') throw new SyncError(403, 'WRONG_TICKET_PURPOSE', 'สิทธิ์นี้ไม่ใช่รายการนำเข้าข้อมูล');
  if (record.ticket.ownerUserId !== user.userId) throw new SyncError(403, 'TRANSFER_FORBIDDEN', 'ไม่สามารถส่งข้อมูลในรายการของผู้อื่น');
  return record;
}
function transferPartKey(key, index) { return 'drive/transfer-parts/' + key.slice(key.lastIndexOf('/') + 1, -5) + '/' + String(index).padStart(3, '0'); }
export async function writeTransferPart(bucket, user, input, runtime = {}) {
  const { key, ticket } = await ownerTransfer(bucket, user, input.transferId, runtime);
  if (ticket.status !== 'active') throw new SyncError(409, 'TRANSFER_CLOSED', 'รายการส่งข้อมูลนี้ปิดแล้วหรือกำลังเผยแพร่');
  if (!Number.isInteger(input.index) || input.index < 0 || input.index >= TRANSFER_LIMITS.parts) throw new SyncError(422, 'INVALID_PART_INDEX', 'ลำดับข้อมูลไม่ถูกต้อง');
  if (typeof input.content !== 'string' || !input.content.length) throw new SyncError(422, 'EMPTY_TRANSFER_PART', 'ไม่พบข้อมูลส่วนที่ส่ง');
  const bytes = new TextEncoder().encode(input.content);
  if (bytes.length > TRANSFER_LIMITS.partBytes) throw new SyncError(413, 'TRANSFER_PART_TOO_LARGE', 'ข้อมูลแต่ละส่วนต้องไม่เกิน 256 KiB');
  if (new TextDecoder().decode(bytes) !== input.content) throw new SyncError(422, 'INVALID_PART_TEXT', 'ข้อความส่วนที่ส่งแบ่งอักขระไม่ครบ');
  const partKey = transferPartKey(key, input.index), checksum = await sha256(bytes);
  const saved = await bucket.put(partKey, bytes, { onlyIf: new Headers({ 'If-None-Match': '*' }), httpMetadata: { contentType: 'text/plain; charset=utf-8' }, customMetadata: { sha256: checksum } });
  if (!saved) { const existing = await bucket.get(partKey); if (!existing?.body || await sha256(await new Response(existing.body).arrayBuffer()) !== checksum) throw new SyncError(409, 'TRANSFER_PART_CONFLICT', 'ข้อมูลส่วนนี้เคยส่งด้วยเนื้อหาอื่น กรุณาสร้างรายการใหม่'); }
  return { ok: true, index: input.index, bytes: bytes.length, sha256: checksum, duplicate: !saved, idempotent: !saved };
}
export async function finishTransfer(request, bucket, user, input, runtime = {}) {
  const { key, ticket } = await ownerTransfer(bucket, user, input.transferId, runtime);
  if (ticket.status === 'consumed') return ticket.result;
  if (ticket.status !== 'active') throw new SyncError(409, 'TRANSFER_BUSY', 'รายการส่งข้อมูลกำลังเผยแพร่');
  if (!Number.isInteger(input.parts) || input.parts < 1 || input.parts > TRANSFER_LIMITS.parts) throw new SyncError(422, 'INVALID_PART_COUNT', 'จำนวนส่วนข้อมูลไม่ถูกต้อง');
  let totalBytes = 0;
  for (let index = 0; index < input.parts; index++) { const object = await bucket.head(transferPartKey(key, index)); if (!object) throw new SyncError(409, 'TRANSFER_PART_MISSING', `ยังไม่ได้รับข้อมูลส่วนที่ ${index}`); totalBytes += object.size; }
  if (totalBytes > 32 * 1024 * 1024) throw new SyncError(413, 'TRANSFER_TOO_LARGE', 'ข้อมูลรวมมีขนาดเกิน 32 MB');
  let index = 0, reader;
  const body = new ReadableStream({ async pull(controller) { try { while (true) { if (!reader) { if (index >= input.parts) { controller.close(); return; } const object = await bucket.get(transferPartKey(key, index++)); if (!object?.body) throw new Error('Transfer part missing'); reader = object.body.getReader(); } const chunk = await reader.read(); if (chunk.done) { reader.releaseLock(); reader = null; continue; } controller.enqueue(chunk.value); return; } } catch (error) { controller.error(error); } }, cancel(reason) { return reader?.cancel(reason); } });
  const upload = new Request(new URL('/api/drive-sync/' + input.transferId, request.url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, duplex: 'half' });
  return apiResult(await handleTicketUpload(upload, bucket, input.transferId, runtime));
}
export async function readDriveUploadPart(bucket, user, input) {
  requireOwner(user); requireBucket(bucket); const { job } = await readJob(bucket, input.jobId);
  if (job.ownerUserId !== user.userId) throw new SyncError(403, 'JOB_FORBIDDEN', 'ไม่สามารถอ่านไฟล์ของผู้อื่น');
  if (job.status !== 'queued') throw new SyncError(409, 'JOB_NOT_QUEUED', 'รายการยังไม่อยู่ในคิวจัดเก็บ Drive');
  if (!Number.isInteger(input.offset) || input.offset < 0 || input.offset >= job.bytes || !Number.isInteger(input.length) || input.length < 1 || input.length > TRANSFER_LIMITS.rawPartBytes) throw new SyncError(416, 'INVALID_FILE_RANGE', 'ช่วงข้อมูลไฟล์ไม่ถูกต้องหรือเกิน 192 KiB');
  const length = Math.min(input.length, job.bytes - input.offset), object = await bucket.get(job.rawKey, { range: { offset: input.offset, length } });
  if (!object?.body) throw new SyncError(404, 'RAW_FILE_NOT_FOUND', 'ไม่พบไฟล์ต้นฉบับ');
  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
  let binary = ''; for (let start = 0; start < bytes.length; start += 8192) binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  return { jobId: job.jobId, filename: job.filename, archiveName: job.archiveName, offset: input.offset, length: bytes.length, total: job.bytes, sourceHash: job.sourceHash, base64: btoa(binary), nextOffset: input.offset + bytes.length < job.bytes ? input.offset + bytes.length : null };
}

const FILE_PROPERTIES = { fileId: { type: 'string' }, name: { type: 'string' }, modifiedTime: { type: 'string' }, folderId: { type: 'string' }, url: { type: 'string' }, parents: { type: 'array', items: { type: 'string' } } };
const FILE_SCHEMA = { type: 'object', properties: FILE_PROPERTIES, required: ['fileId', 'name', 'modifiedTime', 'folderId'], additionalProperties: false };
export const DRIVE_TOOLS = [
  { name: 'drive_sync_status', description: 'อ่านสถานะข้อมูลกลางและคิวไฟล์ Excel ที่รอจัดเก็บในโฟลเดอร์ Google Drive ที่กำหนด', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'drive_sync_ticket', description: 'สร้างลิงก์ดาวน์โหลดไฟล์ Excel ต้นฉบับของงานที่ตรวจแล้ว อายุ 15 นาที เพื่อจัดเก็บใน Drive ด้วยชื่อ archiveName', inputSchema: { type: 'object', properties: { jobId: { type: 'string' } }, required: ['jobId'], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'complete_drive_archive', description: 'ยืนยันข้อมูลไฟล์ที่จัดเก็บใน Drive แล้ว และเผยแพร่ชุดข้อมูลที่ตรวจสอบไว้ ให้ตรวจ folderId/name/modifiedTime จาก Drive ก่อนเรียก', inputSchema: { type: 'object', properties: { jobId: { type: 'string' }, file: FILE_SCHEMA }, required: ['jobId', 'file'], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: 'prepare_drive_import', description: 'สร้างสิทธิ์ส่งข้อมูลอายุ 15 นาทีสำหรับไฟล์ XLSX ใหม่ที่อยู่ในโฟลเดอร์ Drive ที่กำหนด พร้อมลิงก์ตัวแปลงและฐานข้อมูลคงที่', inputSchema: FILE_SCHEMA, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'write_drive_transfer_part', description: 'ส่งข้อความ JSON ที่แปลงจากไฟล์ Drive ผ่าน MCP โดยตรง แบ่งอักขระครบส่วนละไม่เกิน 256 KiB เริ่ม index 0 ใช้ transferId จาก prepare_drive_import', inputSchema: { type: 'object', properties: { transferId: { type: 'string' }, index: { type: 'integer', minimum: 0, maximum: 159 }, content: { type: 'string' } }, required: ['transferId', 'index', 'content'], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: 'finish_drive_transfer', description: 'ตรวจส่วนข้อมูล JSON ที่ส่งครบแล้วและเผยแพร่ข้อมูลจาก Drive ผ่าน MCP โดยตรง ไม่ต้องเรียก URL อัปโหลด', inputSchema: { type: 'object', properties: { transferId: { type: 'string' }, parts: { type: 'integer', minimum: 1, maximum: 160 } }, required: ['transferId', 'parts'], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: 'read_drive_upload_part', description: 'อ่านไฟล์ Excel ต้นฉบับที่รอจัดเก็บ Drive ผ่าน MCP โดยตรงแบบช่วงข้อมูลไม่เกิน 192 KiB ส่งกลับ base64 สำหรับประกอบไฟล์ในเครื่อง', inputSchema: { type: 'object', properties: { jobId: { type: 'string' }, offset: { type: 'integer', minimum: 0 }, length: { type: 'integer', minimum: 1, maximum: 196608 } }, required: ['jobId', 'offset', 'length'], additionalProperties: false }, annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'record_drive_sync', description: 'บันทึกเวลาและผลตรวจ Drive หลังการซิงก์แต่ละรอบ รวมถึงรอบที่ไม่มีไฟล์ใหม่', inputSchema: { type: 'object', properties: { status: { type: 'string', enum: ['ok', 'error'] }, message: { type: 'string', maxLength: 500 }, fileId: { type: 'string' }, cadenceMinutes: { type: 'integer', enum: [5, 15, 60] } }, required: ['status'], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } }
];

export async function handleMcp(request, bucket, user, runtime = {}) {
  let input;
  try {
    input = await readJson(request, 2 * 1024 * 1024);
    if (!input || input.jsonrpc !== '2.0' || typeof input.method !== 'string' || Array.isArray(input)) return response({ jsonrpc: '2.0', id: input?.id ?? null, error: { code: -32600, message: 'Invalid Request' } }, 400);
    const id = input.id ?? null;
    if (input.method === 'server/discover') return response({ jsonrpc: '2.0', id, result: { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } } });
    if (input.method === 'initialize') return response({ jsonrpc: '2.0', id, result: { protocolVersion: '2026-07-28', capabilities: { tools: {} }, serverInfo: { name: 'pea-nan-drive-sync', version: '1.0.0' } } });
    if (input.method === 'notifications/initialized') return new Response(null, { status: 204 });
    if (input.method === 'tools/list') return response({ jsonrpc: '2.0', id, result: { tools: DRIVE_TOOLS } });
    if (input.method === 'ping') return response({ jsonrpc: '2.0', id, result: {} });
    if (input.method !== 'tools/call') return response({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }, 404);
    try {
      requireOwner(user); const args = input.params?.arguments || {}; let result;
      switch (input.params?.name) {
        case 'drive_sync_status': result = await syncStatus(bucket, user); break;
        case 'drive_sync_ticket': result = await archiveTicket(request, bucket, user, args.jobId, runtime); break;
        case 'complete_drive_archive': result = await completeArchive(request, bucket, user, args, runtime); break;
        case 'prepare_drive_import': result = await prepareDriveImport(request, bucket, user, args, runtime); break;
        case 'write_drive_transfer_part': result = await writeTransferPart(bucket, user, args, runtime); break;
        case 'finish_drive_transfer': result = await finishTransfer(request, bucket, user, args, runtime); break;
        case 'read_drive_upload_part': result = await readDriveUploadPart(bucket, user, args); break;
        case 'record_drive_sync': { if (!['ok', 'error'].includes(args.status)) throw new SyncError(422, 'INVALID_SYNC_STATUS', 'สถานะการตรวจไม่ถูกต้อง'); if (args.fileId != null) validId(args.fileId, 'รหัสไฟล์ Drive'); if (args.cadenceMinutes != null && ![5, 15, 60].includes(args.cadenceMinutes)) throw new SyncError(422, 'INVALID_CADENCE', 'รอบการตรวจไม่ถูกต้อง'); result = await recordHealth(bucket, args.status, args.message, runtime, args.cadenceMinutes); break; }
        default: throw new SyncError(404, 'UNKNOWN_TOOL', 'ไม่พบเครื่องมือที่ระบุ');
      }
      return response({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result } });
    } catch (error) { if (bucket && canPublish(user)) await recordHealth(bucket, 'error', error.message, runtime).catch(() => {}); const detail = { code: error.code || 'DRIVE_SYNC_ERROR', error: safeMessage(error.message) }; return response({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(detail) }], structuredContent: detail, isError: true } }); }
  } catch (error) { return response({ jsonrpc: '2.0', id: input?.id ?? null, error: { code: -32700, message: 'Parse error' } }, 400); }
}
