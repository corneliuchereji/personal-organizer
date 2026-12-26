// The Screen remote pointer must not stand still while the screen says "connected" (Dec 2026): the phone's link dies
// without a word, the app was in the background, a lost screen frame, a bad number, the laptop's link dies.
// Fake laptop, and wires that can go silent without closing.   node tests/touchpad-frozen.js   (own copy on :8797)
const R=require('path').join(__dirname,'..'), fs=require('fs'),path=require('path'),crypto=require('crypto'),net=require('net'),{spawn}=require('child_process');
const {chromium,devices}=require('playwright'); const WebSocket=require(R+'/node_modules/ws');
const RUN=path.join(__dirname,'.run-frozen'), PORT=8797, PX=8798, KEY='k'.repeat(40), TOK=crypto.randomBytes(32).toString('hex'), wait=ms=>new Promise(r=>setTimeout(r,ms));
fs.mkdirSync(RUN,{recursive:true}); for(const l of ['node_modules','public']) try{ fs.symlinkSync(R+'/'+l,RUN+'/'+l); }catch(e){}
fs.copyFileSync(R+'/server.js',RUN+'/server.js'); const seed=JSON.parse(fs.readFileSync(R+'/data.json','utf8'));
seed.settings=Object.assign({},seed.settings,{remoteKey:KEY,remotePhones:[{id:'p1',hash:crypto.createHash('sha256').update(TOK).digest('hex'),label:'iPhone',at:new Date().toISOString()}]}); fs.writeFileSync(RUN+'/data.json',JSON.stringify(seed));
let fails=0; const check=(ok,t)=>{ console.log((ok?'ok   ':'FAIL ')+t); if(!ok) fails++; };
(async()=>{
 const srv=spawn(process.execPath,['server.js'],{cwd:RUN,env:{...process.env,PORT:String(PORT),DATA_FILE:RUN+'/data.json',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:''},stdio:'ignore'});
 // a wire that can go silent without closing, like a phone's network after sleep
let live=[]; const wire=port=>net.createServer(a=>{ const b=net.connect(PORT,'127.0.0.1'), k={dead:false}; live.push(k); a.on('data',d=>{ if(!k.dead) b.write(d); }); b.on('data',d=>{ if(!k.dead) a.write(d); }); for(const [x,y] of [[a,b],[b,a]]){ x.on('error',()=>{}); x.on('close',()=>{ if(!k.dead) y.destroy(); }); } }).listen(port); const px=wire(PX), py=wire(PX+1);
 try{
 for(let i=0;i<40;i++){ await wait(250); if(await fetch('http://localhost:'+PORT+'/api/version').then(r=>r.ok).catch(()=>0)) break; }
 let got=[]; const lap=new WebSocket('ws://localhost:'+(PX+1)+'/ws/remote/laptop',{headers:{'x-remote-key':KEY,'x-remote-host':'TEST-PC'}}); lap.on('error',e=>console.log('laptop',e.message)); lap.on('message',m=>got.push(String(m))); await new Promise(r=>lap.on('open',r));
 const b=await chromium.launch(), c=await b.newContext({...devices['iPhone 13'],viewport:{width:393,height:852},serviceWorkers:'block'}); await c.addInitScript(t=>localStorage.setItem('org:rmPhoneTok',t),TOK);
 const p=await c.newPage(); p.on('pageerror',e=>console.log('PAGE ERROR',e.message)); await p.goto('http://localhost:'+PX+'/'); await wait(1500);
 await p.evaluate(()=>{ _rm={host:'TEST-PC'}; rmPadOpen(); }); await wait(700);
 const cdp=await c.newCDPSession(p), T=(type,pts)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:pts.map(([x,y,id])=>({x,y,id}))});
 const swipe=async()=>{ const r=await p.evaluate(()=>{ const q=document.getElementById('padArea').getBoundingClientRect(); return [q.left+q.width/2,q.top+q.height/2,q.height]; }); got=[]; await T('touchStart',[[r[0],r[1],1]]); for(let i=1;i<9;i++){ await T('touchMove',[[r[0]+i*6,r[1]+i*2,1]]); await wait(16);} await T('touchEnd',[]); await wait(250); return got.filter(m=>m[0]==='m').length; };
 const lapWire=live.shift(), st=()=>p.textContent('#padSt'), kb='.pad-ic[aria-label=Keyboard]';
 check(await swipe()>3,'the pointer moves');
 await p.tap(kb); await p.setViewportSize({width:393,height:460}); await wait(300); check(await swipe()>3,'with the keyboard open');
 await p.keyboard.type('salut'); await wait(300); check(got.filter(m=>m[0]==='t').join()==='t s,t a,t l,t u,t t','five letters arrive'); check(await swipe()>3,'after typing'); await p.setViewportSize({width:393,height:852}); await wait(200); check(await swipe()>3,'keyboard closed again');
 await p.evaluate(()=>{ _pad.ax=NaN; }); await swipe(); check(await swipe()>3,'a bad number doesn’t stop it');
 await p.evaluate(()=>{ _pad.raf=99999999; }); await swipe(); check(await swipe()>3,'a lost screen frame doesn’t stop it');
 const again=async(t,max)=>{ const t0=Date.now(); let n=0, seen=false; while(!n&&Date.now()-t0<max){ n=await swipe(); if(/Reconnecting/.test(await st())) seen=true; } check(n>0,t+': moves again after '+((Date.now()-t0)/1000).toFixed(1)+' s, says "'+await st()+'"'); };
 const kill=()=>live.forEach(k=>{ k.dead=true; });
 await wait(2100); kill(); await again('the link dies without a word',9000);
 await p.evaluate(()=>{ Object.defineProperty(document,'hidden',{configurable:true,get:()=>true}); document.dispatchEvent(new Event('visibilitychange')); }); kill(); await wait(300);
 await p.evaluate(()=>{ delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); }); await wait(4600); check(await swipe()>3,'back from another app: reconnected by itself, "'+await st()+'"');
 const w0=await p.evaluate(()=>{ window.__w=_pad.ws; return 1; }); for(let i=0;i<8;i++){ await swipe(); await wait(700); } check(await p.evaluate(()=>_pad.ws===window.__w),'a healthy link is left alone');
 await p.evaluate(()=>{ document.getElementById('padBar').hidden=true; rmKbToggle(); }); kill(); await wait(100); await p.keyboard.type('x'); await wait(5200); check(/connected/.test(await st()),'typing on a dead link: reconnected, box says "'+await p.textContent('#padSay')+'"');
 lapWire.dead=true; await wait(2100); await swipe(); await wait(8600); check(/offline/.test(await st()),'the laptop’s link dies: "'+await st()+'"');
 await b.close(); lap.terminate();
 }catch(e){ fails++; console.log('ERR',e.message); } finally{ srv.kill(); px.close(); py.close(); fs.rmSync(RUN,{recursive:true,force:true}); console.log(fails?fails+' FAILED':'all ok'); process.exit(fails?1:0); }
})();
