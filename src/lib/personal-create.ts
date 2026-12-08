import {randomBytes} from 'node:crypto';
import {Script} from 'node:vm';
import {pool} from '@/server/postgres.cjs';
import {uuidPattern} from '@/server/personal-workspace.cjs';
import {MarketError, textValue} from '@/lib/security';
import {reviewWithJev} from '@/lib/personal-jev';
import {generatePersonalAI, isPersonalAIProvider, listPersonalAIProviders, type PersonalAIProvider} from '@/lib/personal-ai-providers';
import {contrast, renderCreation, type AppContent, type CreateContent, type CreateKind, type LandingContent, type MotionContent,
  type PosterContent, type ShopContent} from '@/lib/personal-create-templates';

// 원클릭 만들기: 한 번의 요청이 내용 생성 → 구조 검증 → 오류 수정 요청(최대 2회) → 템플릿 렌더 → 정적 검사 →
// 시범 링크 발급까지 끝낸다. 같은 요청 ID는 한 건만 만든다(중복 클릭·실패 후 재시도 모두 같은 기록).

export const createKinds = {shop:'쇼핑몰', landing:'웹페이지', app:'앱', poster:'포스터 이미지', motion:'모션 영상'} as const satisfies Record<CreateKind,string>;
type Source = PersonalAIProvider|'draft';
// warn: 공개를 막지 않는 확인 필요 항목(Jev 판정 등). skipped: 검수를 하지 못한 사실을 그대로 알림.
type Check = {id:string;label:string;ok:boolean;fixed?:boolean;warn?:boolean;skipped?:boolean};
type Creation = {
  ownerId:string; kind:CreateKind; brief:string; title:string; source:Source; status:'running'|'ready'|'failed';
  html:string; checks:Check[]; rounds:number; error:string; token:string|null; expiresAt:string|null;
  imagePrompt:string; videoPrompt:string; createdAt:string; updatedAt:string; version:number;
};
type Actor = {id:string;email:string};
const kind = 'personal-creation';
const owned = "workspace='live' AND kind='"+kind+"' AND id=$1 AND data->>'ownerId'=$2";
const shareDays = 7;
const staleMs = 6*60_000;
const maxCreations = 60;
const hex = /^#[0-9a-f]{6}$/i;
const tokenPattern = /^[A-Za-z0-9_-]{32}$/;
const busy = () => new MarketError('같은 요청을 이미 만드는 중입니다. 잠시 후 목록을 확인해 주세요.', 409);
const missing = () => new MarketError('만든 결과를 찾을 수 없습니다.', 404);
const changed = () => new MarketError('다른 화면에서 변경됐습니다. 다시 불러온 후 시도해 주세요.', 409);

export function isCreateKind(value:unknown):value is CreateKind {return typeof value==='string'&&Object.hasOwn(createKinds,value);}

// ---------- 내용 검증: 모델 출력은 항상 의심하고, 고칠 수 있는 이유를 한국어로 모은다 ----------
class Problems {
  list:string[]=[];
  add(message:string){if(this.list.length<20)this.list.push(message);}
}
function obj(value:unknown):Record<string,unknown>{return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};}
function str(p:Problems,value:unknown,label:string,max:number,optional=false){
  const text=typeof value==='string'?value.replace(/\s+/g,' ').trim():'';
  if(!text&&!optional)p.add(label+'이(가) 비어 있습니다.');
  if(text.length>max)p.add(label+'은(는) '+max+'자 이하여야 합니다.');
  return text.slice(0,max);
}
function list(p:Problems,value:unknown,label:string,min:number,max:number){
  const rows=Array.isArray(value)?value:[];
  if(rows.length<min||rows.length>max)p.add(label+'은(는) '+min+'~'+max+'개여야 합니다(현재 '+rows.length+'개).');
  return rows.slice(0,max);
}
function color(p:Problems,value:unknown,label:string,fallback:string){
  if(typeof value==='string'&&hex.test(value))return value.toLowerCase();
  p.add(label+' 색은 #RRGGBB 형식이어야 합니다.');
  return fallback;
}
function int(p:Problems,value:unknown,label:string,min:number,max:number){
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max){p.add(label+'은(는) '+min+'~'+max+' 사이 정수여야 합니다.');return min;}
  return value;
}
function pick<T extends string>(p:Problems,value:unknown,label:string,allowed:readonly T[]):T{
  if(typeof value==='string'&&(allowed as readonly string[]).includes(value))return value as T;
  p.add(label+'은(는) '+allowed.join('/')+' 중 하나여야 합니다.');
  return allowed[0];
}
const qa=(p:Problems,v:unknown)=>list(p,v,'자주 묻는 질문',0,5).map((r,i)=>{const o=obj(r);return {q:str(p,o.q,'질문 '+(i+1),80),a:str(p,o.a,'답변 '+(i+1),240)};});

