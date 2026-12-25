// 원클릭 만들기 문구 확인(추가 AI 호출 없음). 형식 검증을 통과한 결과에서 두 가지를 본다.
// 1) 요청에 적은 사실(상호·날짜·시간·금액·인원)이 결과에 빠지지 않았는가
// 2) 요청에 없는 근거를 만들어 내거나(경력·인증·실적·원산지) 어디에나 붙는 상투 문구를 쓰지 않았는가
// 걸리면 AI에 한 번만 고치게 하고, 그래도 남으면 공개를 막지 않고 '확인 필요'로 알린다.
import type {CreateContent} from '@/lib/personal-create-templates';

export type LintFinding = {id:string;flag:string;problem:string};
const plain = (value:string) => value.replace(/[\s,]+/g,'');

function gather(content:unknown,texts:string[]=[],numbers:number[]=[],key=''){
  // 그림·영상 생성용 영어 프롬프트는 손님에게 보이는 문구가 아니다.
  if(key==='imagePrompt'||key==='videoPrompt'||key==='palette'||key==='design')return {texts,numbers};
  if(typeof content==='string')texts.push(content);
  else if(typeof content==='number')numbers.push(content);
  else if(Array.isArray(content))content.forEach(row=>gather(row,texts,numbers));
  else if(content&&typeof content==='object')for(const [name,value] of Object.entries(content))gather(value,texts,numbers,name);
  return {texts,numbers};
}

// "5만원", "3만 5천원", "320,000원"을 숫자로 읽는다.
const money = /(?:(\d[\d,.]*)\s*만\s*)?(?:(\d[\d,.]*)\s*천\s*)?(\d[\d,]*)?\s*원/g;
function amounts(text:string){
  const found:{value:number;shown:string}[]=[];
  for(const m of text.matchAll(money)){
    if(!m[1]&&!m[2]&&!m[3])continue;
    const number=(value?:string)=>value?Number(value.replace(/,/g,'')):0;
    found.push({value:Math.round(number(m[1])*10_000+number(m[2])*1000+number(m[3])),shown:m[0].trim()});
  }
  return found;
}

export function missingFacts(brief:string,content:CreateContent):string[]{
  const {texts,numbers}=gather(content),all=texts.join('\n'),text=plain(all),lost:string[]=[];
  for(const m of brief.matchAll(/[‘“「『'"]([^’”」』'"\n]{2,30})[’”」』'"]/g))if(!text.includes(plain(m[1])))lost.push(m[1]);
  const shown=new Set([...numbers,...amounts(all).map(a=>a.value)]);
  for(const {value,shown:label} of amounts(brief))if(value&&!shown.has(value))lost.push(label);
  for(const m of brief.matchAll(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)){
    const [whole,month,day]=m;
    if(!text.includes(plain(whole))&&!(text.includes(month+'월')&&new RegExp('(?<!\\d)'+day+'일').test(text))&&!new RegExp('(?<!\\d)0?'+month+'[./]0?'+day+'(?!\\d)').test(text))lost.push(whole);
  }
  for(const m of brief.matchAll(/(?<!\d)(\d{1,2})\s*시(?!간)(?:\s*(\d{1,2})\s*분|\s*(반))?/g)){
    const hour=Number(m[1]),minute=m[3]?30:Number(m[2]??0),clock=new RegExp('(?<!\\d)(?:0?'+hour+'|'+(hour+12)+'):'+String(minute).padStart(2,'0'));
    const said=new RegExp('(?<!\\d)'+hour+'시'+(minute===30?'(?:30분|반)':minute?minute+'분':''));
    if(!said.test(text)&&!clock.test(text))lost.push(m[0].trim());
  }
  for(const m of brief.matchAll(/(?<!\d)\d{1,4}\s*(?:명|회|층|개월|주년)/g))if(!text.includes(plain(m[0])))lost.push(m[0]);
  return [...new Set(lost)].slice(0,6);
}

