// 원클릭 만들기 결과물 템플릿. AI는 검증된 구조의 내용(JSON)만 만들고, 화면·상호작용·접근성·모션은
// 이 템플릿이 책임진다. 결과 HTML은 외부 자원 없이 동작하며 sandbox(불투명 출처)에서 열리므로
// localStorage·쿠키·네트워크를 쓰지 않고 상태는 메모리에만 둔다.

export type CreateKind = 'shop'|'landing'|'app'|'poster'|'motion';
export type Palette = {accent:string};
export type ShopContent = {
  brand:string; tagline:string; intro:string; palette:Palette; categories:string[];
  products:{name:string;category:string;price:number;description:string;badge:string}[];
  freeShippingOver:number; shippingFee:number; shippingNote:string; returnNote:string;
  faq:{q:string;a:string}[];
};
export type LandingContent = {
  brand:string; headline:string; subhead:string; cta:string; palette:Palette;
  features:{title:string;text:string}[]; steps:{title:string;text:string}[];
  faq:{q:string;a:string}[]; contactNote:string;
};
export type AppContent = {
  name:string; purpose:string; palette:Palette;
  tabs:{label:string;items:{title:string;meta:string;detail:string}[]}[];
  form:{title:string;submitLabel:string;fields:{label:string;type:'text'|'number'|'date'|'select';options:string[]}[]};
};
export type PosterContent = {
  headline:string; subline:string; footer:string; motif:'circles'|'grid'|'waves'|'diagonal';
  palette:{background:string;foreground:string;accent:string}; imagePrompt:string;
};
export type MotionContent = {
  title:string; format:'landscape'|'portrait'; style:'fade'|'slide'|'zoom'; palette:{background:string;foreground:string;accent:string};
  scenes:{headline:string;text:string;seconds:number}[]; videoPrompt:string;
};
export type CreateContent = ShopContent|LandingContent|AppContent|PosterContent|MotionContent;

