import {createHash, randomBytes} from 'node:crypto';
import {Script} from 'node:vm';
import {pool} from '@/server/postgres.cjs';
import {uuidPattern} from '@/server/personal-workspace.cjs';
import {MarketError, textValue} from '@/lib/security';
import {reviewWithJev} from '@/lib/personal-jev';
import {generatePersonalAI, isPersonalAIProvider, listPersonalAIProviders, PersonalAIError, type PersonalAIMessage, type PersonalAIProvider} from '@/lib/personal-ai-providers';
import {applyHeld, holdUnasked, type HeldEdit} from '@/lib/personal-create-guard';
import {lintCopy, type LintFinding} from '@/lib/personal-create-lint';
import {createMessages, kindNames, refineMessages, repairMessages, reviseMessages} from '@/lib/personal-create-prompts';
import {guessArt, isArt, artLabel} from '@/lib/personal-create-art';
import {contrast, faces, fullPalette, layouts, coverSvg, posterFits, renderCreation, shapes, tones, type AppContent, type Art, type Design, type CreateContent, type CreateKind, type LandingContent, type MotionContent,
  type PosterContent, type ShopContent} from '@/lib/personal-create-templates';

// 원클릭 만들기: 한 번의 요청이 내용 생성 → 구조 검증 → 오류 수정 요청(최대 2회) → 템플릿 렌더 → 정적 검사 →
// 시범 링크 발급까지 끝낸다. 같은 요청 ID는 한 건만 만든다(중복 클릭·실패 후 재시도 모두 같은 기록).

export const createKinds = kindNames;
export {createMessages, refineMessages, reviseMessages};
type Source = PersonalAIProvider|'draft';
// warn: 공개를 막지 않는 확인 필요 항목(Jev 판정 등). skipped: 검수를 하지 못한 사실을 그대로 알림.
type Check = {id:string;label:string;ok:boolean;fixed?:boolean;warn?:boolean;skipped?:boolean};
type Creation = {
  ownerId:string; kind:CreateKind; brief:string; title:string; source:Source; status:'running'|'ready'|'failed';
  html:string; checks:Check[]; rounds:number; error:string; token:string|null; expiresAt:string|null;
  imagePrompt:string; videoPrompt:string; createdAt:string; updatedAt:string; version:number;
  // 고쳐 만들기: 검증된 내용(JSON)을 남겨 두고, 고친 판은 원본 ID·수정 지시·바뀐 점을 함께 저장한다.
  // fingerprint: 같은 요청 ID가 다른 요청 내용에 다시 쓰이지 않게 묶는 값(종류·요청·방법·원본·지시).
  content?:CreateContent|null; parentId?:string|null; instruction?:string; changes?:string[]; fingerprint?:string;
  // changePaths[i]: changes[i]가 가리키는 내용 위치. 하나씩 되돌리기에 쓴다('그 밖에 N곳' 묶음은 null).
  changePaths?:(string|null)[];
  // held: AI가 냈지만 지시에 없어 적용하지 않은 보호 변경(가격·배송·교환·날짜·연락처·상호). 화면에서 골라 적용한다.
  held?:Held[];
  // cover: 결과 카드에 보여 줄 작은 표지(SVG 글자). 화면은 이미지로만 쓴다.
  cover?:string;
};
type Held = HeldEdit&{label:string};
type Actor = {id:string;email:string};
const kind = 'personal-creation';
const owned = "workspace='live' AND kind='"+kind+"' AND id=$1 AND data->>'ownerId'=$2";
const shareDays = 7;
const staleMs = 6*60_000;
const maxCreations = 60;
const maxMotionSeconds = 40;
// 한 요청의 전체 제한 시간. 서버 실행 한도(300초) 전에 결과나 실패를 반드시 저장하려고 30초를 남긴다.
const workMs = 270_000;
// AI 호출 하나의 최대 시간과, 새 호출을 시작할 수 있는 최소 남은 시간.
const callMs = 110_000;
const minCallMs = 25_000;
// 출력 한도에는 '생각' 토큰이 들어간다. 16,000은 지금 연결할 수 있는 모델이 대부분 받는 값이고, 잘렸을 때 한 번만 32,000으로 올린다.
const createTokens = 16_000;
const moreTokens = 32_000;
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
// 결제·비밀번호를 묻는 입력 칸 이름. 회원 카드·포인트 카드 번호는 결제 정보가 아니다.
const secretField=/(?<!(?:회원|멤버십|포인트|적립|도서)\s*)카드\s*번호|\bcvc\b|\bcvv\b|card[\s_-]*(?:number|num|no)\b|비밀\s*번호|패스워드|passw(?:or)?d|계좌\s*번호|주민\s*(?:등록)?\s*번호/i;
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
// 생김새 값(배치·글꼴·그림)은 틀려도 결과가 깨지지 않으므로 다시 만들게 하지 않고 기본값으로 바꾼다.
function choose<T extends string>(value:unknown,allowed:readonly T[],fallback:T):T{return typeof value==='string'&&(allowed as readonly string[]).includes(value)?value as T:fallback;}
function design(k:CreateKind,value:unknown):Design{
  const o=obj(value);
  return {layout:choose(o.layout,layouts[k] as readonly string[],layouts[k][0]),tone:choose(o.tone,tones,'light'),face:choose(o.face,faces,'gothic'),shape:choose(o.shape,shapes,'soft')};
}
// 고르지 않은 그림(값 자체가 없음)은 이름에서 짐작하고, 일부러 비운 값('')은 그대로 둔다.
const picture=(value:unknown,text:string):Art=>isArt(value)?value:value===undefined?guessArt(text):'';
const pictures=(value:unknown,text:string):Art[]=>{
  if(Array.isArray(value))return [...new Set(value.filter(isArt))].slice(0,3);
  const guess=guessArt(text);return guess?[guess]:[];
};
const softHex=(value:unknown,fallback:string)=>typeof value==='string'&&hex.test(value)?value.toLowerCase():fallback;
// 보조색·바탕색이 없거나 형식이 틀리면 강조색에서 만든다. 바탕이 어두우면 글이 읽히지 않으므로 밝은 색만 받는다.
function brandColors(p:Problems,value:unknown,fallback:string){
  const o=obj(value),accent=color(p,o.accent,'강조',fallback),made=fullPalette({accent});
  return fullPalette({accent,sub:softHex(o.sub,made.sub),paper:softHex(o.paper,made.paper)});
}
const facts=(p:Problems,value:unknown,label:string,max:number,name:number,text:number)=>list(p,value??[],label,0,max).map((r,i)=>{const o=obj(r);return {label:str(p,o.label,label+' '+(i+1)+' 이름',name),value:str(p,o.value,label+' '+(i+1)+' 값',text)};});
const qa=(p:Problems,v:unknown)=>list(p,v,'자주 묻는 질문',0,5).map((r,i)=>{const o=obj(r);return {q:str(p,o.q,'질문 '+(i+1),80),a:str(p,o.a,'답변 '+(i+1),240)};});

