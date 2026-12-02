(function (root) {
  'use strict';

  const STAGES = Object.freeze([
    { key: 'closed', label: 'ปิดใบสั่ง (CLSD)', rank: 4 },
    { key: 'technical', label: 'เสร็จทางเทคนิค (TECO)', rank: 3 },
    { key: 'released', label: 'อยู่ระหว่างดำเนินการ (REL)', rank: 2 },
    { key: 'created', label: 'สร้างใบสั่ง (CRTD)', rank: 1 },
    { key: 'removed', label: 'ทำเครื่องหมายลบ', rank: 0 },
    { key: 'other', label: 'สถานะอื่น / ไม่ระบุ', rank: 0 }
  ]);
  const byStage = Object.fromEntries(STAGES.map(s => [s.key, s]));
  const tokenSet = row => new Set(getTokens(row && row.systemStatus));

  function getTokens(status) {
    return [...new Set(String(status || '').toUpperCase().trim().split(/[\s,;|]+/).filter(Boolean))];
  }

  function isRemoved(row) {
    const tokens = tokenSet(row);
    return tokens.has('DLFL') || tokens.has('DLT');
  }

  // Completed states have priority when a deletion flag coexists with CLSD/TECO.
  // A deletion flag alone is not evidence that work was completed.
  function classify(row) {
    const tokens = tokenSet(row);
    const key = tokens.has('CLSD') ? 'closed' : tokens.has('TECO') ? 'technical'
      : isRemoved(row) ? 'removed' : tokens.has('REL') ? 'released'
        : tokens.has('CRTD') ? 'created' : 'other';
    return { ...byStage[key] };
  }

  function isoDate(value) {
    if (value == null || value === '') return null;
    const str = String(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
    const date = new Date(str + 'T00:00:00.000Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === str ? str : null;
  }

  function todayBangkok() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }

  function isClosed(row, mode) {
    const tokens = tokenSet(row);
    return tokens.has('CLSD') || (['CLSD_TECO', 'CLSD+TECO', 'TECO_OR_CLSD'].includes(mode) && tokens.has('TECO'));
  }

  function rowsOf(data) { return Array.isArray(data) ? data : (data && data.rows) || []; }
  function selection(ids) { return ids == null ? null : new Set(Array.from(ids, String)); }
  function officeId(row) { return row.office == null ? '__unmapped__' : String(row.office); }
  function isOpen(row) { return !isClosed(row, 'CLSD') && !isRemoved(row); }
  function normalizedYear(value) {
    if (value === 'all' || value === null || value === '') return null;
    const n = Number(value === undefined ? 2026 : value);
    return n >= 2400 ? n - 543 : n;
  }

  function filterRows(data, filters = {}) {
    const chosen = selection(filters.selectedOfficeIds);
    const year = normalizedYear(filters.year);
    const month = filters.month === undefined || filters.month === '' || filters.month === 'all' ? null : Number(filters.month);
    const type = String(filters.type || 'all').toUpperCase();
    const stage = filters.stage || 'all';
    const query = String(filters.search || '').trim().toLocaleLowerCase('th');
    const asOf = isoDate(filters.asOf) || todayBangkok();
    return rowsOf(data).filter(row => {
      if (chosen && !chosen.has(officeId(row))) return false;
      const created = isoDate(row.created);
      if (year != null) {
        const inYear = created && Number(created.slice(0, 4)) === year;
        const carryIn = filters.includeCarryIn && created && Number(created.slice(0, 4)) < year && isOpen(row);
        if (!inYear && !carryIn) return false;
      }
      if (month != null && (!created || Number(created.slice(5, 7)) !== month)) return false;
      if (type !== 'ALL' && String(row.type || '').toUpperCase() !== type) return false;
      if (stage === 'overdue') {
        const due = isoDate(row.due);
        if (!(isOpen(row) && due && due < asOf)) return false;
      } else if (stage === 'open') {
        if (!isOpen(row)) return false;
      } else if (stage === 'flagged') {
        if (!isRemoved(row)) return false;
      } else if (stage !== 'all' && classify(row).key !== stage) return false;
      if (query && ![row.id, row.type, row.description, row.systemStatus, row.userStatus, row.costCenter,
        row.workCenter, row.activity, row.customer, row.po, row.business, row.parent, row.office]
        .some(value => String(value == null ? '' : value).toLocaleLowerCase('th').includes(query))) return false;
      return true;
    });
  }

  function summarize(rows, asOf) {
    const source = rowsOf(rows);
    const referenceDate = isoDate(asOf) || todayBangkok();
    const stages = Object.fromEntries(STAGES.map(s => [s.key, 0]));
    const invalidDateFields = { created: 0, start: 0, due: 0, approved: 0 };
    let open = 0, overdue = 0, noDue = 0, missingDue = 0, removed = 0;
    let actual = 0, plan = 0, actualError = 0, planError = 0;
    let actualMissing = 0, planMissing = 0, invalidDates = 0, oldestOpenDays = null;
    for (const row of source) {
      stages[classify(row).key]++;
      if (isRemoved(row)) removed++;
      let invalid = false;
      for (const field of Object.keys(invalidDateFields)) {
        if (row[field] != null && row[field] !== '' && !isoDate(row[field])) { invalidDateFields[field]++; invalid = true; }
      }
      if (invalid) invalidDates++;
      const due = isoDate(row.due);
      if (!due) missingDue++;
      if (isOpen(row)) {
        open++;
        if (!due) noDue++;
        else if (due < referenceDate) overdue++;
        const created = isoDate(row.created);
        if (created && created <= referenceDate) {
          const age = Math.round((Date.parse(referenceDate + 'T00:00:00Z') - Date.parse(created + 'T00:00:00Z')) / 86400000);
          oldestOpenDays = Math.max(oldestOpenDays == null ? 0 : oldestOpenDays, age);
        }
      }
      // Compensated sums avoid drift when many monetary rows are aggregated.
      if (typeof row.actual === 'number' && Number.isFinite(row.actual)) {
        const adjusted = row.actual - actualError, next = actual + adjusted;
        actualError = (next - actual) - adjusted;
        actual = next;
      } else actualMissing++;
      if (typeof row.plan === 'number' && Number.isFinite(row.plan)) {
        const adjusted = row.plan - planError, next = plan + adjusted;
        planError = (next - plan) - adjusted;
        plan = next;
      } else planMissing++;
    }
    return {
      total: source.length, stages, closed: stages.closed, technical: stages.technical, open, removed,
      overdue, noDue, missingDue, invalidDates, invalidDateFields, actual, plan, actualMissing, planMissing,
      closureRate: source.length ? stages.closed / source.length * 100 : null,
      oldestOpenDays, asOf: referenceDate
    };
  }

  function parentKpis(data, options = {}) {
    const officeList = data.offices || [];
    const chosen = selection(options.selectedOfficeIds);
    const parentNames = (data.parents || [...new Set(officeList.map(o => o.parent).filter(Boolean))])
      .map(p => typeof p === 'string' ? p : p.name || p.parent || p.id);
    const chosenParents = chosen == null ? new Set(parentNames)
      : new Set(officeList.filter(o => chosen.has(String(o.id))).map(o => o.parent).filter(Boolean));
    const scopeStart = isoDate(options.cohortStart) || isoDate(data.kpi && data.kpi.scopeStart) || '2026-01-01';
    const scopeEnd = isoDate(options.cohortEnd) || isoDate(data.kpi && data.kpi.scopeEnd) || '2026-10-31';
    const closureMode = options.closureMode || 'CLSD';
    const targets = (options.targets || (data.kpi && data.kpi.targets) || [87, 89, 91, 93, 95]).map(Number);
    const validRange = scopeStart <= scopeEnd;
    const allRows = rowsOf(data);
    const measured = allRows.filter(r => ['ZW03', 'WZ03'].includes(String(r.type || '').toUpperCase()));
    const cohort = validRange ? measured.filter(r => {
      const created = isoDate(r.created);
      return created && created >= scopeStart && created <= scopeEnd;
    }) : [];
    const parents = parentNames.filter(p => chosenParents.has(p)).map(parent => {
      const population = cohort.filter(r => r.parent === parent);
      const summary = summarize(population, options.asOf);
      // No source exclusion rules were supplied: deletion-flagged records are retained.
      const numerator = population.filter(r => isClosed(r, closureMode)).length;
      const rate = population.length ? numerator / population.length * 100 : null;
      const tier = rate == null ? null : targets.reduce((score, threshold, i) => rate >= threshold ? i + 1 : score, 0);
      return {
        parent, total: population.length, eligible: population.length, numerator,
        closed: summary.closed, technical: summary.technical, open: summary.open, removed: summary.removed,
        overdue: summary.overdue, noDue: summary.noDue, rate, score: tier, tier,
        target: targets[targets.length - 1], gap: rate == null ? null : Math.max(0, targets[targets.length - 1] - rate),
        officeIds: officeList.filter(o => o.parent === parent).map(o => String(o.id)), provisional: true
      };
    });
    const denominator = parents.reduce((sum, p) => sum + p.total, 0);
    const numerator = parents.reduce((sum, p) => sum + p.numerator, 0);
    return {
      parents, total: denominator, numerator, rate: denominator ? numerator / denominator * 100 : null,
      cohortStart: scopeStart, cohortEnd: scopeEnd, closureMode, targets, provisional: true, validRange,
      type: 'ZW03', unmapped: cohort.filter(r => !r.parent).length,
      missingCreated: measured.filter(r => !isoDate(r.created)).length,
      scopeDescription: 'ใบสั่ง ZW03 ที่สร้างในช่วงกำหนด รวมทุกการไฟฟ้าย่อยของการไฟฟ้าหลักที่เลือก',
      notes: [
        'เกณฑ์ 87/89/91/93/95% อ้างอิงปี 2568 ตารางต้นทางยังรอเป้าหมายปี 2569',
        'ใช้ CLSD เป็นการปิดใบสั่งโดยสมมติฐาน และแยก TECO ออกจาก CLSD',
        'ไม่มีรหัสกิจกรรมย่อยหรือข้อยกเว้นที่ระบุชัดเจน จึงรวม ZW03 ทุกกิจกรรมและคงรายการที่มีเครื่องหมายลบ',
        'สถานะเป็นภาพข้อมูลปัจจุบัน ไม่มีวันปิดจริงสำหรับคำนวณผลย้อนหลัง ณ วันใดวันหนึ่ง'
      ]
    };
  }

  function csv(rows) {
    const columns = [
      ['เลขใบสั่ง', 'id'], ['ประเภท', 'type'], ['การไฟฟ้าหลัก', 'parent'], ['รหัสการไฟฟ้า', 'office'],
      ['รายละเอียด', 'description'], ['วันที่สร้าง', 'created'], ['วันเริ่มต้นพื้นฐาน', 'start'],
      ['วันสิ้นสุดพื้นฐาน', 'due'], ['วันอนุมัติตามจริง', 'approved'], ['สถานะระบบ', 'systemStatus'],
      ['สถานะผู้ใช้', 'userStatus'], ['กิจกรรม', 'activity'], ['ศูนย์ต้นทุน', 'costCenter'],
      ['ต้นทุนจริง', 'actual'], ['ต้นทุนแผน', 'plan'], ['ชีตต้นทาง', 'sheet'], ['แถวต้นทาง', 'sourceRow']
    ];
    function cell(value) {
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
      let text = value == null ? '' : String(value);
      if (/^[\s]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
      return '"' + text.replace(/"/g, '""') + '"';
    }
    return '\uFEFF' + [columns.map(c => cell(c[0])).join(','),
      ...rowsOf(rows).map(row => columns.map(c => cell(row[c[1]])).join(','))].join('\r\n');
  }

  const api = { STAGES, getTokens, classify, isRemoved, isClosed, isOpen, isoDate, filterRows, summarize, parentKpis, csv };
  root.OrderEngine = Object.freeze(api);
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
