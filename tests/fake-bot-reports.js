// Fake bot reports for the test copy (never the live app).
// Usage: node tests/fake-bot-reports.js <fund|legacy|repeat> [port]
//   fund   = 10 practice bots + main bot with items fund, items, events, a simulation
//   legacy = main bot with old-style items only (checks old reports still render)
//   repeat = sends an event id that was already sent (must not notify twice)
const mode=process.argv[2]||'fund', PORT=process.argv[3]||8790;
const U='http://localhost:'+PORT+'/api/bot/report', K='testbotkey123';
const now=Date.now(), H=3600e3, iso=ms=>new Date(ms).toISOString();
const post=async b=>{ const r=await fetch(U,{method:'POST',headers:{'Content-Type':'application/json','X-Bot-Key':K},body:JSON.stringify(b)}); return r.status+' '+(await r.text()).slice(0,120); };
const eq=(base,n,drift)=>Array.from({length:n},(_,i)=>({time:iso(now-(n-1-i)*H),price:1,equity:+(base+Math.sin(i/9)*base*0.01+i*drift).toFixed(2)}));
// A meme-like price path: random walk in log space.
function path(n,start,vol,trend,seed){ let s=seed, p=start; const out=[]; const r=()=>{ s=(s*16807)%2147483647; return s/2147483647; };
  for(let i=0;i<n;i++){ p*=Math.exp((r()-0.5)*vol+trend); out.push({t:iso(now-(n-1-i)*H),price:+p.toPrecision(6)}); } return out; }
