(() => {
  'use strict';
  const button = document.getElementById('importButton');
  const dialog = document.getElementById('importDialog');
  const content = document.getElementById('importContent');
  if (!button || !dialog || !content) return;
  const store = window.OrderDataStore;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const format = value => Number(value || 0).toLocaleString('th-TH');
  const formatDate = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? new Intl.DateTimeFormat('th-TH', {day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(value + 'T00:00:00Z')) : 'ไม่ระบุ';
  const initialDate = () => {
    const parts = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
    const dateParts = Object.fromEntries(parts.map(part=>[part.type,part.value]));
    return `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
  };
  const DRIVE_FOLDER_URL = 'https://drive.google.com/drive/folders/10GVTrzEPG2EaNrsEKVbEKwrWyrhluE4u';
  const state = {file:null,preview:null,sourceHash:null,error:'',busy:false,saving:false,queued:false,asOf:initialDate(),revision:null,generation:0,worker:null};
  let workerUrl = null;

  function safeLink(value) {
    try { const url = new URL(value,location.href); return ['https:','http:'].includes(url.protocol) ? url.href : '#'; }
    catch { return '#'; }
  }
  function driveLink(value) {
    try { const url=new URL(value);return url.protocol==='https:'&&['drive.google.com','docs.google.com'].includes(url.hostname)?url.href:null; }
    catch{return null;}
  }
  function activeSession() { return store?.session || {}; }
  function errorText(error) {
    const code = error?.code || error?.data?.code;
    if (error?.status === 409 || ['REVISION_CONFLICT','CONFLICT','STALE_REVISION'].includes(code)) return 'มีผู้เผยแพร่ข้อมูลชุดใหม่ระหว่างตรวจไฟล์ กรุณาโหลดหน้าเว็บใหม่แล้วตรวจไฟล์อีกครั้ง เพื่อไม่ทับข้อมูลล่าสุด';
    if (error?.status === 401 || code === 'UNAUTHENTICATED') return 'กรุณาเข้าสู่ระบบด้วยบัญชีผู้ดูแลก่อนอัปเดตข้อมูลส่วนกลาง';
    if (error?.status === 403 || ['FORBIDDEN','NOT_AUTHORIZED'].includes(code)) return 'บัญชีนี้ไม่มีสิทธิ์อัปเดตข้อมูลส่วนกลาง สามารถเปิดดู Dashboard ได้ตามปกติ';
    if (error?.status === 413 || code === 'PAYLOAD_TOO_LARGE') return 'ข้อมูลหลังอ่านไฟล์มีขนาดเกินที่ระบบรับได้ กรุณาตรวจไฟล์หรือแจ้งผู้ดูแล';
    return error?.message || 'ตรวจไฟล์ไม่สำเร็จ กรุณาลองอีกครั้ง';
  }
  function clearWorker() {
    if (state.worker) { state.worker.terminate(); state.worker = null; }
    if (workerUrl) { URL.revokeObjectURL(workerUrl); workerUrl = null; }
  }
  function discard() {
    state.generation++;
    clearWorker();
    Object.assign(state,{file:null,preview:null,sourceHash:null,error:'',busy:false,saving:false,queued:false,asOf:initialDate(),revision:store?.revision ?? 'seed'});
    if(store)store.importBusy=false;
  }
  function summaryFrom(preview) {
    const rows = preview.data.rows;
    const current = rows.filter(row => row.created?.startsWith('2026-'));
    const tokens = row => new Set(String(row.systemStatus || '').split(/\s+/));
    let closed = 0,technical = 0;
    for (const row of current) { const set=tokens(row); if(set.has('CLSD'))closed++;else if(set.has('TECO'))technical++; }
    return {total:rows.length,current:current.length,prior:rows.length-current.length,closed,technical,unmapped:rows.filter(row=>!row.office).length,latest:preview.data.meta?.latestCreated};
  }
  function sessionMarkup() {
    const session = activeSession();
    if (session.canPublish) return `<div class="import-access authorized"><span class="import-access-label">ผู้ดูแลข้อมูล</span><p>${esc(session.displayName || 'เข้าสู่ระบบแล้ว')} สามารถส่งไฟล์เข้า Google Drive เพื่ออัปเดตข้อมูลที่ผู้เข้าชมทุกคนเห็น</p></div>`;
    const signIn = safeLink(session.signInUrl || store?.apiPath?.('/signin-with-chatgpt?return_to=%2F%23import') || '/signin-with-chatgpt?return_to=%2F%23import');
    return `<div class="import-access"><div><span class="import-access-label">${session.authenticated ? 'สิทธิ์เข้าชม' : 'เปิดดูได้โดยไม่ต้องเข้าสู่ระบบ'}</span><p>เลือกไฟล์เพื่อตรวจสอบได้ การเผยแพร่ข้อมูลส่วนกลางใช้บัญชีผู้ดูแล</p></div>${session.authenticated ? '' : `<a class="button import-signin" href="${esc(signIn)}" target="_top">เข้าสู่ระบบผู้ดูแล</a>`}</div>`;
  }
  function warningMarkup(preview,summary) {
    const supplied = preview.summary?.warnings || [];
    const warnings = supplied.map(value => typeof value === 'string' ? value : value?.message || '').filter(Boolean);
    if (summary.unmapped && !warnings.some(text=>/การไฟฟ้า|สังกัด|ศูนย์ต้นทุน/.test(text))) warnings.push(`พบ ${format(summary.unmapped)} ใบสั่งที่ศูนย์ต้นทุนไม่ตรงฐาน Data จัดไว้ในกลุ่มไม่พบการไฟฟ้า`);
    if (summary.latest && summary.latest < '2026-12-31' && !warnings.some(text=>/ครบปี|สิ้นปี|ครอบคลุม/.test(text))) warnings.push(`ข้อมูลเปิดใบสั่งถึง ${formatDate(summary.latest)} ยังไม่ครบสิ้นปี 2569`);
    if (!warnings.length) return '';
    return `<div class="import-warnings"><h3>ข้อสังเกตจากไฟล์</h3><ul>${warnings.slice(0,15).map(text=>`<li>${esc(text)}</li>`).join('')}</ul>${warnings.length>15?`<p>และอีก ${format(warnings.length-15)} ข้อสังเกต</p>`:''}</div>`;
  }
  function render() {
    if(store)store.importBusy=state.busy;
    const hasPreview=!!state.preview;
    const summary=hasPreview?summaryFrom(state.preview):null;
    const canPublish=!!activeSession().canPublish;
    const closeButtons=dialog.querySelectorAll('.dialog-close');
    closeButtons.forEach(el=>{el.disabled=state.saving});
    if(state.queued){
      content.innerHTML=`<div class="import-queued" role="status"><div class="import-queued-mark" aria-hidden="true">✓</div><h3>รับไฟล์แล้ว รอเก็บลง Google Drive<br>และอัปเดต Dashboard</h3><p>ระบบจะจัดเก็บไฟล์และตรวจข้อมูลล่าสุดในรอบซิงก์ถัดไป ข้อมูลเดิมยังแสดงจนกว่าไฟล์จะเก็บลง Drive และตรวจผ่านเรียบร้อย</p><p class="import-small">สามารถปิดหน้าต่างนี้ได้ เมื่อมีข้อมูลชุดใหม่ หน้า Dashboard จะโหลดข้อมูลให้อัตโนมัติ</p><a class="button import-folder-link" href="${DRIVE_FOLDER_URL}" target="_blank" rel="noopener noreferrer">เปิดโฟลเดอร์ Google Drive</a><div class="import-queued-actions"><button type="button" class="button button-primary" id="importQueuedClose">กลับไปดู Dashboard</button></div></div>`;
      document.getElementById('importQueuedClose').onclick=()=>dialog.close();
      return;
    }
    const currentDrive=store?.current?.meta?.driveSource;
    const currentDriveUrl=driveLink(currentDrive?.url);
    content.innerHTML=`
      <div class="import-intro"><p>ส่งไฟล์รูปแบบเดียวกับ <strong>ใบสั่ง69.xlsx</strong> ระบบตรวจครบ 8 ชีตและเก็บต้นฉบับลง Google Drive ก่อนอัปเดต Dashboard</p><p class="import-small">ใช้ฐานการไฟฟ้าจาก Data เดิม และเกณฑ์ KPI ปี 2568 ต่อไป</p><div class="import-drive-links"><a href="${DRIVE_FOLDER_URL}" target="_blank" rel="noopener noreferrer">โฟลเดอร์เก็บไฟล์ใบสั่ง</a>${currentDriveUrl?`<a href="${esc(currentDriveUrl)}" target="_blank" rel="noopener noreferrer">ไฟล์ที่กำลังแสดง: ${esc(currentDrive.name||'เปิดใน Google Drive')}</a>`:''}</div></div>
      ${sessionMarkup()}
      <div class="import-form-grid">
        <div class="import-field"><label for="importAsOf">วันที่อ้างอิงข้อมูลชุดใหม่</label><input type="date" id="importAsOf" value="${esc(state.asOf)}" min="2026-01-01" ${state.busy?'disabled':''}><p class="import-small">ใช้คำนวณอายุจากวันเปิดและงานเกินวันสิ้นสุดพื้นฐาน</p></div>
        <div class="import-file-meta"><span>ข้อมูลที่กำลังแสดง</span><strong>${formatDate(store?.current?.meta?.asOf || window.ORDER_DATA?.meta?.asOf)}</strong><small>${state.revision==='seed'?'ชุดข้อมูลตั้งต้น':'ข้อมูลส่วนกลางล่าสุด'}</small></div>
      </div>
      <div class="import-dropzone ${state.busy?'is-busy':''}" id="importDropzone">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l4 4v14H7zM14 3v5h5M9 14h6M9 17h6"/></svg>
        <strong>${state.file?esc(state.file.name):'เลือกหรือลากไฟล์ใบสั่งมาวาง'}</strong>
        <span>${state.file?`${(state.file.size/1024/1024).toLocaleString('th-TH',{maximumFractionDigits:2})} MB`:'รองรับ .xlsx ขนาดไม่เกิน 40 MB'}</span>
        <label class="button import-file-button">${state.file?'เปลี่ยนไฟล์':'เลือกไฟล์ Excel'}<input type="file" id="importFile" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" aria-label="เลือกไฟล์ใบสั่ง Excel" ${state.busy?'disabled':''}></label>
      </div>
      ${state.error?`<div class="import-error" role="alert"><strong>ยังไม่สามารถอัปเดตข้อมูล</strong><p>${esc(state.error)}</p></div>`:''}
      <div id="importLiveStatus" class="import-status" role="status" aria-live="polite">${state.saving?'กำลังส่งไฟล์เข้าคิวเก็บลง Google Drive…':state.busy?'กำลังอ่านและตรวจสอบข้อมูล กรุณารอสักครู่…':hasPreview?'ตรวจสอบไฟล์แล้ว กรุณาดูยอดสรุปก่อนยืนยัน':state.file?'กดตรวจสอบไฟล์เพื่อดูยอดก่อนอัปเดต':''}</div>
      ${hasPreview?`<section class="import-preview" aria-label="ผลตรวจไฟล์ก่อนอัปเดต"><div class="import-preview-head"><h3>ผลตรวจไฟล์</h3><span>ครบ 8 ชีต</span></div><div class="import-preview-metrics"><div><span>ใบสั่งทั้งหมด</span><strong>${format(summary.total)}</strong></div><div><span>เปิดปี 2569</span><strong>${format(summary.current)}</strong></div><div><span>ปิด CLSD ปี 2569</span><strong>${format(summary.closed)}</strong></div><div><span>TECO ปี 2569</span><strong>${format(summary.technical)}</strong></div></div><dl class="import-preview-detail"><div><dt>ข้อมูลเปิดใบสั่งล่าสุด</dt><dd>${formatDate(summary.latest)}</dd></div><div><dt>ใบสั่งปีก่อนในไฟล์</dt><dd>${format(summary.prior)} รายการ</dd></div><div><dt>วันที่อ้างอิงชุดใหม่</dt><dd>${formatDate(state.asOf)}</dd></div><div><dt>ศูนย์ต้นทุนไม่ตรง Data</dt><dd>${format(summary.unmapped)} รายการ</dd></div></dl>${warningMarkup(state.preview,summary)}<p class="import-replace-note">เมื่อยืนยัน ระบบจะเข้าคิวเก็บไฟล์ลง Google Drive แล้วอัปเดต Dashboard จากไฟล์ล่าสุดที่ตรวจผ่านในรอบซิงก์ถัดไป ข้อมูลเดิมยังแสดงระหว่างรอดำเนินการ</p></section>`:''}
      <div class="import-footer"><p>${hasPreview?'การตรวจไฟล์ยังไม่เปลี่ยนข้อมูลที่เผยแพร่':'ข้อมูลชุดเดิมยังคงแสดงจนกว่าจะตรวจและยืนยันสำเร็จ'}</p><div><button type="button" class="button" id="importCancel" ${state.saving?'disabled':''}>${state.busy&&!state.saving?'ยกเลิกการอ่านไฟล์':'ปิด'}</button>${!hasPreview?`<button type="button" class="button button-primary" id="importValidate" ${!state.file||state.busy?'disabled':''}>ตรวจสอบไฟล์</button>`:`<button type="button" class="button button-primary" id="importPublish" ${!canPublish||state.busy?'disabled':''}>ยืนยันอัปเดตข้อมูลส่วนกลาง</button>`}</div></div>`;
    document.getElementById('importFile').onchange=event=>selectFile(event.target.files?.[0]);
    document.getElementById('importAsOf').onchange=event=>{
      state.asOf=event.target.value;state.preview=null;state.sourceHash=null;state.error='';render();
    };
    document.getElementById('importCancel').onclick=()=>{
      if(state.saving)return;
      if(state.busy){state.generation++;clearWorker();state.busy=false;state.preview=null;state.error='';render();return;}
      dialog.close();
    };
    document.getElementById('importValidate')?.addEventListener('click',validate);
    document.getElementById('importPublish')?.addEventListener('click',publish);
    const dropzone=document.getElementById('importDropzone');
    dropzone.addEventListener('dragover',event=>{event.preventDefault();if(!state.busy)dropzone.classList.add('is-dragging')});
    dropzone.addEventListener('dragleave',()=>dropzone.classList.remove('is-dragging'));
    dropzone.addEventListener('drop',event=>{event.preventDefault();dropzone.classList.remove('is-dragging');if(state.busy)return;const files=event.dataTransfer?.files;if(files?.length!==1){state.error='กรุณาเลือกไฟล์ใบสั่งครั้งละ 1 ไฟล์';render();return;}selectFile(files[0]);});
  }
  function selectFile(file) {
    if(!file||state.busy)return;
    state.generation++;clearWorker();state.file=null;state.preview=null;state.sourceHash=null;state.error='';
    if(!/\.xlsx$/i.test(file.name))state.error='กรุณาเลือกไฟล์ .xlsx ที่มีรูปแบบเดียวกับใบสั่ง69.xlsx';
    else if(!file.size)state.error='ไฟล์ว่าง กรุณาเลือกไฟล์ใบสั่งที่มีข้อมูล';
    else if(file.size>40*1024*1024)state.error='ไฟล์มีขนาดเกิน 40 MB กรุณาตรวจไฟล์ก่อนนำเข้า';
    else state.file=file;
    render();
  }
  async function parseInWorker(buffer,base,options) {
    if(!window.Worker||location.protocol==='file:')return window.OrderImport.parseFile(buffer,base,options);
    const xlsxUrl=new URL('assets/xlsx.full.min.js',document.baseURI).href;
    const parserUrl=new URL('import-parser.js',document.baseURI).href;
    const source=`importScripts(${JSON.stringify(xlsxUrl)},${JSON.stringify(parserUrl)});self.onmessage=async function(event){try{const result=await self.OrderImport.parseFile(event.data.buffer,event.data.base,event.data.options);self.postMessage({ok:true,result:result});}catch(error){self.postMessage({ok:false,error:{message:error.message,code:error.code,details:error.details}});}};`;
    workerUrl=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
    const worker=new Worker(workerUrl);state.worker=worker;
    return new Promise((resolve,reject)=>{
      worker.onmessage=event=>{if(event.data.ok)resolve(event.data.result);else{const error=new Error(event.data.error?.message||'ตรวจไฟล์ไม่สำเร็จ');Object.assign(error,event.data.error);reject(error)}};
      worker.onerror=()=>reject(new Error('ไม่สามารถเริ่มตัวอ่าน Excel ได้ กรุณาโหลดหน้าเว็บใหม่แล้วลองอีกครั้ง'));
      worker.postMessage({buffer,base,options},[buffer]);
    });
  }
  async function validate() {
    if(!state.file||state.busy)return;
    if(!/^\d{4}-\d{2}-\d{2}$/.test(state.asOf)||Number.isNaN(Date.parse(state.asOf+'T00:00:00Z'))){state.error='กรุณาระบุวันที่อ้างอิงข้อมูลให้ครบ';render();return;}
    const token=++state.generation;state.busy=true;state.error='';state.preview=null;render();
    try {
      await new Promise(resolve=>requestAnimationFrame(resolve));
      if(!window.OrderImport)throw new Error('ไม่พบตัวอ่าน Excel กรุณาโหลดหน้าเว็บใหม่');
      const buffer=await state.file.arrayBuffer();
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer))).map(byte=>byte.toString(16).padStart(2,'0')).join('');
      const original=store?.base||window.ORDER_DATA;
      const {rows:ignored,...base}=original;
      const result=await parseInWorker(buffer,base,{asOf:state.asOf,filename:state.file.name,sourceHash:hash});
      if(token!==state.generation)return;
      if(!result?.data?.rows?.length)throw new Error('ไม่พบรายการใบสั่งในไฟล์');
      state.preview=result;state.sourceHash=hash;
    }catch(error){if(token===state.generation)state.error=errorText(error)}
    finally{if(token===state.generation){clearWorker();state.busy=false;render();}}
  }
  async function publish() {
    if(!state.preview||state.busy||!activeSession().canPublish)return;
    if(!store?.publish){state.error='ไม่สามารถเชื่อมต่อระบบอัปเดตส่วนกลางได้ กรุณาโหลดหน้าเว็บใหม่';render();return;}
    state.saving=true;state.busy=true;state.error='';render();
    try {
      const result=await store.publish({file:state.file,rows:state.preview.data.rows,asOf:state.asOf,filename:state.file.name,sourceHash:state.sourceHash,revision:state.revision});
      if(result?.ok===false||result?.error){const error=new Error(result.message||result.error?.message||'เผยแพร่ข้อมูลไม่สำเร็จ');error.status=result.status;error.code=result.code||result.error?.code;throw error;}
      if(!result?.queued)throw new Error('ยังไม่พบการยืนยันรับไฟล์เข้าคิว กรุณาตรวจสถานะแล้วลองอีกครั้ง');
      state.preview=null;state.file=null;state.sourceHash=null;state.saving=false;state.busy=false;state.queued=true;render();
      window.dispatchEvent(new Event('order-import-queued'));
    }catch(error){state.error=errorText(error);state.saving=false;state.busy=false;render();}
  }
  button.onclick=()=>{discard();render();dialog.showModal();};
  button.disabled=false;
  dialog.querySelectorAll('.dialog-close').forEach(el=>{el.onclick=()=>{if(!state.saving)dialog.close()}});
  dialog.addEventListener('cancel',event=>{if(state.saving)event.preventDefault()});
  dialog.addEventListener('click',event=>{if(state.saving&&event.target===dialog){event.preventDefault();event.stopImmediatePropagation()}},true);
  dialog.addEventListener('close',()=>{if(!state.saving)discard()});
  if(location.hash==='#import'){discard();render();dialog.showModal();}
})();