// before: 고쳐 만들 때의 이전 내용. 새 한도 전에 만든 긴 영상도 다른 부분을 고칠 수 있게 이전 길이까지는 허용한다.
export function validateContent(k:CreateKind,raw:unknown,before?:CreateContent):{content:CreateContent;problems:string[];fixes:string[]} {
  const p=new Problems(),o=obj(raw),fixes:string[]=[];
  if(k==='shop'){
    const categories=list(p,o.categories,'분류',1,6).map((c,i)=>str(p,c,'분류 '+(i+1),16));
    const products=list(p,o.products,'상품',4,12).map((r,i)=>{const x=obj(r);return {name:str(p,x.name,'상품 '+(i+1)+' 이름',40),category:str(p,x.category,'상품 '+(i+1)+' 분류',16),
      price:int(p,x.price,'상품 '+(i+1)+' 가격',100,100_000_000),description:str(p,x.description,'상품 '+(i+1)+' 설명',120),badge:str(p,x.badge,'상품 '+(i+1)+' 표시',12,true),
      detail:str(p,x.detail,'상품 '+(i+1)+' 자세한 설명',200,true),art:picture(x.art,String(x.name??''))};});
    products.forEach((row,i)=>{if(row.category&&!categories.includes(row.category))p.add('상품 '+(i+1)+'의 분류는 categories 중 하나여야 합니다.');});
    // 새로 만들 때 상품이 하나도 없는 분류는 눌러도 빈 화면이므로 뺀다. 고쳐 만들 때는 사용자가 둔 분류를 건드리지 않는다.
    const empty=before||p.list.length?[]:categories.filter(name=>!products.some(row=>row.category===name));
    if(empty.length){categories.splice(0,categories.length,...categories.filter(name=>!empty.includes(name)));fixes.push('상품이 없는 분류 제외: '+empty.join(', '));}
    const content:ShopContent={brand:str(p,o.brand,'상호',30),tagline:str(p,o.tagline,'대표 문구',60),intro:str(p,o.intro,'소개',240),
      palette:brandColors(p,o.palette,'#2f6f5e'),design:design('shop',o.design),categories,products,
      freeShippingOver:int(p,o.freeShippingOver,'무료배송 기준',0,10_000_000),shippingFee:int(p,o.shippingFee,'배송비',0,100_000),
      shippingNote:str(p,o.shippingNote,'배송 안내',200),returnNote:str(p,o.returnNote,'교환·반품 안내',200),faq:qa(p,o.faq)};
    return {content,problems:p.list,fixes};
  }
  if(k==='landing'){
    const two=(v:unknown,label:string,min:number,max:number)=>list(p,v,label,min,max).map((r,i)=>{const x=obj(r);return {title:str(p,x.title,label+' '+(i+1)+' 제목',40),text:str(p,x.text,label+' '+(i+1)+' 설명',200)};});
    const content:LandingContent={brand:str(p,o.brand,'이름',30),headline:str(p,o.headline,'헤드라인',60),subhead:str(p,o.subhead,'보조 문구',200),cta:str(p,o.cta,'행동 버튼 문구',20),
      palette:brandColors(p,o.palette,'#3554d1'),design:design('landing',o.design),features:two(o.features,'특징',3,6),steps:two(o.steps,'진행 단계',3,5),faq:qa(p,o.faq),contactNote:str(p,o.contactNote,'문의 안내',200),
      art:pictures(o.art,[o.headline,o.subhead,o.brand].join(' ')),facts:facts(p,o.facts,'핵심 정보',4,12,40),featuresTitle:str(p,o.featuresTitle,'특징 묶음 제목',30,true),stepsTitle:str(p,o.stepsTitle,'진행 단계 묶음 제목',30,true),
      choices:list(p,o.choices??[],'신청 선택 항목',0,4).map((f,i)=>{const x=obj(f),type=pick(p,x.type,'신청 선택 항목 '+(i+1)+' 형식',['select','date','number'] as const);
        return {label:str(p,x.label,'신청 선택 항목 '+(i+1)+' 이름',20),type,options:type==='select'?list(p,x.options,'신청 선택 항목 '+(i+1)+' 선택지',2,8).map((v,j)=>str(p,v,'선택지 '+(j+1),20)):[]};})};
    content.choices!.forEach((f,i)=>{if(secretField.test(f.label)||/전화|휴대폰|연락처|이메일|주소|성함|생년/.test(f.label))p.add('신청 선택 항목 '+(i+1)+'은(는) 이름·연락처 같은 개인정보를 묻지 않아야 합니다. 다른 항목으로 바꾸거나 빼세요.');});
    return {content,problems:p.list,fixes};
  }
  if(k==='app'){
    const form=obj(o.form),action=obj(o.action),about=[o.name,o.purpose].join(' ');
    const content:AppContent={name:str(p,o.name,'앱 이름',30),purpose:str(p,o.purpose,'앱 설명',120),palette:brandColors(p,o.palette,'#7a4fd6'),design:design('app',o.design),
      art:picture(o.art,about),action:{label:str(p,action.label,'표시 버튼 문구',12,true)||'완료로 표시',done:str(p,action.done,'표시한 뒤 문구',12,true)||'완료'},
      tabs:list(p,o.tabs,'탭',2,4).map((t,i)=>{const x=obj(t);return {label:str(p,x.label,'탭 '+(i+1)+' 이름',12),art:picture(x.art,about),items:list(p,x.items,'탭 '+(i+1)+' 항목',2,10).map((r,j)=>{const y=obj(r);
        return {title:str(p,y.title,'탭 '+(i+1)+' 항목 '+(j+1)+' 제목',50),meta:str(p,y.meta,'탭 '+(i+1)+' 항목 '+(j+1)+' 보조 정보',30,true),detail:str(p,y.detail,'탭 '+(i+1)+' 항목 '+(j+1)+' 내용',200,true)};})};}),
      form:{title:str(p,form.title,'입력 양식 제목',30),submitLabel:str(p,form.submitLabel,'입력 버튼 문구',14),fields:list(p,form.fields,'입력 칸',1,6).map((f,i)=>{const x=obj(f);
        const type=pick(p,x.type,'입력 칸 '+(i+1)+' 형식',['text','number','date','select'] as const);
        const options=type==='select'?list(p,x.options,'입력 칸 '+(i+1)+' 선택지',2,8).map((v,j)=>str(p,v,'선택지 '+(j+1),20)):[];
        return {label:str(p,x.label,'입력 칸 '+(i+1)+' 이름',20),type,options};})}};
    content.form.fields.forEach((f,i)=>{if(secretField.test(f.label))p.add('입력 칸 '+(i+1)+'은(는) 결제·비밀번호·주민번호를 묻지 않아야 합니다. 다른 칸으로 바꾸세요.');});
    if(content.form.fields[0]&&content.form.fields[0].type==='select')p.add('첫 입력 칸은 제목으로 쓰이므로 text 형식이어야 합니다.');
    return {content,problems:p.list,fixes};
  }
  const palette=obj(o.palette);
  const background=color(p,palette.background,'배경','#14213d'),accent=color(p,palette.accent,'강조','#fca311'),sub=softHex(palette.sub,fullPalette({accent}).sub);
  let foreground=color(p,palette.foreground,'글자','#ffffff');
  // 자체 수정: 배경 대비가 4.5:1 미만이면 더 읽히는 흰색/검정으로 바꾸고 기록한다.
  if(contrast(foreground,background)<4.5){
    const better=contrast('#ffffff',background)>=contrast('#111111',background)?'#ffffff':'#111111';
    fixes.push('글자색 '+foreground+'의 배경 대비가 낮아 '+better+'로 바꿨습니다.');foreground=better;
  }
  if(k==='poster'){
    const content:PosterContent={headline:str(p,o.headline,'헤드라인',36),subline:str(p,o.subline,'보조 문구',60),footer:str(p,o.footer,'하단 문구',40),
      motif:pick(p,o.motif,'모티프',['circles','grid','waves','diagonal'] as const),palette:{background,foreground,accent,sub},design:design('poster',o.design),art:pictures(o.art,[o.headline,o.subline].join(' ')),details:facts(p,o.details,'안내 정보',3,8,30),imagePrompt:str(p,o.imagePrompt,'이미지 프롬프트',1200)};
    const fits=posterFits(content);
    if(!fits.headline)p.add('헤드라인이 포스터에 다 들어가지 않습니다. 뜻을 살려 24자 이하로 줄이세요.');
    if(!fits.subline)p.add('보조 문구가 포스터에 다 들어가지 않습니다. 뜻을 살려 40자 이하로 줄이세요.');
    return {content,problems:p.list,fixes};
  }
  const scenes=list(p,o.scenes,'장면',3,8).map((s,i)=>{const x=obj(s);const seconds=typeof x.seconds==='number'&&x.seconds>=1.5&&x.seconds<=8?Math.round(x.seconds*10)/10:(p.add('장면 '+(i+1)+' 길이는 1.5~8초여야 합니다.'),3);
    return {headline:str(p,x.headline,'장면 '+(i+1)+' 제목',40),text:str(p,x.text,'장면 '+(i+1)+' 문구',120,true),seconds,art:picture(x.art,[x.headline,x.text,o.title].join(' '))};});
  const length=(rows:{seconds:number}[])=>rows.reduce((sum,row)=>sum+row.seconds,0);
  const longest=Math.max(maxMotionSeconds,k==='motion'&&before?length((before as MotionContent).scenes):0);
  if(length(scenes)>longest+.001)p.add('장면 길이 합은 '+maxMotionSeconds+'초 이하여야 합니다(현재 '+Math.round(length(scenes)*10)/10+'초).');
  const content:MotionContent={title:str(p,o.title,'영상 제목',40),format:pick(p,o.format,'화면 비율',['landscape','portrait'] as const),style:pick(p,o.style,'전환 방식',['fade','slide','zoom'] as const),
    palette:{background,foreground,accent,sub},design:design('motion',o.design),scenes,videoPrompt:str(p,o.videoPrompt,'영상 프롬프트',1500)};
  return {content,problems:p.list,fixes};
}