export function validateContent(k:CreateKind,raw:unknown):{content:CreateContent;problems:string[];fixes:string[]} {
  const p=new Problems(),o=obj(raw),fixes:string[]=[];
  if(k==='shop'){
    const categories=list(p,o.categories,'분류',1,6).map((c,i)=>str(p,c,'분류 '+(i+1),16));
    const products=list(p,o.products,'상품',4,12).map((r,i)=>{const x=obj(r);return {name:str(p,x.name,'상품 '+(i+1)+' 이름',40),category:str(p,x.category,'상품 '+(i+1)+' 분류',16),
      price:int(p,x.price,'상품 '+(i+1)+' 가격',100,100_000_000),description:str(p,x.description,'상품 '+(i+1)+' 설명',120),badge:str(p,x.badge,'상품 '+(i+1)+' 표시',12,true)};});
    products.forEach((row,i)=>{if(row.category&&!categories.includes(row.category))p.add('상품 '+(i+1)+'의 분류는 categories 중 하나여야 합니다.');});
    const content:ShopContent={brand:str(p,o.brand,'상호',30),tagline:str(p,o.tagline,'대표 문구',60),intro:str(p,o.intro,'소개',240),
      palette:{accent:color(p,obj(o.palette).accent,'강조','#2f6f5e')},categories,products,
      freeShippingOver:int(p,o.freeShippingOver,'무료배송 기준',0,10_000_000),shippingFee:int(p,o.shippingFee,'배송비',0,100_000),
      shippingNote:str(p,o.shippingNote,'배송 안내',200),returnNote:str(p,o.returnNote,'교환·반품 안내',200),faq:qa(p,o.faq)};
    return {content,problems:p.list,fixes};
  }
  if(k==='landing'){
    const two=(v:unknown,label:string,min:number,max:number)=>list(p,v,label,min,max).map((r,i)=>{const x=obj(r);return {title:str(p,x.title,label+' '+(i+1)+' 제목',40),text:str(p,x.text,label+' '+(i+1)+' 설명',200)};});
    const content:LandingContent={brand:str(p,o.brand,'이름',30),headline:str(p,o.headline,'헤드라인',60),subhead:str(p,o.subhead,'보조 문구',200),cta:str(p,o.cta,'행동 버튼 문구',20),
      palette:{accent:color(p,obj(o.palette).accent,'강조','#3554d1')},features:two(o.features,'특징',3,6),steps:two(o.steps,'진행 단계',3,5),faq:qa(p,o.faq),contactNote:str(p,o.contactNote,'문의 안내',200)};
    return {content,problems:p.list,fixes};
  }
  if(k==='app'){
    const form=obj(o.form);
    const content:AppContent={name:str(p,o.name,'앱 이름',30),purpose:str(p,o.purpose,'앱 설명',120),palette:{accent:color(p,obj(o.palette).accent,'강조','#7a4fd6')},
      tabs:list(p,o.tabs,'탭',2,4).map((t,i)=>{const x=obj(t);return {label:str(p,x.label,'탭 '+(i+1)+' 이름',12),items:list(p,x.items,'탭 '+(i+1)+' 항목',2,10).map((r,j)=>{const y=obj(r);
        return {title:str(p,y.title,'탭 '+(i+1)+' 항목 '+(j+1)+' 제목',50),meta:str(p,y.meta,'탭 '+(i+1)+' 항목 '+(j+1)+' 보조 정보',30,true),detail:str(p,y.detail,'탭 '+(i+1)+' 항목 '+(j+1)+' 내용',200,true)};})};}),
      form:{title:str(p,form.title,'입력 양식 제목',30),submitLabel:str(p,form.submitLabel,'입력 버튼 문구',14),fields:list(p,form.fields,'입력 칸',1,6).map((f,i)=>{const x=obj(f);
        const type=pick(p,x.type,'입력 칸 '+(i+1)+' 형식',['text','number','date','select'] as const);
        const options=type==='select'?list(p,x.options,'입력 칸 '+(i+1)+' 선택지',2,8).map((v,j)=>str(p,v,'선택지 '+(j+1),20)):[];
        return {label:str(p,x.label,'입력 칸 '+(i+1)+' 이름',20),type,options};})}};
    if(content.form.fields[0]&&content.form.fields[0].type==='select')p.add('첫 입력 칸은 제목으로 쓰이므로 text 형식이어야 합니다.');
    return {content,problems:p.list,fixes};
  }
  const palette=obj(o.palette);
  const background=color(p,palette.background,'배경','#14213d'),accent=color(p,palette.accent,'강조','#fca311');
  let foreground=color(p,palette.foreground,'글자','#ffffff');
  // 자체 수정: 배경 대비가 4.5:1 미만이면 더 읽히는 흰색/검정으로 바꾸고 기록한다.
  if(contrast(foreground,background)<4.5){
    const better=contrast('#ffffff',background)>=contrast('#111111',background)?'#ffffff':'#111111';
    fixes.push('글자색 '+foreground+'의 배경 대비가 낮아 '+better+'로 바꿨습니다.');foreground=better;
  }
  if(k==='poster'){
    const content:PosterContent={headline:str(p,o.headline,'헤드라인',36),subline:str(p,o.subline,'보조 문구',60),footer:str(p,o.footer,'하단 문구',40),
      motif:pick(p,o.motif,'모티프',['circles','grid','waves','diagonal'] as const),palette:{background,foreground,accent},imagePrompt:str(p,o.imagePrompt,'이미지 프롬프트',1200)};
    return {content,problems:p.list,fixes};
  }
  const scenes=list(p,o.scenes,'장면',3,8).map((s,i)=>{const x=obj(s);const seconds=typeof x.seconds==='number'&&x.seconds>=1.5&&x.seconds<=8?Math.round(x.seconds*10)/10:(p.add('장면 '+(i+1)+' 길이는 1.5~8초여야 합니다.'),3);
    return {headline:str(p,x.headline,'장면 '+(i+1)+' 제목',40),text:str(p,x.text,'장면 '+(i+1)+' 문구',120,true),seconds};});
  const content:MotionContent={title:str(p,o.title,'영상 제목',40),format:pick(p,o.format,'화면 비율',['landscape','portrait'] as const),style:pick(p,o.style,'전환 방식',['fade','slide','zoom'] as const),
    palette:{background,foreground,accent},scenes,videoPrompt:str(p,o.videoPrompt,'영상 프롬프트',1500)};
  return {content,problems:p.list,fixes};
}