const entities:Record<string,string> = {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
export const esc = (value:string) => value.replace(/[&<>"']/g, char => entities[char]);
// JSON inside <script> must not be able to close the tag or start a comment.
const scriptJson = (value:unknown) => JSON.stringify(value).replace(/</g,'\\u003c').replace(/>/g,'\\u003e').replace(/&/g,'\\u0026')
  .replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
const won = (value:number) => new Intl.NumberFormat('ko-KR').format(value)+'원';

function rgb(hex:string){
  const value=parseInt(hex.slice(1),16);
  return [(value>>16)&255,(value>>8)&255,value&255];
}
function luminance(hex:string){
  const [r,g,b]=rgb(hex).map(channel=>{const c=channel/255;return c<=.03928?c/12.92:((c+.055)/1.055)**2.4;});
  return .2126*r+.7152*g+.0722*b;
}
export function contrast(a:string,b:string){
  const [x,y]=[luminance(a),luminance(b)].sort((p,q)=>q-p);
  return (x+.05)/(y+.05);
}
const ink = (hex:string) => contrast(hex,'#ffffff')>=contrast(hex,'#111111')?'#ffffff':'#111111';
// Accent used as text/border must stay readable on both page backgrounds; mix toward the background until 3:1.
function readable(hex:string,background:string){
  let [r,g,b]=rgb(hex);const [br,bg,bb]=rgb(background);
  for(let step=0;step<10&&contrast('#'+[r,g,b].map(v=>Math.round(v).toString(16).padStart(2,'0')).join(''),background)<3;step++){
    const toward=luminance(background)>.5?0:255;
    r+=(toward-r)*.18;g+=(toward-g)*.18;b+=(toward-b)*.18;void br;void bg;void bb;
  }
  return '#'+[r,g,b].map(v=>Math.round(v).toString(16).padStart(2,'0')).join('');
}

const fontStack = "Pretendard,'Apple SD Gothic Neo','Noto Sans KR','Malgun Gothic',system-ui,-apple-system,sans-serif";

function base(accent:string){
  return `:root{color-scheme:light dark;--accent:${accent};--accent-ink:${ink(accent)};--accent-text:${readable(accent,'#fbfaf7')};
--bg:#fbfaf7;--fg:#1c1f1d;--muted:#5d655f;--line:#e2e0d8;--card:#ffffff;--soft:#f1efe8;--radius:14px;--ease:cubic-bezier(.22,1,.36,1)}
@media (prefers-color-scheme:dark){:root{--accent-text:${readable(accent,'#121513')};--bg:#121513;--fg:#eef1ee;--muted:#a7b0aa;--line:#2b312d;--card:#1a1e1b;--soft:#20251f}}
*,*::before,*::after{box-sizing:border-box}
[hidden]{display:none!important}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font-family:${fontStack};font-size:1rem;line-height:1.65;word-break:keep-all;overflow-wrap:anywhere}
h1,h2,h3{line-height:1.3;letter-spacing:-.02em;text-wrap:balance;margin:0}
p{margin:0}
a{color:var(--accent-text)}
button,input,select,textarea{font:inherit;color:inherit}
:focus-visible{outline:3px solid var(--accent-text);outline-offset:3px}
.wrap{width:min(1120px,100% - 32px);margin-inline:auto}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;padding:0 18px;border-radius:999px;border:1px solid var(--line);background:var(--card);cursor:pointer;font-weight:600;text-decoration:none;color:var(--fg);transition:transform .16s cubic-bezier(.2,0,0,1),background-color .16s,border-color .16s}
.btn:active{transform:scale(.97)}
.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
.muted{color:var(--muted)}
.skip{position:absolute;left:12px;top:-60px;background:var(--card);padding:8px 12px;border-radius:8px;z-index:20}
.skip:focus{top:12px}
.trial{font-size:.8125rem;color:var(--muted);text-align:center;padding:28px 16px 40px;border-top:1px solid var(--line);margin-top:48px}
.visually-hidden{position:absolute!important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}`;
}

function documentHtml(title:string,description:string,css:string,body:string,script:string){
  return '<!DOCTYPE html>\n<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<meta name="robots" content="noindex,nofollow"><title>'+esc(title)+'</title><meta name="description" content="'+esc(description)+'">'+
    '<style>'+css+'</style></head><body>'+body+(script?'<script>'+script+'</script>':'')+'</body></html>';
}

const trialNote = '누리원 원클릭 만들기로 만든 시범 페이지입니다. 주문·결제·전송은 실제로 이루어지지 않습니다.';

// 상품 이미지 자리: 외부 이미지 없이 이름 첫 글자와 색으로 구분되는 SVG.
function thumb(name:string,index:number){
  const hue=(index*47+18)%360;
  // 상품 이름이 같은 말로 시작하는 경우가 많아 마지막 낱말의 첫 글자를 쓴다(기본·프리미엄·세트가 서로 구별되게).
  // 용량·개수처럼 숫자가 든 낱말과 단위만 있는 낱말은 건너뛴다("잼 200g" → 잼).
  const words=name.trim().split(/\s+/).filter(word=>/\p{L}/u.test(word));
  const main=words.filter(word=>!/\d/.test(word)&&!/^(?:k?g|m?l|[개병팩입매장봉]|개입)$/i.test(word));
  const letter=esc((main.at(-1)??words[0]??'').match(/\p{L}/u)?.[0]??'·');
  return '<svg viewBox="0 0 320 240" role="img" aria-label="'+esc(name)+' 이미지 자리" focusable="false"><defs><linearGradient id="g'+index+'" x1="0" y1="0" x2="1" y2="1">'+
    '<stop offset="0" stop-color="hsl('+hue+' 46% 82%)"/><stop offset="1" stop-color="hsl('+((hue+40)%360)+' 42% 66%)"/></linearGradient></defs>'+
    '<rect width="320" height="240" fill="url(#g'+index+')"/><circle cx="252" cy="58" r="74" fill="hsl('+hue+' 50% 92% / .55)"/>'+
    '<text x="34" y="196" font-size="112" font-weight="700" fill="hsl('+hue+' 38% 26% / .82)" font-family="'+esc(fontStack)+'">'+letter+'</text></svg>';
}

export function renderShop(c:ShopContent){
  const products=c.products.map((p,i)=>({...p,id:'p'+i}));
  const css=base(c.palette.accent)+`
header.top{position:sticky;top:0;z-index:5;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}
header.top .wrap{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:64px}
.brand{font-weight:800;font-size:1.125rem;letter-spacing:-.02em;min-width:0;overflow-wrap:anywhere;line-height:1.3}
.cart-btn{position:relative;flex:none;white-space:nowrap}
.count{min-width:1.6em;height:1.6em;padding:0 .4em;border-radius:999px;background:var(--accent);color:var(--accent-ink);font-size:.8125rem;display:inline-grid;place-items:center;font-variant-numeric:tabular-nums}
.hero{padding:56px 0 32px}
.hero h1{font-size:clamp(1.75rem,5vw,3rem);max-width:18ch}
.hero p{margin-top:14px;max-width:56ch;color:var(--muted);font-size:1.0625rem}
.hero .btn{margin-top:22px}
.filters{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0 20px}
.chip{min-height:44px;padding:0 16px;border-radius:999px;border:1px solid var(--line);background:transparent;cursor:pointer}
.chip[aria-pressed="true"]{background:var(--fg);color:var(--bg);border-color:var(--fg)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,240px),1fr));gap:20px;list-style:none;padding:0;margin:0}
.card{display:flex;flex-direction:column;background:var(--card);border:1px solid var(--line);border-radius:var(--radius);overflow:hidden;transition:transform .2s var(--ease),box-shadow .2s var(--ease)}
.card:hover{transform:translateY(-2px);box-shadow:0 10px 30px -18px rgb(0 0 0 / .35)}
.card svg{display:block;width:100%;height:auto;aspect-ratio:4/3}
.card .body{display:flex;flex-direction:column;gap:6px;padding:16px;flex:1}
.card h3{font-size:1.0625rem}
.card .desc{color:var(--muted);font-size:.9375rem;flex:1}
.card .row{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:8px;flex-wrap:wrap}
.price{font-weight:800;font-variant-numeric:tabular-nums}
.badge{align-self:flex-start;font-size:.75rem;font-weight:700;padding:2px 10px;border-radius:999px;background:var(--soft);color:var(--accent-text)}
section.info{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:20px;margin-top:56px}
.panel{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:20px}
.panel h2{font-size:1.125rem;margin-bottom:8px}
details{border-top:1px solid var(--line);padding:12px 0}
details summary{cursor:pointer;font-weight:600;min-height:44px;display:flex;align-items:center}
dialog{width:min(460px,100% - 24px);max-height:min(720px,100% - 24px);border:1px solid var(--line);border-radius:18px;padding:0;background:var(--card);color:var(--fg)}
dialog::backdrop{background:rgb(0 0 0 / .45)}
dialog[open]{animation:sheet .24s var(--ease)}
@keyframes sheet{from{opacity:0;transform:translateY(12px)}}
.sheet-head{display:flex;justify-content:space-between;align-items:center;padding:16px 20px;border-bottom:1px solid var(--line)}
.sheet-body{padding:12px 20px;overflow:auto}
.sheet-foot{padding:16px 20px;border-top:1px solid var(--line);display:grid;gap:10px}
.line{display:grid;grid-template-columns:1fr auto;gap:6px 12px;padding:12px 0;border-bottom:1px solid var(--line)}
.qty{display:flex;align-items:center;gap:6px}
.qty button{width:44px;height:44px;border-radius:50%;border:1px solid var(--line);background:transparent;cursor:pointer}
.sum{display:flex;justify-content:space-between;font-variant-numeric:tabular-nums}
.sum.total{font-weight:800;font-size:1.125rem}
.empty{padding:28px 0;text-align:center;color:var(--muted)}
.done{padding:20px 0;text-align:center}
.done strong{display:block;font-size:1.25rem;margin-bottom:6px}`;
  const body=`<a class="skip" href="#products">상품 목록으로 이동</a>
<header class="top"><div class="wrap"><span class="brand">${esc(c.brand)}</span>
<button class="btn cart-btn" type="button" data-nuri="cart-open" aria-haspopup="dialog">장바구니 <span class="count" data-nuri="cart-count" aria-live="polite">0</span></button></div></header>
<main><section class="hero wrap"><h1>${esc(c.tagline)}</h1><p>${esc(c.intro)}</p><a class="btn primary" href="#products">상품 보기</a></section>
<section class="wrap" id="products" aria-labelledby="products-title" data-nuri="products"><h2 id="products-title" class="visually-hidden">상품</h2>
<div class="filters" role="group" aria-label="분류">${['전체',...c.categories].map((name,i)=>`<button type="button" class="chip" aria-pressed="${i===0}" data-filter="${i===0?'':esc(name)}">${esc(name)}</button>`).join('')}</div>
<ul class="grid">${products.map((p,i)=>`<li class="card" data-category="${esc(p.category)}">${thumb(p.name,i)}<div class="body">${p.badge?`<span class="badge">${esc(p.badge)}</span>`:''}<h3>${esc(p.name)}</h3><p class="desc">${esc(p.description)}</p>
<div class="row"><span class="price">${won(p.price)}</span><button class="btn primary" type="button" data-add="${p.id}" aria-label="${esc(p.name)} 장바구니에 담기">담기</button></div></div></li>`).join('')}</ul></section>
<section class="info wrap"><div class="panel"><h2>배송 안내</h2><p>${esc(c.shippingNote)}</p><p class="muted">${won(c.freeShippingOver)} 이상 무료배송 · 그 외 배송비 ${won(c.shippingFee)}</p></div>
<div class="panel"><h2>교환·반품</h2><p>${esc(c.returnNote)}</p></div>
${c.faq.length?`<div class="panel"><h2>자주 묻는 질문</h2>${c.faq.map(f=>`<details><summary>${esc(f.q)}</summary><p class="muted">${esc(f.a)}</p></details>`).join('')}</div>`:''}</section></main>
<dialog data-nuri="cart" aria-labelledby="cart-title"><div class="sheet-head"><h2 id="cart-title">장바구니</h2><button class="btn" type="button" data-close>닫기</button></div>
<div class="sheet-body" data-lines></div><div class="sheet-foot" data-nuri="checkout"><div class="sum"><span>상품 금액</span><span data-subtotal>0원</span></div><div class="sum"><span>배송비</span><span data-shipping>0원</span></div>
<div class="sum total"><span>결제 예정 금액</span><span data-total>0원</span></div><button class="btn primary" type="button" data-order disabled>시범 주문하기</button><p class="muted" style="font-size:.8125rem">시범 페이지라 결제 정보를 받지 않고 주문도 전송되지 않습니다.</p></div></dialog>
<footer class="trial">${esc(trialNote)}</footer>`;
  const script=`(()=>{const P=${scriptJson(products)},F=${scriptJson({over:c.freeShippingOver,fee:c.shippingFee})};const cart=new Map();
const won=n=>new Intl.NumberFormat('ko-KR').format(n)+'원';const $=s=>document.querySelector(s);const dlg=$('[data-nuri=cart]');const count=$('[data-nuri=cart-count]');
const still=matchMedia('(prefers-reduced-motion: reduce)');let ordered=false;
function paint(){const lines=dlg.querySelector('[data-lines]');const items=[...cart].map(([id,q])=>({p:P.find(x=>x.id===id),q}));
let n=0,sub=0;items.forEach(({p,q})=>{n+=q;sub+=p.price*q;});count.textContent=String(n);
const ship=sub===0||sub>=F.over?0:F.fee;
if(ordered){lines.innerHTML='<div class="done" role="status"><strong>시범 주문 화면입니다</strong><span class="muted">실제 주문·결제는 이루어지지 않았습니다.</span></div>';}
else if(!items.length){lines.innerHTML='<p class="empty">장바구니가 비어 있습니다.</p>';}
else{lines.replaceChildren(...items.map(({p,q})=>{const row=document.createElement('div');row.className='line';
const name=document.createElement('strong');name.textContent=p.name;const price=document.createElement('span');price.textContent=won(p.price*q);price.className='price';
const qty=document.createElement('div');qty.className='qty';qty.setAttribute('role','group');qty.setAttribute('aria-label',p.name+' 수량');
const minus=document.createElement('button');minus.type='button';minus.textContent='−';minus.setAttribute('aria-label',p.name+' 하나 빼기');minus.dataset.dec=p.id;
const out=document.createElement('span');out.textContent=q+'개';const plus=document.createElement('button');plus.type='button';plus.textContent='+';plus.setAttribute('aria-label',p.name+' 하나 더하기');plus.dataset.inc=p.id;
qty.append(minus,out,plus);row.append(name,price,qty);return row;}));}
dlg.querySelector('[data-subtotal]').textContent=won(sub);dlg.querySelector('[data-shipping]').textContent=won(ship);dlg.querySelector('[data-total]').textContent=won(sub+ship);
dlg.querySelector('[data-order]').disabled=ordered||!items.length;}
function bump(){if(still.matches||!count.animate)return;count.animate([{transform:'scale(1)'},{transform:'scale(1.18)'},{transform:'scale(1)'}],{duration:180,easing:'cubic-bezier(.2,0,0,1)'});}
document.addEventListener('click',e=>{const t=e.target.closest('button');if(!t)return;
if(t.dataset.add){if(ordered){ordered=false;cart.clear();}cart.set(t.dataset.add,(cart.get(t.dataset.add)||0)+1);paint();bump();const label=t.textContent;t.textContent='담았어요';setTimeout(()=>{t.textContent=label;},1100);}
else if(t.dataset.inc){cart.set(t.dataset.inc,cart.get(t.dataset.inc)+1);paint();}
else if(t.dataset.dec){const q=cart.get(t.dataset.dec)-1;q>0?cart.set(t.dataset.dec,q):cart.delete(t.dataset.dec);paint();}
else if(t.matches('[data-nuri=cart-open]')){paint();dlg.showModal();}
else if(t.matches('[data-close]'))dlg.close();
else if(t.matches('[data-order]')&&!t.disabled){ordered=true;paint();}
else if(t.dataset.filter!==undefined){document.querySelectorAll('[data-filter]').forEach(b=>b.setAttribute('aria-pressed',String(b===t)));
document.querySelectorAll('.card').forEach(card=>{card.hidden=!!t.dataset.filter&&card.dataset.category!==t.dataset.filter;});}});
dlg.addEventListener('close',()=>{if(ordered){ordered=false;cart.clear();paint();}$('[data-nuri=cart-open]').focus();});paint();})();`;
  return documentHtml(c.brand,c.tagline,css,body,script);
}

export function renderLanding(c:LandingContent){
  const css=base(c.palette.accent)+`
header.top .wrap{display:flex;justify-content:space-between;align-items:center;gap:12px;min-height:64px;flex-wrap:wrap}
.brand{font-weight:800;font-size:1.125rem}
nav.links{display:flex;gap:4px;flex-wrap:wrap}
nav.links a{min-height:44px;display:inline-flex;align-items:center;padding:0 10px;color:var(--fg);text-decoration:none;border-radius:8px}
nav.links a:hover{background:var(--soft)}
.hero{padding:72px 0 56px;display:grid;gap:20px}
.hero h1{font-size:clamp(2rem,6vw,3.75rem);max-width:16ch}
.hero p{font-size:1.125rem;color:var(--muted);max-width:52ch}
.hero .actions{display:flex;gap:10px;flex-wrap:wrap}
.accent-bar{height:6px;width:84px;border-radius:99px;background:var(--accent)}
section.block{padding:48px 0;border-top:1px solid var(--line)}
section.block>h2{font-size:clamp(1.375rem,3.5vw,2rem);margin-bottom:24px}
.features{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:18px}
.feature{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:22px}
.feature .no{display:inline-grid;place-items:center;width:36px;height:36px;border-radius:10px;background:var(--soft);color:var(--accent-text);font-weight:800;margin-bottom:12px}
.feature h3{font-size:1.125rem;margin-bottom:6px}
.feature p{color:var(--muted)}
ol.steps{list-style:none;padding:0;margin:0;display:grid;gap:14px;counter-reset:s}
ol.steps li{counter-increment:s;display:grid;grid-template-columns:44px 1fr;gap:4px 14px;align-items:start}
ol.steps li::before{content:counter(s);grid-row:span 2;display:grid;place-items:center;width:44px;height:44px;border-radius:50%;border:2px solid var(--accent-text);font-weight:800;color:var(--accent-text)}
ol.steps strong{font-size:1.0625rem}
ol.steps p{color:var(--muted)}
details{border-top:1px solid var(--line);padding:12px 0}
details summary{cursor:pointer;font-weight:600;min-height:44px;display:flex;align-items:center}
.contact{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:28px;display:grid;gap:14px}
.js .reveal{opacity:0;transform:translateY(14px);transition:opacity .5s var(--ease),transform .5s var(--ease)}
.js .reveal.in{opacity:1;transform:none}
@media (prefers-reduced-motion:reduce){.js .reveal{opacity:1;transform:none}}`;
  const body=`<a class="skip" href="#main">본문으로 이동</a><header class="top"><div class="wrap"><span class="brand">${esc(c.brand)}</span>
<nav class="links" aria-label="페이지 안내"><a href="#features">특징</a><a href="#steps">진행 방법</a>${c.faq.length?'<a href="#faq">질문</a>':''}<a href="#contact">문의</a></nav></div></header>
<main id="main"><section class="hero wrap" data-nuri="hero"><span class="accent-bar" aria-hidden="true"></span><h1>${esc(c.headline)}</h1><p>${esc(c.subhead)}</p>
<div class="actions"><a class="btn primary" href="#contact" data-nuri="cta">${esc(c.cta)}</a><a class="btn" href="#features">자세히 보기</a></div></section>
<section class="block wrap" id="features"><h2 class="reveal">이런 점이 다릅니다</h2><div class="features">${c.features.map((f,i)=>`<article class="feature reveal"><span class="no" aria-hidden="true">${i+1}</span><h3>${esc(f.title)}</h3><p>${esc(f.text)}</p></article>`).join('')}</div></section>
<section class="block wrap" id="steps"><h2 class="reveal">진행 방법</h2><ol class="steps">${c.steps.map(s=>`<li class="reveal"><strong>${esc(s.title)}</strong><p>${esc(s.text)}</p></li>`).join('')}</ol></section>
${c.faq.length?`<section class="block wrap" id="faq"><h2 class="reveal">자주 묻는 질문</h2>${c.faq.map(f=>`<details><summary>${esc(f.q)}</summary><p class="muted">${esc(f.a)}</p></details>`).join('')}</section>`:''}
<section class="block wrap" id="contact"><div class="contact reveal"><h2>${esc(c.cta)}</h2><p>${esc(c.contactNote)}</p><p class="muted" style="font-size:.875rem">시범 페이지에는 실제 연락처나 신청 양식이 연결되어 있지 않습니다.</p></div></section></main>
<footer class="trial">${esc(trialNote)}</footer>`;
  const script=`(()=>{const still=matchMedia('(prefers-reduced-motion: reduce)').matches;if(still||!('IntersectionObserver' in window))return;
document.documentElement.classList.add('js');const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target);}}),{rootMargin:'0px 0px -8% 0px'});
document.querySelectorAll('.reveal').forEach(n=>io.observe(n));})();`;
  return documentHtml(c.brand,c.headline,css,body,script);
}

export function renderApp(c:AppContent){
  const css=base(c.palette.accent)+`
body{background:var(--soft)}
.shell>*{min-width:0}
.shell{width:min(560px,100%);margin-inline:auto;min-height:100vh;min-height:100dvh;background:var(--bg);display:flex;flex-direction:column;border-inline:1px solid var(--line)}
header.app{padding:20px 18px 8px}
header.app h1{font-size:1.375rem}
header.app p{color:var(--muted);font-size:.9375rem;margin-top:4px}
.search{margin:10px 18px 0;display:flex}
.search input{flex:1;width:100%;min-width:0;min-height:44px;border:1px solid var(--line);border-radius:12px;padding:0 14px;background:var(--card)}
[role=tablist]{display:flex;gap:4px;padding:12px 14px 0;overflow-x:auto;border-bottom:1px solid var(--line)}
[role=tab]{min-height:44px;padding:0 14px;border:0;background:none;border-bottom:3px solid transparent;cursor:pointer;color:var(--muted);font-weight:600;white-space:nowrap;transition:color .16s,border-color .16s}
[role=tab][aria-selected=true]{color:var(--fg);border-bottom-color:var(--accent)}
[role=tabpanel]{padding:8px 18px 24px;flex:1}
ul.items{list-style:none;padding:0;margin:0}
ul.items li{border-bottom:1px solid var(--line)}
ul.items details summary{display:grid;grid-template-columns:1fr auto;gap:2px 10px;padding:14px 0;cursor:pointer;list-style:none;min-height:44px}
ul.items details summary::-webkit-details-marker{display:none}
ul.items .meta{color:var(--muted);font-size:.875rem}
ul.items .detail{padding:0 0 14px;color:var(--muted)}
.new{animation:enter .28s var(--ease)}
@keyframes enter{from{opacity:0;transform:translateY(-6px)}}
.empty{color:var(--muted);padding:20px 0;text-align:center}
form.add{display:grid;grid-template-columns:minmax(0,1fr);min-width:0;gap:12px;padding:18px;margin:0 18px 18px;background:var(--card);border:1px solid var(--line);border-radius:var(--radius)}
form.add h2{font-size:1.0625rem}
form.add label{display:grid;min-width:0;gap:6px;font-size:.9375rem;font-weight:600}
form.add :is(input,select){width:100%;min-width:0;min-height:44px;border:1px solid var(--line);border-radius:10px;padding:0 12px;background:var(--bg);font-weight:400}
.status{min-height:1.5em;font-size:.875rem;color:var(--accent-text)}`;
  const tabs=c.tabs.map((t,i)=>({...t,id:'t'+i}));
  const body=`<div class="shell" data-nuri="app"><header class="app"><h1>${esc(c.name)}</h1><p>${esc(c.purpose)}</p></header>
<div class="search"><label class="visually-hidden" for="q">목록 검색</label><input id="q" type="search" placeholder="목록에서 찾기" autocomplete="off"></div>
<div role="tablist" aria-label="${esc(c.name)} 메뉴">${tabs.map((t,i)=>`<button role="tab" id="${t.id}-tab" aria-controls="${t.id}" aria-selected="${i===0}" tabindex="${i===0?0:-1}" type="button">${esc(t.label)}</button>`).join('')}</div>
${tabs.map((t,i)=>`<section role="tabpanel" id="${t.id}" aria-labelledby="${t.id}-tab"${i?' hidden':''}><ul class="items">${t.items.map(item=>`<li><details><summary><strong>${esc(item.title)}</strong><span class="meta">${esc(item.meta)}</span></summary><p class="detail">${esc(item.detail)}</p></details></li>`).join('')}</ul><p class="empty" hidden>찾는 항목이 없습니다.</p></section>`).join('')}
<form class="add" novalidate data-nuri="app-form"><h2>${esc(c.form.title)}</h2>${c.form.fields.map((f,i)=>`<label>${esc(f.label)}${f.type==='select'?`<select name="f${i}">${f.options.map(o=>`<option>${esc(o)}</option>`).join('')}</select>`:`<input name="f${i}" type="${f.type}"${f.type==='number'?' inputmode="numeric"':''}${i===0?' required':''}>`}</label>`).join('')}
<button class="btn primary" type="submit">${esc(c.form.submitLabel)}</button><p class="status" role="status"></p></form>
<footer class="trial">${esc(trialNote)}</footer></div>`;
  const script=`(()=>{const tabs=[...document.querySelectorAll('[role=tab]')];const q=document.getElementById('q');
function select(tab,focus){tabs.forEach(t=>{const on=t===tab;t.setAttribute('aria-selected',String(on));t.tabIndex=on?0:-1;document.getElementById(t.getAttribute('aria-controls')).hidden=!on;});if(focus)tab.focus();filter();}
tabs.forEach((t,i)=>{t.addEventListener('click',()=>select(t));t.addEventListener('keydown',e=>{const n={ArrowRight:1,ArrowLeft:-1}[e.key];if(e.key==='Home'||e.key==='End'){e.preventDefault();select(tabs[e.key==='Home'?0:tabs.length-1],true);}if(n){e.preventDefault();select(tabs[(i+n+tabs.length)%tabs.length],true);}});});
function filter(){const panel=document.querySelector('[role=tabpanel]:not([hidden])');const term=q.value.trim().toLowerCase();let shown=0;
panel.querySelectorAll('ul.items>li').forEach(li=>{const hit=!term||li.textContent.toLowerCase().includes(term);li.hidden=!hit;if(hit)shown++;});panel.querySelector('.empty').hidden=shown>0;}
q.addEventListener('input',filter);
const form=document.querySelector('form.add');form.addEventListener('submit',e=>{e.preventDefault();const status=form.querySelector('.status');const first=form.elements[0];
if(!first.value.trim()){status.textContent=first.closest('label').firstChild.textContent.trim()+' 항목을 입력해 주세요.';first.focus();return;}
const values=[...form.elements].filter(el=>el.name).map(el=>el.value.trim()).filter(Boolean);const li=document.createElement('li');li.className='new';
const d=document.createElement('details');const s=document.createElement('summary');const strong=document.createElement('strong');strong.textContent=values[0];const meta=document.createElement('span');meta.className='meta';meta.textContent='방금 추가';
const p=document.createElement('p');p.className='detail';p.textContent=values.slice(1).join(' · ')||'추가한 항목';s.append(strong,meta);d.append(s,p);li.append(d);
select(tabs[0]);document.querySelector('#t0 ul.items').prepend(li);form.reset();status.textContent='추가했습니다. 이 시범 앱은 새로고침하면 처음 상태로 돌아갑니다.';filter();});})();`;
  return documentHtml(c.name,c.purpose,css,body,script);
}

// 무늬는 글자 영역(y 440 아래 왼쪽)을 피해 위쪽과 오른쪽 아래 모서리에만 둔다. 글자 대비는 배경색 기준으로 이미 검증된다.
function motifShapes(motif:PosterContent['motif'],accent:string,foreground:string){
  if(motif==='circles')return `<circle cx="860" cy="190" r="240" fill="${accent}" opacity=".9"/><circle cx="200" cy="200" r="110" fill="none" stroke="${foreground}" stroke-width="6" opacity=".35"/><circle cx="975" cy="1245" r="60" fill="${foreground}" opacity=".12"/>`;
  if(motif==='grid')return Array.from({length:2},(_,r)=>Array.from({length:5},(_,k)=>`<rect x="${90+k*190}" y="${110+r*190}" width="120" height="120" rx="18" fill="${(r+k)%3===0?accent:foreground}" opacity="${(r+k)%3===0?.9:.08}"/>`).join('')).join('');
  if(motif==='waves')return Array.from({length:7},(_,i)=>`<path d="M-40 ${110+i*42} C 260 ${40+i*42}, 560 ${190+i*42}, 1120 ${90+i*42}" fill="none" stroke="${i%2?foreground:accent}" stroke-width="${i%2?4:14}" opacity="${i%2?.2:.85}"/>`).join('');
  return `<polygon points="0,0 1080,0 1080,300 0,420" fill="${accent}" opacity=".92"/><line x1="0" y1="445" x2="1080" y2="325" stroke="${foreground}" stroke-width="6" opacity=".3"/>`;
}

// 포스터는 1080×1350 SVG 하나. 글자는 SVG text라 줄바꿈을 직접 나눈다(한국어는 어절 단위).
function lines(text:string,max:number){
  const words=text.split(/\s+/).filter(Boolean);const out:string[]=[];let current='';
  for(const word of words){
    if(!current){current=word;continue;}
    if([...(current+' '+word)].length<=max)current+=' '+word;else{out.push(current);current=word;}
  }
  if(current)out.push(current);
  return out.flatMap(line=>{const chars=[...line];const parts=[];for(let i=0;i<chars.length;i+=max)parts.push(chars.slice(i,i+max).join(''));return parts;});
}
// 글자를 잘라 버리지 않는다: 정해진 줄 수에 안 들어가면 글자 크기를 한 단계씩 줄인다. [한 줄 글자 수, 크기, 줄 간격, 최대 줄 수]
type Step=readonly [max:number,size:number,leading:number,limit:number];
const headSteps:readonly Step[]=[[9,112,124,4],[11,90,102,4],[13,76,88,5]];
const subSteps:readonly Step[]=[[20,40,52,3],[24,34,42,4],[30,28,36,4]];
function fit(text:string,steps:readonly Step[]){
  for(const [max,size,leading,limit] of steps){const rows=lines(text,max);if(rows.length<=limit)return {rows,size,leading,whole:true};}
  const [max,size,leading,limit]=steps[steps.length-1];
  return {rows:lines(text,max).slice(0,limit),size,leading,whole:false};
}
export const posterFits=(c:Pick<PosterContent,'headline'|'subline'>)=>({headline:fit(c.headline,headSteps).whole,subline:fit(c.subline,subSteps).whole});

export function posterSvg(c:PosterContent){
  const {background,foreground,accent}=c.palette;
  const head=fit(c.headline,headSteps),sub=fit(c.subline,subSteps);
  // 줄인 제목도 가장 큰 4줄 제목과 같은 아래 끝(952)에 맞춰 무늬와 하단 문구를 피한다.
  const headY=head.size===112?760-(head.rows.length-1)*60:952-(head.rows.length-1)*head.leading;
  const subY=headY+head.rows.length*head.leading+20-(40-sub.size);
  const footSize=Math.min(30,Math.floor(880/([...c.footer].length*.95||1)));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1350" width="1080" height="1350" role="img" aria-labelledby="poster-title"><title id="poster-title">${esc(c.headline)}</title>
<rect width="1080" height="1350" fill="${background}"/>${motifShapes(c.motif,accent,foreground)}
<g font-family="${esc(fontStack)}" fill="${foreground}">${head.rows.map((line,i)=>`<text x="90" y="${headY+i*head.leading}" font-size="${head.size}" font-weight="800" letter-spacing="-3">${esc(line)}</text>`).join('')}
${sub.rows.map((line,i)=>`<text x="94" y="${subY+i*sub.leading}" font-size="${sub.size}" font-weight="500" opacity=".82">${esc(line)}</text>`).join('')}
<text x="94" y="1262" font-size="${footSize}" font-weight="600" opacity=".7">${esc(c.footer)}</text></g></svg>`;
}

export function renderPoster(c:PosterContent){
  const svg=posterSvg(c);
  const css=base(c.palette.accent)+`
main{padding:28px 0 0}
.layout{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:28px;align-items:start}
@media (max-width:820px){.layout{grid-template-columns:1fr}}
.frame{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:12px}
.frame svg{display:block;width:100%;height:auto;border-radius:8px}
.side{display:grid;gap:16px}
.side h1{font-size:1.5rem}
.swatches{display:flex;gap:10px;flex-wrap:wrap;list-style:none;padding:0;margin:0}
.swatches li{display:flex;align-items:center;gap:8px;font-size:.875rem;font-variant-numeric:tabular-nums}
.swatches i{width:28px;height:28px;border-radius:8px;border:1px solid var(--line)}
pre{white-space:pre-wrap;background:var(--soft);border-radius:12px;padding:14px;font-size:.875rem;margin:0;font-family:inherit}`;
  const body=`<main class="wrap"><div class="layout"><div class="frame" data-nuri="poster">${svg}</div><div class="side"><h1>${esc(c.headline)}</h1><p class="muted">1080×1350 세로 포스터 (SVG)</p>
<div><button class="btn primary" type="button" data-download>SVG로 내려받기</button></div>
<ul class="swatches" aria-label="사용한 색">${Object.entries(c.palette).map(([k,v])=>`<li><i style="background:${v}" aria-hidden="true"></i>${({background:'배경',foreground:'글자',accent:'강조'} as Record<string,string>)[k]} ${v}</li>`).join('')}</ul>
<section><h2 style="font-size:1rem;margin-bottom:8px">이미지 생성 AI용 프롬프트</h2><pre data-nuri="image-prompt">${esc(c.imagePrompt)}</pre></section></div></div></main><footer class="trial">${esc(trialNote)}</footer>`;
  const script=`(()=>{document.querySelector('[data-download]').addEventListener('click',()=>{const svg=document.querySelector('[data-nuri=poster] svg').outerHTML;
const url=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));const a=document.createElement('a');a.href=url;a.download='poster.svg';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);});})();`;
  return documentHtml(c.headline,c.subline,css,body,script);
}

export function renderMotion(c:MotionContent){
  const {background,foreground,accent}=c.palette;
  const ratio=c.format==='portrait'?'9/16':'16/9';
  const css=base(accent)+`
main{padding:24px 0 0}
.player{width:min(${c.format==='portrait'?'420px':'960px'},100%);margin-inline:auto}
.stage{position:relative;aspect-ratio:${ratio};background:${background};color:${foreground};border-radius:16px;overflow:hidden;isolation:isolate}
.stage::before{content:'';position:absolute;inset:auto -20% -40% auto;width:70%;aspect-ratio:1;border-radius:50%;background:${accent};opacity:.85;z-index:-1}
.scene{position:absolute;inset:0;display:grid;align-content:end;gap:10px;padding:clamp(18px,6%,56px);opacity:0;visibility:hidden}
.scene.on{opacity:1;visibility:visible}
.scene h2{font-size:clamp(1.5rem,5.2vw,3.25rem);max-width:16ch;line-height:1.15}
.scene p{font-size:clamp(.9375rem,2.2vw,1.25rem);max-width:40ch;opacity:.86}
.progress{height:4px;background:var(--line);border-radius:99px;margin-top:12px;overflow:hidden}
.progress i{display:block;height:100%;width:0;background:var(--accent)}
.controls{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;align-items:center}
.controls .where{margin-left:auto;font-variant-numeric:tabular-nums;color:var(--muted);font-size:.875rem}
section.prompt{margin-top:28px}
section.prompt h2{font-size:1rem;margin-bottom:8px}
pre{white-space:pre-wrap;background:var(--soft);border-radius:12px;padding:14px;font-size:.875rem;margin:0;font-family:inherit}`;
  const body=`<main class="wrap"><h1 style="font-size:1.5rem;margin-bottom:14px">${esc(c.title)}</h1><div class="player" data-nuri="scene-player">
<div class="stage" aria-roledescription="모션 시안" aria-live="off">${c.scenes.map((s,i)=>`<section class="scene${i===0?' on':''}" aria-hidden="${i!==0}" data-seconds="${s.seconds}"><h2>${esc(s.headline)}</h2><p>${esc(s.text)}</p></section>`).join('')}</div>
<div class="progress" aria-hidden="true"><i></i></div><div class="controls"><button class="btn primary" type="button" data-play aria-pressed="false">재생</button><button class="btn" type="button" data-prev>이전 장면</button><button class="btn" type="button" data-next>다음 장면</button><button class="btn" type="button" data-restart>처음부터</button><span class="where" data-where aria-live="polite">1 / ${c.scenes.length}</span></div></div>
<section class="prompt"><h2>영상 생성 AI용 프롬프트</h2><pre data-nuri="video-prompt">${esc(c.videoPrompt)}</pre></section></main><footer class="trial">${esc(trialNote)}</footer>`;
  const frames=({fade:[{opacity:0},{opacity:1}],slide:[{opacity:0,transform:'translateX(8%)'},{opacity:1,transform:'none'}],zoom:[{opacity:0,transform:'scale(1.06)'},{opacity:1,transform:'none'}]})[c.style];
  const script=`(()=>{const scenes=[...document.querySelectorAll('.scene')];const bar=document.querySelector('.progress i');const play=document.querySelector('[data-play]');const where=document.querySelector('[data-where]');
const still=matchMedia('(prefers-reduced-motion: reduce)');const F=${scriptJson(frames)};let index=0,playing=false,started=0,elapsed=0,raf=0;
const total=i=>Number(scenes[i].dataset.seconds)*1000;
function show(i,animate){scenes.forEach((s,k)=>{s.classList.toggle('on',k===i);s.setAttribute('aria-hidden',String(k!==i));s.getAnimations().forEach(a=>a.cancel());});index=i;elapsed=0;where.textContent=(i+1)+' / '+scenes.length;
if(animate&&!still.matches&&scenes[i].animate){scenes[i].animate(F,{duration:520,easing:'cubic-bezier(.22,1,.36,1)'});scenes[i].querySelector('p').animate([{opacity:0,transform:'translateY(10px)'},{opacity:.86,transform:'none'}],{duration:520,delay:140,easing:'cubic-bezier(.22,1,.36,1)',fill:'backwards'});}
bar.style.width=playing?'0%':((i+1)/scenes.length*100)+'%';}
function tick(now){if(!playing)return;const spent=elapsed+(now-started);bar.style.width=Math.min(100,spent/total(index)*100)+'%';
if(spent>=total(index)){if(index===scenes.length-1){stop();bar.style.width='100%';return;}show(index+1,true);started=now;}raf=requestAnimationFrame(tick);}
function start(){if(still.matches){show(Math.min(index+1,scenes.length-1),false);return;}playing=true;play.textContent='일시정지';play.setAttribute('aria-pressed','true');started=performance.now();raf=requestAnimationFrame(tick);}
function stop(){if(playing)elapsed+=performance.now()-started;playing=false;cancelAnimationFrame(raf);play.textContent='재생';play.setAttribute('aria-pressed','false');}
play.addEventListener('click',()=>playing?stop():(index===scenes.length-1&&elapsed===0&&!playing&&bar.style.width==='100%'?(show(0,true),start()):start()));
document.querySelector('[data-next]').addEventListener('click',()=>{stop();show(Math.min(index+1,scenes.length-1),true);});
document.querySelector('[data-prev]').addEventListener('click',()=>{stop();show(Math.max(index-1,0),true);});
document.querySelector('[data-restart]').addEventListener('click',()=>{stop();show(0,true);});
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});show(0,false);})();`;
  return documentHtml(c.title,c.scenes[0]?.headline??c.title,css,body,script);
}

export function renderCreation(kind:CreateKind,content:CreateContent){
  if(kind==='shop')return renderShop(content as ShopContent);
  if(kind==='landing')return renderLanding(content as LandingContent);
  if(kind==='app')return renderApp(content as AppContent);
  if(kind==='poster')return renderPoster(content as PosterContent);
  return renderMotion(content as MotionContent);
}
