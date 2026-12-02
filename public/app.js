(() => {
  'use strict';
  const D = window.ORDER_DATA, E = window.OrderEngine;
  const $ = id => document.getElementById(id);
  if (!D || !E) { $('coverageNotice').textContent = 'อ่านข้อมูลไม่สำเร็จ โปรดตรวจว่ามีไฟล์ data/orders.js และ engine.js อยู่ครบ'; return; }
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const n = v => new Intl.NumberFormat('th-TH').format(v);
  const pct = v => v == null ? '—' : Number(v).toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2}) + '%';
  const money = v => v == null ? 'ไม่ระบุ' : Number(v).toLocaleString('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2}) + ' บาท';
  const months = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
  const date = v => E.isoDate(v) ? new Intl.DateTimeFormat('th-TH',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(v+'T00:00:00Z')) : 'ไม่ระบุ';
  const days = (a,b) => a && b ? Math.floor((Date.parse(b+'T00:00:00Z') - Date.parse(a+'T00:00:00Z')) / 86400000) : null;
  const offices = new Map(D.offices.map(o => [o.id,o]));
  const allOfficeIds = [...offices.keys(), ...(D.rows.some(r=>!r.office)?['__unmapped__']:[])];
  const state = {selectedOfficeIds:allOfficeIds.slice(),year:2026,type:'all',stage:'all',month:'all',search:'',includeCarryIn:false,asOf:D.meta.asOf,page:1,pageSize:25,sort:'attention'};
  let filtered = [], toastTimer;
  const byId = new Map(D.rows.map(r=>[r.id,r]));
  const officeName = row => offices.get(row.office)?.name || 'ไม่พบการไฟฟ้า';
  const stageBadge = row => { const s = E.classify(row); return `<span class="badge ${s.key}">${esc(s.label)}</span>`; };
  const fullYearRows = E.filterRows(D,{year:2026});
  const fullSummary = E.summarize(fullYearRows,D.meta.asOf);
  const priorOpen = D.rows.filter(r=>r.created<'2026-01-01' && E.isOpen(r));
  $('asOf').value = state.asOf;
  $('coverageText').textContent = 'ข้อมูลเปิดใบสั่งถึง ' + date(D.meta.latestCreated);
  $('coverageNotice').textContent = `${D.meta.latestCreated && D.meta.latestCreated >= '2026-12-31' ? 'ข้อมูลเปิดใบสั่งถึงสิ้นปี 2569' : 'ข้อมูลยังไม่ครบสิ้นปี 2569'} · สถานะล่าสุดตามไฟล์ที่ได้รับ · วันอ้างอิง ${date(D.meta.asOf)}`;
  $('carryCount').textContent = `(${n(priorOpen.length)} รายการจากข้อมูลตั้งต้น)`;
  $('typeFilter').insertAdjacentHTML('beforeend',[...new Set(D.rows.map(r=>r.type))].sort().map(t=>`<option value="${esc(t)}">${esc(t)}${t==='ZW03'?' · ประเภทวัด KPI':''}</option>`).join(''));
  $('monthFilter').insertAdjacentHTML('beforeend',months.map((m,i)=>`<option value="${i+1}">${m} 2569</option>`).join(''));
  $('stageFilter').insertAdjacentHTML('beforeend',E.STAGES.map(s=>`<option value="${s.key}">${esc(s.label)}</option>`).join('')+'<option value="open">ยังไม่ปิด CLSD</option><option value="overdue">เกินวันสิ้นสุดพื้นฐาน</option><option value="flagged">มีเครื่องหมายลบ</option>');

  function renderOffices() {
    $('officeFilters').innerHTML = D.parents.map((parent,i) => {
      const children = D.offices.filter(o=>o.parent===parent);
      return `<fieldset class="office-group"><legend class="sr-only">${esc(parent)}</legend><label class="office-parent"><input type="checkbox" data-parent="${i}" checked><strong>${esc(parent)}</strong><span class="muted">${children.length}</span></label><div class="office-children">${children.map(o=>`<label class="office-check"><input type="checkbox" data-office="${esc(o.id)}" checked><span>${esc(o.name)}</span></label>`).join('')}</div></fieldset>`;
    }).join('') + (D.rows.some(r=>!r.office)?'<label class="office-check unmapped-check"><input type="checkbox" data-office="__unmapped__" checked><span>ไม่พบการไฟฟ้าในตาราง</span></label>':'');
    syncOffices();
  }
  function syncOffices() {
    const chosen = new Set(state.selectedOfficeIds);
    document.querySelectorAll('[data-office]').forEach(el=>{el.checked=chosen.has(el.dataset.office)});
    document.querySelectorAll('[data-parent]').forEach(el=>{
      const ids=D.offices.filter(o=>o.parent===D.parents[Number(el.dataset.parent)]).map(o=>o.id);
      const count=ids.filter(id=>chosen.has(id)).length;
      el.checked=count===ids.length;el.indeterminate=count>0&&count<ids.length;
    });
    $('officeCount').textContent = `${state.selectedOfficeIds.filter(id=>id!=='__unmapped__').length}/${D.offices.length} แห่ง`;
  }
  function renderMetrics(s) {
    const cards = [
      ['ใบสั่งทั้งหมด',n(s.total),'รายการตามตัวกรอง','all','primary'],
      ['ปิดใบสั่งแล้ว',n(s.closed),`CLSD · ${pct(s.closureRate)} ของทั้งหมด`,'closed',''],
      ['เสร็จทางเทคนิค',n(s.technical),'TECO · ยังไม่เป็น CLSD','technical',''],
      ['ยังไม่ปิด CLSD',n(s.open),`เกินวันสิ้นสุดพื้นฐาน ${n(s.overdue)} รายการ`,'open','warning']
    ];
    $('metrics').innerHTML=cards.map(([label,value,foot,stage,cls])=>`<button class="metric ${cls}" data-stage="${stage}" aria-label="กรอง ${label}"><span class="metric-label">${label}</span><strong class="metric-value">${value}</strong><span class="metric-footer">${foot}</span></button>`).join('');
  }
  function renderCharts(rows,s) {
    $('closureChip').textContent = `CLSD ${pct(s.closureRate)}`;
    $('statusChart').innerHTML = E.STAGES.filter(x=>s.stages[x.key]>0||['closed','technical','released','created'].includes(x.key)).map(stage=>{
      const count=s.stages[stage.key],width=s.total?count/s.total*100:0;
      return `<button class="status-row" data-stage="${stage.key}" aria-label="กรอง ${esc(stage.label)} ${n(count)} รายการ"><span class="status-label">${esc(stage.label)}</span><span class="status-count">${n(count)}</span><span class="bar-track"><span class="bar-fill ${stage.key}" style="width:${width}%"></span></span></button>`;
    }).join('');
    const series=months.map((m,i)=>{const set=rows.filter(r=>r.created?.startsWith(`2026-${String(i+1).padStart(2,'0')}`));return {month:m,summary:E.summarize(set,state.asOf)}});
    const max=Math.max(1,...series.map(x=>x.summary.total));
    $('monthlyChart').innerHTML=series.map(({month,summary:t},i)=>{
      const covered=i+1<=Number(D.meta.latestCreated.slice(5,7));
      return `<button class="month-col ${!covered?'no-data':''}" data-month="${i+1}" title="${month} ${covered?n(t.total)+' รายการ':'ยังไม่มีข้อมูลในไฟล์'}" aria-label="กรองเดือน ${month} ${covered?n(t.total)+' รายการ':'ยังไม่มีข้อมูล'}"><span class="month-value">${covered?n(t.total):'—'}</span><span class="column-area"><span class="column-stack" style="height:${t.total/max*100}%"><span class="column-fill open" style="flex:${Math.max(0,t.total-t.closed-t.technical)}"></span><span class="column-fill technical" style="flex:${t.technical}"></span><span class="column-fill closed" style="flex:${t.closed}"></span></span></span><span class="month-label">${month}</span></button>`;
    }).join('');
    const typeGroups=[...new Set(rows.map(r=>r.type))].map(type=>({type,s:E.summarize(rows.filter(r=>r.type===type),state.asOf)}));
    const mostOpen=typeGroups.slice().sort((a,b)=>b.s.open-a.s.open)[0];
    const insightData=[
      ['งานเสร็จที่รอปิดใบสั่ง',`${n(s.technical)} รายการ`,'อยู่สถานะ TECO ยังไม่พบ CLSD'],
      ['งานที่ควรเร่งติดตาม',`${n(s.overdue)} รายการ`,`ยังไม่ปิดและเลยวันสิ้นสุดพื้นฐาน · ไม่ระบุวัน ${n(s.noDue)} รายการ`],
      ['ประเภทที่ยังไม่ปิดมากที่สุด',mostOpen&&mostOpen.s.open?`${esc(mostOpen.type)} · ${n(mostOpen.s.open)} รายการ`:'ไม่มีงานค้างตามตัวกรอง',`อายุจากวันเปิดของงานที่ยังไม่ปิด สูงสุด ${s.oldestOpenDays==null?'—':n(s.oldestOpenDays)} วัน`]
    ];
    $('insights').innerHTML=insightData.map(([title,value,body])=>`<div class="insight"><div class="insight-body"><span class="insight-label">${title}</span><strong>${value}</strong><p>${body}</p></div></div>`).join('');
    $('typeTableBody').innerHTML=typeGroups.length?typeGroups.map(({type,s:t})=>`<tr><td><button class="order-link" data-type="${esc(type)}">${esc(type)}</button>${type==='ZW03'?'<span class="type-note">KPI อ้างอิง</span>':''}</td><td class="num">${n(t.total)}</td><td class="num">${n(t.closed)}</td><td class="num">${n(t.technical)}</td><td class="num">${n(t.total-t.closed-t.technical)}</td><td class="num">${pct(t.closureRate)}</td><td><div class="bar-track"><span class="bar-fill closed" style="width:${t.closureRate||0}%"></span></div></td></tr>`).join(''):'<tr><td colspan="7" class="empty">ไม่พบข้อมูลตามตัวกรอง</td></tr>';
  }
  function renderKpi() {
    const k=E.parentKpis(D,{selectedOfficeIds:state.selectedOfficeIds,cohortStart:'2026-01-01',cohortEnd:$('kpiScope').value==='oct'?'2026-10-31':'2026-12-31',closureMode:$('closureMode').value,asOf:state.asOf});
    $('kpiCards').innerHTML=k.parents.length?k.parents.map(p=>`<article class="kpi-card"><div class="kpi-card-head"><h3>${esc(p.parent)}</h3><span class="chip">ZW03</span></div><div class="kpi-value">${pct(p.rate)}</div><p class="kpi-ratio">${n(p.numerator)} / ${n(p.total)} ใบสั่ง</p><div class="progress-track"><span class="progress-fill" style="width:${p.rate||0}%"></span><span class="target-marker" style="left:${p.target}%" title="เกณฑ์อ้างอิงระดับ 5 = ${p.target}%"></span></div><div class="kpi-target"><span>เกณฑ์เดิมระดับ 5 ≥ ${p.target}%</span><strong>${p.rate==null?'ไม่มีข้อมูล':`ระดับเทียบเกณฑ์ ${p.score}`}</strong></div><dl class="kpi-meta"><div><dt>ปิด CLSD</dt><dd>${n(p.closed)}</dd></div><div><dt>TECO</dt><dd>${n(p.technical)}</dd></div><div><dt>REL / อื่น ๆ</dt><dd>${n(Math.max(0,p.total-p.closed-p.technical))}</dd></div></dl><p class="kpi-scope-note">รวมการไฟฟ้าในกลุ่ม ${p.officeIds.length} แห่ง</p></article>`).join(''):'<div class="empty">เลือกการไฟฟ้าอย่างน้อย 1 แห่ง เพื่อแสดง KPI ของกลุ่มหลัก</div>';
    $('kpiFootnote').textContent=`ฐาน KPI ${n(k.total)} ใบสั่ง · อัตรารวมถ่วงตามจำนวน ${pct(k.rate)} · ใช้ ZW03 ทุกกิจกรรมในช่วงที่เลือก เนื่องจากยังไม่มีตารางรหัสกิจกรรมที่เข้าข่าย · ไม่มีวันที่ปิดจริงเพื่อคำนวณผลย้อนหลัง ณ สิ้นงวด`;
  }
  function sortedRows() {
    const rows=filtered.slice();
    if(state.sort==='id')return rows.sort((a,b)=>a.id.localeCompare(b.id,'en',{numeric:true}));
    if(state.sort==='oldest')return rows.sort((a,b)=>(a.created||'').localeCompare(b.created||''));
    if(state.sort==='newest')return rows.sort((a,b)=>(b.created||'').localeCompare(a.created||''));
    return rows.sort((a,b)=>{
      const priority=r=>E.isOpen(r)?(r.due&&r.due<state.asOf?0:1):2;
      return priority(a)-priority(b)||(a.created||'').localeCompare(b.created||'')||a.id.localeCompare(b.id);
    });
  }
  function renderTable() {
    const rows=sortedRows(),pages=Math.max(1,Math.ceil(rows.length/state.pageSize));state.page=Math.min(state.page,pages);
    const start=(state.page-1)*state.pageSize,subset=rows.slice(start,start+state.pageSize);
    $('ordersBody').innerHTML=subset.length?subset.map(r=>{
      const age=days(r.created,state.asOf),overdue=E.isOpen(r)&&r.due&&r.due<state.asOf;
      return `<tr><td class="order-cell"><button class="order-link" data-order="${esc(r.id)}">${esc(r.id)}</button><span class="order-description" title="${esc(r.description)}">${esc(r.description)||'ไม่ระบุรายละเอียด'}</span>${r.created<'2026-01-01'?'<span class="type-note">ยกมาจากปีก่อน</span>':''}</td><td><span class="type-code">${esc(r.type)}</span></td><td>${esc(officeName(r))}</td><td class="nowrap">${date(r.created)}</td><td class="num nowrap">${age==null||age<0?'—':n(age)+' วัน'}</td><td class="raw-status"><span title="${esc(r.systemStatus)}">${esc(r.systemStatus)||'ไม่ระบุ'}</span></td><td>${stageBadge(r)}</td><td class="nowrap ${overdue?'overdue-text':''}">${date(r.due)}${overdue?'<span class="due-note">เกินวันพื้นฐาน</span>':''}</td></tr>`;
    }).join(''):'<tr><td colspan="8" class="empty"><strong>ไม่พบใบสั่งตามเงื่อนไขที่เลือก</strong><p>ปรับตัวกรองหรือกดรีเซ็ตเพื่อกลับไปดูภาพรวม</p></td></tr>';
    $('tableSummary').textContent=`${n(rows.length)} รายการตามตัวกรอง · อายุคือจำนวนวันจากวันเปิดถึงวันอ้างอิง ไม่ใช่ระยะเวลาปิดงาน`;
    $('pageInfo').textContent=rows.length?`${n(start+1)}–${n(Math.min(start+state.pageSize,rows.length))} จาก ${n(rows.length)} รายการ`:'0 รายการ';
    $('pageNumber').textContent=`${state.page} / ${pages}`;$('prevPage').disabled=state.page<=1;$('nextPage').disabled=state.page>=pages;
    $('exportButton').disabled=rows.length===0;
  }
  function render() {
    syncOffices();filtered=E.filterRows(D,state);
    // Include office display names in search while keeping the same cohort and filters.
    if(state.search){const q=state.search.toLocaleLowerCase('th');const base=E.filterRows(D,{...state,search:''});const seen=new Set(filtered.map(r=>r.id));for(const r of base)if(!seen.has(r.id)&&officeName(r).toLocaleLowerCase('th').includes(q))filtered.push(r)}
    const s=E.summarize(filtered,state.asOf);renderMetrics(s);renderCharts(filtered,s);renderKpi();renderTable();
  }
  function showDetail(id) {
    const r=byId.get(id);if(!r)return;
    $('detailTitle').textContent=r.id;
    const fields=[['ประเภท',r.type],['การไฟฟ้า',officeName(r)],['การไฟฟ้าหลัก',r.parent||'ไม่พบในตาราง'],['วันที่สร้าง',date(r.created)],['วันเริ่มต้นพื้นฐาน',date(r.start)],['วันสิ้นสุดพื้นฐาน',date(r.due)],['วันอนุมัติตามจริง',date(r.approved)],['รหัสกิจกรรม',r.activity],['ศูนย์ต้นทุนรับผิดชอบ',r.costCenter],['กลุ่มธุรกิจ',r.business],['ศูนย์งาน',r.workCenter],['สถานะผู้ใช้',r.userStatus],['ต้นทุนจริง',money(r.actual)],['ต้นทุนตามแผน',money(r.plan)],['ใบสั่งซื้อ',r.po],['ผู้สร้าง',r.createdBy]];
    $('detailContent').innerHTML=`<div class="detail-description">${esc(r.description)}</div><p>${stageBadge(r)}</p><div class="raw-status detail-span">สถานะระบบต้นฉบับ<br><strong>${esc(r.systemStatus)}</strong></div><dl class="detail-grid">${fields.map(([key,value])=>`<div class="detail-field"><dt>${esc(key)}</dt><dd>${esc(value)||'ไม่ระบุ'}</dd></div>`).join('')}</dl><p class="source-line">ต้นทาง: ใบสั่ง69.xlsx · ${esc(r.sheet)} · แถว ${n(r.sourceRow)}</p><p class="chart-footnote">วันอนุมัติไม่ใช่วันที่ปิดใบสั่ง และสถานะในไฟล์ไม่ใช่ประวัติย้อนหลัง</p>`;
    $('detailDialog').showModal();
  }
  function methodContent() {
    $('methodContent').innerHTML=`<h3>ขอบเขตข้อมูล</h3><p>ใบสั่ง69.xlsx ทั้ง 8 ชีต มี ${n(D.meta.sourceRecordCount)} รายการ โดยสร้างในปี 2569 จำนวน ${n(fullSummary.total)} รายการ ใช้คอลัมน์ “สร้างเมื่อ” กำหนดปีและเดือน ข้อมูลเปิดใบสั่งล่าสุด ${date(D.meta.latestCreated)} ใบสั่งปีก่อน ${n(D.rows.filter(r=>r.created && r.created<'2026-01-01').length)} รายการแยกออกจากค่าเริ่มต้น และเลือกดูเฉพาะที่ยังไม่ปิดได้</p><p>สถานะเป็นภาพล่าสุดตามไฟล์ที่ได้รับ ไม่มีประวัติหรือวันที่ปิดจริง การเปลี่ยนวันอ้างอิงมีผลต่ออายุจากวันเปิดและการเลยวันสิ้นสุดพื้นฐานเท่านั้น</p><h3>การจัดกลุ่มสถานะ</h3><table class="method-table"><thead><tr><th>สถานะ</th><th>ความหมายที่ใช้ในรายงาน</th></tr></thead><tbody><tr><td>CLSD</td><td>ปิดใบสั่งแล้ว ใช้เป็นตัวเศษเริ่มต้น</td></tr><tr><td>TECO</td><td>เสร็จทางเทคนิค ยังแยกจาก CLSD</td></tr><tr><td>REL</td><td>ปล่อยใบสั่ง / อยู่ระหว่างดำเนินการ</td></tr><tr><td>CRTD</td><td>สร้างใบสั่ง</td></tr><tr><td>DLFL / DLT</td><td>มีเครื่องหมายลบ เก็บไว้ตามต้นทางและรายงานแยก ไม่ถือว่าปิดงานเอง</td></tr></tbody></table><p>ตรวจรหัสเป็นคำเต็ม โดยใช้ CLSD ก่อน TECO ก่อนสถานะลบ ก่อน REL และ CRTD เพื่อไม่ให้นับใบสั่งซ้ำหลายขั้นตอน “ยังไม่ปิด” รวม TECO, REL, CRTD และสถานะอื่นที่ไม่มีเครื่องหมายลบ</p><h3>สูตร KPI ที่ใช้ชั่วคราว</h3><p><strong>จำนวน ZW03 ที่มี CLSD ÷ จำนวน ZW03 ที่สร้างในช่วงคำนวณ × 100</strong></p><p>ชื่อชีตจริงคือ zw03 และประเภท ZW03 (ในคำขอระบุ WZ03) ช่วงเริ่มต้นใช้ 1 ม.ค.–31 ต.ค. 2569 โดยนำช่วงเดือนเดิมในเกณฑ์ปี 2568 มาประยุกต์ สามารถเลือกเต็มปีหรือทดลองรวม TECO ได้โดยต้องอ่านนิยามที่เลือกประกอบ</p><p>เลือกการไฟฟ้าย่อยใด ๆ จะเปิดแสดง KPI ของการไฟฟ้าหลักนั้น โดยรวมทุกหน่วยงานในกลุ่ม ไม่ใช้เฉพาะหน่วยงานย่อยที่ติ๊ก ตัวกรองประเภท เดือน สถานะ ค้นหา และใบสั่งยกมาไม่มีผลต่อฐาน KPI อัตรารวมคำนวณจากผลรวมตัวเศษหารผลรวมตัวส่วน</p><table class="method-table"><thead><tr><th>ระดับเทียบเกณฑ์เดิม</th><th>ร้อยละขั้นต่ำ</th></tr></thead><tbody>${D.kpi.targets.map((t,i)=>`<tr><td>${i+1}</td><td>${t}%</td></tr>`).join('')}</tbody></table><p>ระดับที่แสดงเป็นระดับสูงสุดที่ถึงเกณฑ์ หากต่ำกว่า 87% แสดงระดับ 0 ไม่มีการประมาณคะแนนระหว่างระดับ และยังไม่ใช่คะแนนรับรองปี 2569</p><h3>ข้อจำกัดที่ต้องยืนยัน</h3><ul>${D.meta.limitations.map(t=>`<li>${esc(t)}</li>`).join('')}</ul><h3>ตารางจับคู่การไฟฟ้า</h3><p>ใช้ศูนย์ต้นทุนรับผิดชอบ 7 ตัวแรก จับคู่ Data.xlsx ชีต Data!A2:E15 รวม ${D.offices.length} แห่ง ใต้ 3 การไฟฟ้าหลัก ไม่เดาสังกัดจากกลุ่มธุรกิจ พบ ${n(D.rows.filter(r=>!r.office).length)} ใบสั่งที่ไม่ตรงตาราง และคงไว้ในกลุ่ม “ไม่พบการไฟฟ้าในตาราง”</p><h3>ตำแหน่งอ้างอิง</h3><p>Data.xlsx · KPI!B3:C3 และ Data!A1:E15<br>ใบสั่ง69.xlsx · ${D.meta.sourceSheets.map(s=>`${esc(s.name)}!${esc(s.sourceRange)}`).join(', ')}</p><p class="chart-footnote">วันที่อ้างอิงชุดข้อมูล: ${date(D.meta.asOf)} · ไฟล์ต้นฉบับไม่ได้ถูกแก้ไข · เว็บแสดงข้อมูลชุดล่าสุดที่ผู้ดูแลนำเข้า โดยผู้เข้าชมทุกคนเห็นข้อมูลส่วนกลางชุดเดียวกัน ไม่เชื่อม SAP อัตโนมัติ</p>`;
  }
  function toast(text){clearTimeout(toastTimer);$('toast').textContent=text;$('toast').hidden=false;toastTimer=setTimeout(()=>{$('toast').hidden=true},3500)}
  $('officeFilters').addEventListener('change',event=>{
    const el=event.target;if(el.dataset.parent!=null){const ids=D.offices.filter(o=>o.parent===D.parents[Number(el.dataset.parent)]).map(o=>o.id);state.selectedOfficeIds=el.checked?[...new Set([...state.selectedOfficeIds,...ids])]:state.selectedOfficeIds.filter(id=>!ids.includes(id))}
    else if(el.dataset.office){state.selectedOfficeIds=el.checked?[...new Set([...state.selectedOfficeIds,el.dataset.office])]:state.selectedOfficeIds.filter(id=>id!==el.dataset.office)}state.page=1;render();
  });
  $('selectAll').onclick=()=>{state.selectedOfficeIds=allOfficeIds.slice();state.page=1;render()};
  $('selectNone').onclick=()=>{state.selectedOfficeIds=[];state.page=1;render()};
  for(const [id,key] of [['typeFilter','type'],['monthFilter','month'],['stageFilter','stage'],['asOf','asOf']])$(id).onchange=()=>{if(id==='asOf'&&!E.isoDate($(id).value)){$(id).value=state.asOf;toast('กรุณาระบุวันที่อ้างอิงให้ครบ');return}state[key]=$(id).value;state.page=1;render()};
  $('carryIn').onchange=()=>{state.includeCarryIn=$('carryIn').checked;state.page=1;render()};
  let searchTimer;$('searchInput').oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>{state.search=$('searchInput').value;state.page=1;render()},200)};
  $('sortOrder').onchange=()=>{state.sort=$('sortOrder').value;state.page=1;renderTable()};
  $('pageSize').onchange=()=>{state.pageSize=Number($('pageSize').value);state.page=1;renderTable()};
  $('prevPage').onclick=()=>{state.page--;renderTable()};$('nextPage').onclick=()=>{state.page++;renderTable()};
  $('kpiScope').onchange=renderKpi;$('closureMode').onchange=renderKpi;
  $('resetFilters').onclick=()=>{Object.assign(state,{selectedOfficeIds:allOfficeIds.slice(),type:'all',stage:'all',month:'all',search:'',includeCarryIn:false,asOf:D.meta.asOf,page:1});for(const id of ['typeFilter','stageFilter','monthFilter'])$(id).value='all';$('searchInput').value='';$('carryIn').checked=false;$('asOf').value=state.asOf;render();toast('รีเซ็ตตัวกรองภาพรวมแล้ว')};
  document.addEventListener('click',event=>{
    const target=event.target.closest('[data-stage],[data-month],[data-type],[data-order]');if(!target)return;
    if(target.dataset.order){showDetail(target.dataset.order);return}
    if(target.dataset.stage){state.stage=state.stage===target.dataset.stage?'all':target.dataset.stage;$('stageFilter').value=state.stage}
    if(target.dataset.month){state.month=String(state.month)===target.dataset.month?'all':target.dataset.month;$('monthFilter').value=state.month}
    if(target.dataset.type){state.type=state.type===target.dataset.type?'all':target.dataset.type;$('typeFilter').value=state.type}state.page=1;render();
  });
  $('exportButton').onclick=()=>{
    const blob=new Blob([E.csv(sortedRows())],{type:'text/csv;charset=utf-8'});const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=`PEA-NAN-orders-2569-${state.asOf}.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast(`ส่งออก ${n(filtered.length)} รายการตามตัวกรองแล้ว`);
  };
  $('printButton').onclick=()=>window.print();
  document.querySelectorAll('.method-open').forEach(el=>el.onclick=()=>$('methodDialog').showModal());
  document.querySelectorAll('.dialog-close').forEach(el=>el.onclick=()=>el.closest('dialog').close());
  document.querySelectorAll('dialog').forEach(el=>el.addEventListener('click',event=>{if(event.target===el){const rect=el.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)el.close()}}));
  document.querySelector('.mobile-filter').onclick=()=>document.body.classList.add('filters-open');
  document.querySelector('.sidebar-close').onclick=()=>document.body.classList.remove('filters-open');$('filterBackdrop').onclick=()=>document.body.classList.remove('filters-open');
  document.querySelectorAll('.nav-link').forEach(el=>el.addEventListener('click',()=>{document.querySelectorAll('.nav-link').forEach(x=>x.classList.toggle('active',x===el));document.body.classList.remove('filters-open')}));
  renderOffices();methodContent();render();
})();