// ---------- 생성 지침: 사용자의 검수 기준(실제 동작, 긴 한국어, 접근성, 시범 고지)을 내용 단계에 녹인다 ----------
const shared = `당신은 한국 시장을 잘 아는 브랜드 기획자이자 카피라이터, UX 작가입니다. 사용자의 요청을 실제로 운영할 수 있는 수준의 내용으로 구체화하세요.
규칙:
- 출력은 JSON 객체 하나만. 설명, 마크다운, 코드펜스, 주석 금지.
- 모든 문구는 자연스러운 한국어. 과장·최상급 표현(국내 1위, 100% 보장 등), 근거 없는 인증·수상·후기·통계, 의료·투자 효능 주장 금지.
- 실존 브랜드·인물·회사를 사칭하거나 상표를 그대로 쓰지 않는다. 요청에 이름이 없으면 새 이름을 짓는다.
- 개인정보, 결제정보, 실제 연락처·주소·계좌를 만들지 않는다.
- 글자 수 제한을 지키고, 모바일 320px 화면에서도 읽히도록 짧고 구체적으로 쓴다.
- 색은 #RRGGBB. 강조색은 흰 배경과 어두운 배경 모두에서 버튼 색으로 쓸 수 있는 중간 명도.`;

const schemas:Record<CreateKind,string> = {
  shop:`쇼핑몰 내용. 형식:
{"brand":"상호(30자)","tagline":"대표 문구(60자)","intro":"소개(240자)","palette":{"accent":"#RRGGBB"},"categories":["분류(16자)", "...1~6개"],
"products":[{"name":"상품명(40자)","category":"categories 중 하나","price":원화 정수(100~100000000),"description":"특징·용량·구성(120자)","badge":"선택 표시(12자, 없으면 빈 문자열)"}],
"freeShippingOver":정수,"shippingFee":정수,"shippingNote":"배송 안내(200자)","returnNote":"교환·반품 안내(200자, 전자상거래법 취지의 일반 안내)","faq":[{"q":"질문(80자)","a":"답변(240자)"}]}
상품은 4~12개, 가격대가 자연스럽게 분포하고 각 분류에 1개 이상. faq는 0~5개.`,
  landing:`소개 웹페이지 내용. 형식:
{"brand":"이름(30자)","headline":"헤드라인(60자)","subhead":"보조 문구(200자)","cta":"행동 버튼 문구(20자)","palette":{"accent":"#RRGGBB"},
"features":[{"title":"특징(40자)","text":"설명(200자)"}] 3~6개,"steps":[{"title":"단계(40자)","text":"설명(200자)"}] 3~5개,"faq":[{"q":"","a":""}] 0~5개,"contactNote":"문의 방법 안내(200자, 실제 연락처 없이)"}`,
  app:`모바일 웹 앱 시범 내용. 형식:
{"name":"앱 이름(30자)","purpose":"한 줄 설명(120자)","palette":{"accent":"#RRGGBB"},
"tabs":[{"label":"탭 이름(12자)","items":[{"title":"항목 제목(50자)","meta":"날짜·상태 등 보조(30자)","detail":"내용(200자)"}] 2~10개}] 2~4개,
"form":{"title":"새 항목 추가 양식 제목(30자)","submitLabel":"버튼 문구(14자)","fields":[{"label":"칸 이름(20자)","type":"text|number|date|select","options":["select일 때 2~8개, 아니면 빈 배열"]}] 1~6개, 첫 칸은 text}}
첫 탭이 핵심 목록이며 양식으로 추가한 항목은 첫 탭에 들어간다.`,
  poster:`세로 포스터(1080×1350) 내용. 형식:
{"headline":"헤드라인(36자, 짧을수록 좋음)","subline":"보조 문구(60자)","footer":"하단 문구(40자, 날짜·장소 등)","motif":"circles|grid|waves|diagonal",
"palette":{"background":"#RRGGBB","foreground":"#RRGGBB(배경 대비 4.5:1 이상)","accent":"#RRGGBB"},
"imagePrompt":"같은 콘셉트를 이미지 생성 AI(GPT 이미지, Gemini, Midjourney 등)로 만들 때 쓸 영어 프롬프트(1200자): 주제, 구도, 조명, 색, 질감, 비율 4:5, 글자 없이"}`,
  motion:`짧은 모션 영상 시안 내용. 형식:
{"title":"영상 제목(40자)","format":"landscape|portrait","style":"fade|slide|zoom","palette":{"background":"#RRGGBB","foreground":"#RRGGBB(대비 4.5:1 이상)","accent":"#RRGGBB"},
"scenes":[{"headline":"장면 제목(40자)","text":"장면 문구(120자)","seconds":1.5~8}] 3~8개,
"videoPrompt":"같은 이야기를 영상 생성 AI(Sora, Veo, Runway 등)로 만들 때 쓸 영어 프롬프트(1500자): 장면별 샷 구성, 카메라 움직임, 길이, 분위기, 글자 없이"}
SNS 숏폼이면 portrait. 장면 길이 합은 10~40초.`,
};

