// Motion for every page: entrances, scroll reveals, responsive buttons, tab transitions, count-ups.
// One stylesheet and one script, added by shell(). Everything is off under prefers-reduced-motion.

export const MOTION_CSS = `
:root{--ease:cubic-bezier(.2,.8,.2,1);--spring:cubic-bezier(.34,1.56,.64,1)}
/* background glow drifts slowly */
body::before{animation:aurora 18s ease-in-out infinite alternate}
@keyframes aurora{0%{transform:translate3d(0,0,0) scale(1)}50%{transform:translate3d(-3%,2%,0) scale(1.06)}100%{transform:translate3d(3%,-1%,0) scale(1.02)}}
/* nav gets a shadow once you scroll */
nav.top{transition:height .3s var(--ease)}
body>.wrap:first-of-type{transition:box-shadow .3s,background .3s}
body.scrolled>.wrap:first-of-type{box-shadow:0 0 0 100vmax rgba(10,10,12,.82),0 10px 30px -18px rgba(0,0,0,.9)}
.logo svg{transition:transform .5s var(--spring)}.logo:hover svg{transform:rotate(-12deg) scale(1.12)}
/* buttons: lift on hover, press on tap, ripple */
.btn,.fchip,.lnk,.rbtn,.tabs a,.sw{-webkit-tap-highlight-color:transparent}
.btn{position:relative;overflow:hidden;isolation:isolate;transition:transform .25s var(--spring),box-shadow .25s var(--ease),background .25s,border-color .25s,color .2s,opacity .2s}
.btn:hover{transform:translateY(-2px)}
.btn.primary:hover{box-shadow:0 16px 46px -10px rgba(185,166,255,.85)}
.btn.ghost:hover{border-color:rgba(255,255,255,.28);background:#232328}
.btn:active{transform:translateY(0) scale(.96);transition-duration:.08s}
.btn:disabled{opacity:.6;transform:none;cursor:progress}
.btn.primary::after{content:"";position:absolute;inset:0;z-index:-1;background:linear-gradient(110deg,transparent 30%,rgba(255,255,255,.45) 50%,transparent 70%);transform:translateX(-120%);transition:transform .7s var(--ease)}
.btn.primary:hover::after{transform:translateX(120%)}
.rip{position:absolute!important;border-radius:50%;pointer-events:none;background:currentColor;opacity:.25;transform:scale(0);animation:rip .6s var(--ease) forwards}
@keyframes rip{to{transform:scale(1);opacity:0}}
.lnk{display:inline-block;transition:transform .25s var(--spring),color .2s}.lnk:hover{transform:translateX(3px)}
a.cite,.md a{transition:color .2s,text-shadow .2s}a.cite:hover,.md a:hover{text-shadow:0 0 14px rgba(185,166,255,.6)}
/* cards that do something lift and glow */
a.card,.card.alert,.card.act,.card.step,.card.hold{transition:transform .35s var(--spring),border-color .25s,box-shadow .35s var(--ease)}
a.card:hover,.card.alert:hover,.card.act:hover,.card.step:hover{transform:translateY(-3px);border-color:rgba(255,255,255,.2);box-shadow:0 22px 50px -24px rgba(0,0,0,.95),0 0 0 1px rgba(185,166,255,.08)}
a.card:active{transform:scale(.985);transition-duration:.08s}
.card.step:hover .n{color:var(--text)}.card.step .n{transition:color .2s}
/* chips, switches */
.fchip{transition:transform .2s var(--spring),background .2s,border-color .2s,color .2s}
.fchip:hover{border-color:rgba(255,255,255,.26)}.fchip:active{transform:scale(.93)}
.fchip.on{animation:pop .35s var(--spring)}
@keyframes pop{0%{transform:scale(.92)}100%{transform:scale(1)}}
.sw{transition:background .25s var(--ease),box-shadow .25s}.sw::after{transition:transform .35s var(--spring),width .2s var(--ease)}
.sw:active::after{width:30px}.sw:checked:active::after{transform:translateX(16px)}
.sw:checked{box-shadow:0 0 18px -4px rgba(185,166,255,.8)}
.group .it{transition:background .2s}.group label.it{cursor:pointer}
/* tabs: icon pops, desktop has a sliding highlight */
.tabs a{transition:color .2s,transform .2s var(--spring)}.tabs a:active{transform:scale(.92)}
.tabs a svg{transition:transform .35s var(--spring),color .2s}
.tabs a.on svg{animation:tabpop .45s var(--spring)}
@keyframes tabpop{0%{transform:scale(.7) translateY(3px)}60%{transform:scale(1.18) translateY(-2px)}100%{transform:none}}
.tabs span.pill{transition:background .3s var(--ease)}
.tabs .tind{position:absolute;top:6px;bottom:6px;left:0;border-radius:16px;background:color-mix(in srgb,var(--violet) 16%,transparent);transition:transform .45s var(--spring),width .45s var(--spring);pointer-events:none;z-index:0}
.tabs.has-ind a.on{background:none}.tabs a>*:not(.rip){position:relative;z-index:1}
/* a tab's screen slides in when you switch to it */
[data-tab].tabin{animation:tabin .45s var(--ease)}
@keyframes tabin{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
/* entrances */
.rv{opacity:0;transform:translateY(22px);transition:opacity .7s var(--ease),transform .7s var(--ease);transition-delay:var(--d,0s)}
.rv.in{opacity:1;transform:none}
.hero .label,.hero h1,.hero .lede,.hero .cta,.hero p.mono,.hero-gauge{animation:rise .9s var(--ease) both}
.hero h1{animation-delay:.08s}.hero .lede{animation-delay:.2s}.hero .cta{animation-delay:.32s}.hero p.mono{animation-delay:.42s}.hero-gauge{animation:gaugein 1.2s var(--ease) .15s both}
@keyframes rise{from{opacity:0;transform:translateY(26px)}to{opacity:1;transform:none}}
@keyframes gaugein{from{opacity:0;transform:scale(.86) rotate(-6deg)}to{opacity:1;transform:none}}
.hero-gauge svg{transition:transform .25s ease-out;will-change:transform}
.hero h1 em{font-style:normal;background:linear-gradient(90deg,var(--text),var(--violet),var(--text));background-size:200% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:sheen 6s linear infinite}
@keyframes sheen{to{background-position:-200% 0}}
.invite{position:relative;overflow:hidden}
.invite::before{content:"";position:absolute;inset:-40%;background:conic-gradient(from 0deg,transparent,rgba(185,166,255,.14),transparent 40%);animation:spin 14s linear infinite;pointer-events:none}
.invite>*{position:relative}
@keyframes spin{to{transform:rotate(360deg)}}
/* data animates in */
.fb i{transition:width 1.1s var(--ease)}
.spark polyline{stroke-dasharray:1;stroke-dashoffset:1;animation:draw 1.4s var(--ease) .2s forwards}
.spark polygon{opacity:0;animation:fadein 1s ease .8s forwards}.spark.big polygon{animation-name:fadeinbig}@keyframes fadeinbig{to{opacity:1}}
.chart [data-range]:not([hidden]) polyline{animation:draw 1.2s var(--ease) forwards}
@keyframes draw{to{stroke-dashoffset:0}}@keyframes fadein{to{opacity:.18}}
.sk{background:linear-gradient(90deg,#232328 0%,#2e2e35 50%,#232328 100%);background-size:200% 100%;animation:skel 1.4s ease-in-out infinite}
@keyframes skel{from{background-position:100% 0}to{background-position:-100% 0}}
.badge{animation:badge 2.4s var(--spring) infinite}
@keyframes badge{0%,70%,100%{transform:scale(1)}80%{transform:scale(1.25)}90%{transform:scale(.95)}}
.vchip{transition:transform .25s var(--spring)}.card:hover .vchip{transform:scale(1.04)}
.modal{animation:modal .5s var(--spring) both}
@keyframes modal{from{opacity:0;transform:translateY(24px) scale(.96)}to{opacity:1;transform:none}}
[data-step]:not([hidden]){animation:tabin .4s var(--ease)}
.rprog li{animation:tabin .35s var(--ease)}
.err:not([hidden]){animation:shake .4s ease}
@keyframes shake{20%,60%{transform:translateX(-5px)}40%,80%{transform:translateX(5px)}}
.save.ok{background:var(--green);animation:pop .4s var(--spring)}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}.rv{opacity:1;transform:none}.spark polyline{stroke-dashoffset:0}.spark polygon{opacity:.18}.spark.big polygon{opacity:1}}
`;