const pathPattern=/^[A-Za-z]+(?:\[\d{1,2}\])*(?:\.[A-Za-z]+(?:\[\d{1,2}\])*){0,5}$/;
// 편집 목록을 현재 내용의 복사본에 적용한다. 있는 키·있는 항목(배열 끝 하나 뒤까지)만 바꿀 수 있고 새 키는 만들지 않는다.
export function applyEdits(current:CreateContent,raw:unknown):{merged:Record<string,unknown>|null;problems:string[]}{
  const edits=obj(raw).edits;
  if(!Array.isArray(edits)||!edits.length||edits.length>40)return {merged:null,problems:['edits는 편집 1~40개를 담은 배열이어야 합니다.']};
  const merged=structuredClone(current) as unknown as Record<string,unknown>,problems:string[]=[];
  edits.forEach((edit,i)=>{
    const {path,value}=obj(edit);
    if(typeof path!=='string'||!pathPattern.test(path)||value===undefined){problems.push('편집 '+(i+1)+'의 path 또는 value 형식이 맞지 않습니다.');return;}
    const steps=[...path.matchAll(/([A-Za-z]+)|\[(\d+)\]/g)].map(m=>m[1]??Number(m[2]));
    let parent:unknown=merged;
    for(let s=0;s<steps.length;s++){
      const step=steps[s],last=s===steps.length-1;
      const ok=typeof step==='number'
        ?Array.isArray(parent)&&step<=(last?parent.length:parent.length-1)
        :!!parent&&typeof parent==='object'&&!Array.isArray(parent)&&Object.hasOwn(parent,step);
      if(!ok){problems.push('편집 '+(i+1)+'의 위치 '+path+'는 현재 내용에 없습니다.');return;}
      if(last)(parent as Record<string|number,unknown>)[step]=structuredClone(value);
      else parent=(parent as Record<string|number,unknown>)[step];
    }
  });
  return {merged:problems.length?null:merged,problems};
}

// 바뀐 점 요약: 정규화된 전후 내용을 비교해 사람이 읽을 수 있는 목록으로 만든다(추가 AI 호출 없음).
// 지시에 없던 배송·교환 정책 같은 부분이 바뀌었는지 사용자가 바로 확인할 수 있게 한다.
const fieldLabels:Record<string,string>={brand:'상호',name:'이름',tagline:'대표 문구',intro:'소개',palette:'',accent:'강조색',background:'배경색',foreground:'글자색',
  categories:'분류',products:'상품',price:'가격',description:'설명',badge:'표시',category:'분류',freeShippingOver:'무료배송 기준',shippingFee:'배송비',
  shippingNote:'배송 안내',returnNote:'교환·반품 안내',faq:'자주 묻는 질문',q:'질문',a:'답변',headline:'헤드라인',subhead:'보조 문구',cta:'버튼 문구',
  features:'특징',steps:'진행 단계',title:'제목',text:'문구',contactNote:'문의 안내',purpose:'설명',tabs:'탭',label:'이름',items:'항목',meta:'보조 정보',
  detail:'내용',form:'입력 양식',submitLabel:'버튼 문구',fields:'입력 칸',type:'형식',options:'선택지',subline:'보조 문구',footer:'하단 문구',motif:'무늬',
  imagePrompt:'이미지 프롬프트',format:'화면 비율',style:'전환 방식',scenes:'장면',seconds:'길이',videoPrompt:'영상 프롬프트',
  sub:'보조색',paper:'바탕색',design:'디자인',layout:'배치',tone:'밝기',face:'글꼴',shape:'모서리',art:'그림',facts:'핵심 정보',details:'안내 정보',value:'값',featuresTitle:'특징 묶음 제목',stepsTitle:'진행 단계 묶음 제목',
  choices:'신청 선택 항목',action:'표시 버튼',done:'표시한 뒤 문구'};
// 배치·글꼴 같은 선택값은 사람이 읽는 이름으로 보여 준다.
export const designNames:Record<string,string>={market:'장터형',gallery:'진열장형',counter:'차림표형',split:'나란히형',poster:'포스터형',letter:'편지형',cards:'카드형',timeline:'시간표형',rows:'목록형',
  object:'그림 중심',type:'글자 중심',frame:'액자형',stage:'무대형',full:'큰 글자형',caption:'자막형',light:'밝게',dark:'어둡게',gothic:'고딕',serif:'명조',sharp:'각지게',soft:'부드럽게',round:'둥글게'};
