// A live match whose clock arrives as a number (67) must not crash Today (2 Dec 2026).
// Run after: bash tests/run-local.sh
const { chromium } = require('playwright');
(async()=>{ const b=await chromium.launch(); const p=await b.newPage();
 await p.route(/cdn\.jsdelivr|fonts\./, r=>r.abort());
 await p.goto('http://localhost:'+(process.env.PORT||8790)+'/'); await p.waitForTimeout(2500);
 const r=await p.evaluate(()=>{ const n=new Date(Date.now()-40*60000);
   const ev={sport:'football',date:fmtD(n),time:String(n.getHours()).padStart(2,'0')+':'+String(n.getMinutes()).padStart(2,'0'),status:'Second half',liveClock:67,name:'A vs B',home:{name:'A'},away:{name:'B'},score:{home:1,away:0}};
   try{ return 'ok: '+liveBadge(ev).replace(/<[^>]+>/g,'')+' | card renders: '+(renderSportCard(ev).length>100); }catch(e){ return 'CRASH: '+e.message; } });
 console.log(r); process.exitCode = /^ok: LIVE 67/.test(r) ? 0 : 1; await b.close(); })();