// 요청에 그 말이 없을 때만 문제로 본다. 첫 묶음은 사실 주장, 둘째는 상투 문구, 셋째는 제작자용 말.
const claims = [
  /국내\s*(?:최초|최고|유일)|세계\s*(?:최초|최고)|업계\s*(?:최초|최고|1위)|(?<!\d)1위|최고급|최고의|유일한/g,
  /100\s*%|(?:효과|만족|결과|수익|합격)[을를]?\s*보장|평생\s*보장/g,
  /누적\s*(?:고객|판매|회원|수강)|만족도\s*\d|재구매율|(?:고객|회원|수강생)\s*\d[\d,]*\s*명|\d[\d,]*\s*명(?:이|의)\s*(?:선택|이용|다녀)/g,
  /\d+\s*년\s*(?:전통|경력|노하우|넘게|동안|째)|\d+\s*대째|오랜\s*(?:전통|경력)/g,
  /HACCP|해썹|유기농|무농약|특허|수상\s*경력|인증\s*(?:받은|제품|마크)|식약처/gi,
  /국내산|국산|무첨가|무방부제|방부제\s*(?:없|를\s*넣지)|무항생제/g,
];
const cliches = /특별한\s*(?:순간|하루|경험|선물)|당신(?:만의|만을\s*위한)|새로운\s*기준|프리미엄\s*(?:경험|라이프)|일상에\s*(?:특별|스며|작은\s*행복)|잊지\s*못할|차별화된|최상의|품격\s*있는|합리적인\s*가격|믿을\s*수\s*있는\s*(?:서비스|품질)|원스톱/g;
const maker = /요청(?:하신|에\s*따라|\s*내용)|예시\s*(?:입니다|상품|문구)|(?:실제\s*)?정보로\s*바꿔|시안입니다/g;

function phrases(content:CreateContent,brief:string,pattern:RegExp){
  const asked=plain(brief).toLowerCase(),found=new Set<string>();
  for(const text of gather(content).texts)for(const m of text.matchAll(pattern))if(!asked.includes(plain(m[0]).toLowerCase()))found.add(m[0].trim());
  return [...found];
}

/** source: 요청(고쳐 만들기는 요청+지시). before가 있으면 새로 생긴 것만 본다. */
export function lintCopy(source:string,content:CreateContent,before?:CreateContent):LintFinding[]{
  const fresh=(patterns:RegExp[])=>{
    const old=before?new Set(patterns.flatMap(p=>phrases(before,source,p))):new Set<string>();
    return patterns.flatMap(p=>phrases(content,source,p)).filter(text=>!old.has(text)).slice(0,5);
  };
  const quote=(list:string[])=>list.map(text=>'‘'+text+'’').join(', '),findings:LintFinding[]=[];
  const lost=before?[]:missingFacts(source,content);
  if(lost.length)findings.push({id:'facts',flag:'요청에 적은 '+quote(lost)+'이(가) 결과에 보이지 않습니다',problem:'요청에 적힌 다음 사실이 결과에 없습니다. 알맞은 자리에 그대로 넣으세요: '+quote(lost)});
  const made=fresh(claims);
  if(made.length)findings.push({id:'claims',flag:'요청에 없는 주장 '+quote(made)+'이(가) 들어 있습니다',problem:'요청에 근거가 없는 주장입니다. 빼거나 요청에 있는 사실로 바꾸세요: '+quote(made)});
  const stale=fresh([cliches]);
  if(stale.length)findings.push({id:'cliche',flag:'어느 가게에나 붙는 표현 '+quote(stale)+'이(가) 있습니다',problem:'어느 가게에나 붙는 상투 표현입니다. 이 요청에만 맞는 구체적인 말로 바꾸세요: '+quote(stale)});
  const inside=fresh([maker]);
  if(inside.length)findings.push({id:'maker',flag:'손님에게 보이면 안 되는 제작용 말 '+quote(inside)+'이(가) 있습니다',problem:'손님에게 보이는 글에 제작자용 말이 있습니다. 손님에게 하는 말로 바꾸세요: '+quote(inside)});
  return findings;
}
