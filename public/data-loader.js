(async () => {
  'use strict';
  const base = window.ORDER_BASE || window.ORDER_DATA;
  const production = 'https://pea-nan-orders-2569.singleanole4.chatgpt.site';
  const githubMirror = location.hostname.endsWith('.github.io');
  const apiBase = githubMirror || location.protocol === 'file:' ? production : location.origin;
  const apiPath = path => apiBase + path;
  const store = window.OrderDataStore = {
    base, current: base, revision: 'seed', source: 'seed', apiPath,
    session: {authenticated:false,canPublish:false,signInUrl:production+'/signin-with-chatgpt?return_to=%2F%23import'},
    async publish({rows,asOf,filename,sourceHash,revision}) {
      const response = await fetch(apiPath('/api/dataset'), {
        method:'POST',credentials:'same-origin',
        headers:{'Content-Type':'application/json','If-Match':'"'+revision+'"'},
        body:JSON.stringify({rows,asOf,filename,sourceHash}),
      });
      const result = await response.json().catch(()=>({message:'ไม่สามารถอ่านผลการบันทึกข้อมูลได้'}));
      if(!response.ok){const error=new Error(result.message||'บันทึกข้อมูลไม่สำเร็จ');error.status=response.status;error.code=result.code;throw error;}
      return result;
    },
  };
  const loaderWarning = document.getElementById('sharedDataNotice');
  const load = src => new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=src;script.onload=resolve;script.onerror=reject;document.body.append(script)});
  async function timedFetch(path,timeout=25000) {
    const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),timeout);
    try{return await fetch(apiPath(path),{cache:'no-store',credentials:'same-origin',signal:controller.signal})}finally{clearTimeout(timer)}
  }
  const results = await Promise.allSettled([
    (async()=>{
      const response=await timedFetch('/api/dataset');
      if(response.status===404)return;
      if(!response.ok)throw Error('โหลดข้อมูลส่วนกลางไม่สำเร็จ');
      const data=await response.json();
      if(!data?.rows?.length||!data.meta||!Array.isArray(data.offices))throw Error('ข้อมูลส่วนกลางไม่สมบูรณ์');
      const revision=(response.headers.get('ETag')||'').replace(/^W\//,'').replace(/^"|"$/g,'');
      if(!revision)throw Error('ไม่พบรุ่นข้อมูลส่วนกลาง');
      // Organization and KPI configuration are owned by the application.
      data.offices=base.offices;data.parents=base.parents;data.kpi=base.kpi;
      window.ORDER_DATA=data;store.current=data;store.revision=revision;store.source='shared';
    })(),
    (async()=>{const response=await timedFetch('/api/session',8000);if(response.ok){const session=await response.json();if(session.signInUrl?.startsWith('/'))session.signInUrl=production+session.signInUrl;store.session=session}})(),
  ]);
  const failed=results[0].status==='rejected';
  if(store.source!=='shared') {
    try {await load('data/orders.js');store.current=window.ORDER_DATA;}
    catch {if(loaderWarning)loaderWarning.textContent='โหลดข้อมูลเริ่มต้นไม่สำเร็จ โปรดรีเฟรชหน้าเว็บ';return;}
  }
  if(loaderWarning){
    loaderWarning.hidden=false;
    const when=store.current.meta.importedAt?new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Bangkok'}).format(new Date(store.current.meta.importedAt)):null;
    loaderWarning.textContent=failed?'โหลดข้อมูลส่วนกลางไม่สำเร็จ กำลังแสดงข้อมูลเริ่มต้น วันที่อ้างอิง '+base.meta.asOf+' โปรดรีเฟรชก่อนใช้งาน':store.source==='shared'?'ข้อมูลส่วนกลาง'+(when?' · อัปเดต '+when:'')+' · ผู้เข้าชมทุกคนเห็นข้อมูลชุดเดียวกัน':'ข้อมูลเริ่มต้น · พร้อมรับไฟล์ใบสั่งใหม่เพื่ออัปเดตข้อมูลส่วนกลาง';
    loaderWarning.classList.toggle('data-load-error',failed);
  }
  try {await load('app.js');await load('assets/xlsx.full.min.js');await load('import-parser.js');await load('import-ui.js')}
  catch {if(loaderWarning)loaderWarning.textContent='โหลดส่วนประกอบเว็บไม่สำเร็จ โปรดรีเฟรชหน้าเว็บ';}
})();
