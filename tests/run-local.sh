#!/usr/bin/env bash
# Start a private test copy of the Organizer on http://localhost:${PORT:-8790}.
# It uses file storage (no Upstash), test keys, and a fake push sender that
# writes notifications to tests/.run/pushes.log instead of sending them.
# The live app and real keys are never touched.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/.." && pwd)"; RUN="$HERE/.run"
PORT="${PORT:-8790}"
mkdir -p "$RUN"
[ -d "$ROOT/node_modules" ] || (cd "$ROOT" && npm install --silent)
ln -sfn "$ROOT/node_modules" "$RUN/node_modules"
ln -sfn "$ROOT/public" "$RUN/public"
# The real server, with the push sender swapped for the fake one (test copy only).
sed "s/webpush.sendNotification(/(global.__fakePush||webpush.sendNotification)(/" "$ROOT/server.js" > "$RUN/server.js"
cat > "$RUN/fake.js" <<'JS'
const fs=require('fs');
// Test devices whose address contains these words are refused the way real push services do.
const refuse=(code,body)=>{ const e=new Error('Received unexpected response code'); e.statusCode=code; e.body=body; throw e; };
global.__fakePush=async (sub,payload)=>{
  if(/vapid-mismatch/.test(sub.endpoint)) refuse(400,'{"reason":"VapidPkHashMismatch"}');
  if(/other-400/.test(sub.endpoint)) refuse(400,'{"reason":"BadExpirationDate"}');
  if(/gone-410/.test(sub.endpoint)) refuse(410,'');
  fs.appendFileSync(__dirname+'/pushes.log', payload+'\n'); return {}; };
require('./server.js');
JS
# Fresh test data unless KEEP=1.
if [ "${KEEP:-0}" != "1" ] || [ ! -f "$RUN/data.json" ]; then
  node -e '
    const fs=require("fs"); const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
    d.settings=Object.assign({}, d.settings, {botKey:"testbotkey123", mcpSecret:"mcptest"});
    d.pushSubs=[{endpoint:"https://fake.example/push/1",keys:{p256dh:"x",auth:"y"}}];
    const t=new Date(), day=n=>{const x=new Date(t); x.setDate(t.getDate()+n); return x.toISOString().slice(0,10);};
    const g=(d.groups&&d.groups[0]&&d.groups[0].id)||"g1";
    d.tasks=[{id:"t1",name:"Pay the electricity bill",date:day(-1),time:"09:00",group:g},
             {id:"t2",name:"Call the car service",date:day(0),time:"12:00",group:g,notes:"Ask about winter tyres"},
             {id:"t3",name:"Worship team rehearsal",date:day(0),time:"23:30",group:g,location:"Lugoj"},
             {id:"t4",name:"Weekly shopping",date:day(2),time:"10:00",group:g},
             {id:"t5",name:"Sunday service",date:day(5),time:"10:00",group:g}];
    fs.writeFileSync(process.argv[2], JSON.stringify(d));' "$ROOT/data.json" "$RUN/data.json"
  : > "$RUN/pushes.log"
fi
# Stop an earlier test copy on this port.
for p in $(pgrep -x node || true); do c=$(readlink /proc/$p/cwd || true); [ "$c" = "$RUN" ] && kill $p || true; done
sleep 0.5
cd "$RUN" && (DATA_DIR="$RUN" TZ=Europe/Bucharest PORT="$PORT" setsid nohup node fake.js > server.log 2>&1 &)
for i in $(seq 1 30); do curl -s -m 1 "localhost:$PORT/api/version" >/dev/null && break; sleep 0.3; done
echo "Test copy running on http://localhost:$PORT  (log: tests/.run/server.log, pushes: tests/.run/pushes.log)"