export type Change={label:string;path:string|null};
export function changeEntries(before:unknown,after:unknown,max=10):Change[]{
  const found:Change[]=[];
  const shown=(value:unknown)=>{
    const text=typeof value==='number'?new Intl.NumberFormat('ko-KR').format(value):String(value);
    return [...text].length>24?null:text;
  };
  const walk=(a:unknown,b:unknown,label:string,path:string)=>{
    if(Array.isArray(a)&&Array.isArray(b)){
      // 개수가 바뀌면 배열 전체가 한 변경이다(되돌리면 배열 전체를 되돌린다).
      if(a.length!==b.length){found.push({label:label+' '+a.length+'개 → '+b.length+'개',path});return;}
      for(let i=0;i<a.length;i++)walk(a[i],b[i],label+' '+(i+1),path+'['+i+']');
      return;
    }
    if(a&&b&&typeof a==='object'&&typeof b==='object'){
      for(const key of Object.keys(b as object)){
        const name=fieldLabels[key]??key;
        walk((a as Record<string,unknown>)[key],(b as Record<string,unknown>)[key],[label,name].filter(Boolean).join(' '),path?path+'.'+key:key);
      }
      return;
    }
    if(a===b)return;
    const chosen=/^design\.|(?:^|\.)art(?:$|\[)/.test(path),named=(value:unknown)=>chosen?designNames[String(value)]??artLabel(value):value;
    const [from,to]=[shown(named(a)),shown(named(b))];
    found.push({label:from!==null&&to!==null?label+': '+from+' → '+to:label+' 문구 수정',path});
  };
  walk(before,after,'','');
  return found.length>max?[...found.slice(0,max-1),{label:'그 밖에 '+(found.length-max+1)+'곳',path:null}]:found;
}
export function describeChanges(before:unknown,after:unknown,max=10):string[]{
  return changeEntries(before,after,max).map(change=>change.label);
}
function valueAt(content:unknown,path:string):unknown{
  let node:unknown=content;
  for(const m of path.matchAll(/([A-Za-z]+)|\[(\d+)\]/g)){
    const step=m[1]??Number(m[2]);
    if(!node||typeof node!=='object'||!Object.hasOwn(node,step))return undefined;
    node=(node as Record<string|number,unknown>)[step];
  }
  return node;
}

// 위치를 사람이 읽는 이름으로: products[2].price → 상품 3 가격
function pathLabel(path:string){
  return [...path.matchAll(/([A-Za-z]+)|\[(\d+)\]/g)].map(m=>m[1]?fieldLabels[m[1]]??m[1]:String(Number(m[2])+1)).filter(Boolean).join(' ');
}
function labelHeld(content:CreateContent,held:HeldEdit[]):Held[]{
  return held.map(edit=>{
    if(edit.remove){const row=valueAt(content,edit.path) as {name?:string}|undefined;return {...edit,label:pathLabel(edit.path)+(row?.name?' ‘'+row.name+'’':'')+' 빼기'};}
    const applied=applyHeld(content,[edit],[edit.path]);
    const entries=applied?changeEntries(content,applied.content,3):[];
    return {...edit,label:entries.length===1?entries[0].label:pathLabel(edit.path)+' 수정'};
  });
}

export function validateRefine(raw:unknown){
  const p=new Problems(),o=obj(raw);
  const brief=str(p,o.brief,'다듬은 요청',600);
  if(brief&&[...brief].length<10)p.add('다듬은 요청이 너무 짧습니다.');
  const added=list(p,o.added??[],'넣은 가정',0,5).map((v,i)=>str(p,v,'가정 '+(i+1),60));
  const questions=list(p,o.questions??[],'질문',0,3).map((v,i)=>str(p,v,'질문 '+(i+1),80));
  return {value:{brief,added,questions},problems:p.list};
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
  // 손님에게 그대로 보여도 어색하지 않은 문구만 쓴다. 가격·배송처럼 정해야 할 값이 들어 있다는 사실은 결과 카드의 '확인 필요'로 알린다.
  if(k==='shop'){
    const art=guessArt(topic);
    const products:[string,string,number,string,Art][]=[
      ['기본','대표 상품',12000,'처음 고르기 좋은 기본 구성입니다.',art],['넉넉한 구성','대표 상품',24000,'자주 쓰거나 여럿이 나눌 때 맞는 큰 구성입니다.',art],['소포장','대표 상품',8000,'조금만 필요할 때 고르는 작은 구성입니다.',art],
      ['선물 세트','세트',39000,'선물 상자에 담아 보냅니다.','gift'],['정기 구성','세트',45000,'정해 둔 주기에 맞춰 보내는 구성입니다.','box'],['체험 세트','세트',15000,'여러 가지를 조금씩 담아 비교해 볼 수 있습니다.',art||'pouch']];
    return {brand:name,tagline:name+', 필요한 만큼 골라 담기',intro:topic,palette:{accent:'#2f6f5e',sub:'#d98a3d',paper:'#f3f6f0'},categories:['대표 상품','세트'],
      products:products.map(([label,category,price,description,art])=>({name:name+' '+label,category,price,description,badge:label==='선물 세트'?'선물용':'',art})),
      freeShippingOver:50000,shippingFee:3000,shippingNote:'주문을 확인한 뒤 영업일 기준 2~3일 안에 보냅니다.',returnNote:'상품을 받은 날부터 7일 안에 교환·반품을 요청할 수 있습니다. 이미 사용한 상품은 제한될 수 있습니다.',
      faq:[{q:'배송은 얼마나 걸리나요?',a:'주문을 확인한 뒤 영업일 기준 2~3일 안에 보냅니다. 받는 날은 지역에 따라 다를 수 있습니다.'}]};
  }
  if(k==='landing')return {brand:name,headline:name,subhead:topic,cta:'상담 신청하기',palette:{accent:'#3554d1',sub:'#e07a4b',paper:'#f3f5fc'},
    featuresTitle:'이렇게 도와드립니다',features:[{title:'먼저 상황을 듣습니다',text:'지금 필요한 것과 어려운 점을 함께 정리합니다.'},{title:'할 일을 나눠 알려 드립니다',text:'무엇을 언제까지 하면 되는지 순서대로 안내합니다.'},{title:'결과를 함께 확인합니다',text:'마무리한 내용을 보고 다음에 할 일을 정합니다.'}],
    stepsTitle:'시작하는 순서',steps:[{title:'문의',text:'궁금한 점과 원하는 시기를 알려 주세요.'},{title:'상담',text:'상황에 맞는 방법과 비용을 안내합니다.'},{title:'진행',text:'정한 순서대로 시작하고 중간에 확인합니다.'}],faq:[],contactNote:'원하는 시기와 궁금한 점을 정리해 두면 상담이 빨라집니다.'};
  if(k==='app')return {name,purpose:topic,palette:{accent:'#7a4fd6',sub:'#d9962e',paper:'#f7f4fd'},
    tabs:[{label:'할 일',items:[{title:'오늘 확인할 일',meta:'오늘',detail:'가장 먼저 볼 일을 적어 두는 자리입니다.'},{title:'이번 주 준비할 일',meta:'이번 주',detail:'미리 챙겨야 할 것을 적어 두는 자리입니다.'}]},
      {label:'모아 보기',items:[{title:'지난 기록',meta:'지난주',detail:'끝난 일을 다시 볼 때 씁니다.'},{title:'자주 보는 정보',meta:'고정',detail:'반복해서 찾는 정보를 모아 둡니다.'}]}],
    form:{title:'새로 추가',submitLabel:'추가하기',fields:[{label:'제목',type:'text',options:[]},{label:'날짜',type:'date',options:[]}]}};
  if(k==='poster')return {headline:name,subline:[...topic].slice(0,60).join(''),footer:'함께해 주세요',motif:'circles',
    palette:{background:'#14213d',foreground:'#ffffff',accent:'#fca311'},imagePrompt:'Editorial poster concept about: '+topic+'. Bold geometric shapes, warm accent on deep navy, soft grain, 4:5 vertical, no text.'};
  return {title:name,format:'portrait',style:'slide',palette:{background:'#101418',foreground:'#ffffff',accent:'#4cc9a0'},
    scenes:[{headline:name,text:topic.slice(0,120),seconds:3},{headline:'하나씩 살펴보세요',text:'',seconds:3},{headline:'지금 만나 보세요',text:name,seconds:3}],
    videoPrompt:'Short vertical video about: '+topic+'. 3 shots, smooth camera push-in, clean modern look, no on-screen text, 9 seconds.'};
}

// ---------- 결과 HTML 정적 검사: sandbox에서 깨지거나 외부로 새는 코드가 없는지 ----------
// 안내 문장("카드 번호는 받지 않습니다", "fetch(")은 문제가 아니다. 태그 속성과 스크립트 코드만 본다.
type Tag={name:string;attrs:Record<string,string>};
function tagsOf(markup:string):Tag[]{
  return [...markup.matchAll(/<([a-z][\w-]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi)].map(m=>({name:m[1].toLowerCase(),
    attrs:Object.fromEntries([...m[2].matchAll(/([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)].map(a=>[a[1].toLowerCase(),a[2]??a[3]??a[4]??'']))}));
}
const outsideUrl=/^\s*(?:https?:)?\/\//i;
const outsideCss=/(?:url\(\s*["']?|@import\s+["']?)\s*(?:https?:)?\/\//i;
function asksSecret(markup:string){
  const fields=tagsOf(markup).filter(t=>['input','textarea','select'].includes(t.name));
  if(fields.some(({attrs})=>attrs.type?.toLowerCase()==='password'||/(?:^|\s)cc-/i.test(attrs.autocomplete??'')
    ||['name','id','placeholder','aria-label','title'].some(key=>secretField.test(attrs[key]??''))))return true;
  const ids=new Set(fields.map(f=>f.attrs.id).filter(Boolean));
  return [...markup.matchAll(/<label\b((?:"[^"]*"|'[^']*'|[^"'>])*)>([\s\S]*?)<\/label>/gi)].some(m=>{
    const target=tagsOf('<label'+m[1]+'>')[0]?.attrs.for;
    return (/<(?:input|textarea|select)\b/i.test(m[2])||!!target&&ids.has(target))&&secretField.test(m[2].replace(/<select[\s\S]*?<\/select>/gi,'').replace(/<[^>]*>/g,' '));
  });
}
export function checkHtml(k:CreateKind,html:string):Check[] {
  const scripts=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m=>m[1]);
  // 스크립트에 함께 넣은 상품 자료(JSON 문자열 값)는 글이므로 빼고 코드만 본다.
  const code=scripts.map(text=>text.replace(/(?<=[:,[]\s*)"(?:[^"\\\n]|\\.)*"/g,'""')).join('\n');
  const styles=[...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(m=>m[1]);
  const markup=html.replace(/(<(script|style)\b[^>]*>)[\s\S]*?<\/\2>/gi,'$1'),tags=tagsOf(markup);
  const compiles=scripts.every(code=>{try{new Script(code);return true;}catch{return false;}});
  const markers:Record<CreateKind,string[]>={shop:['products','cart','checkout'],landing:['hero','cta'],app:['app','app-form'],poster:['poster','image-prompt'],motion:['scene-player','video-prompt']};
  return [
    {id:'document',label:'HTML 문서·한국어·모바일 화면 설정',ok:/^<!DOCTYPE html>/.test(html)&&/<html lang="ko">/.test(html)&&/name="viewport" content="width=device-width, initial-scale=1"/.test(html)},
    {id:'offline',label:'외부 파일·추적 코드 없이 동작',ok:!tags.some(t=>t.name==='script'&&'src' in t.attrs||['src','href','srcset','poster','data','action','xlink:href'].some(key=>outsideUrl.test(t.attrs[key]??''))||outsideCss.test(t.attrs.style??''))
      &&!styles.some(css=>outsideCss.test(css))&&!/(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(code)},
    {id:'sandbox',label:'저장소·쿠키·네트워크 미사용(시범 링크 격리)',ok:!/localStorage|sessionStorage|document\.cookie|indexedDB|fetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon/
      .test([code,...tags.flatMap(t=>Object.entries(t.attrs).filter(([key])=>key.startsWith('on')).map(([,value])=>value))].join('\n'))},
    {id:'payment',label:'결제·카드 정보 입력 칸 없음',ok:!asksSecret(markup)},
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
    createdAt:data.createdAt,updatedAt:data.updatedAt,version:data.version,cover:data.status==='ready'?data.cover??'':'',
    // 이 기능 전에 만든 결과에는 내용(JSON)이 없어 고칠 수 없다. 화면은 이 값으로 버튼 대신 이유를 보여 준다.
    revisable:data.status==='ready'&&!!data.content,parentId:data.parentId??null,instruction:data.instruction??'',changes:data.changes??[],
    // 바뀐 점마다 되돌릴 수 있는지(위치가 있고 원본이 있는 새 판만). 화면은 이 값으로 '되돌리기' 버튼을 붙인다.
    revertible:(data.changes??[]).map((_,i)=>data.status==='ready'&&!!data.content&&!!data.parentId&&typeof data.changePaths?.[i]==='string'),
    changePaths:(data.changes??[]).map((_,i)=>typeof data.changePaths?.[i]==='string'?data.changePaths[i]:null),
    // 지시에 없어 적용하지 않은 변경. 값은 서버에만 두고 화면에는 이름과 위치만 준다.
    held:data.status==='ready'&&data.content?(data.held??[]).map(({label,path})=>({label,path})):[]};
}
// 화면에 줄 때 필요 없는 큰 값(HTML)은 읽지 않는다. 목록은 내용(JSON)도 있는지만 본다.
const light="data-'html'";
const summary="(data-'html'-'content')||jsonb_build_object('content',CASE WHEN jsonb_typeof(data->'content')='object' THEN '{}'::jsonb ELSE NULL END)";
const docId=(actor:string,id:string)=>actor+':'+id;

export async function listCreations(actor:string){
  const {rows}=await pool().query<{id:string;data:Creation}>(
    "SELECT id,"+summary+" AS data FROM nh_documents WHERE workspace='live' AND kind='"+kind+"' AND id LIKE $1||':%' AND data->>'ownerId'=$1 ORDER BY updated DESC LIMIT 60",[actor]);
  const providers=await listPersonalAIProviders(actor).then(r=>r.providers.filter(p=>p.configured).map(p=>({id:p.id,name:p.name,model:p.model}))).catch(()=>[]);
  return {kinds:createKinds,providers,creations:rows.map(row=>view(row.id.slice(actor.length+1),row.data))};
}

// 내려받기: 본인 기록의 저장된 HTML 원문만 돌려준다. 시범 링크가 꺼졌거나 만료됐어도 만든 사람은 가져갈 수 있다.
export async function exportCreation(actor:string,id:string){
  if(!uuidPattern.test(id))throw missing();
  const {rows}=await pool().query<{title:string;kind:string;html:string|null}>(
    "SELECT data->>'title' AS title,data->>'kind' AS kind,data->>'html' AS html FROM nh_documents WHERE "+owned+" AND data->>'status'='ready'",[docId(actor,id),actor]);
  if(!rows[0]?.html)throw missing();
  return {id,title:rows[0].title,kind:rows[0].kind,html:rows[0].html};
}

// 직전 결과로 돌아가는 것은 그 결과가 자체 검사도 통과할 때만이다. 아니면 이전처럼 다음 AI로 넘어간다.
const publishable=(k:CreateKind,content:CreateContent)=>checkHtml(k,renderCreation(k,content)).every(check=>check.ok);
type Clock={left:()=>number};
const startClock=():Clock=>{const end=Date.now()+workMs;return {left:()=>end-Date.now()};};
class OutOfTime extends MarketError {constructor(){super('제한 시간(4분 30초) 안에 끝내지 못했습니다. 요청을 줄이거나 잠시 후 다시 시도해 주세요.',504);}}
const pause=(ms:number,signal?:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  if(signal?.aborted)return reject(signal.reason);
  const stop=()=>{clearTimeout(timer);reject(signal!.reason);};
  const timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},ms);
  signal?.addEventListener('abort',stop,{once:true});
});
// AI 한 번 부르기. 잘린 답은 한도를 올리고 더 짧게 쓰라고 해서 한 번만, 일시 장애(5xx)는 잠깐 뒤 한 번만 다시 부른다.
// 키 거절(401)·사용 한도(429)는 다시 불러도 같으므로 바로 다음 제공자로 넘어간다.
async function ask(actor:string,provider:PersonalAIProvider,messages:PersonalAIMessage[],clock:Clock,signal?:AbortSignal){
  let sent=messages,longer=false,again=false;
  for(;;){
    const left=clock.left();
    if(left<minCallMs)throw new OutOfTime();
    try{
      return await generatePersonalAI(actor,provider,sent,{signal,timeoutMs:Math.min(callMs,left),...(longer?{maxTokens:moreTokens,fallbackTokens:createTokens}:{maxTokens:createTokens})});
    }catch(error){
      if(signal?.aborted||!(error instanceof PersonalAIError))throw error;
      if(error.reason==='truncated'&&!longer){
        longer=true;
        sent=[...messages.slice(0,-1),{...messages.at(-1)!,content:messages.at(-1)!.content+'\n\n앞선 답이 길이 한도에 걸려 잘렸습니다. 같은 형식을 지키되 문구를 더 짧게 써서 끝까지 출력하세요.'}];
      }else if(error.reason==='transient'&&!again){
        again=true;
        await pause(1_000,signal);
      }else throw error;
    }
  }
}
type Plan={first:PersonalAIMessage[];reviewBrief:string;current?:CreateContent;instruction?:string};
type Made={provider:PersonalAIProvider;content:CreateContent;fixes:string[];rounds:number;review:Awaited<ReturnType<typeof reviewWithJev>>;changes:Change[];held:Held[];lint:LintFinding[];fallback?:'format'|'time'|'error'};
async function generate(actor:string,k:CreateKind,plan:Plan,order:PersonalAIProvider[],clock:Clock,signal?:AbortSignal):Promise<Made>{
  let lastError:unknown=null;
  const edits=!!plan.current;
  // 여러 AI를 함께 쓴다: 고른 제공자가 실패(한도·장애·형식 오류)하면 연결된 다음 제공자로 이어서 만든다.
  for(const provider of order){
    // best: 이번 제공자에서 형식 검증을 통과한 마지막 결과. Jev 지적을 고치려던 다음 회차가 형식에서 깨지면 이 결과를 쓴다.
    let best:Made|null=null;
    try{
      let output=await ask(actor,provider,plan.first,clock,signal);
      for(let round=1;;round++){
        const parsed=parseJson(output);
        let problems:string[],result:ReturnType<typeof validateContent>|null=null,changes:Change[]=[],held:Held[]=[];
        if(!parsed)problems=['JSON 객체 하나만 출력해야 합니다.'];
        else if(plan.current){
          const applied=applyEdits(plan.current,parsed);
          if(applied.merged){result=validateContent(k,applied.merged,plan.current);problems=result.problems;}else problems=applied.problems;
          if(result&&!problems.length){
            // 지시에 없는 가격·배송·날짜 등의 변경은 원래 값으로 두고 보류 목록에 남긴다.
            const guarded=holdUnasked(k,plan.current,result.content,plan.instruction??'');
            const kept=validateContent(k,guarded.content,plan.current);
            if(kept.problems.length)problems=['수정 지시에 없는 상품·분류를 빼거나 바꾸지 마세요. '+kept.problems[0]];
            else{
              result={...kept,fixes:[...result.fixes,...kept.fixes]};
              held=labelHeld(kept.content,guarded.held);
              changes=changeEntries(plan.current,kept.content);
            }
            if(!problems.length&&!changes.length&&!held.length)problems=['편집을 적용해도 바뀐 값이 없습니다. 수정 지시에 맞게 실제로 값을 바꾸세요.'];
          }
        }else{result=validateContent(k,parsed);problems=result.problems;}
        if(result&&!problems.length){
          // 구조가 맞으면 Jev(연결된 경우)가 과장·가짜 후기·사칭·개인정보 요구·요청 불일치를 판정한다.
          // 걸린 항목은 수정 요청에 넣고, 마지막 회차까지 남으면 공개를 막지 않고 '확인 필요'로 표시한다.
          const review=await reviewWithJev(actor,plan.reviewBrief,result.content,signal,clock.left());
          const findings=review&&'findings' in review?review.findings:[];
          // 요청 사실 누락·근거 없는 주장·상투 문구는 첫 회차에 한 번만 고치게 하고, 남으면 '확인 필요'로 알린다.
          const lint=lintCopy(plan.reviewBrief,result.content,plan.current);
          best={provider,content:result.content,fixes:result.fixes,rounds:round,review,changes,held,lint};
          const again=round===1?lint:[];
          if(!findings.length&&!again.length||round>2)return best;
          problems=[...findings,...again].map(f=>f.problem);
        }else if(round>2&&best&&publishable(k,best.content))return {...best,rounds:round,fallback:'format'};
        if(round>2)throw new MarketError('AI 결과가 검증을 통과하지 못했습니다: '+problems.slice(0,3).join(' '),422);
        output=await ask(actor,provider,repairMessages(plan.first,output,problems,edits),clock,signal);
      }
    }catch(error){
      if(signal?.aborted)throw error;
      if(best&&publishable(k,best.content))return {...best,fallback:error instanceof OutOfTime?'time':'error'};
      if(clock.left()<minCallMs)throw lastError instanceof MarketError&&lastError.status===422?lastError:new OutOfTime();
      // 검증 실패(422)는 다음 제공자의 연결 오류보다 사용자에게 더 쓸모 있는 이유이므로 남겨 둔다.
      if(!(lastError instanceof MarketError&&lastError.status===422))lastError=error;
    }
  }
  throw lastError instanceof MarketError?lastError:new MarketError('AI로 만들지 못했습니다. 잠시 후 다시 시도해 주세요.',502);
}

const reused=()=>new MarketError('이 요청 식별자는 다른 요청에 이미 쓰였습니다. 새로고침 후 다시 시도해 주세요.',409);
// 선점한 실행의 버전을 돌려준다. 마무리 저장은 이 버전일 때만 쓰므로, 멈춘 요청을 다른 실행이 이어받은 뒤
// 늦게 끝난 이전 실행이 결과를 덮어쓰지 못한다.
async function claim(actor:string,id:string,record:Creation):Promise<{claimed:true;version:number}|{claimed:false;existing:Creation}>{
  const key=docId(actor,id);
  const inserted=await pool().query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live',$1,$2,$3) ON CONFLICT DO NOTHING RETURNING id",[kind,key,JSON.stringify(record)]);
  if(inserted.rows.length)return {claimed:true,version:record.version};
  const {rows}=await pool().query<{data:Creation;updated:Date}>("SELECT "+light+" AS data,updated FROM nh_documents WHERE "+owned,[key,actor]);
  const old=rows[0];
  if(!old)throw busy();
  if(old.data.fingerprint&&old.data.fingerprint!==record.fingerprint)throw reused();
  if(old.data.status==='ready')return {claimed:false,existing:old.data};
  if(old.data.status==='running'&&Date.now()-new Date(old.updated).getTime()<staleMs)throw busy();
  // 실패했거나 멈춘 같은 요청은 같은 기록을 이어서 쓴다(재시도해도 한 건).
  const version=old.data.version+1;
  const retaken=await pool().query("UPDATE nh_documents SET data=$3,updated=clock_timestamp() WHERE "+owned+" AND data->>'version'=$4 RETURNING id",
    [key,actor,JSON.stringify({...record,createdAt:old.data.createdAt,version}),String(old.data.version)]);
  if(!retaken.rows.length)throw busy();
  return {claimed:true,version};
}

const fingerprint=(parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest('base64url');

// 예전에 만든 판에는 배치·그림 같은 값이 없다. 고치거나 되돌리기 전에 지금 형식으로 채워, 고치지 않은 값이 '바뀐 점'으로 잡히지 않게 한다.
function modern(k:CreateKind,content:CreateContent):CreateContent{
  if(content.design)return content;
  const {content:filled,problems}=validateContent(k,content,content);
  return problems.length?content:filled;
}
// AI 호출 없이 다음 배치로 넘긴다. 배치를 한 바퀴 돌면 글꼴도 바꿔 같은 모습이 바로 되풀이되지 않는다.
export function nextDesign(k:CreateKind,design:Design):Design{
  const all=layouts[k] as readonly string[],at=(all.indexOf(design.layout)+1)%all.length;
  return {...design,layout:all[at],shape:shapes[(shapes.indexOf(design.shape)+1)%shapes.length],face:at===0?(design.face==='serif'?'gothic':'serif'):design.face};
}

async function revisionBase(actor:string,parentId:unknown){
  if(typeof parentId!=='string'||!uuidPattern.test(parentId))throw missing();
  const {rows}=await pool().query<{data:Creation}>("SELECT "+light+" AS data FROM nh_documents WHERE "+owned,[docId(actor,parentId),actor]);
  const parent=rows[0]?.data;
  if(!parent)throw new MarketError('고칠 원본을 찾을 수 없습니다. 목록을 새로고침해 주세요.',404);
  if(parent.status!=='ready')throw new MarketError('완성된 결과만 고쳐 만들 수 있습니다.',409);
  if(!parent.content)throw new MarketError('이 결과는 고쳐 만들기 기능 전에 만들어져 내용이 남아 있지 않습니다. 같은 요청으로 새로 만든 뒤 고쳐 주세요.',409);
  const redrawn=!parent.content.design;
  parent.content=modern(parent.kind,parent.content);
  return {parentId,parent,redrawn};
}

export async function createCreation(actor:Actor,input:Record<string,unknown>,signal?:AbortSignal){
  const clock=startClock();
  if(typeof input.requestId!=='string'||!uuidPattern.test(input.requestId))throw new MarketError('요청 식별자를 확인해 주세요.');
  const source=input.source==='draft'||input.source==='auto'||isPersonalAIProvider(input.source)?input.source:null;
  if(!source)throw new MarketError('만드는 방법을 선택해 주세요.');
  // 고쳐 만들기: 종류와 처음 요청은 원본에서 가져온다(화면이 보낸 값은 쓰지 않는다). AI가 있어야 한다.
  if(input.revert!==undefined&&(input.parentId===undefined||input.parentId===null))throw new MarketError('되돌릴 판을 골라 주세요.');
  if(input.apply!==undefined&&(input.parentId===undefined||input.parentId===null||input.revert!==undefined))throw new MarketError('적용할 변경을 다시 골라 주세요.');
  if(input.restyle!==undefined&&(input.restyle!==true||input.parentId===undefined||input.parentId===null||input.revert!==undefined||input.apply!==undefined))throw new MarketError('디자인을 바꿀 결과를 다시 골라 주세요.');
  const restyle=input.restyle===true;
  if(input.parentId!==undefined&&input.parentId!==null&&input.revert===undefined&&input.apply===undefined&&!restyle){
    // 이미 끝난 고쳐 만들기 요청은 원본이 그 사이 지워졌어도 저장된 새 판을 돌려준다.
    const {rows:done}=await pool().query<{data:Creation}>("SELECT "+summary+" AS data FROM nh_documents WHERE "+owned,[docId(actor.id,input.requestId),actor.id]);
    const same=done[0]?.data;
    if(same?.status==='ready'&&same.parentId===input.parentId&&typeof input.instruction==='string'&&same.instruction===input.instruction.trim())return view(input.requestId,same);
  }
  const base=input.parentId===undefined||input.parentId===null?null:await revisionBase(actor.id,input.parentId);
  let k:CreateKind,brief:string,instruction='',revertPaths:string[]|null=null,applyPaths:string[]|null=null,previous:CreateContent|null=null;
  if(base&&input.apply!==undefined){
    // 보류한 변경 적용: 화면은 위치만 보내고, 값은 이 판에 저장해 둔 것을 쓴다(AI 없음).
    const paths=input.apply,known=(base.parent.held??[]).map(h=>h.path);
    if(!Array.isArray(paths)||!paths.length||!paths.every(p=>typeof p==='string'&&known.includes(p))||new Set(paths).size!==paths.length)
      throw new MarketError('적용할 변경을 다시 골라 주세요.');
    applyPaths=paths as string[];
    const labels=(base.parent.held??[]).filter(h=>paths.includes(h.path)).map(h=>h.label);
    instruction=[...('보류한 변경 적용: '+labels.join(', '))].slice(0,500).join('');
    k=base.parent.kind;brief=base.parent.brief;
  }else if(base&&input.revert!==undefined){
    // 바뀐 점 되돌리기: AI 없이, 이 판의 바뀐 위치 중 고른 것만 바로 앞 판의 값으로 되돌린 새 판을 만든다.
    const paths=input.revert;
    const known=(base.parent.changePaths??[]).filter((p):p is string=>typeof p==='string');
    if(!Array.isArray(paths)||!paths.length||paths.length>10||!paths.every(p=>typeof p==='string'&&known.includes(p))||new Set(paths).size!==paths.length)
      throw new MarketError('되돌릴 변경을 다시 골라 주세요.');
    if(!base.parent.parentId)throw new MarketError('처음 만든 결과에는 되돌릴 변경이 없습니다.',409);
    revertPaths=paths as string[];
    // 바로 앞 판은 기록을 만들기 전에 확인한다(없으면 실패 기록을 남기지 않고 거절).
    const {rows}=await pool().query<{data:Creation}>("SELECT "+light+" AS data FROM nh_documents WHERE "+owned,[docId(actor.id,base.parent.parentId),actor.id]);
    previous=rows[0]?.data.content?modern(base.parent.kind,rows[0].data.content):null;
    if(!previous)throw new MarketError('바로 앞 판이 지워져 되돌릴 값을 찾을 수 없습니다.',409);
    const labels=revertPaths.map(p=>base.parent.changes?.[(base.parent.changePaths??[]).indexOf(p)]??p);
    instruction=[...('되돌리기: '+labels.join(', '))].slice(0,500).join('');
    k=base.parent.kind;brief=base.parent.brief;
  }else if(base&&restyle){
    // 다른 디자인으로: 내용은 그대로 두고 배치·모서리·글꼴만 바꾼 새 판을 만든다(AI 없음).
    instruction='다른 디자인으로';
    k=base.parent.kind;brief=base.parent.brief;
  }else if(base){
    if(source==='draft')throw new MarketError('고쳐 만들기는 연결된 AI로만 할 수 있습니다.',409);
    instruction=textValue(input.instruction,'수정 지시',500);
    if([...instruction].length<2)throw new MarketError('무엇을 고칠지 2자 이상 적어 주세요.');
    k=base.parent.kind;brief=base.parent.brief;
  }else{
    if(!isCreateKind(input.kind))throw new MarketError('만들 종류를 선택해 주세요.');
    k=input.kind;brief=textValue(input.brief,'요청 내용',2000);
    if([...brief].length<4)throw new MarketError('무엇을 만들지 4자 이상 적어 주세요.');
  }
  const id=input.requestId,stamp=new Date().toISOString();
  const {rows:[{count}]}=await pool().query<{count:string}>(
    "SELECT count(*) FROM nh_documents WHERE workspace='live' AND kind='"+kind+"' AND id LIKE $1||':%' AND data->>'ownerId'=$1 AND id<>$2",[actor.id,docId(actor.id,id)]);
  if(Number(count)>=maxCreations)throw new MarketError('만든 결과가 '+maxCreations+'개입니다. 오래된 결과를 지운 뒤 다시 시도해 주세요.',409);
  const running:Creation={ownerId:actor.id,kind:k,brief,title:base?base.parent.title+' 고치는 중':createKinds[k]+' 만드는 중',source:source==='auto'?'draft':source,status:'running',html:'',checks:[],rounds:0,error:'',
    token:null,expiresAt:null,imagePrompt:'',videoPrompt:'',createdAt:stamp,updatedAt:stamp,version:1,
    content:null,parentId:base?.parentId??null,instruction,changes:[],// 기존 요청과 지문이 같도록 되돌리기일 때만 항목을 더한다.
    fingerprint:fingerprint(restyle?[k,brief,'restyle',base?.parentId??null]:applyPaths?[k,brief,'apply',base?.parentId??null,instruction,[...applyPaths].sort()]:revertPaths?[k,brief,'revert',base?.parentId??null,instruction,revertPaths]:[k,brief,source,base?.parentId??null,instruction])};
  const claimed=await claim(actor.id,id,running);
  if(!claimed.claimed)return view(id,claimed.existing);
  const key=docId(actor.id,id);
  let runVersion=claimed.version;
  const finish=async(patch:Partial<Creation>)=>{
    const {rows}=await pool().query<{data:Creation}>(
      "UPDATE nh_documents SET data=data||$3::jsonb||jsonb_build_object('version',(data->>'version')::int+1),updated=clock_timestamp() WHERE "+owned+
      " AND data->>'status'='running' AND data->>'version'=$4 RETURNING "+summary+" AS data",
      [key,actor.id,JSON.stringify({...patch,updatedAt:new Date().toISOString()}),String(runVersion)]);
    if(!rows[0])throw new MarketError('같은 요청을 다른 화면에서 이어서 만들었습니다. 목록을 새로고침해 주세요.',409);
    runVersion=rows[0].data.version;
    return view(id,rows[0].data);
  };
  try{
    let made:Made|null=null,content:CreateContent,fixes:string[]=[],used:Source='draft',reverted:Change[]|null=null,held:Held[]=[];
    if(base&&applyPaths){
      const applied=applyHeld(base.parent.content!,base.parent.held??[],applyPaths);
      if(!applied)throw new MarketError('이 판의 구성이 달라 보류한 변경을 적용할 수 없습니다.',409);
      const result=validateContent(k,applied.content,base.parent.content!);
      if(result.problems.length)throw new MarketError('적용한 내용이 검증을 통과하지 못했습니다: '+result.problems.slice(0,2).join(' '),422);
      ({content,fixes}=result);
      reverted=changeEntries(base.parent.content,content);
      held=labelHeld(content,applied.rest);
      used=base.parent.source;
    }else if(base&&revertPaths){
      const applied=applyEdits(base.parent.content!,{edits:revertPaths.map(path=>({path,value:valueAt(previous!,path)}))});
      if(!applied.merged)throw new MarketError('바로 앞 판과 구성이 달라 이 변경은 되돌릴 수 없습니다.',409);
      const result=validateContent(k,applied.merged,previous!);
      if(result.problems.length)throw new MarketError('되돌린 내용이 검증을 통과하지 못했습니다: '+result.problems.slice(0,2).join(' '),422);
      ({content,fixes}=result);
      reverted=changeEntries(base.parent.content,content);
      // 글자 대비 자동 보정 등으로 결과가 이 판과 같아지면 새 판을 만들지 않는다.
      if(!reverted.length)throw new MarketError('되돌려도 글자 대비 보정 때문에 바뀌는 값이 없습니다. 관련된 색을 함께 되돌려 주세요.',409);
      // 되돌리지 않은 자리의 보류 목록은 새 판에서도 적용할 수 있게 이어 둔다. 배열을 통째로 되돌리면 번호가 달라지므로 그 안의 것은 뺀다.
      const undone=revertPaths;
      held=labelHeld(content,(base.parent.held??[]).filter(h=>!undone.some(p=>h.path===p||h.path.startsWith(p+'[')||h.path.startsWith(p+'.')||p.startsWith(h.path+'[')||p.startsWith(h.path+'.'))&&valueAt(content,h.path)!==undefined));
      used=base.parent.source;
    }else if(base&&restyle){
      const from=base.parent.content!;
      ({content,fixes}=validateContent(k,{...from,design:nextDesign(k,from.design??{layout:layouts[k][0],tone:'light',face:'gothic',shape:'soft'})},from));
      reverted=changeEntries(from,content);
      held=labelHeld(content,base.parent.held??[]);
      used=base.parent.source;
    }else if(source==='draft'){
      ({content,fixes}=validateContent(k,draftContent(k,brief)));
    }else{
      const configured=(await listPersonalAIProviders(actor.id)).providers.filter(p=>p.configured).map(p=>p.id);
      if(!configured.length)throw new MarketError('연결된 AI가 없습니다. AI 비서의 API 설정에서 키를 연결하거나 ‘AI 없이 기본 초안’으로 만들어 주세요.',409);
      if(source!=='auto'&&!configured.includes(source))throw new MarketError('선택한 AI가 연결되어 있지 않습니다.',409);
      const order=source==='auto'?configured:[source,...configured.filter(p=>p!==source)];
      const plan:Plan=base
        ?{first:reviseMessages(k,brief,base.parent.content!,instruction),reviewBrief:brief+'\n수정 지시: '+instruction,current:base.parent.content!,instruction}
        :{first:createMessages(k,brief),reviewBrief:brief};
      made=await generate(actor.id,k,plan,order,clock,signal);
      ({content,fixes,held}=made);used=made.provider;
    }
    const review=made?.review??null;
    const html=renderCreation(k,content);
    const checks=checkHtml(k,html);
    if(fixes.length)checks.push({id:'fixed',label:fixes.join(' '),ok:true,fixed:true});
    if(made?.fallback)checks.push({id:'fallback',label:made.fallback==='time'?'제한 시간이 다 되어 더 고치지 않고 직전 결과를 썼습니다.'
      :made.fallback==='error'?'AI 수정 요청이 응답하지 않아 직전 결과를 썼습니다.':'AI 수정 요청 결과가 형식 검증을 통과하지 못해 직전 결과를 썼습니다.',ok:false,warn:true});
    if(!base&&!made)checks.push({id:'draft',label:'AI 없이 만든 초안입니다. 가격·배송·교환 안내 같은 값은 실제 정보로 고친 뒤 공유하세요.',ok:false,warn:true});
    if(base?.redrawn)checks.push({id:'redrawn',label:'예전에 만든 결과라 새 디자인 틀로 다시 그렸습니다.',ok:true,fixed:true});
    if(made)checks.push(...made.lint.map(f=>({id:'copy-'+f.id,label:f.flag,ok:false,warn:true as const})));
    if(made&&!made.lint.length)checks.push({id:'copy',label:base?'근거 없는 주장·상투 문구가 새로 생기지 않음':'요청에 적은 사실이 모두 들어감 · 근거 없는 주장·상투 문구 없음',ok:true});
    if(applyPaths)checks.push({id:'jev',label:'적용한 값은 추가 AI 검수를 하지 않았습니다.',ok:true,skipped:true});
    if(review&&'skipped' in review)checks.push({id:'jev',label:review.skipped,ok:true,skipped:true});
    else if(review&&!review.findings.length)checks.push({id:'jev',label:'Jev 검수 통과(과장·가짜 후기·사칭·개인정보 요구·요청 일치)',ok:true});
    else if(review)for(const f of review.findings)checks.push({id:'jev-'+f.id,label:'Jev 확인 필요 · '+f.flag,ok:false,warn:true});
    const rounds=made?.rounds??0;
    const failedChecks=checks.filter(check=>!check.ok&&!check.warn);
    if(failedChecks.length)return await finish({status:'failed',source:used,checks,rounds,error:'자체 검사를 통과하지 못했습니다: '+failedChecks.map(c=>c.label).join(', ')});
    const title=(content as {brand?:string;name?:string;headline?:string;title?:string});
    return await finish({status:'ready',source:used,html,cover:coverSvg(k,content),checks,rounds,error:'',title:title.brand??title.name??title.headline??title.title??createKinds[k],
      token:randomBytes(24).toString('base64url'),expiresAt:new Date(Date.now()+shareDays*86400_000).toISOString(),
      imagePrompt:(content as PosterContent).imagePrompt??'',videoPrompt:(content as MotionContent).videoPrompt??'',content,
      changes:(made?.changes??reverted??[]).map(c=>c.label),changePaths:(made?.changes??reverted??[]).map(c=>c.path),held});
  }catch(error){
    const message=error instanceof MarketError?error.message:'만들지 못했습니다. 잠시 후 다시 시도해 주세요.';
    await finish({status:'failed',error:message}).catch(()=>undefined);
    throw error instanceof MarketError?error:new MarketError(message,502);
  }
}

// 요청 다듬기: 저장하지 않는다. 고른 AI(자동이면 연결된 순서)로 한 번 만들고, 형식이 틀리면 한 번만 고치게 한다.
export async function refineBrief(actor:Actor,input:Record<string,unknown>,signal?:AbortSignal){
  const clock=startClock();
  if(!isCreateKind(input.kind))throw new MarketError('만들 종류를 선택해 주세요.');
  const brief=textValue(input.brief,'요청 내용',2000);
  if([...brief].length<4)throw new MarketError('다듬을 요청을 4자 이상 적어 주세요.');
  const source=input.source==='auto'||isPersonalAIProvider(input.source)?input.source:null;
  if(!source)throw new MarketError('요청 다듬기는 연결된 AI로만 할 수 있습니다. 만드는 방법에서 AI를 골라 주세요.',409);
  const configured=(await listPersonalAIProviders(actor.id)).providers.filter(p=>p.configured).map(p=>p.id);
  if(!configured.length)throw new MarketError('연결된 AI가 없습니다. AI 비서의 API 설정에서 키를 연결해 주세요.',409);
  if(source!=='auto'&&!configured.includes(source))throw new MarketError('선택한 AI가 연결되어 있지 않습니다.',409);
  const order=source==='auto'?configured:[source,...configured.filter(p=>p!==source)];
  const first=refineMessages(input.kind,brief);
  let lastError:unknown=null;
  for(const provider of order){
    try{
      let output=await ask(actor.id,provider,first,clock,signal);
      for(let round=1;;round++){
        const parsed=parseJson(output);
        const result=parsed?validateRefine(parsed):null;
        const problems=result?result.problems:['JSON 객체 하나만 출력해야 합니다.'];
        if(result&&!problems.length)return {...result.value,provider};
        if(round>1)throw new MarketError('AI가 다듬은 요청의 형식이 맞지 않습니다: '+problems.slice(0,2).join(' '),422);
        output=await ask(actor.id,provider,repairMessages(first,output,problems,false),clock,signal);
      }
    }catch(error){
      if(signal?.aborted)throw error;
      if(clock.left()<minCallMs)throw new OutOfTime();
      if(!(lastError instanceof MarketError&&lastError.status===422))lastError=error;
    }
  }
  throw lastError instanceof MarketError?lastError:new MarketError('요청을 다듬지 못했습니다. 잠시 후 다시 시도해 주세요.',502);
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
    "UPDATE nh_documents SET data=data||$3::jsonb||jsonb_build_object('version',$4::int+1),updated=clock_timestamp() WHERE "+owned+" AND data->>'version'=$4::text AND data->>'status'='ready' RETURNING "+summary+" AS data",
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
  // 만든 사람이 지금도 개인 업무 공간을 쓸 수 있을 때만 연다: 운영자이거나 승인 상태여야 한다.
  // 승인이 취소되면 바로 닫히고, 다시 승인되면 만료 전까지 다시 열린다(링크 자체는 지우지 않는다).
  const operators=[[process.env.OPERATOR_USER_ID,process.env.OPERATOR_EMAIL],[process.env.SECOND_OPERATOR_USER_ID,process.env.SECOND_OPERATOR_EMAIL]]
    .flatMap(([id,email])=>id&&email?.trim()?[id]:[]);
  const {rows}=await pool().query<{html:string;expires:string|null}>(
    "SELECT made.data->>'html' AS html,made.data->>'expiresAt' AS expires FROM nh_documents made WHERE made.workspace='live' AND made.kind='"+kind+"' AND made.data->>'token'=$1 AND made.data->>'status'='ready'"+
    " AND (made.data->>'ownerId'=ANY($2::text[]) OR EXISTS(SELECT 1 FROM nh_documents access WHERE access.workspace='live' AND access.kind='access' AND access.id=made.data->>'ownerId'"+
    " AND access.data->>'status'='approved' AND access.data->>'scope'='personal')) LIMIT 1",[token,operators]);
  const found=rows[0];
  if(!found?.expires||Date.parse(found.expires)<=Date.now())return null;
  return found.html;
}
