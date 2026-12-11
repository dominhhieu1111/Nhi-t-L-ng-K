// Trang web mô phỏng bình nhiệt lượng kế 3D, được ESP32 phục vụ tại "/".
// Viết bằng Canvas 2D thuần, không tải thư viện ngoài nên chạy được cả khi
// điện thoại chỉ kết nối WiFi do ESP32 phát (không có Internet).
//
// Mở file HTML này trực tiếp trên máy tính (không có ESP32) thì trang tự chuyển
// sang chế độ MÔ PHỎNG. Thêm ?esp=192.168.1.23 vào URL để đọc dữ liệu từ
// ESP32 ở địa chỉ khác.
#pragma once

const char INDEX_HTML[] PROGMEM = R"rawliteral(<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Bình nhiệt lượng kế 3D</title>
<style>
:root{--bg:#070d19;--panel:#0f172a;--panel2:#131d33;--line:#1f2b44;--text:#e5edf8;--muted:#8394ad;--cool:#38bdf8;--warm:#fb923c;--hot:#f43f5e;--ok:#22c55e;--bad:#ef4444;--violet:#a78bfa;--amber:#fbbf24}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 20px;border-bottom:1px solid var(--line);background:linear-gradient(180deg,#0c1528,#070d19)}
.brand{display:flex;align-items:center;gap:12px;min-width:0}
.brand h1{font-size:18px;margin:0;font-weight:650}
.brand small{color:var(--muted)}
.hd-right{display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:flex-end}
.clock{font:600 16px ui-monospace,Consolas,monospace;padding:4px 10px;border:1px solid var(--line);border-radius:8px;background:var(--panel)}
.pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;border:1px solid var(--line);background:var(--panel);font-size:12.5px;color:var(--muted);white-space:nowrap}
.pill::before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor}
.pill.ok{color:var(--ok)}.pill.sim{color:var(--warm)}
main{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(330px,1fr);gap:16px;padding:16px 20px 24px;max-width:1500px;margin:0 auto}
.col{display:flex;flex-direction:column;gap:16px;min-width:0}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px}
.stage{position:relative;height:min(70vh,640px);min-height:440px;overflow:hidden;background:radial-gradient(120% 90% at 50% 18%,#15243f 0%,#0a1224 60%,#070d19 100%)}
#scene{width:100%;height:100%;display:block;cursor:grab;touch-action:none}
#scene.drag{cursor:grabbing}
.overlay{position:absolute;left:14px;top:12px;display:flex;flex-wrap:wrap;gap:6px;pointer-events:none}
.hint{position:absolute;left:14px;bottom:10px;color:var(--muted);font-size:12px;pointer-events:none}
.chip{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;font-size:12px;background:rgba(15,23,42,.8);border:1px solid var(--line);color:var(--muted)}
.chip i{width:7px;height:7px;border-radius:50%;background:var(--bad)}
.chip.on i{background:var(--ok)}
.warn{position:absolute;right:14px;top:12px;max-width:280px;padding:8px 12px;border-radius:10px;background:rgba(239,68,68,.12);border:1px solid rgba(239,68,68,.4);color:#fecaca;font-size:12.5px;display:none}
.metrics{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.m{padding:12px 14px 12px 16px;background:var(--panel);border:1px solid var(--line);border-radius:12px;min-width:0;position:relative;overflow:hidden}
.m::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--c,var(--line))}
.m .k{display:block;color:var(--muted);font-size:12px}
.m b{display:flex;align-items:baseline;gap:4px;font-size:26px;font-weight:650;margin-top:2px;font-variant-numeric:tabular-nums;white-space:nowrap}
.m b i{font-style:normal;font-size:13px;color:var(--muted);font-weight:500}
.m .s{display:block;color:var(--muted);font-size:12px;margin-top:2px;font-variant-numeric:tabular-nums}
.m.wide{grid-column:1/-1}
.bar{height:6px;border-radius:4px;background:#1b2740;margin-top:8px;overflow:hidden}
.bar span{display:block;height:100%;width:0;background:var(--c);border-radius:4px;transition:width .4s}
.panel{padding:14px 16px}
.panel h3{margin:0 0 10px;font-size:12px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.6px;display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}
.legend{display:flex;gap:14px;text-transform:none;letter-spacing:0}
.legend span::before{content:"";display:inline-block;width:12px;height:3px;border-radius:2px;background:currentColor;margin-right:6px;vertical-align:middle}
#chart{width:100%;height:200px;display:block}
.btns{display:grid;grid-template-columns:1fr 1fr;gap:8px}
button{font:inherit;color:var(--text);background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:10px 12px;cursor:pointer;text-align:left}
button:hover{border-color:#36507a;background:#18233d}
button.primary{background:linear-gradient(180deg,#0ea5e9,#0284c7);border-color:#0ea5e9;color:#fff}
button small{display:block;color:var(--muted);font-size:11.5px}
button.primary small{color:#e0f2fe}
.note{color:var(--muted);font-size:12px;margin:12px 0 0;line-height:1.55}
.note code{color:#cbd5e1;background:#16213a;padding:1px 5px;border-radius:5px}
.toast{position:fixed;left:50%;bottom:20px;transform:translate(-50%,20px);opacity:0;pointer-events:none;transition:.25s;background:#111c33;border:1px solid var(--line);padding:10px 16px;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.45);max-width:min(560px,90vw)}
.toast.show{opacity:1;transform:translate(-50%,0)}
.toast.err{border-color:rgba(239,68,68,.6)}
@media (max-width:980px){main{grid-template-columns:1fr;padding:12px 16px}.stage{height:480px;min-height:0}}
@media (max-width:480px){.m b{font-size:21px}.btns{grid-template-columns:1fr}header{padding:12px 16px}.brand small{display:none}.stage{height:420px}}
</style>
</head>
<body>
<header>
  <div class="brand">
    <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true"><rect x="1" y="1" width="32" height="32" rx="9" fill="#0e2a47" stroke="#1f4b73"/><path d="M11 8h12M13 8v6l-5 11a2 2 0 0 0 2 3h14a2 2 0 0 0 2-3l-5-11V8" fill="none" stroke="#7dd3fc" stroke-width="1.8" stroke-linejoin="round"/><path d="M10.5 21h13l2 4.2a1 1 0 0 1-.9 1.5H9.4a1 1 0 0 1-.9-1.5z" fill="#fb923c"/></svg>
    <div><h1>Bình nhiệt lượng kế 3D</h1><small>ESP32 · INA219 · DS18B20 · HC-SR04</small></div>
  </div>
  <div class="hd-right"><span class="clock" id="clock">00:00:00</span><span class="pill" id="conn">Đang kết nối…</span></div>
</header>

<main>
  <div class="col">
    <section class="card stage">
      <canvas id="scene"></canvas>
      <div class="overlay">
        <span class="chip" id="cINA"><i></i>INA219</span>
        <span class="chip" id="cDS"><i></i>DS18B20</span>
        <span class="chip" id="cSR"><i></i>HC-SR04</span>
      </div>
      <div class="warn" id="warn"></div>
      <div class="hint">Kéo để xoay góc nhìn · Sóng xanh: phát siêu âm · Sóng tím: tiếng vọng</div>
    </section>
    <section class="card panel">
      <h3>Diễn biến theo thời gian <span class="legend"><span style="color:var(--warm)">Nhiệt độ (°C)</span><span style="color:var(--cool)">Công suất (W)</span></span></h3>
      <canvas id="chart"></canvas>
    </section>
  </div>

  <div class="col">
    <div class="metrics">
      <div class="m" style="--c:var(--cool)"><span class="k">Công suất dây đốt</span><b><span id="p">--</span><i>W</i></b><span class="s">U <span id="u">--</span> V · I <span id="i">--</span> A</span></div>
      <div class="m" style="--c:var(--warm)"><span class="k">Nhiệt độ nước</span><b><span id="t">--</span><i>°C</i></b><span class="s">T₀ <span id="t0">--</span> · ΔT <span id="dT">--</span> °C</span></div>
      <div class="m wide" style="--c:#60a5fa"><span class="k">Thể tích nước trong bình 1,5 L</span><b><span id="v">--</span><i>ml</i><i id="pctTxt" style="margin-left:auto;font-size:14px;color:var(--text)">--%</i></b><div class="bar"><span id="vbar"></span></div><span class="s">Mực nước <span id="h">--</span> cm · khối lượng ≈ <span id="mass">--</span> g</span></div>
      <div class="m" style="--c:var(--violet)"><span class="k">Cảm biến → mặt nước</span><b><span id="d">--</span><i>cm</i></b><span class="s">v âm <span id="sos">--</span> m/s</span></div>
      <div class="m" style="--c:#94a3b8"><span class="k">Thời gian đo</span><b><span id="sec">--</span></b><span class="s">từ lần đặt lại gần nhất</span></div>
      <div class="m" style="--c:var(--cool)"><span class="k">Q tỏa (điện năng)</span><b><span id="qe">--</span><i>kJ</i></b><span class="s">Q = ∫ P·dt</span></div>
      <div class="m" style="--c:var(--warm)"><span class="k">Q thu (nước)</span><b><span id="qw">--</span><i>kJ</i></b><span class="s">Q = m·c·ΔT</span></div>
      <div class="m wide" style="--c:var(--ok)"><span class="k">Nhiệt dung riêng đo được c = Q tỏa / (m·ΔT)</span><b><span id="cw">--</span><i>J/(kg·K)</i></b><span class="s" id="cwerr">chuẩn 4180 J/(kg·K)</span></div>
    </div>

    <section class="card panel">
      <h3>Điều khiển</h3>
      <div class="btns">
        <button class="primary" id="bReset">Bắt đầu đo mới<small>Đặt lại thời gian, Q, T₀</small></button>
        <button id="bSpin">Tự xoay: bật<small>Xoay chậm mô hình 3D</small></button>
        <button id="bEmpty">Hiệu chuẩn bình rỗng<small>Đo khoảng cách tới đáy</small></button>
        <button id="bFull">Hiệu chuẩn đầy 1,5 L<small>Đổ đúng 1,5 L rồi bấm</small></button>
      </div>
      <p class="note">Tích hợp trang 3D khác: đọc JSON tại <code id="api">/data</code> (cho phép CORS). Mở trang này từ nơi khác với <code>?esp=&lt;IP ESP32&gt;</code>.</p>
    </section>
  </div>
</main>
<div class="toast" id="toast"></div>

<script>
(()=>{
const $=id=>document.getElementById(id);
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const ok=v=>v!==null&&v!==undefined&&isFinite(v);
const qs=new URLSearchParams(location.search);
const BASE=qs.get('esp')?'http://'+qs.get('esp').replace(/^https?:\/\//,'').replace(/\/+$/,''):'';
$('api').textContent=(BASE||'')+'/data';

// ---------------------------------------------------------------- dữ liệu
let S={ina:false,tOk:false,lvlOk:false,u:null,i:null,p:null,t:null,t0:null,dT:null,d:null,h:null,v:null,pct:null,
       cap:1500,area:63.62,hFull:23.6,dEmpty:30,sos:346,sec:0,qe:0,qw:null,cw:null};
let mode='wait',fails=0,inflight=false,lastTry=-1e9;
const SIM_SPEED=20;  // mô phỏng tua nhanh để thấy nhiệt độ tăng
const sim={last:0,vol:1200,eff:.86};

function setMode(m){
  if(m===mode)return;
  mode=m;
  const c=$('conn');
  if(m==='live'){c.className='pill ok';c.textContent='ESP32 trực tuyến';}
  else{c.className='pill sim';c.textContent='Mô phỏng ×'+SIM_SPEED+' (chưa thấy ESP32)';sim.last=0;
       if(!ok(S.t))S.t=25; if(!ok(S.t0))S.t0=S.t;}
}
async function fetchData(){
  inflight=true;
  try{
    const ctl=new AbortController();const to=setTimeout(()=>ctl.abort(),1800);
    const r=await fetch(BASE+'/data',{cache:'no-store',signal:ctl.signal});
    clearTimeout(to);
    if(!r.ok)throw new Error(r.status);
    S=Object.assign(S,await r.json());fails=0;setMode('live');
  }catch(e){if(++fails>=2||mode==='wait')setMode('sim');}
  finally{inflight=false;}
}
function simStep(){
  const now=performance.now();const dt=(sim.last?Math.min(2,(now-sim.last)/1000):.5)*SIM_SPEED;sim.last=now;
  const P=12+Math.sin(now/6000)*.7+(Math.random()-.5)*.15,U=12.05+(Math.random()-.5)*.04;
  Object.assign(S,{ina:true,tOk:true,lvlOk:true,u:U,p:P,i:P/U});
  S.sec+=dt;S.qe+=P*dt;
  const m=sim.vol/1000;S.qw=S.qe*sim.eff;
  S.t=S.t0+S.qw/(m*4180)+(Math.random()-.5)*.02;S.dT=S.t-S.t0;
  S.v=sim.vol+(Math.random()-.5)*5;S.h=S.v/S.area;S.d=S.dEmpty-S.h;S.pct=S.v/S.cap*100;
  S.hFull=S.cap/S.area;S.cw=S.dT>=.5&&S.v>=50?S.qe/(S.v/1000*S.dT):null;S.sos=331.3+.606*S.t;
}
function tick(){
  const now=performance.now();
  if(!inflight&&(mode!=='sim'||now-lastTry>5000)){lastTry=now;fetchData();}
  if(mode==='sim')simStep();
  render();
}

// ---------------------------------------------------------------- bảng số
const f=(v,d)=>ok(v)?v.toFixed(d):'--';
const kJ=v=>{if(!ok(v))return'--';const k=v/1000,a=Math.abs(k);return k.toFixed(a<10?3:a<100?2:1)};
function hms(s){s=Math.max(0,Math.floor(s||0));const p=n=>String(n).padStart(2,'0');return p(Math.floor(s/3600))+':'+p(Math.floor(s%3600/60))+':'+p(s%60)}
function chip(id,on){$(id).className='chip'+(on?' on':'')}
function render(){
  $('p').textContent=f(S.p,2);$('u').textContent=f(S.u,2);$('i').textContent=f(S.i,3);
  $('t').textContent=f(S.t,2);$('t0').textContent=f(S.t0,2);
  $('dT').textContent=ok(S.dT)?(S.dT>=0?'+':'')+S.dT.toFixed(2):'--';
  $('v').textContent=ok(S.v)?Math.round(S.v):'--';$('pctTxt').textContent=f(S.pct,0)+'%';
  $('vbar').style.width=clamp(S.pct||0,0,100)+'%';
  $('h').textContent=f(S.h,1);$('mass').textContent=ok(S.v)?Math.round(S.v):'--';
  $('d').textContent=f(S.d,1);$('sos').textContent=f(S.sos,1);
  $('sec').textContent=hms(S.sec);$('clock').textContent=hms(S.sec);
  $('qe').textContent=kJ(S.qe);$('qw').textContent=kJ(S.qw);
  $('cw').textContent=ok(S.cw)?Math.round(S.cw):'--';
  $('cwerr').textContent='chuẩn 4180 J/(kg·K)'+(ok(S.cw)?' · sai số '+f((S.cw-4180)/4180*100,1)+' %':'');
  chip('cINA',S.ina);chip('cDS',S.tOk);chip('cSR',S.lvlOk);
  const w=[];
  if(!S.ina)w.push('INA219: không đọc được U, I.');
  if(!S.tOk)w.push('DS18B20: không đọc được nhiệt độ.');
  if(!S.lvlOk)w.push('HC-SR04: không nhận được tiếng vọng. Kiểm tra dây TRIG/ECHO, cầu chia áp và miệng bình.');
  $('warn').style.display=w.length?'block':'none';$('warn').innerHTML=w.join('<br>');
  pushHist();drawChart();
}

// ---------------------------------------------------------------- biểu đồ
const hist=[];let lastHist=-1;
function pushHist(){
  if(S.sec<lastHist-1){hist.length=0;lastHist=-1;}
  if(S.sec-lastHist>=1||lastHist<0){hist.push({s:S.sec,T:S.t,P:S.p});lastHist=S.sec;if(hist.length>1200)hist.shift();}
}
const ch=$('chart'),cg=ch.getContext('2d');
function drawChart(){
  const r=ch.getBoundingClientRect(),dpr=Math.min(2,devicePixelRatio||1);
  if(ch.width!==Math.round(r.width*dpr)){ch.width=Math.round(r.width*dpr);ch.height=Math.round(r.height*dpr);}
  cg.setTransform(dpr,0,0,dpr,0,0);const W=r.width,H=r.height;cg.clearRect(0,0,W,H);
  const L=40,R=40,T=8,B=22,pw=W-L-R,ph=H-T-B;
  const pts=hist.filter(p=>ok(p.T)||ok(p.P));
  cg.font='11px system-ui,sans-serif';cg.textBaseline='middle';
  let tMin=Infinity,tMax=-Infinity,pMax=1;
  for(const p of pts){if(ok(p.T)){tMin=Math.min(tMin,p.T);tMax=Math.max(tMax,p.T);}if(ok(p.P))pMax=Math.max(pMax,p.P);}
  if(!isFinite(tMin)){tMin=20;tMax=30;}
  const pad=Math.max(.5,(tMax-tMin)*.15);tMin=Math.floor((tMin-pad)*2)/2;tMax=Math.ceil((tMax+pad)*2)/2;pMax=Math.ceil(pMax*1.2);
  const s0=pts.length?pts[0].s:0,s1=pts.length?Math.max(pts[pts.length-1].s,s0+60):60;
  const X=s=>L+(s-s0)/(s1-s0)*pw,YT=v=>T+(1-(v-tMin)/(tMax-tMin))*ph,YP=v=>T+(1-v/pMax)*ph;
  for(let k=0;k<=4;k++){
    const y=T+ph*k/4;cg.strokeStyle='#1c2842';cg.lineWidth=1;cg.beginPath();cg.moveTo(L,y);cg.lineTo(W-R,y);cg.stroke();
    cg.fillStyle='#fb923c';cg.textAlign='right';cg.fillText((tMax-(tMax-tMin)*k/4).toFixed(1),L-6,y);
    cg.fillStyle='#38bdf8';cg.textAlign='left';cg.fillText((pMax*(1-k/4)).toFixed(1),W-R+6,y);
  }
  cg.fillStyle='#8394ad';cg.textBaseline='top';
  cg.textAlign='left';cg.fillText(hms(s0),L,H-B+6);cg.textAlign='right';cg.fillText(hms(s1),W-R,H-B+6);
  if(pts.length<2){cg.textAlign='center';cg.textBaseline='middle';cg.fillText('Đang thu thập dữ liệu…',L+pw/2,T+ph/2);return;}
  const line=(key,Y,color,width,fill)=>{
    cg.beginPath();let started=false;
    for(const p of pts){if(!ok(p[key]))continue;const x=X(p.s),y=Y(p[key]);started?cg.lineTo(x,y):cg.moveTo(x,y);started=true;}
    cg.strokeStyle=color;cg.lineWidth=width;cg.lineJoin='round';cg.stroke();
    if(fill){cg.lineTo(X(pts[pts.length-1].s),T+ph);cg.lineTo(X(pts[0].s),T+ph);cg.closePath();
      const gr=cg.createLinearGradient(0,T,0,T+ph);gr.addColorStop(0,'rgba(251,146,60,.25)');gr.addColorStop(1,'rgba(251,146,60,0)');cg.fillStyle=gr;cg.fill();}
  };
  line('P',YP,'#38bdf8',1.5,false);line('T',YT,'#fb923c',2,true);
}

// ---------------------------------------------------------------- cảnh 3D
const cv=$('scene'),g=cv.getContext('2d');
const cam={yaw:-.55,pitch:.36,spin:true};let drag=null;
cv.addEventListener('pointerdown',e=>{drag={x:e.clientX,y:e.clientY};cv.setPointerCapture(e.pointerId);cv.classList.add('drag');});
cv.addEventListener('pointermove',e=>{if(!drag)return;cam.yaw+=(e.clientX-drag.x)*.01;cam.pitch=clamp(cam.pitch+(e.clientY-drag.y)*.006,.1,1.05);drag={x:e.clientX,y:e.clientY};});
['pointerup','pointercancel'].forEach(t=>cv.addEventListener(t,()=>{drag=null;cv.classList.remove('drag');}));

let s=10,cx=0,base=0,cp=1,sp=0,yaw=0;
const vw={h:15,T:25,heat:0};let pmax=10,pulseT=0;const lastPh=[0,0,0];
const bubbles=[],ripples=[];

// Chiếu trực giao: trục y hướng lên, z hướng về người xem.
function P3(x,y,z){const c=Math.cos(yaw),n=Math.sin(yaw),xr=x*c+z*n,zr=-x*n+z*c;return{x:cx+xr*s,y:base-y*cp*s+zr*sp*s,z:zr*cp+y*sp};}
function E(r,y,ox=0,oz=0){const c=P3(ox,y,oz);return{x:c.x,y:c.y,rx:r*s,ry:Math.max(.01,r*sp*s)};}
function ell(e,a0=0,a1=Math.PI*2,ccw=false){g.beginPath();g.ellipse(e.x,e.y,e.rx,e.ry,0,a0,a1,ccw);}
// Bóng của hình trụ: cung sau của đáy trên + 2 cạnh + cung trước của đáy dưới
function sil(r,y0,y1,ox,oz){const a=E(r,y0,ox,oz),b=E(r,y1,ox,oz);g.beginPath();g.ellipse(b.x,b.y,b.rx,b.ry,0,Math.PI,Math.PI*2);g.lineTo(a.x+a.rx,a.y);g.ellipse(a.x,a.y,a.rx,a.ry,0,0,Math.PI);g.closePath();}
// Mặt trước của hình trụ (giữa hai cung trước)
function front(r,y0,y1){const a=E(r,y0),b=E(r,y1);g.beginPath();g.ellipse(b.x,b.y,b.rx,b.ry,0,Math.PI,0,true);g.lineTo(a.x+a.rx,a.y);g.ellipse(a.x,a.y,a.rx,a.ry,0,0,Math.PI);g.closePath();}
function hGrad(e,stops){const gr=g.createLinearGradient(e.x-e.rx,0,e.x+e.rx,0);stops.forEach(([o,c])=>gr.addColorStop(o,c));return gr;}
function line3(a,b,color,w){g.beginPath();g.moveTo(a.x,a.y);g.lineTo(b.x,b.y);g.strokeStyle=color;g.lineWidth=w;g.lineCap='round';g.stroke();}
function heatRGB(k){const st=[[148,163,184],[234,88,12],[251,191,36],[254,249,195]];const x=clamp(k,0,1)*3,i=Math.min(2,Math.floor(x)),t=x-i;return st[i].map((c,j)=>Math.round(c+(st[i+1][j]-c)*t));}
function label(text,x,y,color,align='left',sub){
  g.font='600 13px system-ui,sans-serif';const w=g.measureText(text).width;
  g.font='11px system-ui,sans-serif';const w2=sub?g.measureText(sub).width:0;
  const bw=Math.max(w,w2)+14,bh=sub?36:22,bx=align==='right'?x-bw:align==='center'?x-bw/2:x,by=y-bh/2;
  g.fillStyle='rgba(10,17,33,.85)';g.strokeStyle='rgba(51,71,102,.9)';g.lineWidth=1;
  g.beginPath();g.roundRect?g.roundRect(bx,by,bw,bh,7):g.rect(bx,by,bw,bh);g.fill();g.stroke();
  g.textAlign='left';g.textBaseline='middle';g.fillStyle=color;g.font='600 13px system-ui,sans-serif';g.fillText(text,bx+7,sub?by+12:y);
  if(sub){g.fillStyle='#8394ad';g.font='11px system-ui,sans-serif';g.fillText(sub,bx+7,by+26);}
}
function arrow(x,y0,y1,color){
  g.strokeStyle=color;g.fillStyle=color;g.lineWidth=1.5;g.beginPath();g.moveTo(x,y0);g.lineTo(x,y1);g.stroke();
  [[y0,1],[y1,-1]].forEach(([y,dir])=>{if(Math.abs(y1-y0)<10)return;g.beginPath();g.moveTo(x,y);g.lineTo(x-4,y+7*dir);g.lineTo(x+4,y+7*dir);g.closePath();g.fill();});
}

function geo(){
  const area=S.area>5?S.area:63.62,cap=S.cap||1500,R=Math.sqrt(area/Math.PI),hFull=cap/area;
  const dE=S.dEmpty>3?S.dEmpty:30,top=Math.max(dE-1.1,hFull*1.05),sY=Math.max(dE,top+.6);
  return{area,cap,R,Ro:R+1.4,hFull,top,sY,rh:Math.min(2.8,R*.75)};
}

function draw(W,H,G,dt){
  yaw=cam.yaw;cp=Math.cos(cam.pitch);sp=Math.sin(cam.pitch);
  const {R,Ro,top,sY,hFull,area,cap,rh}=G,ext=sY+1.6;
  s=Math.min((H-70)/(ext*cp+(Ro+1.2)*2*sp+1.2),(W-230)/(2*Ro+1),(W*.62)/(2*Ro));
  cx=W*.47;base=H/2+16+((ext+.6)*cp+1.2*sp-(Ro+1)*sp-1.2)*s/2;
  const h=vw.h,T=vw.T,heat=vw.heat,hasWater=h>.05;
  const Tn=clamp((T-20)/55,0,1),hue=200-180*Tn;  // nước lạnh xanh lam -> nóng cam

  // Bóng đổ + đế
  const sh=E(Ro*1.7,-1.2);g.save();g.translate(sh.x,sh.y);g.scale(1,sh.ry/sh.rx);
  let gr=g.createRadialGradient(0,0,0,0,0,sh.rx);gr.addColorStop(0,'rgba(0,0,0,.6)');gr.addColorStop(1,'rgba(0,0,0,0)');
  g.fillStyle=gr;g.beginPath();g.arc(0,0,sh.rx,0,Math.PI*2);g.fill();g.restore();
  sil(Ro+.5,-1.2,-.5);g.fillStyle=hGrad(E(Ro+.5,0),[[0,'#1a2436'],[.35,'#334155'],[1,'#141c2b']]);g.fill();
  ell(E(Ro+.5,-.5));g.fillStyle='#263247';g.fill();g.strokeStyle='#3b4a63';g.lineWidth=1;g.stroke();

  // Vỏ ngoài (cách nhiệt trong suốt) và cốc trong: phần phía sau
  sil(Ro,-.5,top);g.fillStyle='rgba(148,163,184,.05)';g.fill();
  ell(E(Ro,top),Math.PI,Math.PI*2);g.strokeStyle='rgba(203,213,225,.22)';g.lineWidth=1.2;g.stroke();
  sil(R,0,top);g.fillStyle=hGrad(E(R,0),[[0,'rgba(56,189,248,.10)'],[.5,'rgba(56,189,248,.03)'],[1,'rgba(56,189,248,.09)']]);g.fill();
  ell(E(R,0));g.fillStyle='rgba(148,163,184,.10)';g.fill();
  ell(E(R,top),Math.PI,Math.PI*2);g.strokeStyle='rgba(186,230,253,.35)';g.stroke();

  // Dây đốt xoắn
  const rc=R*.4,cy0=1,cy1=Math.max(2.5,Math.min(hFull*.4,9)),turns=6.5,N=180,pts=[];
  for(let k=0;k<=N;k++){const a=k/N*turns*Math.PI*2;pts.push(P3(rc*Math.cos(a),cy0+(cy1-cy0)*k/N,rc*Math.sin(a)));}
  const [hr,hg,hb]=heatRGB(heat);
  const leadA=[P3(rc,cy0,0),P3(rc+.6,cy0,0),P3(rc+.6,top+2.4,0)],leadB=[P3(-rc,cy1,0),P3(-rc,top+2.4,0)];
  const leads=()=>{line3(leadA[0],leadA[1],'#dc2626',2.2);line3(leadA[1],leadA[2],'#dc2626',2.2);line3(leadB[0],leadB[1],'#475569',2.2);};
  leads();
  for(const pass of [0,1]){
    for(let k=0;k<N;k++){
      const a=pts[k],b=pts[k+1],back=(a.z+b.z)<0;if((pass===0)!==back)continue;
      g.strokeStyle=`rgba(${hr},${hg},${hb},${back?.5:1})`;g.lineWidth=Math.max(2,.28*s);g.lineCap='round';
      g.shadowColor=`rgba(${hr},${hg},${hb},.9)`;g.shadowBlur=pass?14*heat:0;
      g.beginPath();g.moveTo(a.x,a.y);g.lineTo(b.x,b.y);g.stroke();
    }
  }
  g.shadowBlur=0;

  // Đầu dò DS18B20
  const pa=2.35,px=R*.62*Math.cos(pa),pz=R*.62*Math.sin(pa);
  const pBot=P3(px,1.1,pz),pMid=P3(px,4,pz),pTop=P3(px,top+2.6,pz),pw=Math.max(3,.55*s);
  line3(pBot,pTop,'#94a3b8',pw);line3(pBot,pMid,'#64748b',pw+.5);
  g.beginPath();g.moveTo(pMid.x-pw*.25,pMid.y);g.lineTo(pTop.x-pw*.25,pTop.y);g.strokeStyle='rgba(241,245,249,.6)';g.lineWidth=1;g.stroke();

  // Nước
  if(hasWater){
    sil(R*.985,.02,h);
    g.fillStyle=hGrad(E(R,0),[[0,`hsla(${hue},80%,42%,.62)`],[.45,`hsla(${hue},85%,58%,.42)`],[1,`hsla(${hue},80%,38%,.66)`]]);g.fill();
    const sf=E(R*.985,h);ell(sf);g.fillStyle=`hsla(${hue},90%,72%,.30)`;g.fill();g.strokeStyle=`hsla(${hue},95%,86%,.8)`;g.lineWidth=1.3;g.stroke();
    // gợn sáng trên mặt nước
    const tt=performance.now()/1000;g.strokeStyle=`hsla(${hue},100%,92%,.25)`;g.lineWidth=1;
    for(let k=1;k<=2;k++){const r=R*(.35+.25*k+.03*Math.sin(tt*2+k));ell(E(r,h),3.6+k*.3+Math.sin(tt+k)*.2,4.6+k*.3+Math.sin(tt+k)*.2);g.stroke();}
    for(let k=ripples.length-1;k>=0;k--){const rp=ripples[k];rp.r+=dt*3.2;rp.life-=dt*1.1;
      if(rp.life<=0||rp.r>R*.95){ripples.splice(k,1);continue;}
      ell(E(rp.r,h));g.strokeStyle=`rgba(196,181,253,${rp.life*.55})`;g.lineWidth=1.2;g.stroke();}
    // Bọt khí khi dây đốt nóng
    if(h>cy1&&Math.random()<heat*dt*30)bubbles.push({a:Math.random()*Math.PI*2,r:Math.random()*rc*1.2,y:cy0+Math.random()*(cy1-cy0),v:2+Math.random()*2.5,sz:.1+Math.random()*.16,ph:Math.random()*6});
    for(let k=bubbles.length-1;k>=0;k--){const b=bubbles[k];b.y+=b.v*dt*2;b.ph+=dt*4;
      if(b.y>=h-.1){bubbles.splice(k,1);continue;}
      const q=P3(b.r*Math.cos(b.a)+Math.sin(b.ph)*.15,b.y,b.r*Math.sin(b.a));
      g.beginPath();g.arc(q.x,q.y,Math.max(1.2,b.sz*s),0,Math.PI*2);g.strokeStyle='rgba(255,255,255,.55)';g.lineWidth=1;g.stroke();}
  }else{bubbles.length=0;}

  // Cốc trong: mặt kính phía trước, vạch chia
  front(R,0,top);g.fillStyle=hGrad(E(R,0),[[0,'rgba(255,255,255,.10)'],[.1,'rgba(255,255,255,.24)'],[.18,'rgba(255,255,255,.03)'],[.82,'rgba(255,255,255,.02)'],[.92,'rgba(255,255,255,.13)'],[1,'rgba(255,255,255,.04)']]);g.fill();
  {const a=E(R,0),b=E(R,top);g.strokeStyle='rgba(186,230,253,.55)';g.lineWidth=1.2;
   g.beginPath();g.moveTo(b.x-b.rx,b.y);g.lineTo(a.x-a.rx,a.y);g.ellipse(a.x,a.y,a.rx,a.ry,0,Math.PI,0,true);g.lineTo(b.x+b.rx,b.y);g.stroke();
   ell(b,0,Math.PI);g.strokeStyle='rgba(224,242,254,.7)';g.stroke();}
  g.font='10px system-ui,sans-serif';g.textBaseline='middle';g.textAlign='right';
  for(let ml=250;ml<=cap+1;ml+=250){
    const y=ml/area;if(y>top)break;const e=E(R,y),full=ml>=cap;
    ell(e,full?.35:1.95,full?Math.PI-.15:2.5);g.strokeStyle=full?'rgba(251,191,36,.9)':'rgba(224,242,254,.6)';g.lineWidth=full?1.6:1;
    if(full)g.setLineDash([5,4]);g.stroke();g.setLineDash([]);
    const lx=e.x+e.rx*Math.cos(2.55)-4,ly=e.y+e.ry*Math.sin(2.55);
    g.fillStyle=full?'#fbbf24':'rgba(224,242,254,.75)';g.fillText(full?'1,5 L':ml,lx,ly);
  }

  // Vỏ ngoài: mặt trước
  front(Ro,-.5,top);g.fillStyle=hGrad(E(Ro,0),[[0,'rgba(255,255,255,.07)'],[.08,'rgba(255,255,255,.16)'],[.16,'rgba(255,255,255,.02)'],[.88,'rgba(255,255,255,.02)'],[.95,'rgba(255,255,255,.09)'],[1,'rgba(255,255,255,.03)']]);g.fill();
  {const a=E(Ro,-.5),b=E(Ro,top);g.strokeStyle='rgba(203,213,225,.35)';g.lineWidth=1.2;
   g.beginPath();g.moveTo(b.x-b.rx,b.y);g.lineTo(a.x-a.rx,a.y);g.ellipse(a.x,a.y,a.rx,a.ry,0,Math.PI,0,true);g.lineTo(b.x+b.rx,b.y);g.stroke();}

  // Nắp (acrylic khói) có lỗ ở giữa cho sóng siêu âm
  const lt=top+.5;front(Ro+.2,top,lt);g.fillStyle='rgba(51,65,85,.9)';g.fill();
  {const o=E(Ro+.2,lt),hl=E(rh,lt);g.beginPath();g.ellipse(o.x,o.y,o.rx,o.ry,0,0,Math.PI*2);g.moveTo(hl.x+hl.rx,hl.y);g.ellipse(hl.x,hl.y,hl.rx,hl.ry,0,0,Math.PI*2);
   g.fillStyle='rgba(71,85,105,.72)';g.fill('evenodd');g.strokeStyle='rgba(148,163,184,.6)';g.lineWidth=1;g.stroke();}

  // Phần trên nắp: dây dẫn, đầu dò, dây cáp
  leads();
  [leadA[2],leadB[1]].forEach((q,k)=>{g.beginPath();g.arc(q.x,q.y,Math.max(3,.35*s),0,Math.PI*2);g.fillStyle=k?'#334155':'#b91c1c';g.fill();});
  {const lp=P3(px,lt,pz);line3(lp,pTop,'#94a3b8',pw);
   const c1=P3(px*1.2,top+5,pz*1.2),c2=P3(px*2.2,top+3.5,pz*2.2);g.beginPath();g.moveTo(pTop.x,pTop.y);g.quadraticCurveTo(c1.x,c1.y,c2.x,c2.y);g.strokeStyle='#1e293b';g.lineWidth=3;g.stroke();}

  // HC-SR04 trên giá đỡ
  const post=Math.max(3.2,rh+.5),pcbY=sY+1.2;
  [-1,1].forEach(k=>line3(P3(k*post,lt,0),P3(k*post,pcbY,0),'#64748b',3));
  line3(P3(-post,pcbY,-1.05),P3(post,pcbY,-1.05),'#64748b',3);
  [-1,1].forEach(k=>{line3(P3(k*post,pcbY,0),P3(k*post,pcbY,-1.05),'#64748b',3);});
  const tx=[-1.3,1.3].map(x=>({x,p:P3(x,sY,0)})).sort((a,b)=>a.p.z-b.p.z);
  for(const t of tx){sil(.8,sY,pcbY,t.x,0);
    g.fillStyle=hGrad(E(.8,sY,t.x,0),[[0,'#64748b'],[.4,'#e2e8f0'],[1,'#475569']]);g.fill();g.strokeStyle='#334155';g.lineWidth=1;g.stroke();}
  const pcb=(y,col)=>{const c=[[-2.25,-1],[2.25,-1],[2.25,1],[-2.25,1]].map(([x,z])=>P3(x,y,z));g.beginPath();c.forEach((q,k)=>k?g.lineTo(q.x,q.y):g.moveTo(q.x,q.y));g.closePath();g.fillStyle=col;g.fill();return c;};
  pcb(pcbY,'#1e3a8a');const pc=pcb(pcbY+.18,'#2563eb');g.strokeStyle='#1d4ed8';g.lineWidth=1;g.stroke();
  {const m=P3(0,pcbY+.18,.55);g.fillStyle='#cbd5e1';[-1.5,-.5,.5,1.5].forEach(k=>{const q=P3(k*.35,pcbY+.18,-.85);g.fillRect(q.x-1.5,q.y-3,3,3);});
   g.fillStyle='rgba(255,255,255,.85)';g.font=`600 ${Math.max(8,Math.min(11,s*.55))}px system-ui,sans-serif`;g.textAlign='center';g.textBaseline='middle';g.fillText('HC-SR04',m.x,m.y);}

  // Sóng siêu âm: phát (xanh) xuống mặt nước, phản xạ (tím) về bộ thu
  if(S.lvlOk&&hasWater&&sY-h>.5){
    {const a=P3(-2.1,sY,0),b=P3(-.5,sY,0),c=P3(1,h,0),d=P3(-1,h,0);
     g.beginPath();g.moveTo(a.x,a.y);g.lineTo(b.x,b.y);g.lineTo(c.x,c.y);g.lineTo(d.x,d.y);g.closePath();g.fillStyle='rgba(56,189,248,.06)';g.fill();}
    pulseT+=dt/1.2;
    for(let k=0;k<3;k++){
      const ph=(pulseT+k/3)%1;if(lastPh[k]<.5&&ph>=.5)ripples.push({r:.3,life:1});lastPh[k]=ph;
      let q,y,x,r,col;
      if(ph<.5){q=ph/.5;y=sY-(sY-h)*q;x=-1.3*(1-q);r=.7+q*1.4;col=`rgba(56,189,248,${.9-q*.4})`;}
      else{q=(ph-.5)/.5;y=h+(sY-h)*q;x=1.3*q;r=2.1-q*1.3;col=`rgba(167,139,250,${.85-q*.35})`;}
      ell(E(r,y,x,0));g.strokeStyle=col;g.lineWidth=2;g.stroke();
    }
  }

  // Kích thước h và d
  const yb=E(0,0).y,yw=E(0,h).y,ys=E(0,sY).y,xd=cx+(Ro+1.4)*s+14;
  g.setLineDash([3,4]);g.strokeStyle='rgba(148,163,184,.45)';g.lineWidth=1;
  [[yb,R],[yw,R],[ys,1.3+.8]].forEach(([y,r])=>{g.beginPath();g.moveTo(cx+r*s,y);g.lineTo(xd+6,y);g.stroke();});
  g.setLineDash([]);
  if(hasWater)arrow(xd,yb,yw,'#60a5fa');
  if(S.lvlOk||mode!=='live')arrow(xd,yw,ys,'#a78bfa');
  label('h = '+f(S.h,1)+' cm',xd+10,(yb+yw)/2,'#93c5fd','left','mực nước');
  label('d = '+f(S.d,1)+' cm',xd+10,(yw+ys)/2,'#c4b5fd','left','HC-SR04 đo');

  // Nhãn bên trái: thể tích, nhiệt độ; bên trên: dây đốt
  const xl=cx-(Ro+1)*s-10;
  g.setLineDash([3,4]);g.strokeStyle='rgba(148,163,184,.45)';g.beginPath();g.moveTo(cx-R*s,yw);g.lineTo(xl,yw);g.stroke();g.setLineDash([]);
  label((ok(S.v)?Math.round(S.v):'--')+' ml',xl,yw,'#e0f2fe','right',f(S.pct,0)+'% của 1,5 L');
  const yT=Math.max(yw+46,E(0,h*.55).y),yP=Math.max(yT+46,E(0,(cy0+cy1)/2).y);
  label(f(S.t,2)+' °C',xl,yT,`hsl(${hue},90%,70%)`,'right','DS18B20');
  label(f(S.p,1)+' W',xl,yP,`rgb(${heatRGB(Math.max(.35,heat)).join(',')})`,'right','dây đốt');
}

let lastF=0;
function frame(ts){
  const dt=Math.min(.05,(ts-lastF)/1000||0);lastF=ts;
  const r=cv.getBoundingClientRect(),dpr=Math.min(2,devicePixelRatio||1);
  if(cv.width!==Math.round(r.width*dpr)||cv.height!==Math.round(r.height*dpr)){cv.width=Math.round(r.width*dpr);cv.height=Math.round(r.height*dpr);}
  g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,r.width,r.height);
  if(cam.spin&&!drag)cam.yaw+=dt*.12;
  const G=geo();
  if(ok(S.h))vw.h+=(clamp(S.h,0,G.top-.3)-vw.h)*Math.min(1,dt*3);
  if(ok(S.t))vw.T+=(S.t-vw.T)*Math.min(1,dt*2);
  const p=Math.max(0,S.p||0);pmax+=(Math.max(10,p*1.25)-pmax)*Math.min(1,dt*.5);
  vw.heat+=(clamp(p/pmax,0,1)-vw.heat)*Math.min(1,dt*2);
  draw(r.width,r.height,G,dt);
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- điều khiển
let toastTimer;
function toast(msg,good=true){const t=$('toast');t.textContent=msg;t.className='toast show'+(good?'':' err');clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.className='toast',3500);}
async function post(path){
  if(mode!=='live'){
    if(path==='/reset'){Object.assign(S,{sec:0,qe:0,qw:0,cw:null,t0:S.t,dT:0});toast('Mô phỏng: đã bắt đầu lần đo mới.');}
    else toast('Hiệu chuẩn chỉ dùng được khi đã kết nối ESP32.',false);
    return;
  }
  try{const r=await fetch(BASE+path,{method:'POST'});const j=await r.json();toast(j.msg,j.ok);fetchData();}
  catch(e){toast('Không gửi được lệnh tới ESP32.',false);}
}
$('bReset').onclick=()=>post('/reset');
$('bEmpty').onclick=()=>{if(confirm('Bình đang RỖNG hoàn toàn và HC-SR04 đã gắn cố định trên nắp?'))post('/cal?m=empty');};
$('bFull').onclick=()=>{if(confirm('Đã đổ ĐÚNG 1,5 L nước vào bình và mặt nước đã đứng yên?'))post('/cal?m=full');};
$('bSpin').onclick=()=>{cam.spin=!cam.spin;$('bSpin').firstChild.textContent='Tự xoay: '+(cam.spin?'bật':'tắt');};

tick();setInterval(tick,500);requestAnimationFrame(frame);
})();
</script>
</body>
</html>
)rawliteral";
