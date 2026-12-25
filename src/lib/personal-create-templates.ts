// 원클릭 만들기 결과물 템플릿. AI는 검증된 구조의 내용(JSON)만 만들고, 화면·상호작용·접근성·모션은
// 이 템플릿이 책임진다. 결과 HTML은 외부 자원 없이 동작하며 sandbox(불투명 출처)에서 열리므로
// localStorage·쿠키·네트워크를 쓰지 않고 상태는 메모리에만 둔다.

import {drawArt, isArt, type ArtColors, type ArtName} from '@/lib/personal-create-art';

export type CreateKind = 'shop'|'landing'|'app'|'poster'|'motion';
// 결과마다 달라지는 생김새. 값은 AI가 고르고, 화면·대비·움직임은 템플릿이 책임진다.
// 이 값이 없는 예전 결과도 그릴 수 있게 모두 선택 항목으로 두고 기본값을 쓴다.
export const layouts = {
  shop:['market','gallery','counter'], landing:['split','poster','letter'], app:['cards','timeline','rows'],
  poster:['object','type','split','frame'], motion:['stage','full','caption'],
} as const satisfies Record<CreateKind,readonly string[]>;
export const tones = ['light','dark'] as const, faces = ['gothic','serif'] as const, shapes = ['sharp','soft','round'] as const;
export type Design = {layout:string;tone:typeof tones[number];face:typeof faces[number];shape:typeof shapes[number]};
export type Art = ArtName|'';
// sub: 보조색, paper: 바탕색(밝은 색). 비어 있으면 강조색에서 만든다.
export type Palette = {accent:string;sub?:string;paper?:string};
type Fact = {label:string;value:string};
type Field = {label:string;type:'text'|'number'|'date'|'select';options:string[]};
export type ShopContent = {
  brand:string; tagline:string; intro:string; palette:Palette; categories:string[];
  products:{name:string;category:string;price:number;description:string;badge:string;detail?:string;art?:Art}[];
  freeShippingOver:number; shippingFee:number; shippingNote:string; returnNote:string;
  faq:{q:string;a:string}[]; design?:Design;
};
export type LandingContent = {
  brand:string; headline:string; subhead:string; cta:string; palette:Palette;
  features:{title:string;text:string}[]; steps:{title:string;text:string}[];
  faq:{q:string;a:string}[]; contactNote:string;
  design?:Design; art?:Art[]; facts?:Fact[]; featuresTitle?:string; stepsTitle?:string; choices?:Field[];
};
export type AppContent = {
  name:string; purpose:string; palette:Palette;
  design?:Design; art?:Art; action?:{label:string;done:string};
  tabs:{label:string;art?:Art;items:{title:string;meta:string;detail:string}[]}[];
  form:{title:string;submitLabel:string;fields:Field[]};
};
export type PosterContent = {
  headline:string; subline:string; footer:string; motif:'circles'|'grid'|'waves'|'diagonal';
  palette:{background:string;foreground:string;accent:string;sub?:string}; imagePrompt:string;
  design?:Design; art?:Art[]; details?:Fact[];
};
export type MotionContent = {
  title:string; format:'landscape'|'portrait'; style:'fade'|'slide'|'zoom'; palette:{background:string;foreground:string;accent:string;sub?:string};
  design?:Design; scenes:{headline:string;text:string;seconds:number;art?:Art}[]; videoPrompt:string;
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
const toHex = (parts:number[]) => '#'+parts.map(v=>Math.round(Math.min(255,Math.max(0,v))).toString(16).padStart(2,'0')).join('');
// a에 b를 t만큼 섞는다(0이면 a, 1이면 b).
export function mix(a:string,b:string,t:number){const from=rgb(a),to=rgb(b);return toHex(from.map((v,i)=>v+(to[i]-v)*t));}
// 색을 바탕에서 충분히 떨어뜨린다: 대비가 min이 될 때까지 바탕의 반대쪽(검정·흰색)으로 조금씩 섞는다.
export function apart(color:string,background:string,min:number){
  const toward=contrast('#ffffff',background)>=contrast('#000000',background)?'#ffffff':'#000000';let out=color;
  for(let step=1;step<=20&&contrast(out,background)<min;step++)out=mix(color,toward,step/20);
  return out;
}
// 보조색이 없으면 강조색의 색상을 150도 돌려 차분하게 만든다.
function complement(hex:string){
  const [r,g,b]=rgb(hex).map(v=>v/255),max=Math.max(r,g,b),min=Math.min(r,g,b),d=max-min,l=(max+min)/2;
  const h=!d?210:max===r?60*(((g-b)/d+6)%6):max===g?60*((b-r)/d+2):60*((r-g)/d+4),s=!d?.12:Math.min(.45,d/(1-Math.abs(2*l-1)));
  const H=(h+150)%360,L=Math.min(.5,Math.max(.32,l)),c=(1-Math.abs(2*L-1))*s,x=c*(1-Math.abs((H/60)%2-1)),m=L-c/2;
  const [R,G,B]=H<60?[c,x,0]:H<120?[x,c,0]:H<180?[0,c,x]:H<240?[0,x,c]:H<300?[x,0,c]:[c,0,x];
  return toHex([R,G,B].map(v=>(v+m)*255));
}
export function fullPalette(p:Palette){
  const paper=p.paper&&luminance(p.paper)>=.72?p.paper:mix(p.accent,'#ffffff',.94);
  return {accent:p.accent,sub:p.sub??complement(p.accent),paper};
}

const gothic = "Pretendard,'Apple SD Gothic Neo','Noto Sans KR','Malgun Gothic',system-ui,-apple-system,sans-serif";
// 명조는 제목에만 쓴다. 기기에 한글 명조가 없으면 기본 글꼴로 보인다(외부 글꼴은 시범 링크에서 막혀 있다).
const serif = "'Nanum Myeongjo','Noto Serif KR','Noto Serif CJK KR',AppleMyungjo,Batang,serif";
const faceOf = (d:Design) => d.face==='serif'?serif:gothic;
const designOf = (kind:CreateKind,d?:Design):Design => ({layout:d&&(layouts[kind] as readonly string[]).includes(d.layout)?d.layout:layouts[kind][0],
  tone:d?.tone==='dark'?'dark':'light',face:d?.face==='serif'?'serif':'gothic',shape:d?.shape==='sharp'||d?.shape==='round'?d.shape:'soft'});

// 색 한 벌. 바탕·글자·선까지 강조색에서 이어지게 만들어 결과마다 다른 색 분위기를 갖게 한다. 글자 대비는 여기서 보장한다.
function scheme(p:Palette,dark:boolean){
  const {accent,sub,paper}=fullPalette(p);
  const bg=dark?mix(mix(accent,'#0d0e10',.93),'#0d0e10',.2):paper,fg=dark?mix(paper,'#ffffff',.3):mix(accent,'#121110',.86);
  const card=dark?mix(bg,'#ffffff',.055):mix(paper,'#ffffff',.72),soft=dark?mix(bg,'#ffffff',.1):mix(paper,accent,.09);
  return `--accent:${accent};--accent-ink:${ink(accent)};--accent-text:${apart(apart(accent,bg,4.5),soft,4.5)};--sub:${sub};--bg:${bg};--fg:${fg};--muted:${apart(mix(fg,bg,.36),soft,4.6)};--line:${mix(bg,fg,.16)};--edge:${apart(mix(bg,fg,.4),card,3)};--card:${card};--soft:${soft};`+
    // 그림 자리는 어두운 화면에서도 밝은 종이처럼 두되 조금 눌러 눈부시지 않게 한다.
    `--t0:${dark?mix(tileOf(accent,paper),'#000000',.14):tileOf(accent,paper)};--t1:${dark?mix(tileOf(sub,paper),'#000000',.14):tileOf(sub,paper)};--t2:${dark?mix(mix(paper,fg,0),'#000000',.2):mix(paper,mix(accent,'#121110',.86),.09)}`;
}
const tileOf = (color:string,paper:string) => mix(paper,color,.24);
// 그림 색: 밝은 자리 위에서 형태가 분명하도록 강조·보조색을 자리 색에서 떨어뜨린다.
function artColors(p:Palette,swap=false):ArtColors{
  const {accent,sub,paper}=fullPalette(p),tile=tileOf(swap?sub:accent,paper);
  const a=apart(accent,tile,2),b=apart(sub,tile,2);
  return {a:swap?b:a,b:swap?a:b,k:mix(accent,'#17151a',.88),w:mix(paper,'#ffffff',.6)};
}

const radii={sharp:['0px','0px','2px'],soft:['14px','10px','10px'],round:['28px','20px','999px']} as const;
function base(p:Palette,d:Design){
  const [radius,inner,button]=radii[d.shape];
  return `:root{color-scheme:${d.tone==='dark'?'dark':'light dark'};${scheme(p,d.tone==='dark')};--radius:${radius};--inner:${inner};--button:${button};--ease:cubic-bezier(.22,1,.36,1);--face:${faceOf(d)}}
${d.tone==='dark'?'':`@media (prefers-color-scheme:dark){:root{${scheme(p,true)}}}`}
*,*::before,*::after{box-sizing:border-box}
[hidden]{display:none!important}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%;scroll-behavior:smooth;scroll-padding-top:76px}
body{margin:0;background:var(--bg);color:var(--fg);font-family:${gothic};font-size:1rem;line-height:1.65;word-break:keep-all;overflow-wrap:anywhere;-webkit-font-smoothing:antialiased}
h1,h2,h3{line-height:1.28;letter-spacing:${d.face==='serif'?'-.01em':'-.025em'};text-wrap:balance;margin:0}
h1,h2{font-family:var(--face);font-weight:${d.face==='serif'?'700':'800'}}
p{margin:0;text-wrap:pretty}
a{color:var(--accent-text)}
button,input,select,textarea{font:inherit;color:inherit}
select{appearance:none;-webkit-appearance:none;background-image:linear-gradient(45deg,transparent 50%,var(--muted) 50%),linear-gradient(-45deg,transparent 50%,var(--muted) 50%);background-size:6px 6px;background-position:right 19px center,right 13px center;background-repeat:no-repeat;padding-right:36px!important}
:focus-visible{outline:3px solid var(--accent-text);outline-offset:3px}
.wrap{width:min(1160px,100% - 40px);margin-inline:auto}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:46px;padding:0 20px;border-radius:var(--button);border:1px solid var(--edge);background:var(--card);cursor:pointer;font-weight:650;text-decoration:none;color:var(--fg);transition:transform .16s cubic-bezier(.2,0,0,1),background-color .16s,border-color .16s}
.btn:active{transform:scale(.97)}
.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
.btn:disabled{opacity:.5;cursor:default}
.muted{color:var(--muted)}
.art{display:block;width:100%;height:100%}
.tile{display:grid;place-items:center;background:var(--t0);overflow:hidden}
.tile.t1{background:var(--t1)}.tile.t2{background:var(--t2)}
.skip{position:absolute;left:12px;top:-60px;background:var(--card);padding:8px 12px;border-radius:8px;z-index:20}
.skip:focus{top:12px}
.trial{font-size:.8125rem;color:var(--muted);text-align:center;padding:28px 16px 40px;border-top:1px solid var(--line);margin-top:72px}
.visually-hidden{position:absolute!important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.faq details{border-top:1px solid var(--line)}
.faq details:last-child{border-bottom:1px solid var(--line)}
.faq summary{cursor:pointer;font-weight:650;min-height:56px;display:flex;align-items:center;justify-content:space-between;gap:16px;list-style:none;padding:8px 0}
.faq summary::-webkit-details-marker{display:none}
.faq summary::after{content:'';flex:none;width:9px;height:9px;border:solid var(--muted);border-width:0 2px 2px 0;transform:rotate(45deg) translate(-2px,-2px);transition:transform .2s var(--ease)}
.faq details[open] summary::after{transform:rotate(-135deg) translate(-2px,-2px)}
.faq details p{padding:0 32px 20px 0;max-width:62ch}
dialog{width:min(460px,100% - 24px);max-height:min(720px,100% - 24px);border:1px solid var(--line);border-radius:var(--radius);padding:0;background:var(--card);color:var(--fg);overscroll-behavior:contain}
dialog::backdrop{background:rgb(0 0 0 / .5)}
dialog[open]{animation:sheet .24s var(--ease)}
@keyframes sheet{from{opacity:0;transform:translateY(12px)}}
.sheet-head{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:14px 20px;border-bottom:1px solid var(--line);position:sticky;top:0;background:var(--card);z-index:1}
.sheet-head h2{font-size:1.125rem}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}`;
}

function documentHtml(title:string,description:string,css:string,body:string,script:string){
  return '<!DOCTYPE html>\n<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<meta name="robots" content="noindex,nofollow"><title>'+esc(title)+'</title><meta name="description" content="'+esc(description)+'">'+
    '<style>'+css+'</style></head><body>'+body+(script?'<script>'+script+'</script>':'')+'</body></html>';
}

const trialNote = '누리원 원클릭 만들기로 만든 시범 페이지입니다. 주문·결제·전송은 실제로 이루어지지 않습니다.';

// 상품 그림: 고른 사물 그림을 상품 색 자리에 올린다. 같은 그림이 이어지면 하나·둘·셋으로 놓아 구별한다.
function artSvg(name:ArtName,colors:ArtColors,count=1,label=''){
  const one=(x:number,y:number,s:number,c=colors)=>`<g transform="translate(${x} ${y}) scale(${s})">${drawArt(name,c)}</g>`;
  const other={...colors,a:colors.b,b:colors.a};
  const drawn=count>=3?one(14,72,.92,other)+one(172,72,.92)+one(80,38,1.24):count===2?one(24,58,1.08,other)+one(126,42,1.24):one(68,32,1.4);
  return `<svg class="art" viewBox="0 0 300 220" ${label?`role="img" aria-label="${esc(label)}"`:'aria-hidden="true"'} focusable="false"><ellipse cx="150" cy="184" rx="${count>1?122:74}" ry="7" fill="${colors.k}" opacity=".13"/>${drawn}</svg>`;
}
// 어울리는 그림이 없는 상품: 이름의 마지막 낱말 첫 글자로 자리를 채운다.
function letterSvg(name:string,colors:ArtColors){
  // 상품 이름이 같은 말로 시작하는 경우가 많아 마지막 낱말의 첫 글자를 쓴다(기본·프리미엄·세트가 서로 구별되게).
  // 용량·개수처럼 숫자가 든 낱말과 단위만 있는 낱말은 건너뛴다("잼 200g" → 잼).
  const words=name.trim().split(/\s+/).filter(word=>/\p{L}/u.test(word));
  const main=words.filter(word=>!/\d/.test(word)&&!/^(?:k?g|m?l|[개병팩입매장봉]|개입)$/i.test(word));
  const letter=esc((main.at(-1)??words[0]??'').match(/\p{L}/u)?.[0]??'·');
  return '<svg class="art" viewBox="0 0 300 220" role="img" aria-label="'+esc(name)+' 이미지 자리" focusable="false"><circle cx="228" cy="62" r="70" fill="'+colors.b+'" opacity=".22"/>'+
    '<text x="34" y="178" font-size="112" font-weight="800" fill="'+colors.a+'" font-family="'+esc(gothic)+'">'+letter+'</text></svg>';
}
// 여러 그림을 한 바닥선 위에 모은다. 가운데가 가장 크고 양옆은 작게 겹친다.
// 해·달·눈송이처럼 하늘에 있는 것은 바닥에 세우지 않고 띄운다.
const sky=new Set<string>(['sun','moon','snow','star','plane']);
function cluster(names:ArtName[],colors:ArtColors){
  const other={...colors,a:colors.b,b:colors.a};
  const put=(name:ArtName,x:number,s:number,c:ArtColors)=>`<g transform="translate(${x} ${318-108*s-(sky.has(name)&&names.length>1?120:0)}) scale(${s})">${drawArt(name,c)}</g>`;
  const [first,second,third]=names;
  const drawn=third?put(second,4,1.3,other)+put(third,248,1.3,other)+put(first,95,1.75,colors):second?put(second,206,1.5,other)+put(first,28,1.95,colors):put(first,62,2.3,colors);
  return `<svg class="art" viewBox="0 0 400 350" aria-hidden="true" focusable="false"><ellipse cx="200" cy="320" rx="180" ry="8" fill="${colors.k}" opacity=".13"/>${drawn}</svg>`;
}
const unique = (list:(Art|undefined)[]) => [...new Set(list.filter(isArt))];

export function renderShop(c:ShopContent){
  const d=designOf('shop',c.design),colors=[artColors(c.palette),artColors(c.palette,true)];
  const seen=new Map<string,number>();
  const products=c.products.map((p,i)=>{
    const nth=p.art?(seen.get(p.art)??0)+1:0;if(p.art)seen.set(p.art,nth);
    return {...p,id:'p'+i,tone:i%3,count:nth?(nth-1)%3+1:0};
  });
  const picture=(p:typeof products[number])=>p.art?artSvg(p.art,colors[p.tone===1?1:0],p.count,p.name+' 그림'):letterSvg(p.name,colors[p.tone===1?1:0]);
  const heroArt=unique(products.map(p=>p.art)).slice(0,3);
  const shipping=c.freeShippingOver>0?`${won(c.freeShippingOver)} 이상 무료배송`:c.shippingFee?`배송비 ${won(c.shippingFee)}`:'모든 상품 무료배송';
  const shippingLine=c.shippingFee===0?'모든 상품 무료배송':c.freeShippingOver>0?`${won(c.freeShippingOver)} 이상 무료배송 · 그 외 배송비 ${won(c.shippingFee)}`:`배송비 ${won(c.shippingFee)}`;
  const css=base(c.palette,d)+`
header.top{position:sticky;top:0;z-index:5;background:color-mix(in srgb,var(--bg) 90%,transparent);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border-bottom:1px solid var(--line)}
header.top .wrap{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:66px}
.brand{font-family:var(--face);font-weight:800;font-size:1.25rem;letter-spacing:-.02em;min-width:0;overflow-wrap:anywhere;line-height:1.3;color:var(--fg);text-decoration:none}
.cart-btn{flex:none;white-space:nowrap;padding:0 16px}
.count{min-width:1.6em;height:1.6em;padding:0 .4em;border-radius:999px;background:var(--accent);color:var(--accent-ink);font-size:.8125rem;display:inline-grid;place-items:center;font-variant-numeric:tabular-nums}
.hero h1{font-size:clamp(2rem,5.2vw,3.75rem);max-width:15ch;line-height:1.2}
.hero .lead{margin-top:18px;max-width:46ch;font-size:1.0625rem;color:var(--muted)}
.hero .go{display:flex;flex-wrap:wrap;gap:10px 18px;align-items:center;margin-top:26px}
.hero .ship{font-weight:650;font-size:.9375rem}
.hero .tile{border-radius:var(--radius)}
.tools{display:flex;gap:12px 20px;flex-wrap:wrap;align-items:center;justify-content:space-between;margin:0 0 24px}
.filters{display:flex;gap:8px;flex-wrap:wrap}
.chip{min-height:44px;padding:0 16px;border-radius:var(--button);border:1px solid var(--edge);background:transparent;cursor:pointer;font-weight:600}
.chip[aria-pressed="true"]{background:var(--fg);color:var(--bg);border-color:var(--fg)}
.sort{display:flex;align-items:center;gap:8px;color:var(--muted);font-size:.9375rem}
.sort select{min-height:44px;border:1px solid var(--edge);border-radius:var(--button);background-color:var(--card);color:var(--fg);padding:0 12px}
.grid{list-style:none;padding:0;margin:0;display:grid}
.card{min-width:0;position:relative}
.peek{display:block;width:100%;padding:0;border:0;background:none;cursor:pointer;text-align:left}
.peek .tile{transition:background-color .2s}
.peek .art{transition:transform .35s var(--ease)}
@media (hover:hover){.card:hover .peek .art{transform:translateY(-4px)}}
.card h3{font-size:1.0625rem}
.card .desc{color:var(--muted);font-size:.9375rem}
.card .row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.price{font-weight:800;font-variant-numeric:tabular-nums;white-space:nowrap}
.badge{align-self:flex-start;font-size:.8125rem;font-weight:700;padding:3px 10px;border-radius:var(--button);background:var(--fg);color:var(--bg)}
.guide{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:40px 64px;margin-top:88px}
.guide h2{font-size:1.375rem;margin-bottom:14px}
.guide .terms{display:grid;gap:28px;align-content:start}
.guide h3{font-size:1.0625rem;margin-bottom:6px}
.sheet-body{padding:4px 20px}
.sheet-foot{padding:16px 20px;border-top:1px solid var(--line);display:grid;gap:10px;position:sticky;bottom:0;background:var(--card)}
.line{display:grid;grid-template-columns:1fr auto;gap:6px 12px;padding:14px 0;border-bottom:1px solid var(--line)}
.line:last-child{border-bottom:0}
.qty{display:flex;align-items:center;gap:6px;font-variant-numeric:tabular-nums}
.qty button{width:44px;height:44px;border-radius:50%;border:1px solid var(--edge);background:transparent;cursor:pointer}
.sum{display:flex;justify-content:space-between;font-variant-numeric:tabular-nums}
.sum.total{font-weight:800;font-size:1.1875rem}
.toward{font-size:.875rem;color:var(--accent-text);font-weight:650}
.empty{padding:32px 0;text-align:center;color:var(--muted)}
.done{padding:24px 0;text-align:center}
.done strong{display:block;font-size:1.25rem;margin-bottom:6px}
.view .tile{height:240px}
.view .in{display:grid;gap:10px;padding:20px}
.view .in h2{font-size:1.375rem}
.view .in .price{font-size:1.25rem}
`+({
    // 장터: 강조색을 가득 채운 첫 화면과 촘촘한 카드
    market:`.hero{background:var(--accent);color:var(--accent-ink);margin-bottom:56px;overflow:hidden}
.hero .wrap{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,.9fr);gap:24px 48px;align-items:end;padding-top:64px}
.hero .copy{padding-bottom:64px}.hero .lead,.hero .ship{color:inherit}
.hero .btn.primary{background:var(--accent-ink);border-color:var(--accent-ink);color:var(--accent)}
.hero .tile{align-self:end;border-radius:var(--radius) var(--radius) 0 0;padding:28px 28px 0;height:min(360px,34vw)}
.grid{grid-template-columns:repeat(auto-fill,minmax(min(100%,250px),1fr));gap:20px}
.card{display:flex;flex-direction:column;background:var(--card);border:1px solid var(--line);border-radius:var(--radius);overflow:hidden}
.card .peek .tile{height:190px;padding:14px}.card .body{display:flex;flex-direction:column;gap:8px;padding:18px;flex:1}.card .desc{flex:1}.card .row{margin-top:8px}
.badge{position:absolute;left:14px;top:14px}
@media (max-width:760px){.hero .wrap{grid-template-columns:1fr;padding-top:40px}.hero .copy{padding-bottom:8px}.hero .tile{height:210px}
.card{flex-direction:row}.card .peek{width:116px;flex:none}.card .peek .tile{height:100%;min-height:132px;padding:4px}.card .body{padding:14px 14px 14px 16px;gap:4px}.badge{position:static}.grid{gap:12px}}`,
    // 진열장: 넓은 여백, 큰 그림, 테두리 없는 상품
    gallery:`.hero{padding:88px 0 72px}
.hero .wrap{display:grid;grid-template-columns:minmax(0,1fr);gap:48px}
.hero .copy{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:20px 64px;align-items:end}.hero .lead{margin:0}.hero .go{margin-top:22px}
.hero .tile{height:min(420px,46vw);padding:32px 32px 0}
.grid{grid-template-columns:repeat(auto-fill,minmax(min(100%,290px),1fr));gap:56px 28px}
.card .peek .tile{height:320px;border-radius:var(--radius);padding:28px}.card{display:flex;flex-direction:column}.card .body{display:flex;flex-direction:column;flex:1;gap:6px;padding-top:18px}.card .desc{flex:1}.card h3{font-family:var(--face);font-size:1.1875rem}
.card .btn{background:transparent;color:var(--fg);border-color:var(--edge)}.badge{position:absolute;left:14px;top:14px}
@media (max-width:760px){.hero{padding:44px 0 48px}.hero .wrap{gap:28px}.hero .copy{grid-template-columns:1fr}.hero .tile{height:230px;padding:16px 16px 0}.card .peek .tile{height:240px}.grid{gap:40px}}`,
    // 차림표: 분류별로 읽어 내려가는 목록. 상품 수가 많거나 이름으로 고르는 가게에 맞는다.
    counter:`.hero{padding:56px 0 64px}
.hero .wrap{display:grid;grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr);gap:32px 64px;align-items:center}
.hero .tile{order:-1;aspect-ratio:1;padding:24px;border-radius:${d.shape==='sharp'?'0':'50%'}}
.grid{grid-template-columns:repeat(auto-fill,minmax(min(100%,460px),1fr));gap:0 56px}
.card{display:grid;grid-template-columns:104px minmax(0,1fr);gap:18px;align-items:center;padding:18px 0;border-bottom:1px solid var(--line)}
.card .peek .tile{height:104px;border-radius:var(--inner);padding:6px}.card .body{display:grid;gap:4px}.badge{justify-self:start}
@media (max-width:760px){.hero{padding:28px 0 44px}.hero .wrap{grid-template-columns:1fr;gap:24px}.hero .tile{width:min(240px,68%)}.card{grid-template-columns:88px minmax(0,1fr);gap:14px;align-items:start}.card .peek .tile{height:88px}}`,
  } as Record<string,string>)[d.layout];
  const body=`<a class="skip" href="#products">상품 목록으로 이동</a>
<header class="top"><div class="wrap"><a class="brand" href="#top">${esc(c.brand)}</a>
<button class="btn cart-btn" type="button" data-nuri="cart-open" aria-haspopup="dialog">장바구니 <span class="count" data-nuri="cart-count" aria-live="polite">0</span></button></div></header>
<main id="top"><section class="hero"><div class="wrap"><div class="copy"><h1>${esc(c.tagline)}</h1><div><p class="lead">${esc(c.intro)}</p><div class="go"><a class="btn primary" href="#products">상품 보기</a><span class="ship">${esc(shipping)}</span></div></div></div>
${heroArt.length?`<div class="tile">${cluster(heroArt,colors[0])}</div>`:''}</div></section>
<section class="wrap" id="products" aria-labelledby="products-title" data-nuri="products"><h2 id="products-title" class="visually-hidden">상품</h2>
<div class="tools"><div class="filters" role="group" aria-label="분류">${['전체',...c.categories].map((name,i)=>`<button type="button" class="chip" aria-pressed="${i===0}" data-filter="${i===0?'':esc(name)}">${esc(name)}</button>`).join('')}</div>
<label class="sort">정렬<select data-sort><option value="">추천순</option><option value="low">낮은 가격순</option><option value="high">높은 가격순</option></select></label></div>
<ul class="grid">${products.map((p,i)=>`<li class="card" data-category="${esc(p.category)}" data-index="${i}" data-price="${p.price}"><button class="peek" type="button" data-view="${p.id}" aria-label="${esc(p.name)} 자세히 보기" aria-haspopup="dialog"><span class="tile t${p.tone}">${picture(p)}</span></button><div class="body">${p.badge?`<span class="badge">${esc(p.badge)}</span>`:''}<h3>${esc(p.name)}</h3><p class="desc">${esc(p.description)}</p>
<div class="row"><span class="price">${won(p.price)}</span><button class="btn primary" type="button" data-add="${p.id}" aria-label="${esc(p.name)} 장바구니에 담기">담기</button></div></div></li>`).join('')}</ul></section>
<section class="guide wrap"><div class="terms"><h2>주문 전에 확인하세요</h2><div><h3>배송</h3><p>${esc(c.shippingNote)}</p><p class="muted">${esc(shippingLine)}</p></div><div><h3>교환·반품</h3><p>${esc(c.returnNote)}</p></div></div>
${c.faq.length?`<div class="faq"><h2>자주 묻는 질문</h2>${c.faq.map(f=>`<details><summary>${esc(f.q)}</summary><p class="muted">${esc(f.a)}</p></details>`).join('')}</div>`:''}</section></main>
<dialog class="view" data-nuri="product" aria-labelledby="view-title"><div class="tile" data-view-art></div><div class="in"><h2 id="view-title"></h2><p data-view-text></p><p class="muted" data-view-detail></p><span class="price" data-view-price></span><button class="btn primary" type="button" data-view-add>장바구니에 담기</button><button class="btn" type="button" data-view-close>닫기</button></div></dialog>
<dialog data-nuri="cart" aria-labelledby="cart-title"><div class="sheet-head"><h2 id="cart-title">장바구니</h2><button class="btn" type="button" data-close>닫기</button></div>
<div class="sheet-body" data-lines></div><div class="sheet-foot" data-nuri="checkout"><p class="toward" data-toward hidden></p><div class="sum"><span>상품 금액</span><span data-subtotal>0원</span></div><div class="sum"><span>배송비</span><span data-shipping>0원</span></div>
<div class="sum total"><span>결제 예정 금액</span><span data-total>0원</span></div><button class="btn primary" type="button" data-order disabled>시범 주문하기</button><p class="muted" style="font-size:.8125rem">시범 페이지라 결제 정보를 받지 않고 주문도 전송되지 않습니다.</p></div></dialog>
<footer class="trial">${esc(trialNote)}</footer>`;
  const script=`(()=>{const P=${scriptJson(products.map(({id,name,price,description,detail})=>({id,name,price,description,detail:detail??''})))},F=${scriptJson({over:c.freeShippingOver,fee:c.shippingFee})};const cart=new Map();
const won=n=>new Intl.NumberFormat('ko-KR').format(n)+'원';const $=s=>document.querySelector(s);const dlg=$('[data-nuri=cart]');const view=$('[data-nuri=product]');const count=$('[data-nuri=cart-count]');
const still=matchMedia('(prefers-reduced-motion: reduce)');let ordered=false,shown=null;
function paint(){const lines=dlg.querySelector('[data-lines]');const items=[...cart].map(([id,q])=>({p:P.find(x=>x.id===id),q}));
let n=0,sub=0;items.forEach(({p,q})=>{n+=q;sub+=p.price*q;});count.textContent=String(n);
const ship=sub===0||(F.over>0&&sub>=F.over)?0:F.fee;const toward=dlg.querySelector('[data-toward]');toward.hidden=ordered||!ship||!F.over;toward.textContent=won(Math.max(0,F.over-sub))+' 더 담으면 배송비가 없습니다.';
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
function add(id,t){if(ordered){ordered=false;cart.clear();}cart.set(id,(cart.get(id)||0)+1);paint();bump();if(t.dataset.said)return;t.dataset.said='1';const label=t.textContent;t.textContent='담았어요';setTimeout(()=>{t.textContent=label;delete t.dataset.said;},1100);}
document.addEventListener('click',e=>{const t=e.target.closest('button');if(!t)return;
if(t.dataset.add)add(t.dataset.add,t);
else if(t.matches('[data-view-add]'))add(shown.id,t);
else if(t.dataset.view){shown=P.find(x=>x.id===t.dataset.view);const tile=t.querySelector('.tile').cloneNode(true),box=view.querySelector('[data-view-art]');box.className=tile.className;box.replaceChildren(...tile.childNodes);
$('#view-title').textContent=shown.name;$('[data-view-text]').textContent=shown.description;const more=$('[data-view-detail]');more.textContent=shown.detail;more.hidden=!shown.detail;$('[data-view-price]').textContent=won(shown.price);view.showModal();}
else if(t.matches('[data-view-close]'))view.close();
else if(t.dataset.inc){cart.set(t.dataset.inc,cart.get(t.dataset.inc)+1);paint();dlg.querySelector('[data-inc="'+t.dataset.inc+'"]').focus();}
else if(t.dataset.dec){const id=t.dataset.dec,q=cart.get(id)-1;q>0?cart.set(id,q):cart.delete(id);paint();(dlg.querySelector('[data-dec="'+id+'"]')||dlg.querySelector('[data-close]')).focus();}
else if(t.matches('[data-nuri=cart-open]')){paint();dlg.showModal();}
else if(t.matches('[data-close]'))dlg.close();
else if(t.matches('[data-order]')&&!t.disabled){ordered=true;paint();}
else if(t.dataset.filter!==undefined){document.querySelectorAll('[data-filter]').forEach(b=>b.setAttribute('aria-pressed',String(b===t)));
document.querySelectorAll('.card').forEach(card=>{card.hidden=!!t.dataset.filter&&card.dataset.category!==t.dataset.filter;});}});
$('[data-sort]').addEventListener('change',e=>{const by=e.target.value,key=c=>Number(by?c.dataset.price:c.dataset.index)*(by==='high'?-1:1);const list=$('.grid');list.append(...[...list.children].sort((a,b)=>key(a)-key(b)));});
dlg.addEventListener('close',()=>{if(ordered){ordered=false;cart.clear();paint();}$('[data-nuri=cart-open]').focus();});paint();})();`;
  return documentHtml(c.brand,c.tagline,css,body,script);
}

export function renderLanding(c:LandingContent){
  const d=designOf('landing',c.design),colors=artColors(c.palette),names=unique(c.art??[]).slice(0,3),choices=c.choices??[];
  const css=base(c.palette,d)+`
header.top .wrap{display:flex;justify-content:space-between;align-items:center;gap:4px 16px;min-height:70px;flex-wrap:wrap}
.brand{font-family:var(--face);font-weight:800;font-size:1.25rem;letter-spacing:-.02em}
nav.links{display:flex;flex-wrap:wrap;margin-inline:-10px}
nav.links a{min-height:44px;display:inline-flex;align-items:center;padding:0 10px;color:inherit;text-decoration:none;border-radius:8px;font-weight:600;font-size:.9375rem}
nav.links a:hover{text-decoration:underline;text-underline-offset:6px;text-decoration-thickness:2px}
.hero h1{font-size:clamp(2.125rem,5.6vw,4.25rem);line-height:1.18}
.hero .lead{font-size:1.125rem;max-width:44ch;margin-top:20px}
.hero .actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:30px}
.hero .btn{min-height:52px;padding:0 26px}
.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:20px 32px;margin:0}
.facts div{display:grid;gap:2px;border-top:2px solid var(--fg);padding-top:12px}
.facts dt{font-size:.875rem;color:var(--muted)}
.facts dd{margin:0;font-weight:750;font-size:1.1875rem;line-height:1.4;font-variant-numeric:tabular-nums}
section.block{padding-top:104px}
section.block>h2{font-size:clamp(1.5rem,3.4vw,2.25rem);margin-bottom:36px;max-width:28ch}
.feature h3{font-size:1.25rem}
.feature p{color:var(--muted);margin-top:8px;max-width:52ch}
ol.steps{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:32px 28px;counter-reset:s}
ol.steps li{counter-increment:s;border-top:1px solid var(--edge);padding-top:16px}
ol.steps li::before{content:counter(s);display:block;font-family:var(--face);font-weight:800;font-size:2rem;line-height:1.1;color:var(--accent-text);margin-bottom:12px}
ol.steps strong{font-size:1.0625rem}
ol.steps p{color:var(--muted);margin-top:4px}
.ask{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:32px 64px;align-items:start;background:var(--soft);border-radius:var(--radius);padding:clamp(24px,5vw,56px)}
.ask h2{font-size:clamp(1.5rem,3.4vw,2.25rem);margin-bottom:14px}
.ask form{display:grid;gap:14px}
.ask label{display:grid;gap:6px;font-weight:650;font-size:.9375rem;min-width:0}
.ask :is(input,select){min-height:48px;width:100%;min-width:0;border:1px solid var(--edge);border-radius:var(--inner);background-color:var(--card);padding:0 12px;font-weight:400}
.ask .status{min-height:1.6em;font-weight:650}
.small{font-size:.875rem;margin-top:14px}
`+({
    split:`.hero .wrap{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,.85fr);gap:40px 64px;align-items:center;padding-top:48px}
.hero .tile{aspect-ratio:1;border-radius:var(--radius);padding:12% 9% 0;align-items:end}.hero .lead{color:var(--muted)}
.hero.plain .wrap{grid-template-columns:1fr}.facts{margin-top:64px}
.features{display:grid}.feature{display:grid;grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr);gap:4px 64px;padding:26px 0;border-top:1px solid var(--line)}.feature:last-child{border-bottom:1px solid var(--line)}.feature p{margin:0}
@media (max-width:760px){.hero .wrap{grid-template-columns:1fr;padding-top:24px}.hero .tile{order:-1;aspect-ratio:16/10;padding:20px 20px 0}.feature{grid-template-columns:1fr}.facts{margin-top:44px}section.block{padding-top:76px}}`,
    poster:`.hero,header.top{background:var(--accent);color:var(--accent-ink)}
.hero{overflow:hidden}.hero .wrap{position:relative;display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,.65fr);gap:0 40px;align-items:end;padding-top:56px}
.hero h1{font-size:clamp(2.375rem,7vw,5.5rem);line-height:1.1}.hero .copy{padding-bottom:72px}
.hero .tile{border-radius:999px 999px 0 0;padding:26% 5% 0;aspect-ratio:3/4;align-items:end}.hero.plain .wrap{grid-template-columns:1fr}
.hero .btn.primary{background:var(--accent-ink);border-color:var(--accent-ink);color:var(--accent)}.hero .btn:not(.primary){background:transparent;border-color:currentColor;color:inherit}
.facts{margin-top:48px}
.features{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:16px}.feature{grid-column:span 2;background:var(--soft);border-radius:var(--radius);padding:28px}.feature:first-child{grid-column:1/-1;padding:clamp(28px,5vw,56px);background:var(--fg);color:var(--bg)}.feature:first-child h3{font-size:clamp(1.5rem,3vw,2.25rem);max-width:22ch}.feature:first-child p{color:inherit;opacity:.82}
.features.even .feature:not(:first-child){grid-column:span 3}
@media (max-width:760px){.hero .wrap{grid-template-columns:1fr;padding-top:28px}.hero .copy{padding-bottom:36px}.hero .tile{aspect-ratio:16/10;padding:26px 26px 0;border-radius:var(--radius) var(--radius) 0 0}.features,.features.even{grid-template-columns:1fr}.feature,.features.even .feature:not(:first-child){grid-column:auto}section.block{padding-top:76px}}`,
    letter:`.wrap{width:min(760px,100% - 40px)}
.hero .wrap{padding-top:56px}.hero .tile{width:132px;height:132px;border-radius:${d.shape==='sharp'?'0':'50%'};padding:16px;margin-bottom:32px}.hero h1{font-size:clamp(2rem,5vw,3.25rem);line-height:1.28}.hero .lead{color:var(--muted)}
.facts{margin-top:56px;grid-template-columns:1fr;gap:0}.facts div{grid-template-columns:120px minmax(0,1fr);border-top:1px solid var(--line);padding:14px 0;align-items:baseline}.facts div:last-child{border-bottom:1px solid var(--line)}.facts dd{font-size:1.0625rem}
.features{display:grid;gap:36px}.feature h3{font-family:var(--face);font-size:1.375rem}.feature p{color:var(--fg);max-width:none}
ol.steps{grid-template-columns:1fr;gap:0}ol.steps li{display:grid;grid-template-columns:44px minmax(0,1fr);padding:20px 0}ol.steps li::before{grid-row:span 2;font-size:1.5rem}
section.block{padding-top:80px}`,
  } as Record<string,string>)[d.layout];
  const field=(f:Field,i:number)=>`<label>${esc(f.label)}${f.type==='select'?`<select name="f${i}">${f.options.map(o=>`<option>${esc(o)}</option>`).join('')}</select>`:`<input name="f${i}" type="${f.type}"${f.type==='number'?' inputmode="numeric" min="0"':''}>`}</label>`;
  const body=`<a class="skip" href="#main">본문으로 이동</a><header class="top"><div class="wrap"><span class="brand">${esc(c.brand)}</span>
<nav class="links" aria-label="페이지 안내"><a href="#features">특징</a><a href="#steps">진행 방법</a>${c.faq.length?'<a href="#faq">질문</a>':''}<a href="#contact">문의</a></nav></div></header>
<main id="main"><section class="hero${names.length?'':' plain'}" data-nuri="hero"><div class="wrap">${d.layout==='letter'&&names.length?`<div class="tile">${cluster(names.slice(0,1),colors)}</div>`:''}<div class="copy"><h1>${esc(c.headline)}</h1><p class="lead">${esc(c.subhead)}</p>
<div class="actions"><a class="btn primary" href="#contact" data-nuri="cta">${esc(c.cta)}</a><a class="btn" href="#features">자세히 보기</a></div></div>${d.layout!=='letter'&&names.length?`<div class="tile">${cluster(names,colors)}</div>`:''}</div></section>
${c.facts?.length?`<section class="wrap" aria-label="한눈에 보기"><dl class="facts">${c.facts.map(f=>`<div><dt>${esc(f.label)}</dt><dd>${esc(f.value)}</dd></div>`).join('')}</dl></section>`:''}
<section class="block wrap" id="features"><h2>${esc(c.featuresTitle||'이런 점이 다릅니다')}</h2><div class="features${(c.features.length-1)%3?' even':''}">${c.features.map(f=>`<article class="feature"><h3>${esc(f.title)}</h3><p>${esc(f.text)}</p></article>`).join('')}</div></section>
<section class="block wrap" id="steps"><h2>${esc(c.stepsTitle||'진행 방법')}</h2><ol class="steps">${c.steps.map(s=>`<li><strong>${esc(s.title)}</strong><p>${esc(s.text)}</p></li>`).join('')}</ol></section>
${c.faq.length?`<section class="block wrap faq" id="faq"><h2>자주 묻는 질문</h2>${c.faq.map(f=>`<details><summary>${esc(f.q)}</summary><p class="muted">${esc(f.a)}</p></details>`).join('')}</section>`:''}
<section class="block wrap" id="contact"><div class="ask"><div><h2>${esc(c.cta)}</h2><p>${esc(c.contactNote)}</p><p class="muted small">시범 페이지라 고른 내용은 어디에도 전송되지 않습니다. 이름과 연락처는 받지 않습니다.</p></div>
${choices.length?`<form novalidate data-ask>${choices.map(field).join('')}<button class="btn primary" type="submit">${esc(c.cta)}</button><p class="status" role="status"></p></form>`:''}</div></section></main>
<footer class="trial">${esc(trialNote)}</footer>`;
  const script=choices.length?`(()=>{const form=document.querySelector('[data-ask]');form.addEventListener('submit',e=>{e.preventDefault();const picked=[...form.elements].filter(el=>el.name&&el.value.trim()).map(el=>el.closest('label').firstChild.textContent.trim()+' '+el.value.trim());
form.querySelector('.status').textContent=picked.length?'시범 확인: '+picked.join(', ')+'. 실제로 전송되지는 않았습니다.':'항목을 하나 이상 골라 주세요.';});})();`:'';
  return documentHtml(c.brand,c.headline,css,body,script);
}

export function renderApp(c:AppContent){
  const d=designOf('app',c.design),colors=[artColors(c.palette),artColors(c.palette,true)];
  const action=c.action?.label&&c.action.done?c.action:{label:'완료로 표시',done:'완료'};
  const css=base(c.palette,d)+`
body{background:var(--soft)}
.shell{position:relative;width:min(480px,100%);margin-inline:auto;min-height:100vh;min-height:100dvh;background:var(--bg);display:flex;flex-direction:column}
.shell>*{min-width:0}
@media (min-width:700px){.shell{margin-block:32px;min-height:min(900px,calc(100dvh - 64px));border-radius:32px;border:1px solid var(--line);overflow:clip}}
header.app{background:var(--accent);color:var(--accent-ink);padding:26px 20px 22px;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 16px;align-items:center}
header.app h1{font-size:1.5rem}
header.app p{font-size:.9375rem;margin-top:4px}
header.app .tile{width:76px;height:76px;border-radius:${d.shape==='sharp'?'0':'22px'};padding:8px}
.search{padding:14px 20px 0;display:flex}
.search input{flex:1;width:100%;min-width:0;min-height:46px;border:1px solid var(--edge);border-radius:var(--inner);padding:0 14px;background:var(--card)}
[role=tablist]{display:flex;gap:4px;margin:12px 20px 0;padding:4px;background:var(--soft);border-radius:var(--button);overflow-x:auto}
[role=tab]{flex:1 0 auto;min-height:44px;padding:0 12px;border:0;background:none;border-radius:var(--button);cursor:pointer;color:var(--muted);font-weight:650;white-space:nowrap;transition:color .16s,background-color .16s}
[role=tab][aria-selected=true]{color:var(--fg);background:var(--card);box-shadow:0 1px 3px rgb(0 0 0 / .14)}
.tally{padding:14px 20px 0;font-size:.9375rem;color:var(--muted)}
.tally b{color:var(--fg);font-variant-numeric:tabular-nums}
[role=tabpanel]{padding:8px 20px 100px;flex:1}
ul.items{list-style:none;padding:0;margin:0;display:grid}
ul.items li{min-width:0}
ul.items .bar{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center}
ul.items details{min-width:0}
ul.items summary{cursor:pointer;list-style:none;display:flex;gap:12px;align-items:center;min-height:60px;padding:8px 0}
ul.items summary::-webkit-details-marker{display:none}
ul.items .tile{flex:none;width:46px;height:46px;border-radius:var(--inner);padding:4px}
ul.items .name{display:grid;min-width:0}
ul.items strong{line-height:1.4}
ul.items .meta{color:var(--muted);font-size:.875rem;font-variant-numeric:tabular-nums}
ul.items .detail{padding:0 0 14px;color:var(--muted);font-size:.9375rem}
.mark{min-height:44px;padding:0 12px;border:1px solid var(--edge);border-radius:var(--button);background:transparent;cursor:pointer;font-size:.875rem;font-weight:650;white-space:nowrap}
.mark[aria-pressed=true]{background:var(--fg);border-color:var(--fg);color:var(--bg)}
.new{animation:enter .28s var(--ease)}
@keyframes enter{from{opacity:0;transform:translateY(-6px)}}
.empty{color:var(--muted);padding:28px 0;text-align:center}
.fab{position:sticky;bottom:20px;align-self:flex-end;margin:-72px 20px 20px 0;min-height:54px;padding:0 22px;box-shadow:0 8px 24px -8px rgb(0 0 0 / .45);z-index:2}
form.add{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;padding:18px 20px 20px}
form.add label{display:grid;min-width:0;gap:6px;font-size:.9375rem;font-weight:650}
form.add :is(input,select){width:100%;min-width:0;min-height:48px;border:1px solid var(--edge);border-radius:var(--inner);padding:0 12px;background-color:var(--bg);font-weight:400}
.status{min-height:1.5em;font-size:.875rem;color:var(--accent-text)}
.said{margin:0 20px 16px;text-align:center;font-size:.875rem;color:var(--muted);min-height:1.5em}
.trial{margin-top:0}
`+({
    cards:`ul.items{gap:10px;margin-top:6px}ul.items li{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:4px 14px}`,
    timeline:`ul.items{margin-top:8px}ul.items li{position:relative;padding:4px 0 4px 26px}ul.items li::before{content:'';position:absolute;left:6px;top:0;bottom:0;width:2px;background:var(--line)}ul.items li::after{content:'';position:absolute;left:0;top:27px;width:14px;height:14px;border-radius:50%;background:var(--accent);border:3px solid var(--bg)}ul.items .tile{display:none}ul.items .name{display:flex;flex-direction:column-reverse}ul.items .meta{color:var(--accent-text);font-weight:650}`,
    rows:`ul.items li{border-bottom:1px solid var(--line);padding:4px 0}`,
  } as Record<string,string>)[d.layout];
  const tabs=c.tabs.map((t,i)=>({...t,id:'t'+i}));
  const icon=(name:Art|undefined,i:number)=>name?`<span class="tile t${i%2}"><svg class="art" viewBox="0 0 120 120" aria-hidden="true" focusable="false">${drawArt(name,colors[i%2])}</svg></span>`:'';
  const body=`<div class="shell" data-nuri="app"><header class="app"><div><h1>${esc(c.name)}</h1><p>${esc(c.purpose)}</p></div>${icon(c.art,0)}</header>
<div class="search"><label class="visually-hidden" for="q">목록 검색</label><input id="q" type="search" placeholder="목록에서 찾기" autocomplete="off"></div>
<div role="tablist" aria-label="${esc(c.name)} 메뉴">${tabs.map((t,i)=>`<button role="tab" id="${t.id}-tab" aria-controls="${t.id}" aria-selected="${i===0}" tabindex="${i===0?0:-1}" type="button">${esc(t.label)}</button>`).join('')}</div>
<p class="tally" aria-live="polite" data-tally></p>
${tabs.map((t,i)=>`<section role="tabpanel" id="${t.id}" aria-labelledby="${t.id}-tab"${i?' hidden':''}><ul class="items">${t.items.map(item=>`<li><div class="bar"><details><summary>${icon(t.art,i)}<span class="name"><strong>${esc(item.title)}</strong><span class="meta">${esc(item.meta)}</span></span></summary>${item.detail?`<p class="detail">${esc(item.detail)}</p>`:''}</details>${i===0?`<button class="mark" type="button" aria-pressed="false" aria-label="${esc(item.title)} ${esc(action.label)}">${esc(action.label)}</button>`:''}</div></li>`).join('')}</ul><p class="empty" hidden>찾는 항목이 없습니다.</p></section>`).join('')}
<button class="btn primary fab" type="button" data-open-form aria-haspopup="dialog">${esc(c.form.title)}</button><p class="said" role="status" data-said></p>
<footer class="trial">${esc(trialNote)}</footer></div>
<dialog data-add-sheet aria-labelledby="add-title"><div class="sheet-head"><h2 id="add-title">${esc(c.form.title)}</h2><button class="btn" type="button" data-close>닫기</button></div>
<form class="add" novalidate data-nuri="app-form">${c.form.fields.map((f,i)=>`<label>${esc(f.label)}${f.type==='select'?`<select name="f${i}">${f.options.map(o=>`<option>${esc(o)}</option>`).join('')}</select>`:`<input name="f${i}" type="${f.type}"${f.type==='number'?' inputmode="numeric"':''}${i===0?' required':''}>`}</label>`).join('')}
<button class="btn primary" type="submit">${esc(c.form.submitLabel)}</button><p class="status" role="status"></p></form></dialog>`;
  const script=`(()=>{const A=${scriptJson(action)};const tabs=[...document.querySelectorAll('[role=tab]')];const q=document.getElementById('q');const sheet=document.querySelector('[data-add-sheet]');const said=document.querySelector('[data-said]');
function tally(){const all=document.querySelectorAll('#t0 ul.items>li').length,on=document.querySelectorAll('#t0 .mark[aria-pressed=true]').length;const b=document.createElement('b');b.textContent=on+'개';document.querySelector('[data-tally]').replaceChildren(tabs[0].textContent+' '+all+'개 중 '+A.done+' ',b);}
function select(tab,focus){tabs.forEach(t=>{const on=t===tab;t.setAttribute('aria-selected',String(on));t.tabIndex=on?0:-1;document.getElementById(t.getAttribute('aria-controls')).hidden=!on;});if(focus)tab.focus();filter();}
tabs.forEach((t,i)=>{t.addEventListener('click',()=>select(t));t.addEventListener('keydown',e=>{const n={ArrowRight:1,ArrowLeft:-1}[e.key];if(e.key==='Home'||e.key==='End'){e.preventDefault();select(tabs[e.key==='Home'?0:tabs.length-1],true);}if(n){e.preventDefault();select(tabs[(i+n+tabs.length)%tabs.length],true);}});});
function filter(){const panel=document.querySelector('[role=tabpanel]:not([hidden])');const term=q.value.trim().toLowerCase();let shown=0;
panel.querySelectorAll('ul.items>li').forEach(li=>{const hit=!term||li.querySelector('details').textContent.toLowerCase().includes(term);li.hidden=!hit;if(hit)shown++;});panel.querySelector('.empty').hidden=shown>0;}
q.addEventListener('input',filter);
document.addEventListener('click',e=>{const t=e.target.closest('button');if(!t)return;if(t.matches('.mark')){const on=t.getAttribute('aria-pressed')!=='true';t.setAttribute('aria-pressed',String(on));t.textContent=on?A.done:A.label;tally();}
else if(t.matches('[data-open-form]')){said.textContent='';sheet.showModal();}else if(t.matches('[data-close]'))sheet.close();});
const form=document.querySelector('form.add');form.addEventListener('submit',e=>{e.preventDefault();const status=form.querySelector('.status');const first=form.elements[0];
if(!first.value.trim()){status.textContent=first.closest('label').firstChild.textContent.trim()+' 항목을 입력해 주세요.';first.focus();return;}
const values=[...form.elements].filter(el=>el.name).map(el=>el.value.trim()).filter(Boolean);const li=document.querySelector('#t0 ul.items>li').cloneNode(true);li.className='new';li.hidden=false;
const d=li.querySelector('details');d.open=false;d.querySelector('strong').textContent=values[0];d.querySelector('.meta').textContent=values.slice(1,3).join(', ')||'방금 추가';
d.querySelector('.detail')?.remove();if(values.length>3){const p=document.createElement('p');p.className='detail';p.textContent=values.slice(3).join(', ');d.append(p);}
const mark=li.querySelector('.mark');mark.setAttribute('aria-pressed','false');mark.textContent=A.label;mark.setAttribute('aria-label',values[0]+' '+A.label);
q.value='';document.querySelector('#t0 ul.items').prepend(li);select(tabs[0]);tally();form.reset();status.textContent=said.textContent='추가했습니다. 이 시범 앱은 새로고침하면 처음 상태로 돌아갑니다.';sheet.close();li.scrollIntoView({block:'center'});});tally();})();`;
  return documentHtml(c.name,c.purpose,css,body,script);
}

// ---------- 포스터·모션 공용: 글자를 자르지 않고 정해진 자리에 맞춘다 ----------
// 글자 폭 어림값(글자 크기 1 기준). 실제보다 조금 넓게 잡아 넘치지 않게 한다.
const charWidth = (ch:string) => /[\u1100-\u11ff\u3000-\u9fff\uac00-\ud7a3\uff00-\uffef]/.test(ch)?.95:/\s/.test(ch)?.3:/[0-9A-Z@%&]/.test(ch)?.7:/[ilj.,:;'’‘!|]/.test(ch)?.36:.6;
const widthOf = (text:string) => [...text].reduce((sum,ch)=>sum+charWidth(ch),0);
// 어절 단위로 줄을 나누고, 한 어절이 한 줄보다 길 때만 글자 단위로 나눈다.
function wrapText(text:string,limit:number){
  const rows:string[]=[];let current='';
  for(const word of text.split(/\s+/).filter(Boolean)){
    const next=current?current+' '+word:word;
    if(widthOf(next)<=limit){current=next;continue;}
    if(current)rows.push(current);
    current='';
    for(const ch of word){if(widthOf(current+ch)>limit){rows.push(current);current=ch;}else current+=ch;}
  }
  if(current)rows.push(current);
  return rows;
}
type Fitted = {rows:string[];size:number;leading:number;whole:boolean};
// 가장 큰 크기부터 줄여 가며 줄 수·높이에 맞는 첫 크기를 쓴다. 어절이 끊기는 크기는 되도록 피한다.
function fit(text:string,width:number,height:number,maxRows:number,largest:number,smallest:number,ratio:number):Fitted{
  const longest=Math.max(...text.split(/\s+/).map(widthOf),0);let loose:Fitted|null=null;
  for(let size=largest;size>=smallest;size-=2){
    const rows=wrapText(text,width/size),leading=Math.round(size*ratio);
    if(rows.length>maxRows||rows.length*leading>height)continue;
    const found={rows:balance(rows,text,width/size),size,leading,whole:true};
    if(longest*size<=width)return found;
    loose??=found;
  }
  if(loose)return loose;
  const leading=Math.round(smallest*ratio),limit=Math.max(1,Math.min(maxRows,Math.floor(height/leading)));
  return {rows:wrapText(text,width/smallest).slice(0,limit),size:smallest,leading,whole:false};
}
// 마지막 줄에 짧은 낱말만 남지 않도록 같은 줄 수 안에서 줄 폭을 고르게 만든다.
function balance(rows:string[],text:string,limit:number){
  if(rows.length<2)return rows;
  const longest=Math.max(...text.split(/\s+/).map(widthOf));if(longest>limit)return rows;
  for(let narrow=Math.max(limit*.6,longest);narrow<limit;narrow+=limit*.04){const tried=wrapText(text,narrow);if(tried.length===rows.length)return tried;}
  return rows;
}
const headBox={object:[900,390,4,150],type:[900,760,5,300],split:[900,360,4,140],frame:[760,330,4,124]} as const;
const headFit = (layout:string,text:string) => {const [w,h,n,size]=headBox[layout as keyof typeof headBox]??headBox.object;return fit(text,w,h,n,size,56,1.16);};
const subFit = (layout:string,text:string) => fit(text,layout==='frame'?700:layout==='type'?560:820,layout==='type'?190:132,layout==='type'?4:3,42,28,1.4);
export const posterFits=(c:Pick<PosterContent,'headline'|'subline'>&{design?:Design})=>{const layout=designOf('poster',c.design).layout;return {headline:headFit(layout,c.headline).whole,subline:subFit(layout,c.subline).whole};};

// 배경색 위에 놓는 그림 색. 어두운 바탕에서는 먹색 자리를 밝은 글자색으로 바꿔 형태가 사라지지 않게 한다.
function groundColors(ground:string,palette:{foreground:string;accent:string;sub?:string}):ArtColors{
  const dark=ink(ground)==='#ffffff',sub=palette.sub??complement(palette.accent);
  return {a:apart(palette.accent,ground,2),b:apart(sub,ground,2),k:dark?mix(ground,'#ffffff',.9):mix(ground,'#141216',.86),w:dark?mix(ground,'#000000',.35):mix(ground,'#ffffff',.72)};
}
const place = (name:ArtName,x:number,y:number,size:number,colors:ArtColors) => `<g transform="translate(${Math.round(x)} ${Math.round(y)}) scale(${(size/120).toFixed(3)})">${drawArt(name,colors)}</g>`;
// 바닥선(y) 위에 그림을 세운다. 첫 그림이 주인공이고 나머지는 작게 곁들인다.
function stand(names:ArtName[],center:number,floor:number,size:number,colors:ArtColors){
  const other={...colors,a:colors.b,b:colors.a},on=(name:ArtName,x:number,s:number,c:ArtColors)=>place(name,x-s/2,floor-s*.9-(sky.has(name)?size*.42:0),s,c);
  const [first,second,third]=names;
  if(third)return on(second,center-size*.62,size*.62,other)+on(third,center+size*.62,size*.62,other)+on(first,center,size,colors);
  if(second)return on(second,center+size*.5,size*.68,other)+on(first,center-size*.2,size,colors);
  return on(first,center,size*1.12,colors);
}

// 어울리는 그림이 없을 때 쓰는 무늬. 글자 영역을 피해 위쪽에만 둔다.
function motifShapes(motif:PosterContent['motif'],accent:string,foreground:string){
  if(motif==='circles')return `<circle cx="860" cy="190" r="240" fill="${accent}" opacity=".9"/><circle cx="200" cy="200" r="110" fill="none" stroke="${foreground}" stroke-width="6" opacity=".35"/><circle cx="975" cy="1245" r="60" fill="${foreground}" opacity=".12"/>`;
  if(motif==='grid')return Array.from({length:2},(_,r)=>Array.from({length:5},(_,k)=>`<rect x="${90+k*190}" y="${110+r*190}" width="120" height="120" rx="18" fill="${(r+k)%3===0?accent:foreground}" opacity="${(r+k)%3===0?.9:.08}"/>`).join('')).join('');
  if(motif==='waves')return Array.from({length:7},(_,i)=>`<path d="M-40 ${110+i*42} C 260 ${40+i*42}, 560 ${190+i*42}, 1120 ${90+i*42}" fill="none" stroke="${i%2?foreground:accent}" stroke-width="${i%2?4:14}" opacity="${i%2?.2:.85}"/>`).join('');
  return `<polygon points="0,0 1080,0 1080,300 0,420" fill="${accent}" opacity=".92"/><line x1="0" y1="445" x2="1080" y2="325" stroke="${foreground}" stroke-width="6" opacity=".3"/>`;
}

export function posterSvg(c:PosterContent){
  const d=designOf('poster',c.design),{background,foreground,accent}=c.palette,names=unique(c.art??[]).slice(0,3),face=esc(faceOf(d));
  const head=headFit(d.layout,c.headline),sub=subFit(d.layout,c.subline),details=(c.details??[]).slice(0,3);
  const heavy=d.face==='serif'?700:800,tight=d.face==='serif'?-2:-3;
  const text=(rows:string[],x:number,y:number,size:number,leading:number,fill:string,weight:number,options:{middle?:boolean;family?:string;spacing?:number;opacity?:number}={})=>rows.map((line,i)=>
    `<text x="${x}" y="${Math.round(y+i*leading)}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="${options.family??esc(gothic)}"${options.middle?' text-anchor="middle"':''}${options.spacing?` letter-spacing="${options.spacing}"`:''}${options.opacity?` opacity="${options.opacity}"`:''}>${esc(line)}</text>`).join('\n');
  const quiet=apart(mix(foreground,background,.25),background,4.5);
  const pop=apart(accent,background,4.5);
  // 일시·장소 같은 정보는 아래쪽에 표처럼 놓는다. 값이 길면 그 칸만 두 줄로 나눈다.
  const info=(x:number,bottom:number,width:number,fill:string,soft:string,line:string)=>{
    if(!details.length)return '';
    const column=(width-(details.length-1)*32)/details.length;
    return details.map((item,i)=>{
      const left=x+i*(column+32),value=fit(item.value,column,84,2,34,20,1.24);
      return `<rect x="${Math.round(left)}" y="${bottom-128}" width="${Math.round(column)}" height="3" fill="${line}"/>`+text([item.label],Math.round(left),bottom-90,24,30,soft,500)+'\n'+text(value.rows,Math.round(left),bottom-50,value.size,value.leading,fill,700);
    }).join('');
  };
  const foot=(x:number,y:number,width:number,fill:string,middle=false)=>{const line=fit(c.footer,width,34,1,28,16,1.2);return text(line.rows,x,y,line.size,line.leading,fill,500,{middle});};
  let art='';
  if(d.layout==='type'){
    // 글자가 주인공: 제목을 폭 가득 키우고 그림은 오른쪽 아래에 작게 둔다.
    const top=150+head.size*.72;
    art=(names.length?place(names[0],690,1350-128-(details.length?200:70)-300,300,groundColors(background,c.palette)):`<circle cx="860" cy="960" r="130" fill="${accent}"/>`)+
      `<rect x="90" y="92" width="120" height="14" fill="${pop}"/>`+text(head.rows,84,top,head.size,head.leading,foreground,heavy,{family:face,spacing:tight})+
      text(sub.rows,92,details.length?1350-210-sub.rows.length*sub.leading:1350-150-sub.rows.length*sub.leading,sub.size,sub.leading,quiet,500)+info(90,1240,900,foreground,quiet,foreground)+foot(92,1290,890,quiet);
  }else if(d.layout==='split'){
    // 위는 강조색 무대, 아래는 정보
    const stage=accent,infoTop=details.length?1096:1200,block=head.rows.length*head.leading+36+sub.rows.length*sub.leading,startAt=Math.max(700+head.size*.86,infoTop-30-block+head.size*.8);
    art=`<rect width="1080" height="650" fill="${stage}"/><rect y="650" width="1080" height="10" fill="${foreground}"/>`+
      (names.length?stand(names,540,650,names.length>1?430:460,groundColors(stage,{...c.palette,accent:c.palette.sub??complement(accent),sub:background})):`<svg x="0" y="0" width="1080" height="650" viewBox="0 0 1080 650">${motifShapes(c.motif,background,foreground)}</svg>`)+
      text(head.rows,86,startAt,head.size,head.leading,foreground,heavy,{family:face,spacing:tight})+text(sub.rows,92,startAt+(head.rows.length-1)*head.leading+46+sub.leading*.8,sub.size,sub.leading,quiet,500)+
      info(90,1240,900,foreground,quiet,foreground)+foot(92,1296,890,quiet);
  }else if(d.layout==='frame'){
    // 틀 안 가운데 맞춤: 공연·전시·안내처럼 차분한 포스터
    const line=apart(mix(foreground,background,.35),background,3),startAt=700+head.size*.8,after=startAt+(head.rows.length-1)*head.leading;
    const rows=details.map(item=>item.label+'  '+item.value);
    art=`<rect x="50" y="50" width="980" height="1250" fill="none" stroke="${line}" stroke-width="3"/><rect x="66" y="66" width="948" height="1218" fill="none" stroke="${line}" stroke-width="1"/>`+
      (names.length?`<circle cx="540" cy="380" r="236" fill="${mix(background,accent,.3)}"/>`+place(names[0],360,200,360,groundColors(mix(background,accent,.3),c.palette)):`<circle cx="540" cy="380" r="190" fill="${accent}"/><circle cx="540" cy="380" r="230" fill="none" stroke="${line}" stroke-width="3"/>`)+
      text(head.rows,540,startAt,head.size,head.leading,foreground,heavy,{family:face,middle:true,spacing:tight+1})+text(sub.rows,540,after+30+sub.leading,sub.size,sub.leading,quiet,500,{middle:true})+
      rows.map((row,i)=>{const line=fit(row,820,46,1,32,18,1.2);return text(line.rows,540,1212-(rows.length-1-i)*46,line.size,line.leading,foreground,650,{middle:true});}).join('')+foot(540,1262,860,quiet,true);
  }else{
    // 사물이 주인공: 색 원 위에 큰 그림, 아래에 제목과 정보
    const infoTop=details.length?1096:1210,block=(head.rows.length-1)*head.leading+46+sub.rows.length*sub.leading,startAt=infoTop-36-block,floor=Math.min(620,startAt-head.size-40),disc=mix(background,accent,.92);
    const radius=Math.min(300,(floor-60)/1.72);
    art=(names.length?`<circle cx="700" cy="${Math.round(floor-radius*.78)}" r="${Math.round(radius)}" fill="${disc}"/><rect x="0" y="${floor}" width="1080" height="${1350-floor}" fill="${background}"/><rect x="90" y="${floor}" width="900" height="5" fill="${foreground}"/>`+
        stand(names,names.length>1?590:690,floor,Math.min(names.length>2?390:430,floor-110),groundColors(disc,{...c.palette,accent:background,sub:c.palette.sub??complement(accent)}))
      :motifShapes(c.motif,accent,foreground))+
      text(head.rows,86,startAt,head.size,head.leading,foreground,heavy,{family:face,spacing:tight})+text(sub.rows,92,startAt+(head.rows.length-1)*head.leading+46+sub.leading*.8,sub.size,sub.leading,quiet,500)+
      info(90,1240,900,foreground,quiet,foreground)+foot(92,1296,890,quiet);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1350" width="1080" height="1350" role="img" aria-labelledby="poster-title"><title id="poster-title">${esc(c.headline)}</title>
<rect width="1080" height="1350" fill="${background}"/>${art}</svg>`;
}

export function renderPoster(c:PosterContent){
  const svg=posterSvg(c),d=designOf('poster',c.design),paper=ink(c.palette.background)==='#ffffff'?mix(c.palette.background,'#ffffff',.93):c.palette.background;
  const css=base({accent:c.palette.accent,sub:c.palette.sub,paper},{...d,face:'gothic',tone:'light',shape:'soft'})+`
main{padding:36px 0 0}
.layout{display:grid;grid-template-columns:minmax(0,640px) minmax(0,1fr);gap:40px 56px;align-items:start;justify-content:center}
.frame svg{display:block;width:100%;height:auto;box-shadow:0 24px 60px -30px rgb(0 0 0 / .5)}
.side{display:grid;gap:22px;align-content:start;position:sticky;top:36px}
.side h1{font-size:1.625rem}
.get{display:flex;gap:10px;flex-wrap:wrap}
.swatches{display:flex;gap:10px 18px;flex-wrap:wrap;list-style:none;padding:0;margin:0}
.swatches li{display:flex;align-items:center;gap:8px;font-size:.875rem;font-variant-numeric:tabular-nums}
.swatches i{width:28px;height:28px;border-radius:50%;border:1px solid var(--edge)}
details.prompt{border-top:1px solid var(--line);padding-top:6px}
details.prompt summary{min-height:44px;display:flex;align-items:center;cursor:pointer;font-weight:650}
pre{white-space:pre-wrap;background:var(--soft);border-radius:12px;padding:14px;font-size:.875rem;margin:0;font-family:inherit}
@media (max-width:860px){main{padding-top:20px}.layout{grid-template-columns:1fr}.side{position:static}}`;
  const body=`<main class="wrap"><div class="layout"><div class="frame" data-nuri="poster">${svg}</div><div class="side"><div><h1>${esc(c.headline)}</h1><p class="muted">세로 포스터 1080×1350</p></div>
<div class="get"><button class="btn primary" type="button" data-png>PNG로 내려받기</button><button class="btn" type="button" data-download>SVG로 내려받기</button></div><p class="muted" role="status" data-said></p>
<ul class="swatches" aria-label="사용한 색">${([['배경',c.palette.background],['글자',c.palette.foreground],['강조',c.palette.accent],['보조',c.palette.sub??'']] as const).filter(([,v])=>v).map(([k,v])=>`<li><i style="background:${v}" aria-hidden="true"></i>${k} ${v}</li>`).join('')}</ul>
<details class="prompt"><summary>이미지 생성 AI용 프롬프트</summary><pre data-nuri="image-prompt">${esc(c.imagePrompt)}</pre></details></div></div></main><footer class="trial">${esc(trialNote)}</footer>`;
  const script=`(()=>{const svg=document.querySelector('[data-nuri=poster] svg'),said=document.querySelector('[data-said]');
function save(blob,name){const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
document.querySelector('[data-download]').addEventListener('click',()=>save(new Blob([svg.outerHTML],{type:'image/svg+xml'}),'poster.svg'));
document.querySelector('[data-png]').addEventListener('click',async()=>{try{const image=new Image();image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(svg));await image.decode();
const canvas=document.createElement('canvas');canvas.width=2160;canvas.height=2700;canvas.getContext('2d').drawImage(image,0,0,2160,2700);const blob=await new Promise(done=>canvas.toBlob(done,'image/png'));if(!blob)throw Error();save(blob,'poster.png');said.textContent='2160×2700 PNG를 저장했습니다.';}
catch{said.textContent='PNG로 바꾸지 못했습니다. SVG로 내려받아 주세요.';}});})();`;
  return documentHtml(c.headline,c.subline,css,body,script);
}

// ---------- 모션: 장면 배치를 서버에서 계산해 두고, 재생·정지 화면·영상 파일 저장이 모두 같은 그리기 함수를 쓴다 ----------
type Drawn = {bg:string;fg:string;soft:string;panel:string;head:Fitted;text:Fitted;hx:number;hy:number;ty:number;art:{x:number;y:number;size:number}|null;disc:{x:number;y:number;r:number;fill:string}|null;center:boolean;seconds:number;name:Art;colors:ArtColors};
function scenePlan(c:MotionContent){
  const d=designOf('motion',c.design),tall=c.format==='portrait',[W,H]=tall?[720,1280]:[1280,720],{background,foreground,accent}=c.palette,sub=c.palette.sub??complement(accent);
  return {W,H,d,scenes:c.scenes.map((s,i):Drawn=>{
    // 장면마다 바탕을 바꿔 흐름을 만든다: 배경색 → 강조색 → 배경색 → 보조색. 마지막 장면은 강조색으로 맺는다.
    const last=i===c.scenes.length-1&&i>0,bg=last?accent:[background,accent,background,sub][i%4]===accent&&i===c.scenes.length-2?background:[background,accent,background,sub][i%4];
    const fg=bg===background?foreground:ink(bg),soft=apart(mix(fg,bg,.18),bg,4.5),name=s.art??'';
    const colors=groundColors(bg,{foreground,accent:bg===accent?sub:accent,sub:bg===sub?background:bg===accent?background:sub});
    const full=d.layout==='full'||!name,caption=d.layout==='caption',width=tall?600:name&&!full?560:1080;
    const head=fit(s.headline,width,tall?(full?420:300):(full?340:300),full?4:3,tall?(full?128:98):(full?120:88),40,1.16),text=s.text?fit(s.text,width,tall?150:130,3,tall?36:32,22,1.42):{rows:[],size:28,leading:40,whole:true};
    const block=head.rows.length*head.leading+(text.rows.length?24+text.rows.length*text.leading:0);
    // 세로 영상은 위아래에 앱 버튼이 덮이므로 위 13%, 아래 18% 안쪽만 쓴다.
    let hx=tall?60:80,top=(H-block)/2,center=false,artAt:Drawn['art']=null,disc:Drawn['disc']=null;
    if(name&&!full){
      if(tall){const size=caption?430:470;if(caption){artAt={x:(W-size)/2,y:190,size};top=Math.max(660,1000-block);}else{top=180;const y=Math.max(top+block+50,H-230-size);artAt={x:W-size-50,y,size:Math.min(size,H-200-y)};}
        const s0=artAt.size;disc={x:artAt.x+s0/2,y:artAt.y+s0/2,r:s0*.56,fill:mix(bg,fg,.1)};center=caption;if(center)hx=W/2;}
      else{const size=430;artAt={x:W-size-110,y:(H-size)/2,size};disc={x:artAt.x+size/2,y:H/2,r:size*.56,fill:mix(bg,fg,.1)};}
    }else if(name){const size=tall?230:200;artAt={x:tall?60:80,y:tall?170:70,size};top=tall?Math.max(450,(H-block)/2):Math.max(290,(H-block)/2+90);if(top+block>H*(tall?.84:.95))top=H*(tall?.84:.95)-block;}
    return {bg,fg,soft,panel:mix(bg,fg,.14),head,text,hx,hy:top+head.size*.86,ty:top+head.rows.length*head.leading+24+text.size*.9,art:artAt,disc,center,seconds:s.seconds,name,colors};
  })};
}
function stillSvg(s:Drawn,W:number,H:number,face:string,weight:number,label:string){
  const rows=(f:Fitted,y:number,fill:string,w:number,family:string)=>f.rows.map((line,i)=>`<text x="${s.hx}" y="${Math.round(y+i*f.leading)}" font-size="${f.size}" font-weight="${w}" fill="${fill}" font-family="${esc(family)}"${s.center?' text-anchor="middle"':''}>${esc(line)}</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}" focusable="false"><rect width="${W}" height="${H}" fill="${s.bg}"/>${s.disc?`<circle cx="${s.disc.x}" cy="${s.disc.y}" r="${s.disc.r}" fill="${s.disc.fill}"/>`:''}${s.name&&s.art?place(s.name,s.art.x,s.art.y,s.art.size,s.colors):''}${rows(s.head,s.hy,s.fg,weight,face)}${rows(s.text,s.ty,s.soft,500,gothic)}</svg>`;
}

export function renderMotion(c:MotionContent){
  const {W,H,d,scenes}=scenePlan(c),tall=c.format==='portrait',{background,accent}=c.palette,total=Math.round(c.scenes.reduce((n,s)=>n+s.seconds,0)*10)/10;
  const paper=ink(background)==='#ffffff'?mix(background,'#ffffff',.93):background,weight=d.face==='serif'?700:800;
  const still=scenes.map((s,i)=>stillSvg(s,W,H,faceOf(d),weight,(i+1)+'번 장면: '+c.scenes[i].headline+(c.scenes[i].text?'. '+c.scenes[i].text:'')));
  const css=base({accent,sub:c.palette.sub,paper},{...d,face:'gothic',tone:'light',shape:'soft'})+`
main{padding:32px 0 0}
.show{display:grid;grid-template-columns:${tall?'minmax(0,400px) minmax(0,1fr)':'minmax(0,1fr)'};gap:36px 64px;align-items:start}
.stage{position:relative;aspect-ratio:${W}/${H};border-radius:18px;overflow:hidden;background:${background};box-shadow:0 24px 60px -30px rgb(0 0 0 / .5)}
.stage canvas,.stage>svg{position:absolute;inset:0;width:100%;height:100%;display:block}
.progress{display:flex;gap:4px;margin-top:14px}
.progress span{flex:1;height:5px;border-radius:99px;background:var(--line);overflow:hidden}
.progress i{display:block;height:100%;background:var(--accent);transform:scaleX(0);transform-origin:left}
.controls{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;align-items:center}
.controls .where{margin-left:auto;font-variant-numeric:tabular-nums;color:var(--muted);font-size:.9375rem}
.about{display:grid;gap:20px;align-content:start}
.about h1{font-size:1.625rem}
.board{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(${tall?'104px':'180px'},1fr));gap:18px 12px}
.board button{display:grid;gap:8px;width:100%;padding:0;border:0;background:none;cursor:pointer;text-align:left;font-size:.875rem;font-variant-numeric:tabular-nums}
.board svg{display:block;width:100%;height:auto;border-radius:8px}
.board button[aria-current=true] svg{outline:3px solid var(--accent-text);outline-offset:3px}
details.prompt{border-top:1px solid var(--line);padding-top:6px}
details.prompt summary{min-height:44px;display:flex;align-items:center;cursor:pointer;font-weight:650}
pre{white-space:pre-wrap;background:var(--soft);border-radius:12px;padding:14px;font-size:.875rem;margin:0;font-family:inherit}
@media (max-width:820px){main{padding-top:20px}.show{grid-template-columns:minmax(0,1fr)}.player{width:min(400px,100%);margin-inline:auto}${tall?'':'.player{width:100%}'}}`;
  const body=`<main class="wrap"><div class="show"><div class="player" data-nuri="scene-player"><div class="stage">${still[0].replace('role="img"','data-still role="img"')}<canvas width="${W}" height="${H}" aria-hidden="true"></canvas></div>
<div class="progress" aria-hidden="true">${scenes.map(()=>'<span><i></i></span>').join('')}</div><div class="controls"><button class="btn primary" type="button" data-play aria-pressed="false">재생</button><button class="btn" type="button" data-prev>이전 장면</button><button class="btn" type="button" data-next>다음 장면</button><button class="btn" type="button" data-restart>처음부터</button><span class="where" data-where aria-live="polite">1 / ${scenes.length}</span></div></div>
<div class="about"><div><h1>${esc(c.title)}</h1><p class="muted">${tall?'세로 9:16':'가로 16:9'}, 전체 ${total}초, 장면 ${scenes.length}개</p></div>
<div data-save-box hidden><button class="btn primary" type="button" data-save>영상 파일로 저장</button><p class="muted" role="status" data-said style="margin-top:8px;font-size:.9375rem">소리 없는 영상입니다. 저장하는 동안 처음부터 한 번 재생하며 ${total}초쯤 걸립니다.</p></div>
<ol class="board" aria-label="장면 구성">${still.map((svg,i)=>`<li><button type="button" data-scene="${i}"${i?'':' aria-current="true"'}>${svg}<span>${i+1}. ${c.scenes[i].seconds}초</span></button></li>`).join('')}</ol>
<details class="prompt"><summary>영상 생성 AI용 프롬프트</summary><pre data-nuri="video-prompt">${esc(c.videoPrompt)}</pre></details></div></div></main><footer class="trial">${esc(trialNote)}</footer>`;
  const data=scenes.map(s=>({bg:s.bg,fg:s.fg,soft:s.soft,h:s.head.rows,hs:s.head.size,hl:s.head.leading,hx:s.hx,hy:s.hy,t:s.text.rows,ts:s.text.size,tl:s.text.leading,ty:s.ty,art:s.art,disc:s.disc,center:s.center,ms:s.seconds*1000,
    svg:s.name&&s.art?`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 120 120">${drawArt(s.name,s.colors)}</svg>`:''}));
  const script=`(()=>{const S=${scriptJson(data)},STYLE=${scriptJson(c.style)},FACE=${scriptJson(faceOf(d))},TEXT=${scriptJson(gothic)},WEIGHT=${weight},W=${W},H=${H};
const $=s=>document.querySelector(s);const canvas=$('.stage canvas'),g=canvas.getContext('2d'),play=$('[data-play]'),where=$('[data-where]'),bars=[...document.querySelectorAll('.progress i')],marks=[...document.querySelectorAll('[data-scene]')];
const still=matchMedia('(prefers-reduced-motion: reduce)');let index=0,at=0,playing=false,last=0,raf=0,saving=false;
const out=x=>1-Math.pow(1-Math.min(1,Math.max(0,x)),3),pop=x=>{x=Math.min(1,Math.max(0,x));return Math.max(0,1+2.2*Math.pow(x-1,3)+1.2*Math.pow(x-1,2));};
const images=S.map(s=>{if(!s.svg)return null;const i=new Image();i.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(s.svg);return i;});
function lines(rows,x,y,size,step,color,weight,face,center,t,delay){g.font=weight+' '+size+'px '+face;g.fillStyle=color;g.textAlign=center?'center':'left';rows.forEach((row,i)=>{const p=out((t-delay-i*110)/520);if(p<=0)return;g.save();g.beginPath();g.rect(0,y+i*step-size*1.05,W,size*1.4);g.clip();g.globalAlpha=p;g.fillText(row,x,y+i*step+(1-p)*size*.9);g.restore();});}
function scene(i,t){const s=S[i];g.fillStyle=s.bg;g.fillRect(0,0,W,H);
if(s.disc){g.fillStyle=s.disc.fill;g.beginPath();g.arc(s.disc.x,s.disc.y,s.disc.r*pop((t-80)/620),0,7);g.fill();}
const im=images[i];if(s.art&&im&&im.complete&&im.naturalWidth){const p=pop((t-160)/680),drift=1+Math.min(1,t/s.ms)*.05,z=s.art.size*Math.max(0,p)*drift,cx=s.art.x+s.art.size/2,cy=s.art.y+s.art.size/2+(1-out((t-160)/680))*60;g.save();g.translate(cx,cy);g.rotate(Math.sin(t/900)*.02);if(z>0)g.drawImage(im,-z/2,-z/2,z,z);g.restore();}
lines(s.h,s.hx,s.hy,s.hs,s.hl,s.fg,WEIGHT,FACE,s.center,t,140);lines(s.t,s.hx,s.ty,s.ts,s.tl,s.soft,500,TEXT,s.center,t,420);}
function draw(i,t,enter){g.globalAlpha=1;const cut=enter&&i>0&&t<460;if(!cut){scene(i,t);return;}const p=out(t/460);scene(i-1,S[i-1].ms);g.save();
if(STYLE==='fade'){g.fillStyle=S[i].bg;g.globalAlpha=p;g.fillRect(0,0,W,H);g.globalAlpha=1;g.beginPath();g.rect(0,0,p>=.98?W:0,H);g.clip();}
else{g.beginPath();if(STYLE==='zoom')g.arc(W/2,H*.62,Math.hypot(W,H)*p,0,7);else g.rect(0,H*(1-p),W,H*p);g.clip();}
scene(i,t);g.restore();}
function paint(enter){draw(index,still.matches?S[index].ms:at,enter);bars.forEach((b,i)=>{b.style.transform='scaleX('+(i<index?1:i>index?0:still.matches?1:Math.min(1,at/S[index].ms))+')';});}
function label(){where.textContent=(index+1)+' / '+S.length;marks.forEach((m,i)=>i===index?m.setAttribute('aria-current','true'):m.removeAttribute('aria-current'));}
function jump(i){index=i;at=S[i].ms;label();paint(false);}
function tick(now){if(!playing)return;at+=Math.min(100,now-last);last=now;if(at>=S[index].ms){if(index===S.length-1){at=S[index].ms;paint(false);stop();return;}at-=S[index].ms;index++;label();}paint(true);raf=requestAnimationFrame(tick);}
function start(){if(still.matches){jump(Math.min(index+1,S.length-1));return;}if(at>=S[index].ms){if(index===S.length-1)index=0;at=0;label();}playing=true;play.textContent='일시정지';play.setAttribute('aria-pressed','true');last=performance.now();raf=requestAnimationFrame(tick);}
function stop(){playing=false;cancelAnimationFrame(raf);play.textContent='재생';play.setAttribute('aria-pressed','false');}
play.addEventListener('click',()=>playing?stop():start());
$('[data-next]').addEventListener('click',()=>{stop();jump(Math.min(index+1,S.length-1));});$('[data-prev]').addEventListener('click',()=>{stop();jump(Math.max(index-1,0));});$('[data-restart]').addEventListener('click',()=>{stop();jump(0);});
marks.forEach((m,i)=>m.addEventListener('click',()=>{if(saving)return;stop();jump(i);}));
document.addEventListener('visibilitychange',()=>{if(document.hidden&&!saving)stop();});
const type=typeof MediaRecorder==='function'&&canvas.captureStream?['video/mp4;codecs=avc1.42E01F','video/mp4','video/webm;codecs=vp9','video/webm'].find(t=>MediaRecorder.isTypeSupported(t)):'';
if(type){$('[data-save-box]').hidden=false;const save=$('[data-save]'),said=$('[data-said]');save.addEventListener('click',async()=>{if(saving)return;stop();saving=true;const controls=[save,...document.querySelectorAll('.controls button')];controls.forEach(b=>{b.disabled=true;});said.textContent='영상을 저장하고 있습니다. 이 화면을 그대로 두세요.';
try{await Promise.all(images.map(i=>i&&i.decode().catch(()=>{})));draw(0,0,false);const chunks=[],rec=new MediaRecorder(canvas.captureStream(30),{mimeType:type,videoBitsPerSecond:8000000});rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
const ended=new Promise((ok,no)=>{rec.onstop=ok;rec.onerror=()=>no(Error());});rec.start(500);const all=S.reduce((n,s)=>n+s.ms,0),begun=performance.now();let hidden=false;
await new Promise(ok=>{const step=()=>{if(document.hidden)hidden=true;let t=performance.now()-begun;if(t>=all||hidden){ok();return;}let i=0;while(t>=S[i].ms){t-=S[i].ms;i++;}index=i;at=t;label();draw(i,t,true);bars.forEach((b,k)=>{b.style.transform='scaleX('+(k<i?1:k>i?0:t/S[i].ms)+')';});setTimeout(step,1000/60);};step();});
rec.stop();await ended;if(hidden)throw Error();const url=URL.createObjectURL(new Blob(chunks,{type:type.split(';')[0]})),a=document.createElement('a');a.href=url;a.download=type.includes('mp4')?'motion.mp4':'motion.webm';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),4000);said.textContent=(type.includes('mp4')?'MP4':'WebM')+' 영상을 저장했습니다. 소리는 없습니다.';}
catch{said.textContent='영상을 저장하지 못했습니다. 화면을 켜 둔 채 다시 눌러 주세요.';}
saving=false;controls.forEach(b=>{b.disabled=false;});jump(0);});}
Promise.all(images.map(i=>i&&i.decode().catch(()=>{}))).then(()=>{if(!playing&&!saving&&index===0){jump(0);$('[data-still]').remove();}});label();})();`;
  return documentHtml(c.title,c.scenes[0]?.headline??c.title,css,body,script);
}

// ---------- 결과 카드에 보여 줄 작은 표지. 그림 파일로만 쓰이므로(img data:) 스크립트가 실행되지 않는다 ----------
export function coverSvg(k:CreateKind,content:CreateContent):string{
  if(k==='poster')return posterSvg(content as PosterContent).replace(' aria-labelledby="poster-title"','').replace(/<title[\s\S]*?<\/title>/,'');
  if(k==='motion'){const c=content as MotionContent,{W,H,d,scenes}=scenePlan(c);return stillSvg(scenes[0],W,H,faceOf(d),d.face==='serif'?700:800,c.title).replace('<svg ','<svg xmlns="http://www.w3.org/2000/svg" ');}
  const d=designOf(k,content.design),{accent,paper}=fullPalette(content.palette as Palette),colors=artColors(content.palette as Palette),face=esc(faceOf(d)),weight=d.face==='serif'?700:800;
  const c=content as ShopContent&LandingContent&AppContent;
  const names=unique(k==='shop'?c.products.map(p=>p.art):k==='landing'?c.art as unknown as Art[]??[]:[c.art as unknown as Art]).slice(0,3);
  const full=d.layout==='market'||d.layout==='poster'||k==='app',ground=full?accent:d.tone==='dark'?mix(accent,'#0d0e10',.93):paper,fg=full?ink(accent):d.tone==='dark'?paper:mix(accent,'#121110',.86);
  const width=names.length?330:560,head=fit(k==='shop'?c.tagline:k==='landing'?c.headline:c.name,width,210,4,54,26,1.24),top=(400-head.rows.length*head.leading)/2+16;
  const name=fit(k==='app'?c.purpose:c.brand,width,30,1,20,13,1.2);
  const round=d.shape==='sharp'?0:d.shape==='round'?36:18;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400"><rect width="640" height="400" fill="${ground}"/>${names.length?`<rect x="396" y="70" width="204" height="260" rx="${round}" fill="${tileOf(accent,paper)}"/><svg x="404" y="118" width="188" height="188" viewBox="0 0 400 350">${cluster(names,colors).replace(/^<svg[^>]*>|<\/svg>$/g,'')}</svg>`:''}<text x="40" y="${Math.round(top-14)}" font-size="${name.size}" font-weight="600" fill="${fg}" font-family="${esc(gothic)}">${esc(name.rows[0]??'')}</text>${head.rows.map((row,i)=>`<text x="38" y="${Math.round(top+head.size*.95+i*head.leading)}" font-size="${head.size}" font-weight="${weight}" fill="${fg}" font-family="${face}">${esc(row)}</text>`).join('')}</svg>`;
}

export function renderCreation(kind:CreateKind,content:CreateContent){
  if(kind==='shop')return renderShop(content as ShopContent);
  if(kind==='landing')return renderLanding(content as LandingContent);
  if(kind==='app')return renderApp(content as AppContent);
  if(kind==='poster')return renderPoster(content as PosterContent);
  return renderMotion(content as MotionContent);
}