export function createMessages(k:CreateKind,brief:string){
  return [{role:'system' as const,content:shared+'\n\n'+schemas[k]},{role:'user' as const,content:'만들 '+createKinds[k]+' 요청:\n'+brief}];
}
function repairMessages(k:CreateKind,brief:string,previous:string,problems:string[]){
  return [...createMessages(k,brief),{role:'assistant' as const,content:previous.slice(0,20_000)},
    {role:'user' as const,content:'검증에서 다음 문제가 나왔습니다. 모두 고친 JSON 객체 전체만 다시 출력하세요.\n- '+problems.join('\n- ')}];
}

export function parseJson(output:string):unknown {
  const fenced=output.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]??output;
  const start=fenced.indexOf('{'),end=fenced.lastIndexOf('}');
  if(start<0||end<=start)return null;
  try{return JSON.parse(fenced.slice(start,end+1));}catch{return null;}
}

// ---------- AI 없이 만드는 기본 초안: 키가 없어도 한 번에 동작하는 결과와 링크를 준다 ----------
export function draftContent(k:CreateKind,brief:string):CreateContent {
  const words=brief.replace(/[\r\n]+/g,' ').split(/[,.·]|\s(?:을|를|으로|로)\s/)[0].trim();
  // 이름은 14자 안에서 어절 단위로 자른다(낱말 중간에서 끊지 않는다). 첫 어절이 길면 그 어절만 14자로 자른다.
  const parts=(words||'새 프로젝트').split(/\s+/);let name='';
  for(const part of parts){const next=name?name+' '+part:part;if([...next].length>14)break;name=next;}
  name=name||[...parts[0]].slice(0,14).join('')||'새 프로젝트';
  const topic=[...brief.trim()].slice(0,120).join('');
  if(k==='shop')return {brand:name,tagline:name+', 필요한 것만 골라 담는 곳',intro:topic,palette:{accent:'#2f6f5e'},categories:['대표 상품','세트'],
    products:[['기본','대표 상품',12000],['프리미엄','대표 상품',24000],['소포장','대표 상품',8000],['선물 세트','세트',39000],['정기 구성','세트',45000],['체험 세트','세트',15000]]
      .map(([label,category,price])=>({name:name+' '+label,category:String(category),price:Number(price),description:'요청 내용을 바탕으로 만든 예시 상품입니다. 구성과 가격을 실제 정보로 바꿔 주세요.',badge:label==='선물 세트'?'추천':''})),
    freeShippingOver:50000,shippingFee:3000,shippingNote:'주문 후 영업일 기준 2~3일 안에 출고하는 예시 안내입니다.',returnNote:'상품을 받은 날부터 7일 안에 교환·반품을 요청할 수 있다는 예시 안내입니다. 실제 정책으로 바꿔 주세요.',
    faq:[{q:'배송은 얼마나 걸리나요?',a:'예시 답변입니다. 실제 출고 일정에 맞게 바꿔 주세요.'}]};
  if(k==='landing')return {brand:name,headline:name,subhead:topic,cta:'상담 신청하기',palette:{accent:'#3554d1'},
    features:['핵심 가치','이용 방법','차별점'].map(t=>({title:t,text:'요청 내용을 바탕으로 채울 자리입니다. 실제 설명으로 바꿔 주세요.'})),
    steps:['문의','상담','진행'].map(t=>({title:t,text:t+' 단계에서 일어나는 일을 적어 주세요.'})),faq:[],contactNote:'연락 방법을 정해 이 자리에 안내해 주세요.'};
  if(k==='app')return {name,purpose:topic,palette:{accent:'#7a4fd6'},
    tabs:[{label:'목록',items:[{title:'첫 번째 항목',meta:'오늘',detail:'예시 항목입니다.'},{title:'두 번째 항목',meta:'내일',detail:'예시 항목입니다.'}]},
      {label:'완료',items:[{title:'완료한 항목',meta:'어제',detail:'예시 항목입니다.'},{title:'보관한 항목',meta:'지난주',detail:'예시 항목입니다.'}]}],
    form:{title:'새 항목 추가',submitLabel:'추가',fields:[{label:'제목',type:'text',options:[]},{label:'날짜',type:'date',options:[]}]}};
  if(k==='poster')return {headline:name,subline:[...topic].slice(0,60).join(''),footer:'누리원 시범 포스터',motif:'circles',
    palette:{background:'#14213d',foreground:'#ffffff',accent:'#fca311'},imagePrompt:'Editorial poster concept about: '+topic+'. Bold geometric shapes, warm accent on deep navy, soft grain, 4:5 vertical, no text.'};
  return {title:name,format:'portrait',style:'slide',palette:{background:'#101418',foreground:'#ffffff',accent:'#4cc9a0'},
    scenes:[{headline:name,text:topic.slice(0,120),seconds:3},{headline:'무엇이 다른가요',text:'핵심 장점을 한 문장으로 적어 주세요.',seconds:3},{headline:'지금 시작하세요',text:'행동을 안내하는 마지막 장면입니다.',seconds:3}],
    videoPrompt:'Short vertical video about: '+topic+'. 3 shots, smooth camera push-in, clean modern look, no on-screen text, 9 seconds.'};
}

