(function (root) {
  'use strict';

  const MAX_FILE_BYTES = 40 * 1024 * 1024;
  const MAX_ROWS = 150000;
  const SHEETS = Object.freeze(['zw01', 'zw03', 'zw04', 'zw05', 'zw06', 'zom1', 'zpm2', 'zpm4']);
  const HEADERS = Object.freeze(['วันเริ่มพื้นฐาน', 'วันสิ้นสุดพฐ.', 'ใบสั่ง', 'สถานะระบบ', 'คำอธิบาย', 'เลขที่ PO', 'เงื่อนไขของระบบ', 'ลูกค้า', 'ผลรวม (ค่าจริง)', 'สถานะผู้ใช้', 'วันที่ PO', 'สร้างเมื่อ', 'ป้อนโดย', 'ประเภทธุรกิจ', 'กิจกรรมซ่อม', 'Resp. cost cntr', 'ศูนย์งานหลัก', 'ศูนย์กำไร', 'ผลรวม (ตามแผน)', 'องค์ประกอบ WBS', 'รายการซ่อมบำรุง', 'ศูนย์งาน', 'ประเภทใบสั่ง', 'โครงข่ายย่อยของ', 'อนุมัติตามจริง', 'ผลรวมการชำระบ/ช']);
  const DATE_FIELDS = Object.freeze(['start', 'due', 'poDate', 'created', 'approved']);
  const MONEY_FIELDS = Object.freeze(['actual', 'plan', 'settlementTotal']);
  const TEXT_FIELDS = Object.freeze(['systemStatus', 'userStatus', 'description', 'costCenter', 'workCenter', 'activity', 'customer', 'po', 'business', 'createdBy', 'systemCondition', 'profitCenter', 'wbs', 'maintenanceItem', 'secondaryWorkCenter', 'subnetwork']);
  const COLUMNS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const isBlank = value => value == null || (typeof value === 'string' && value.trim() === '');
  const normalizedHeader = value => String(value == null ? '' : value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();

  class ImportError extends Error {
    constructor(code, message, details) { super(message); this.name = 'ImportError'; this.code = code; this.details = details || null; }
  }
  function fail(code, message, details) { throw new ImportError(code, message, details); }
  function location(sheet, row, column) { return `${sheet}!${typeof column === 'number' ? COLUMNS[column] : column}${row}`; }
  function checkedText(value, field, maxLength) {
    if (value == null) return '';
    if (!['string', 'number'].includes(typeof value) || (typeof value === 'number' && !Number.isFinite(value))) fail('INVALID_TEXT', `ข้อมูล ${field} ต้องเป็นข้อความหรือตัวเลข`, { field });
    const text = String(value);
    if (text.length > (maxLength || 32767)) fail('TEXT_TOO_LONG', `ข้อมูล ${field} ยาวเกินรูปแบบที่รองรับ`, { field });
    return text;
  }
  function isoDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const parsed = new Date(value + 'T00:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
  }
  function makeDate(year, month, day) {
    if (!Number.isInteger(year) || year < 1900 || year > 9999 || !Number.isInteger(month) || !Number.isInteger(day)) return null;
    const candidate = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return isoDate(candidate);
  }
  function parseDate(value, date1904, fieldLocation) {
    if (isBlank(value)) return null;
    let result = null;
    if (Object.prototype.toString.call(value) === '[object Date]') {
      if (Number.isFinite(value.getTime())) result = makeDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      // SAP exports sometimes store YYYYMMDD as a number. Excel serials are smaller.
      if (Number.isInteger(value) && value >= 19000101 && value <= 99991231) {
        const text = String(value); result = makeDate(Number(text.slice(0, 4)), Number(text.slice(4, 6)), Number(text.slice(6, 8)));
      } else {
        const serial = Math.floor(value);
        if (serial >= (date1904 ? 0 : 1) && serial <= (date1904 ? 2957003 : 2958465) && (date1904 || serial !== 60)) {
          const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, serial < 60 ? 31 : 30);
          const parsed = new Date(epoch + serial * 86400000);
          result = makeDate(parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, parsed.getUTCDate());
        }
      }
    } else if (typeof value === 'string') {
      const text = value.trim();
      let match = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
      if (match) result = makeDate(Number(match[1]), Number(match[2]), Number(match[3]));
      else {
        match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z)?)?$/.exec(text);
        if (match && (match[4] == null || (Number(match[4]) < 24 && Number(match[5]) < 60 && Number(match[6]) < 60))) result = makeDate(Number(match[1]), Number(match[2]), Number(match[3]));
      }
    }
    if (!result) fail('INVALID_DATE', `วันที่ไม่ถูกต้องที่ ${fieldLocation}`, { location: fieldLocation });
    return result;
  }
  function roundMoney(value) { return Math.sign(value) * Math.round((Math.abs(value) + Number.EPSILON) * 100) / 100; }
  function parseMoney(value, fieldLocation) {
    if (isBlank(value)) return null;
    let numeric = value;
    if (typeof value === 'string') {
      const text = value.trim();
      if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) fail('INVALID_AMOUNT', `จำนวนเงินไม่ถูกต้องที่ ${fieldLocation}`, { location: fieldLocation });
      numeric = Number(text.replace(/,/g, ''));
    }
    if (typeof numeric !== 'number' || !Number.isFinite(numeric) || Math.abs(numeric) > 1000000000000) fail('INVALID_AMOUNT', `จำนวนเงินไม่ถูกต้องที่ ${fieldLocation}`, { location: fieldLocation });
    return roundMoney(numeric);
  }
  function stage(row) {
    const tokens = new Set(String(row.systemStatus || '').toUpperCase().split(/[\s,;|]+/).filter(Boolean));
    return tokens.has('CLSD') ? 'closed' : tokens.has('TECO') ? 'technical' : (tokens.has('DLFL') || tokens.has('DLT')) ? 'removed' : tokens.has('REL') ? 'released' : tokens.has('CRTD') ? 'created' : 'other';
  }
  function stagesFor(rows) {
    const counts = { closed: 0, technical: 0, released: 0, created: 0, removed: 0, other: 0 };
    rows.forEach(row => { counts[stage(row)]++; }); return counts;
  }
  function thaiDate(value) {
    if (!value) return 'ไม่ระบุ';
    return new Intl.DateTimeFormat('th-TH', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(value + 'T00:00:00Z'));
  }
  function validateBase(base) {
    if (!base || !Array.isArray(base.offices) || base.offices.length === 0 || !base.kpi || !base.meta || !Array.isArray(base.parents)) fail('MISSING_BASE', 'ไม่พบฐานข้อมูลการไฟฟ้าและเกณฑ์ KPI ประจำระบบ');
  }
  function normalizeRows(inputRows, base, options) {
    validateBase(base); options = options || {};
    if (!Array.isArray(inputRows) || !inputRows.length) fail('EMPTY_WORKBOOK', 'ไฟล์ไม่มีรายการใบสั่งสำหรับนำเข้า');
    if (inputRows.length > MAX_ROWS) fail('TOO_MANY_ROWS', `นำเข้าได้ไม่เกิน ${MAX_ROWS.toLocaleString('th-TH')} รายการต่อครั้ง`);
    const asOf = isoDate(options.asOf);
    if (!asOf) fail('INVALID_AS_OF', 'กรุณาระบุวันอ้างอิงข้อมูลให้ถูกต้อง (YYYY-MM-DD)');
    const filename = checkedText(options.filename || 'ใบสั่ง.xlsx', 'ชื่อไฟล์', 255);
    const sourceHash = options.sourceHash == null ? null : checkedText(options.sourceHash, 'SHA-256', 64);
    if (sourceHash != null && !/^[a-f0-9]{64}$/i.test(sourceHash)) fail('INVALID_HASH', 'ค่า SHA-256 ของไฟล์ไม่ถูกต้อง');
    const importedAt = options.importedAt || new Date().toISOString();
    if (typeof importedAt !== 'string' || importedAt.length > 40 || !Number.isFinite(Date.parse(importedAt))) fail('INVALID_IMPORT_TIME', 'เวลานำเข้าข้อมูลไม่ถูกต้อง');
    const officeMap = new Map(base.offices.map(office => [String(office.id), office]));
    const seen = new Map();
    const rows = inputRows.map((original, index) => {
      if (!original || typeof original !== 'object' || Array.isArray(original)) fail('INVALID_ROW', `รายการลำดับ ${index + 1} ไม่ถูกต้อง`);
      if (typeof original.id === 'number' && !Number.isSafeInteger(original.id)) fail('INVALID_ID', `เลขใบสั่งลำดับ ${index + 1} อาจสูญเสียหลักตัวเลข`);
      const id = checkedText(original.id, 'เลขใบสั่ง', 64).trim();
      if (!/^\d{1,32}$/.test(id)) fail('INVALID_ID', `เลขใบสั่งไม่ถูกต้องในรายการลำดับ ${index + 1}`);
      if (seen.has(id)) fail('DUPLICATE_ID', `พบเลขใบสั่งซ้ำ ${id} กรุณาตรวจไฟล์ก่อนนำเข้า`, { id, first: seen.get(id), second: index + 1 });
      seen.set(id, index + 1);
      const type = checkedText(original.type, 'ประเภทใบสั่ง', 8).trim().toUpperCase();
      const sheet = checkedText(original.sheet, 'ชื่อชีต', 31).trim().toLowerCase();
      if (!SHEETS.includes(sheet) || type !== sheet.toUpperCase()) fail('INVALID_TYPE', `ประเภทใบสั่ง ${type || '(ว่าง)'} ไม่ตรงกับชีต ${sheet || '(ว่าง)'} ของใบสั่ง ${id}`);
      if (!Number.isInteger(original.sourceRow) || original.sourceRow < 2 || original.sourceRow > MAX_ROWS + 1) fail('INVALID_SOURCE_ROW', `แถวต้นทางของใบสั่ง ${id} ไม่ถูกต้อง`);
      const row = { id, type, office: null, parent: null };
      for (const field of DATE_FIELDS) {
        const value = original[field];
        if (isBlank(value)) row[field] = null;
        else if (!(row[field] = isoDate(value))) fail('INVALID_DATE', `วันที่ ${field} ของใบสั่ง ${id} ไม่ถูกต้อง`, { id, field });
      }
      if (!row.created) fail('MISSING_CREATED', `ใบสั่ง ${id} ไม่มีวันที่สร้าง จึงไม่สามารถจัดปีและเดือนให้ถูกต้องได้`, { id });
      for (const field of TEXT_FIELDS) row[field] = checkedText(original[field], field, field === 'description' ? 32767 : 4000);
      row.costCenter = row.costCenter.trim();
      const office = officeMap.get(row.costCenter.slice(0, 7));
      row.office = office ? String(office.id) : null;
      row.parent = office ? office.parent : null;
      for (const field of MONEY_FIELDS) {
        if (original[field] == null) row[field] = null;
        else {
          if (typeof original[field] !== 'number') fail('INVALID_AMOUNT', `จำนวนเงิน ${field} ของใบสั่ง ${id} ต้องเป็นตัวเลข`, { id, field });
          row[field] = parseMoney(original[field], `${sheet} แถว ${original.sourceRow} (${field})`);
        }
      }
      row.sheet = sheet; row.sourceRow = original.sourceRow;
      // Server calls may reuse the freshly parsed request rows to keep Worker memory bounded.
      // Reuse is opt-in and never used while previewing a browser workbook.
      if (options.reuseRows === true) {
        // Preserve normal object layouts for canonical payloads; deleting every field
        // would turn tens of thousands of rows into much larger dictionary objects.
        for (const key of Object.keys(original)) if (!Object.prototype.hasOwnProperty.call(row, key)) delete original[key];
        Object.assign(original, row);
        return original;
      }
      return row;
    });
    const calendarYear = Number(base.meta.calendarYear || 2026);
    const yearRows = rows.filter(row => Number(row.created.slice(0, 4)) === calendarYear);
    const years = {}; const types = {};
    let latestCreated = null;
    for (const row of rows) {
      const year = row.created.slice(0, 4); years[year] = (years[year] || 0) + 1;
      if (!latestCreated || row.created > latestCreated) latestCreated = row.created;
      if (!types[row.type]) types[row.type] = { total: 0, createdInYear: 0 };
      types[row.type].total++; if (Number(year) === calendarYear) types[row.type].createdInYear++;
    }
    const unmappedRows = rows.filter(row => !row.office);
    const priorYears = rows.filter(row => Number(row.created.slice(0, 4)) < calendarYear).length;
    const futureYears = rows.filter(row => Number(row.created.slice(0, 4)) > calendarYear).length;
    const sourceSheets = SHEETS.map(name => {
      const subset = rows.filter(row => row.sheet === name);
      const maxSourceRow = subset.reduce((max, row) => Math.max(max, row.sourceRow), 1);
      return { name, headers: HEADERS.slice(), sourceRange: `A1:Z${maxSourceRow}` };
    });
    const latestInYear = yearRows.reduce((max, row) => !max || row.created > max ? row.created : max, null);
    const warnings = [];
    if (!yearRows.length) warnings.push(`ไม่มีใบสั่งที่สร้างในปี ${calendarYear + 543} ในไฟล์นี้`);
    if (priorYears) warnings.push(`มีใบสั่งปีก่อน ${priorYears.toLocaleString('th-TH')} รายการ แยกออกจากค่าเริ่มต้นปี ${calendarYear + 543}`);
    if (futureYears) warnings.push(`มีใบสั่งปีหลัง ${calendarYear + 543} จำนวน ${futureYears.toLocaleString('th-TH')} รายการ ซึ่งไม่รวมในค่าเริ่มต้น`);
    if (unmappedRows.length) warnings.push(`พบศูนย์ต้นทุนไม่ตรงตารางการไฟฟ้า ${unmappedRows.length.toLocaleString('th-TH')} รายการ คงไว้ในกลุ่มไม่พบการไฟฟ้า`);
    if (latestInYear && latestInYear < `${calendarYear}-12-31`) warnings.push(`ข้อมูลเปิดใบสั่งปี ${calendarYear + 543} ถึง ${thaiDate(latestInYear)} ยังไม่ครบสิ้นปี`);
    if (latestCreated && latestCreated > asOf) warnings.push('มีวันที่สร้างใบสั่งหลังวันอ้างอิงที่เลือก โปรดตรวจวันอ้างอิงก่อนยืนยัน');
    const futurePoCount = rows.filter(row => row.poDate && row.poDate > asOf).length;
    if (futurePoCount) warnings.push(`พบวันที่ PO หลังวันอ้างอิง ${futurePoCount.toLocaleString('th-TH')} รายการ คงวันที่ตามต้นทางไว้ โปรดตรวจสอบความถูกต้อง`);
    const skippedBlankRows = Number.isInteger(options.skippedBlankRows) && options.skippedBlankRows >= 0 ? options.skippedBlankRows : 0;
    if (skippedBlankRows) warnings.push(`ข้ามแถวว่าง ${skippedBlankRows.toLocaleString('th-TH')} แถว`);
    const coverageNote = latestInYear ? `ปี ${calendarYear + 543} กรองจากคอลัมน์สร้างเมื่อ ข้อมูลเปิดใบสั่งถึง ${thaiDate(latestInYear)}${latestInYear < `${calendarYear}-12-31` ? ' จึงยังไม่ครบสิ้นปี' : ''}` : `ไม่พบใบสั่งที่สร้างในปี ${calendarYear + 543}`;
    const limitations = (base.meta.limitations || []).filter(note => !/^ปี \d{4} กรองจาก/.test(note) && !/^มี \d+ รายการศูนย์ต้นทุน/.test(note));
    limitations.splice(Math.min(1, limitations.length), 0, coverageNote);
    if (unmappedRows.length) limitations.push(`มี ${unmappedRows.length} รายการศูนย์ต้นทุนไม่ตรงตารางการไฟฟ้า คงข้อมูลไว้โดยไม่เดาสังกัด`);
    const originalMappingSource = (base.meta.sources || []).find(source => String(source.file || '').toLowerCase() === 'data.xlsx');
    const meta = { ...base.meta, asOf, latestCreated, sourceRecordCount: rows.length, sourceSheets, limitations,
      sources: [{ file: filename, ...(sourceHash ? { sha256: sourceHash.toLowerCase() } : {}), importedAt }, ...(originalMappingSource ? [{ ...originalMappingSource }] : [])],
      importedAt, importFilename: filename, sourceHash: sourceHash ? sourceHash.toLowerCase() : null,
      snapshotNote: 'สถานะระบบตามไฟล์ที่นำเข้า ไม่ใช่การเชื่อม SAP แบบสด' };
    const summary = { total: rows.length, calendarYear, year: calendarYear + 543, createdInYear: yearRows.length,
      created2026: calendarYear === 2026 ? yearRows.length : undefined, priorYears, futureYears, latestCreated,
      latestInYear, years, stages: stagesFor(yearRows), allStages: stagesFor(rows), types,
      unknownOfficeCount: unmappedRows.length, unmapped: { count: unmappedRows.length, rows: unmappedRows.slice(0, 20).map(row => ({ id: row.id, sheet: row.sheet, sourceRow: row.sourceRow, costCenter: row.costCenter })) },
      skippedBlankRows, sheets: sourceSheets.map(sheet => ({ name: sheet.name, rows: rows.filter(row => row.sheet === sheet.name).length, sourceRange: sheet.sourceRange })), warnings };
    return { data: { ...base, meta, rows }, summary };
  }
  function readCell(sheet, row, column, sheetName) {
    const address = COLUMNS[column] + row; const cell = sheet[address];
    if (cell && (cell.f != null || cell.F != null)) fail('FORMULA_CELL', `พบสูตรที่ ${sheetName}!${address} กรุณาใช้ไฟล์ข้อมูลที่ส่งออกเป็นค่าเดิม`, { location: `${sheetName}!${address}` });
    if (cell && cell.t === 'e') fail('ERROR_CELL', `พบค่า Excel ผิดพลาดที่ ${sheetName}!${address}`, { location: `${sheetName}!${address}` });
    return cell ? cell.v : undefined;
  }
  function normalizeWorkbook(workbook, base, options) {
    validateBase(base); options = options || {};
    if (!workbook || !Array.isArray(workbook.SheetNames) || !workbook.Sheets) fail('INVALID_WORKBOOK', 'อ่านโครงสร้างไฟล์ Excel ไม่สำเร็จ');
    if (workbook.vbaraw) fail('MACRO_WORKBOOK', 'กรุณาใช้ไฟล์ .xlsx ที่ไม่มีแมโคร');
    const sheetMap = new Map();
    for (const actualName of workbook.SheetNames) {
      const name = String(actualName).trim().toLowerCase();
      if (sheetMap.has(name)) fail('DUPLICATE_SHEET', `พบชื่อชีตซ้ำ ${name}`);
      sheetMap.set(name, actualName);
    }
    const missing = SHEETS.filter(name => !sheetMap.has(name));
    const extra = [...sheetMap.keys()].filter(name => !SHEETS.includes(name));
    if (missing.length || extra.length) fail('INVALID_SHEETS', `รูปแบบชีตไม่ตรงต้นฉบับ${missing.length ? ` ขาดชีต ${missing.join(', ')}` : ''}${extra.length ? ` มีชีตเพิ่มเติม ${extra.join(', ')}` : ''}`, { missing, extra });
    const date1904 = !!(workbook.Workbook && workbook.Workbook.WBProps && workbook.Workbook.WBProps.date1904);
    let totalRows = 0, skippedBlankRows = 0;
    const rows = [];
    for (const name of SHEETS) {
      const sheet = workbook.Sheets[sheetMap.get(name)];
      if (!sheet) fail('INVALID_WORKBOOK', `ไม่พบข้อมูลชีต ${name}`);
      const match = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(sheet['!ref'] || '');
      if (!match) fail('EMPTY_SHEET', `ชีต ${name} ไม่มีหัวตารางที่ต้องใช้`);
      const endRow = Number(match[4] || match[2]);
      if (!Number.isSafeInteger(endRow) || endRow > MAX_ROWS + 1) fail('TOO_MANY_ROWS', `ชีต ${name} มีจำนวนแถวเกิน ${MAX_ROWS.toLocaleString('th-TH')} แถว`);
      totalRows += Math.max(0, endRow - 1);
      if (totalRows > MAX_ROWS) fail('TOO_MANY_ROWS', `ไฟล์มีจำนวนแถวเกิน ${MAX_ROWS.toLocaleString('th-TH')} แถว`);
      for (let col = 0; col < HEADERS.length; col++) {
        const actual = normalizedHeader(readCell(sheet, 1, col, name));
        if (actual !== normalizedHeader(HEADERS[col])) fail('INVALID_HEADERS', `หัวคอลัมน์ ${name}!${COLUMNS[col]}1 ต้องเป็น “${HEADERS[col]}”`, { sheet: name, column: col + 1, expected: HEADERS[col], actual });
      }
      // Formatting beyond column Z is harmless; unexpected values are not silently discarded.
      for (const address in sheet) {
        const key = /^([A-Z]+)([1-9]\d*)$/.exec(address);
        if (key && key[1].length > 1 && !isBlank(sheet[address] && sheet[address].v)) fail('EXTRA_COLUMNS', `พบข้อมูลเกิน 26 คอลัมน์ที่ ${name}!${address}`);
      }
      for (let line = 2; line <= endRow; line++) {
        const values = HEADERS.map((_, col) => readCell(sheet, line, col, name));
        if (values.every(isBlank)) { skippedBlankRows++; continue; }
        const id = values[2];
        if (isBlank(id)) fail('MISSING_ID', `พบแถวที่มีข้อมูลแต่ไม่มีเลขใบสั่งที่ ${name}!C${line}`, { location: `${name}!C${line}` });
        const row = {
          id, type: values[22], office: null, parent: null,
          start: parseDate(values[0], date1904, location(name, line, 0)), due: parseDate(values[1], date1904, location(name, line, 1)),
          poDate: parseDate(values[10], date1904, location(name, line, 10)), created: parseDate(values[11], date1904, location(name, line, 11)), approved: parseDate(values[24], date1904, location(name, line, 24)),
          systemStatus: values[3], userStatus: values[9], description: values[4], actual: parseMoney(values[8], location(name, line, 8)), plan: parseMoney(values[18], location(name, line, 18)),
          costCenter: values[15], workCenter: values[16], activity: values[14], customer: values[7], po: values[5], business: values[13], createdBy: values[12], systemCondition: values[6], profitCenter: values[17],
          wbs: values[19], maintenanceItem: values[20], secondaryWorkCenter: values[21], subnetwork: values[23], settlementTotal: parseMoney(values[25], location(name, line, 25)), sheet: name, sourceRow: line
        };
        rows.push(row);
      }
    }
    return normalizeRows(rows, base, { ...options, skippedBlankRows });
  }
  async function parseFile(buffer, base, options) {
    options = options || {};
    let bytes;
    if (buffer instanceof ArrayBuffer) bytes = new Uint8Array(buffer);
    else if (ArrayBuffer.isView(buffer)) bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    else fail('INVALID_FILE', 'กรุณาเลือกไฟล์ Excel .xlsx');
    if (!bytes.byteLength || bytes.byteLength > MAX_FILE_BYTES) fail('FILE_SIZE', 'ไฟล์ต้องมีข้อมูลและมีขนาดไม่เกิน 40 MB');
    if (!(bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)) fail('INVALID_FILE', 'ไฟล์นี้ไม่ใช่ Excel .xlsx รูปแบบที่รองรับ');
    const xlsx = options.xlsx || root.XLSX;
    if (!xlsx || typeof xlsx.read !== 'function') fail('MISSING_READER', 'ไม่พบตัวอ่านไฟล์ Excel กรุณาโหลดหน้าเว็บใหม่');
    let workbook;
    try { workbook = xlsx.read(bytes, { type: 'array', cellDates: false, cellFormula: true, cellHTML: false, cellText: false, bookVBA: true }); }
    catch (_) { fail('UNREADABLE_FILE', 'อ่านไฟล์ Excel ไม่สำเร็จ ไฟล์อาจเสียหายหรือมีรหัสผ่าน'); }
    let sourceHash = options.sourceHash || null;
    if (!sourceHash && root.crypto && root.crypto.subtle) {
      const digest = await root.crypto.subtle.digest('SHA-256', bytes);
      sourceHash = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
    }
    return normalizeWorkbook(workbook, base, { ...options, sourceHash });
  }
  const api = Object.freeze({ MAX_FILE_BYTES, MAX_ROWS, SHEETS, HEADERS, ImportError, isoDate, parseDate, normalizeRows, normalizeWorkbook, parseFile });
  root.OrderImport = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