function split(id,sym,name,o){
  const ser=path(o.n||120,o.start,o.vol||0.12,o.trend||0,o.seed||7), last=ser[ser.length-1].price, first=ser[0];
  const amtA=o.amtA||5, amtB=o.amtB||5, qA=amtA/ser[0].price, qB=amtB/ser[0].price;
  const vA=o.stateA==='open'?+(qA*last*0.987).toFixed(2):0, vB=o.stateB==='open'?+(qB*last*0.987).toFixed(2):0;
  const tps=(o.cycles||[]).map((k,j)=>({ time:ser[k].t, part:'A', cycle:j+1, price:ser[k].price, qtySold:qA, value:+(amtA*2.05).toFixed(2), fee:0.13, setAside:+(amtA*1.02).toFixed(2), rebuy:{price:ser[k].price, qty:amtA/ser[k].price, cost:amtA, fee:0.07} }));
  if(o.bSold!=null) tps.push({ time:ser[o.bSold].t, part:'B', cycle:0, price:1.01, qtySold:qB, value:1240.10, fee:16.1, setAside:1240.10, rebuy:null });
  const setAside=tps.reduce((a,t)=>a+t.setAside,0);
  return { id, symbol:sym, name, source:'DexScreener', firstSeen:first.t, state:o.state, strategy:'split', origin:o.origin||'fund', switchedAt:o.switchedAt?ser[o.switchedAt].t:undefined,
    network:o.network||'solana', address:'So1'+id+'xxxxxxxxxxxxxxxxxxxx', url:'https://dexscreener.com/solana/'+id, cost:o.cost||10, setAside:+setAside.toFixed(2),
    buy:{ time:first.t, price:first.price, qty:qA+qB, cost:o.cost||10, fee:0.13 }, priceNow:last, valueNow:+(vA+vB).toFixed(2),
    parts:[ { id:'A', rule:'2x-ladder', amount:amtA, qty:o.stateA==='open'?qA:0, valueNow:vA, cycles:(o.cycles||[]).length, setAside:+((o.cycles||[]).length*amtA*1.02).toFixed(2), nextTrigger:{ value:amtA*2, price:+(last*2).toPrecision(6) }, state:o.stateA||'open' },
            { id:'B', rule:'price>=1€', amount:amtB, qty:o.stateB==='open'?qB:0, valueNow:vB, triggerPrice:1, multipleToTarget:+(1/last).toFixed(1), state:o.stateB||'open', sell:o.bSold!=null?{ time:ser[o.bSold].t, price:1.01, value:1240.10, fee:16.1 }:null } ],
    takeProfits:tps, series:ser, dataOrigin:'live' };
}
(async()=>{
  const bots=[
    ['practice-btc','Practice BTC','BTC/EUR','crypto',{asset:'BTC',price:66000}],['practice-eth','Practice ETH','ETH/EUR','crypto',{asset:'ETH',price:1850}],
    ['practice-aapl','Practice AAPL','AAPL','stock',{asset:'AAPL',currency:'USD',marketOpen:false,price:312.5,position:'btc'}],['practice-msft','Practice MSFT','MSFT','stock',{asset:'MSFT',currency:'USD',marketOpen:false,price:478}],
    ['practice-nvda','Practice NVDA','NVDA','stock',{asset:'NVDA',currency:'USD',marketOpen:false,price:151}],['practice-amzn','Practice AMZN','AMZN','stock',{asset:'AMZN',currency:'USD',marketOpen:false,price:242,position:'btc'}],
    ['practice-googl','Practice GOOGL','GOOGL','stock',{asset:'GOOGL',currency:'USD',marketOpen:false,price:257}],
    ['practice-vwce','Practice VWCE','VWCE.DE','stock',{asset:'VWCE.DE',price:169}],['practice-sxr8','Practice SXR8','SXR8.DE','stock',{asset:'SXR8.DE',price:733,position:'btc'}],['practice-eunl','Practice EUNL','EUNL.DE','stock',{asset:'EUNL.DE',price:129.9,position:'btc'}],
  ];
  if(mode!=='legacy' && mode!=='repeat') for(const [id,name,sym,market,o] of bots){
    await post({contract:2,bot:{id,name,role:'practice',symbol:sym,timeframe:'1h',market},
      status:{cash:100,btc:0,equity:+(100-Math.random()*3).toFixed(2),budget:100,pnl:-1.2,pnlPct:-0.012,pnlRealized:-0.4,pnlUnrealized:-0.8,mode:'paper',position:'cash',symbol:sym,market,runningOn:'Northflank',...o},
      trades:[{time:iso(now-30*H),side:'buy',price:o.price,qty:0.3,quote:100,reason:'buy signal'}],equity:eq(100,200,-0.005)});
  }
  if(mode==='legacy'){
    console.log('main', await post({contract:2,bot:{id:'main',name:'Main',role:'main',symbol:'BTC/EUR',timeframe:'1d',market:'crypto'},
      status:{cash:89.99,btc:0,price:66000,equity:89.99,budget:100,pnl:-10.01,pnlPct:-0.1,mode:'paper',position:'cash'},trades:[],equity:eq(90,50,0),
      items:[{id:'rico',symbol:'RICO',name:'Rico',source:'DexScreener',state:'target_hit',buy:{time:iso(now-200*H),price:0.00005,qty:2e6,cost:100,fee:1},priceNow:0.000146885,valueNow:302.8,pnl:202.8,pnlPct:2.03,targets:[{label:'2x',price:0.0001,reached:true},{label:'10x',price:0.0005,reached:false}],series:path(100,0.00005,0.1,0.01,3)},
             {id:'bull',symbol:'BULL',name:'The White Bull',state:'bought',buy:{time:iso(now-100*H),price:0.002,qty:5e4,cost:100,fee:1},priceNow:0.0011,valueNow:55,pnl:-45,pnlPct:-0.45,targets:[{label:'2x',price:0.004,reached:false}],series:path(80,0.002,0.08,-0.005,5)}]}));
    return;
  }
  const items=[
    split('pepe2','PEPE2','Pepe Two',{start:0.00012,state:'bought',seed:11}),
    split('doge9','DOGE9','Doge Nine',{start:0.00003,state:'partly_sold',seed:19,trend:0.006,cycles:[150,260,380],n:500}),
    split('moon','MOON','Moon Cat',{start:0.04,state:'partly_sold',seed:23,trend:0.04,bSold:110,stateB:'sold'}),
    split('rug','RUG','Rug Token',{start:0.0009,state:'worthless',seed:29,trend:-0.04,stateA:'worthless',stateB:'worthless'}),
    split('lock','LOCK','Lock Coin',{start:0.0004,state:'unsellable',seed:31,stateA:'unsellable',stateB:'unsellable'}),
    split('fresh','FRSH','Fresh Frog',{start:0.0000081,state:'bought',seed:37,n:30,network:'base'}),
    split('rico','RICO','Rico',{start:0.00009,state:'bought',seed:41,origin:'converted',cost:100,amtA:41.2,amtB:41.2,switchedAt:60}),
    split('wif2','WIF2','Wif Two',{start:0.0021,state:'partly_sold',seed:43,origin:'converted',cost:100,amtA:22.5,amtB:22.5,switchedAt:50,cycles:[90]}),
    split('bonk3','BONK3','Bonk Three',{start:0.000017,state:'bought',seed:47,origin:'converted',cost:100,amtA:57.9,amtB:57.9,switchedAt:40}),
    split('cat','CAT','Cat Coin',{start:0.0007,state:'bought',seed:53,origin:'converted',cost:100,amtA:30.1,amtB:30.1,switchedAt:70,trend:-0.003}),
  ];
  const fundSeries=Array.from({length:300},(_,i)=>({t:iso(now-(299-i)*H),value:+(480+Math.sin(i/20)*25+i*0.08).toFixed(2),setAside:+(i*0.05).toFixed(2),available:40}));
  const itemsFund={ strategy:'split-5-5', startedAt:iso(now-12*24*H), size:100, perItem:10, parts:[{id:'A',amount:5,rule:'2x-ladder'},{id:'B',amount:5,rule:'price>=1€'}],
    available:40, capital:500, inItems:340, valueNow:351.2, setAside:1262.4, lost:20, pnlRealized:1240.5, pnlUnrealized:11.2, pnlTotal:1251.7, pnlPct:2.503, cycles:4,
    itemsActive:8, itemsTotal:10, counts:{open:4,partlySold:3,sold:0,worthless:1,unsellable:1}, fromFund:6,
    converted:{ at:iso(now-12*24*H), count:4, names:['RICO','WIF2','BONK3','CAT'], costOriginal:400, valueAtSwitch:303.4 },
    series:fundSeries, removed:{ at:iso(now-12*24*H), count:8, names:['The White Bull','pumpcat','MAMESUKE','BUY THE FEAR','Slingoor Final','Nullzks','Capycoin','The Capytistas'], pnlRealized:-512.37 },
    note:'Split strategy 5 € + 5 €' };
  const events = mode==='repeat'
    ? [{id:'ev-doge9-c3',kind:'target',item:'doge9',title:'🎯 Item DOGE9: 2× (cycle 3) — 5.10 € set aside, rebought 5 €'}]
    : [{id:'ev-doge9-c3',kind:'target',item:'doge9',title:'🎯 Item DOGE9: 2× (cycle 3) — 5.10 € set aside, rebought 5 €'},
       {id:'ev-fresh-buy',kind:'sim',item:'fresh',noBadge:true,title:'🛒 New item: FRSH (10 €, from the fund)'},
       {id:'ev-rug-dead',kind:'alert',item:'rug',title:'💀 Item RUG is worthless (−10 €)'}];
  console.log('main', await post({contract:2,bot:{id:'main',name:'Main',role:'main',symbol:'BTC/EUR',timeframe:'1d',market:'crypto'},
    status:{cash:89.99,btc:0,price:66000,equity:89.99,budget:100,pnl:-10.01,pnlPct:-0.1,pnlRealized:-10.01,pnlUnrealized:0,mode:'paper',position:'cash',runningOn:'Northflank',dataOrigin:'live'},
    trades:[{time:iso(now-26*H),side:'sell',price:65474.95,qty:0.0013,quote:89.99,reason:'sell signal',pnl:-10.01}],equity:eq(95,240,-0.02),
    items, itemsFund, events,
    simulations:[{id:'dca-vwce.de-2020-01-1-100',kind:'dca',title:'€100 every month in VWCE.DE since Jan 2020',dataOrigin:'historical',strategies:[{name:'DCA',invested:8200,value:13100,pnl:4900,pnlPct:0.6,series:[{t:'2020-01-01',invested:100,value:100},{t:'2026-11-01',invested:8200,value:13100}]}]}]}));
})();