// ---------- 결과 HTML 정적 검사: sandbox에서 깨지거나 외부로 새는 코드가 없는지 ----------
export function checkHtml(k:CreateKind,html:string):Check[] {
  const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]);
  const compiles=scripts.every(code=>{try{new Script(code);return true;}catch{return false;}});
  const markers:Record<CreateKind,string[]>={shop:['products','cart','checkout'],landing:['hero','cta'],app:['app','app-form'],poster:['poster','image-prompt'],motion:['scene-player','video-prompt']};
  return [
    {id:'document',label:'HTML 문서·한국어·모바일 화면 설정',ok:/^<!DOCTYPE html>/.test(html)&&/<html lang="ko">/.test(html)&&/name="viewport" content="width=device-width, initial-scale=1"/.test(html)},
    {id:'offline',label:'외부 파일·추적 코드 없이 동작',ok:!/(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(html)&&!/url\(\s*["']?(?:https?:)?\/\//i.test(html)&&!/<script[^>]+src=/i.test(html)},
    {id:'sandbox',label:'저장소·쿠키·네트워크 미사용(시범 링크 격리)',ok:!/localStorage|sessionStorage|document\.cookie|indexedDB|fetch\(|XMLHttpRequest|WebSocket|sendBeacon/.test(html)},
    {id:'payment',label:'결제·카드 정보 입력 칸 없음',ok:!/cc-number|card-?number|카드\s*번호|type="password"/i.test(html)},
    {id:'script',label:'스크립트 문법 오류 없음',ok:compiles},
    {id:'motion',label:'모션 감소 설정 존중',ok:/prefers-reduced-motion/.test(html)},
    {id:'parts',label:createKinds[k]+' 필수 구성',ok:markers[k].every(name=>html.includes('data-nuri="'+name+'"'))},
    {id:'size',label:'용량 400KB 이하',ok:Buffer.byteLength(html)<=400_000},
  ];
}

// ---------- 저장·조회 ----------
function view(id:string,data:Creation){
  const live=!!data.token&&!!data.expiresAt&&Date.parse(data.expiresAt)>Date.now();
  return {id,kind:data.kind,kindLabel:createKinds[data.kind],title:data.title,brief:data.brief,source:data.source,status:data.status,checks:data.checks,rounds:data.rounds,
    error:data.error,link:live?'/try/'+data.token:null,expiresAt:live?data.expiresAt:null,imagePrompt:data.imagePrompt,videoPrompt:data.videoPrompt,
    createdAt:data.createdAt,updatedAt:data.updatedAt,version:data.version};
}
const docId=(actor:string,id:string)=>actor+':'+id;

export async function listCreations(actor:string){
  const {rows}=await pool().query<{id:string;data:Creation}>(
    "SELECT id,data FROM nh_documents WHERE workspace='live' AND kind='"+kind+"' AND id LIKE $1||':%' AND data->>'ownerId'=$1 ORDER BY updated DESC LIMIT 60",[actor]);
  const providers=await listPersonalAIProviders(actor).then(r=>r.providers.filter(p=>p.configured).map(p=>({id:p.id,name:p.name,model:p.model}))).catch(()=>[]);
  return {kinds:createKinds,providers,creations:rows.map(row=>view(row.id.slice(actor.length+1),row.data))};
}

async function generate(actor:string,k:CreateKind,brief:string,order:PersonalAIProvider[],signal?:AbortSignal){
  let lastError:unknown=null;
  // 여러 AI를 함께 쓴다: 고른 제공자가 실패(한도·장애·형식 오류)하면 연결된 다음 제공자로 이어서 만든다.
  for(const provider of order){
    try{
      let output=await generatePersonalAI(actor,provider,createMessages(k,brief),{signal});
      for(let round=1;;round++){
        const parsed=parseJson(output);
        const result=parsed?validateContent(k,parsed):{content:null,problems:['JSON 객체 하나만 출력해야 합니다.'],fixes:[]};
        let problems=result.problems;
        if(result.content&&!problems.length){
          // 구조가 맞으면 Jev(연결된 경우)가 과장·가짜 후기·사칭·개인정보 요구·요청 불일치를 판정한다.
          // 걸린 항목은 수정 요청에 넣고, 마지막 회차까지 남으면 공개를 막지 않고 '확인 필요'로 표시한다.
          const review=await reviewWithJev(actor,brief,result.content,signal);
          const findings=review&&'findings' in review?review.findings:[];
          if(!findings.length||round>2)return {provider,content:result.content,fixes:result.fixes,rounds:round,review};
          problems=findings.map(f=>f.problem);
        }
        if(round>2)throw new MarketError('AI 결과가 검증을 통과하지 못했습니다: '+problems.slice(0,3).join(' '),422);
        output=await generatePersonalAI(actor,provider,repairMessages(k,brief,output,problems),{signal});
      }
    }catch(error){
      if(signal?.aborted)throw error;
      // 검증 실패(422)는 다음 제공자의 연결 오류보다 사용자에게 더 쓸모 있는 이유이므로 남겨 둔다.
      if(!(lastError instanceof MarketError&&lastError.status===422))lastError=error;
    }
  }
  throw lastError instanceof MarketError?lastError:new MarketError('AI로 만들지 못했습니다. 잠시 후 다시 시도해 주세요.',502);
}

async function claim(actor:string,id:string,record:Creation){
  const key=docId(actor,id);
  const inserted=await pool().query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live',$1,$2,$3) ON CONFLICT DO NOTHING RETURNING id",[kind,key,JSON.stringify(record)]);
  if(inserted.rows.length)return {claimed:true as const};
  const {rows}=await pool().query<{data:Creation;updated:Date}>("SELECT data,updated FROM nh_documents WHERE "+owned,[key,actor]);
  const old=rows[0];
  if(!old)throw busy();
  if(old.data.status==='ready')return {claimed:false as const,existing:old.data};
  if(old.data.status==='running'&&Date.now()-new Date(old.updated).getTime()<staleMs)throw busy();
  // 실패했거나 멈춘 같은 요청은 같은 기록을 이어서 쓴다(재시도해도 한 건).
  const retaken=await pool().query("UPDATE nh_documents SET data=$3,updated=clock_timestamp() WHERE "+owned+" AND data->>'version'=$4 RETURNING id",
    [key,actor,JSON.stringify({...record,createdAt:old.data.createdAt,version:old.data.version+1}),String(old.data.version)]);
  if(!retaken.rows.length)throw busy();
  return {claimed:true as const};
}

export async function createCreation(actor:Actor,input:Record<string,unknown>,signal?:AbortSignal){
  if(typeof input.requestId!=='string'||!uuidPattern.test(input.requestId))throw new MarketError('요청 식별자를 확인해 주세요.');
  if(!isCreateKind(input.kind))throw new MarketError('만들 종류를 선택해 주세요.');
  const brief=textValue(input.brief,'요청 내용',2000);
  if([...brief].length<4)throw new MarketError('무엇을 만들지 4자 이상 적어 주세요.');
  const source=input.source==='draft'||input.source==='auto'||isPersonalAIProvider(input.source)?input.source:null;
  if(!source)throw new MarketError('만드는 방법을 선택해 주세요.');
  const k=input.kind,id=input.requestId,stamp=new Date().toISOString();
  const {rows:[{count}]}=await pool().query<{count:string}>(
    "SELECT count(*) FROM nh_documents WHERE workspace='live' AND kind='"+kind+"' AND id LIKE $1||':%' AND data->>'ownerId'=$1 AND id<>$2",[actor.id,docId(actor.id,id)]);
  if(Number(count)>=maxCreations)throw new MarketError('만든 결과가 '+maxCreations+'개입니다. 오래된 결과를 지운 뒤 다시 시도해 주세요.',409);
  const running:Creation={ownerId:actor.id,kind:k,brief,title:createKinds[k]+' 만드는 중',source:source==='auto'?'draft':source,status:'running',html:'',checks:[],rounds:0,error:'',
    token:null,expiresAt:null,imagePrompt:'',videoPrompt:'',createdAt:stamp,updatedAt:stamp,version:1};
  const claimed=await claim(actor.id,id,running);
  if(!claimed.claimed)return view(id,claimed.existing);
  const key=docId(actor.id,id);
  const finish=async(patch:Partial<Creation>)=>{
    const {rows}=await pool().query<{data:Creation}>(
      "UPDATE nh_documents SET data=data||$3::jsonb||jsonb_build_object('version',(data->>'version')::int+1),updated=clock_timestamp() WHERE "+owned+" RETURNING data",
      [key,actor.id,JSON.stringify({...patch,updatedAt:new Date().toISOString()})]);
    if(!rows[0])throw missing();
    return view(id,rows[0].data);
  };
  try{
    let content:CreateContent,fixes:string[]=[],rounds=0,used:Source='draft',review:Awaited<ReturnType<typeof reviewWithJev>>=null;
    if(source==='draft'){
      ({content,fixes}=validateContent(k,draftContent(k,brief)));
    }else{
      const configured=(await listPersonalAIProviders(actor.id)).providers.filter(p=>p.configured).map(p=>p.id);
      if(!configured.length)throw new MarketError('연결된 AI가 없습니다. AI 비서의 API 설정에서 키를 연결하거나 ‘AI 없이 기본 초안’으로 만들어 주세요.',409);
      if(source!=='auto'&&!configured.includes(source))throw new MarketError('선택한 AI가 연결되어 있지 않습니다.',409);
      const order=source==='auto'?configured:[source,...configured.filter(p=>p!==source)];
      const made=await generate(actor.id,k,brief,order,signal);
      ({content,fixes,rounds,review}=made);used=made.provider;
    }
    const html=renderCreation(k,content);
    const checks=checkHtml(k,html);
    if(fixes.length)checks.push({id:'fixed',label:fixes.join(' '),ok:true,fixed:true});
    if(review&&'skipped' in review)checks.push({id:'jev',label:review.skipped,ok:true,skipped:true});
    else if(review&&!review.findings.length)checks.push({id:'jev',label:'Jev 검수 통과(과장·가짜 후기·사칭·개인정보 요구·요청 일치)',ok:true});
    else if(review)for(const f of review.findings)checks.push({id:'jev-'+f.id,label:'Jev 확인 필요 · '+f.flag,ok:false,warn:true});
    const failedChecks=checks.filter(check=>!check.ok&&!check.warn);
    if(failedChecks.length)return await finish({status:'failed',source:used,checks,rounds,error:'자체 검사를 통과하지 못했습니다: '+failedChecks.map(c=>c.label).join(', ')});
    const title=(content as {brand?:string;name?:string;headline?:string;title?:string});
    return await finish({status:'ready',source:used,html,checks,rounds,error:'',title:title.brand??title.name??title.headline??title.title??createKinds[k],
      token:randomBytes(24).toString('base64url'),expiresAt:new Date(Date.now()+shareDays*86400_000).toISOString(),
      imagePrompt:(content as PosterContent).imagePrompt??'',videoPrompt:(content as MotionContent).videoPrompt??''});
  }catch(error){
    const message=error instanceof MarketError?error.message:'만들지 못했습니다. 잠시 후 다시 시도해 주세요.';
    await finish({status:'failed',error:message}).catch(()=>undefined);
    throw error instanceof MarketError?error:new MarketError(message,502);
  }
}

export async function changeCreation(actor:Actor,input:Record<string,unknown>){
  if(typeof input.id!=='string'||!uuidPattern.test(input.id))throw missing();
  if(typeof input.version!=='number'||!Number.isSafeInteger(input.version))throw changed();
  const key=docId(actor.id,input.id);
  if(input.action==='remove'){
    const result=await pool().query("DELETE FROM nh_documents WHERE "+owned+" AND data->>'version'=$3 AND data->>'status'<>'running' RETURNING id",[key,actor.id,String(input.version)]);
    if(!result.rows.length)throw changed();
    return {removed:true};
  }
  if(input.action!=='share'&&input.action!=='unshare')throw new MarketError('요청을 확인해 주세요.');
  const patch=input.action==='share'?{token:randomBytes(24).toString('base64url'),expiresAt:new Date(Date.now()+shareDays*86400_000).toISOString()}:{token:null,expiresAt:null};
  const {rows}=await pool().query<{data:Creation}>(
    "UPDATE nh_documents SET data=data||$3::jsonb||jsonb_build_object('version',$4::int+1),updated=clock_timestamp() WHERE "+owned+" AND data->>'version'=$4::text AND data->>'status'='ready' RETURNING data",
    [key,actor.id,JSON.stringify({...patch,updatedAt:new Date().toISOString()}),input.version]);
  if(!rows[0])throw changed();
  return view(input.id,rows[0].data);
}

// 시범 링크. 결과 HTML은 불투명 출처 sandbox로 열려 누리원 쿠키·저장소에 닿지 못하고,
// 네트워크·폼 전송·외부 자원이 막혀 입력이 밖으로 나가지 않는다. 검색 노출과 프레임 삽입을 막는다.
// allow-forms는 앱 시안의 입력 폼이 submit 이벤트를 받게 하려는 것뿐이며, form-action 'none'이 실제 전송을 막는다.
export const previewPolicy = [
  "sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads",
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", "img-src data: blob:", "font-src data:",
  "media-src data: blob:", "connect-src 'none'", "form-action 'none'", "frame-ancestors 'none'", "base-uri 'none'",
].join('; ');

export async function previewByToken(token:string){
  if(!tokenPattern.test(token))return null;
  const {rows}=await pool().query<{data:Creation}>(
    "SELECT data FROM nh_documents WHERE workspace='live' AND kind='"+kind+"' AND data->>'token'=$1 AND data->>'status'='ready' LIMIT 1",[token]);
  const data=rows[0]?.data;
  if(!data||!data.expiresAt||Date.parse(data.expiresAt)<=Date.now())return null;
  return data.html;
}
