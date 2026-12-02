(async () => {
  'use strict';
  const base = window.ORDER_BASE || window.ORDER_DATA;
  const production = 'https://pea-nan-orders-2569.singleanole4.chatgpt.site';
  const driveFolder = 'https://drive.google.com/drive/folders/10GVTrzEPG2EaNrsEKVbEKwrWyrhluE4u';
  const githubMirror = location.hostname.endsWith('.github.io');
  const apiBase = githubMirror || location.protocol === 'file:' ? production : location.origin;
  const apiPath = path => apiBase + path;
  const loaderWarning = document.getElementById('sharedDataNotice');
  let initialLoadFailed=false,pendingRevision=null,reloadStarted=false,polling=false,lastPoll=0;
  const store = window.OrderDataStore = {
    base,current:base,revision:'seed',source:'seed',apiPath,driveStatus:null,latestMetadata:null,importBusy:false,syncCadenceMinutes:15,
    session:{authenticated:false,canPublish:false,signInUrl:production+'/signin-with-chatgpt?return_to=%2F%23import'},
    async publish({file,rows,asOf,filename,sourceHash,revision}) {
      if(!file || typeof file.arrayBuffer!=='function')throw new Error('ไม่พบไฟล์ต้นฉบับ กรุณาเลือกและตรวจไฟล์ใหม่');
      const stagedBody=JSON.stringify({rows,asOf,filename,sourceHash});
      if(new Blob([stagedBody]).size>32*1024*1024){const error=new Error('ข้อมูลหลังอ่านไฟล์มีขนาดเกิน 32 MB กรุณาตรวจไฟล์ก่อนนำเข้า');error.status=413;throw error;}
      const match='"'+revision+'"';
      const raw=await fetch(apiPath('/api/drive-uploads?filename='+encodeURIComponent(filename)+'&asOf='+encodeURIComponent(asOf)),{
        method:'POST',credentials:'same-origin',
        headers:{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','If-Match':match,'X-Source-Hash':sourceHash},
        body:file,
      });
      const uploaded=await responseJson(raw,'ส่งไฟล์ต้นฉบับไม่สำเร็จ');
      if(!uploaded.jobId)throw new Error('ระบบยังไม่ยืนยันการรับไฟล์ต้นฉบับ กรุณาลองอีกครั้ง');
      const response=await fetch(apiPath('/api/drive-uploads/'+encodeURIComponent(uploaded.jobId)),{
        method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','If-Match':match},body:stagedBody,
      });
      const result=await responseJson(response,'ส่งข้อมูลเข้าคิวไม่สำเร็จ');
      if(!result.queued)throw new Error('ยังไม่พบการยืนยันรับไฟล์เข้าคิว กรุณาตรวจสถานะแล้วลองอีกครั้ง');
      return result;
    },
    async refreshDriveStatus() {
      const response=await timedFetch('/api/drive-status',10000);
      if(!response.ok)throw new Error('ตรวจสถานะ Google Drive ไม่สำเร็จ');
      const status=await response.json();
      if(status&&typeof status==='object')store.driveStatus=status;
      renderNotice();return store.driveStatus;
    },
  };
  const load=src=>new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=src;script.onload=resolve;script.onerror=reject;document.body.append(script)});
  async function responseJson(response,fallback) {
    const value=await response.json().catch(()=>({message:fallback}));
    if(!response.ok){const error=new Error(value.message||(typeof value.error==='string'?value.error:null)||fallback);error.status=response.status;error.code=value.code;throw error;}
    return value;
  }
  async function timedFetch(path,timeout=25000) {
    const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),timeout);
    try{return await fetch(apiPath(path),{cache:'no-store',credentials:'same-origin',signal:controller.signal})}finally{clearTimeout(timer)}
  }
  function driveUrl(value) {
    try{const url=new URL(value);return url.protocol==='https:'&&['drive.google.com','docs.google.com'].includes(url.hostname)?url.href:null}catch{return null}
  }
  function thaiTime(value) {
    const parsed=new Date(value);return value&&Number.isFinite(parsed.getTime())?new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Bangkok'}).format(parsed):null;
  }
  function addText(parent,text,className) {
    const span=document.createElement('span');span.textContent=text;if(className)span.className=className;parent.append(span);return span;
  }
  function addLink(parent,text,url) {
    const link=document.createElement('a');link.textContent=text;link.href=url;link.target='_blank';link.rel='noopener noreferrer';parent.append(link);
  }
  function renderNotice() {
    if(!loaderWarning)return;
    loaderWarning.hidden=false;loaderWarning.classList.add('drive-sync-notice');loaderWarning.replaceChildren();
    const when=thaiTime(store.current?.meta?.importedAt);
    const main=initialLoadFailed?'โหลดข้อมูลส่วนกลางไม่สำเร็จ กำลังแสดงข้อมูลเริ่มต้น วันที่อ้างอิง '+base.meta.asOf+' โปรดรีเฟรชก่อนใช้งาน':store.source==='shared'?'ข้อมูลส่วนกลาง'+(when?' · อัปเดต '+when:'')+' · ผู้เข้าชมทุกคนเห็นข้อมูลชุดเดียวกัน':'ข้อมูลเริ่มต้น · พร้อมรับไฟล์ใบสั่งใหม่ผ่าน Google Drive';
    addText(loaderWarning,main);
    loaderWarning.classList.toggle('data-load-error',initialLoadFailed);
    const line=document.createElement('div');line.className='drive-sync-line';
    addLink(line,'โฟลเดอร์ Google Drive',driveFolder);
    const sameRevision=store.latestMetadata?.revision===store.revision;
    const source=store.current?.meta?.driveSource || (sameRevision?store.driveStatus?.activeDriveSource:null);
    const sourceUrl=driveUrl(source?.url);
    if(sourceUrl)addLink(line,'ไฟล์ที่แสดง: '+(source.name||'เปิดไฟล์ล่าสุด'),sourceUrl);
    const pending=Number(store.driveStatus?.pendingCount);
    if(Number.isInteger(pending)&&pending>0)addText(line,'รอเก็บไฟล์ลง Drive และอัปเดต '+pending.toLocaleString('th-TH')+' รายการ','drive-sync-pending');
    if(store.driveStatus?.lastError)addText(line,'การซิงก์ล่าสุดขัดข้อง ยังคงแสดงข้อมูลเดิม','drive-sync-error');
    else if(store.driveStatus){const cadence=Number(store.driveStatus.syncCadenceMinutes||store.syncCadenceMinutes);addText(line,'ตรวจไฟล์ล่าสุดประมาณทุก '+(Number.isFinite(cadence)&&cadence>0?cadence:15)+' นาที');}
    if(pendingRevision)addText(line,'พบข้อมูลชุดใหม่ จะโหลดให้อัตโนมัติเมื่อปิดหน้าต่างนี้','drive-sync-pending');
    loaderWarning.append(line);
  }
  function maybeReload() {
    if(!pendingRevision||reloadStarted||store.importBusy||document.querySelector('dialog[open]'))return;
    reloadStarted=true;location.reload();
  }
  async function pollLatest() {
    if(polling||reloadStarted)return;
    polling=true;lastPoll=Date.now();
    try{
      await Promise.allSettled([
        (async()=>{
          const response=await timedFetch('/api/dataset?metadata=1',10000);
          if(!response.ok)return;
          const metadata=await response.json();
          if(typeof metadata.revision!=='string'||!metadata.revision)return;
          store.latestMetadata=metadata;
          if(metadata.revision!==store.revision)pendingRevision=metadata.revision;
        })(),
        store.refreshDriveStatus(),
      ]);
      renderNotice();maybeReload();
    }finally{polling=false;}
  }
  const results=await Promise.allSettled([
    (async()=>{
      const response=await timedFetch('/api/dataset');
      if(response.status===404)return;
      if(!response.ok)throw Error('โหลดข้อมูลส่วนกลางไม่สำเร็จ');
      const data=await response.json();
      if(!data?.rows?.length||!data.meta||!Array.isArray(data.offices))throw Error('ข้อมูลส่วนกลางไม่สมบูรณ์');
      const revision=(response.headers.get('ETag')||'').replace(/^W\//,'').replace(/^"|"$/g,'');
      if(!revision)throw Error('ไม่พบรุ่นข้อมูลส่วนกลาง');
      data.offices=base.offices;data.parents=base.parents;data.kpi=base.kpi;
      window.ORDER_DATA=data;store.current=data;store.revision=revision;store.source='shared';
    })(),
    (async()=>{const response=await timedFetch('/api/session',8000);if(response.ok){const session=await response.json();if(session.signInUrl?.startsWith('/'))session.signInUrl=production+session.signInUrl;store.session=session}})(),
    store.refreshDriveStatus(),
  ]);
  initialLoadFailed=results[0].status==='rejected';
  if(store.source!=='shared'){
    try{await load('data/orders.js');store.current=window.ORDER_DATA;}
    catch{if(loaderWarning)loaderWarning.textContent='โหลดข้อมูลเริ่มต้นไม่สำเร็จ โปรดรีเฟรชหน้าเว็บ';return;}
  }
  renderNotice();
  try{await load('app.js');await load('assets/xlsx.full.min.js');await load('import-parser.js');await load('import-ui.js')}
  catch{if(loaderWarning)loaderWarning.textContent='โหลดส่วนประกอบเว็บไม่สำเร็จ โปรดรีเฟรชหน้าเว็บ';}
  setInterval(pollLatest,60000);
  document.addEventListener('close',()=>queueMicrotask(maybeReload),true);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&Date.now()-lastPoll>15000)pollLatest()});
  window.addEventListener('order-import-queued',()=>{store.refreshDriveStatus().catch(()=>{});});
})();
