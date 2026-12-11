const {PrismaClient}=require('../backend/node_modules/@prisma/client');const p=new PrismaClient();
(async()=>{
const rows=await p.$queryRawUnsafe(`select s.normalized_domain d, s.score_total sc, s.score_delivery sd, s.score_security ss, s.grade::text g, c.status::text ds, c.details->>'observedValue' obs
from scans s join scan_checks c on c.scan_id=s.id and c.check_type='DMARC' where s.score_total is not null`);
let bad=[],none=0,norec=0;
for(const r of rows){const o=(r.obs||'').replace(/\s/g,'').toLowerCase();
 const isNone=/p=none/.test(o); const isNoRec=r.ds==='FAIL'&&!/v=dmarc1/.test(o);
 if(isNone)none++; if(isNoRec)norec++;
 if(isNoRec&&r.sc>59)bad.push(['NO_DMARC>59',r.d,r.sc,r.g]);
 if(isNone&&r.sc>79)bad.push(['P_NONE>79',r.d,r.sc,r.g]);}
console.log(JSON.stringify({scored:rows.length,pNone:none,noDmarc:norec,violations:bad.length,sample:bad.slice(0,5)}));
await p.$disconnect()})().catch(e=>{console.log(String(e.message).slice(0,300))})