export const MOTION_JS = `
(function(){
const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
// nav shadow on scroll
const onScroll=()=>document.body.classList.toggle('scrolled',scrollY>8);addEventListener('scroll',onScroll,{passive:true});onScroll();
// ripple on anything tappable
addEventListener('pointerdown',(e)=>{if(reduce)return;const el=e.target.closest&&e.target.closest('.btn,.fchip,a.card,.tabs a');if(!el||el.disabled)return;
  const r=el.getBoundingClientRect(),s=Math.max(r.width,r.height)*2.2,d=document.createElement('span');d.className='rip';
  d.style.cssText='width:'+s+'px;height:'+s+'px;left:'+(e.clientX-r.left-s/2)+'px;top:'+(e.clientY-r.top-s/2)+'px';
  if(getComputedStyle(el).position==='static')el.style.position='relative';el.style.overflow='hidden';el.appendChild(d);setTimeout(()=>d.remove(),650);},{passive:true});
// scroll reveals, staggered within each group
const sel='.steps .step,.invite,.label#how,.hold-grid .hold,.alerts .alert,.acts .act,.group,.funnel,.sec,.page .card,.box,.md h2,.md p,.md li,footer,.note';
const io=reduce?null:new IntersectionObserver((es)=>{for(const x of es)if(x.isIntersecting){x.target.classList.add('in');io.unobserve(x.target);grow(x.target);}},{rootMargin:'0px 0px -6% 0px'});
const groups=new Map();
for(const el of document.querySelectorAll(sel)){if(el.closest('.pin')||el.closest('.modal'))continue;const p=el.parentElement;const n=groups.get(p)||0;groups.set(p,n+1);
  el.style.setProperty('--d',Math.min(n,8)*0.06+'s');if(io){el.classList.add('rv');io.observe(el);}}
// funnel bars grow when seen
function grow(el){for(const i of el.querySelectorAll?el.querySelectorAll('.fb i'):[]){const w=i.dataset.w;if(w)requestAnimationFrame(()=>i.style.width=w);}}
for(const i of document.querySelectorAll('.fb i')){i.dataset.w=i.style.width;if(!reduce)i.style.width='0';}
// sparklines draw themselves
for(const p of document.querySelectorAll('.spark polyline'))p.setAttribute('pathLength','1');
// money counts up
function countUp(el){const txt=el.textContent.trim();const m=txt.match(/^([^0-9-]*)([0-9,]+(?:\\.[0-9]+)?)(.*)$/);if(!m||reduce)return;
  const target=parseFloat(m[2].replace(/,/g,''));const dec=(m[2].split('.')[1]||'').length;const t0=performance.now(),dur=1100;
  const f=(t)=>{const k=Math.min(1,(t-t0)/dur),v=target*(1-Math.pow(1-k,3));el.textContent=m[1]+v.toLocaleString('en-US',{minimumFractionDigits:dec,maximumFractionDigits:dec})+m[3];if(k<1)requestAnimationFrame(f);};requestAnimationFrame(f);}
for(const el of document.querySelectorAll('.total .num,.tprice'))countUp(el);
// tabs: sliding highlight on desktop, screen slides in on switch
const tabs=document.querySelector('.tabs');
function placeInd(){if(!tabs)return;const on=tabs.querySelector('a.on');let ind=tabs.querySelector('.tind');
  if(innerWidth<900||!on){if(ind)ind.remove();tabs.classList.remove('has-ind');return;}
  if(!ind){ind=document.createElement('i');ind.className='tind';tabs.prepend(ind);tabs.classList.add('has-ind');}
  ind.style.width=on.offsetWidth+'px';ind.style.transform='translateX('+on.offsetLeft+'px)';}
function enterTab(){const s=document.querySelector('[data-tab]:not([hidden])');if(!s||reduce)return;s.classList.remove('tabin');void s.offsetWidth;s.classList.add('tabin');
  for(const el of s.querySelectorAll('.rv:not(.in)'))io&&io.observe(el);grow(s);}
addEventListener('hashchange',()=>requestAnimationFrame(()=>{placeInd();enterTab();setTimeout(placeInd,700);}));addEventListener('resize',placeInd);
document.fonts&&document.fonts.ready.then(placeInd);placeInd();
// hero gauge leans toward the pointer
const g=document.querySelector('.hero-gauge svg');
if(g&&!reduce&&matchMedia('(pointer:fine)').matches)addEventListener('pointermove',(e)=>{const x=e.clientX/innerWidth-.5,y=e.clientY/innerHeight-.5;g.style.transform='perspective(800px) rotateY('+(x*10)+'deg) rotateX('+(-y*8)+'deg)';},{passive:true});
})();
`;
