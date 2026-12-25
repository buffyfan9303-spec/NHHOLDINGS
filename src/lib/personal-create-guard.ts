// 고쳐 만들기 보호: 가격·배송·교환·날짜·연락처·상호처럼 손님에게 약속이 되는 값은 수정 지시가 직접 말한 경우에만 바꾼다.
// 지시에 없는 변경은 적용하지 않고 '보류한 변경'으로 돌려주며, 사용자가 화면에서 하나씩 또는 모두 적용한다(AI 재호출 없음).
import {isDeepStrictEqual} from 'node:util';
import type {CreateContent, CreateKind, PosterContent, ShopContent} from '@/lib/personal-create-templates';

// value가 있으면 그 값으로 바꾸고, remove면 배열에서 그 항목을 뺀다.
export type HeldEdit = {path:string;value?:unknown;remove?:true};
type Topic = 'price'|'shipping'|'shippingFee'|'returns'|'date'|'contact'|'brand'|'remove'|'structure';

const topics:Record<Topic,RegExp> = {
  price:/가격|금액|값(?!진)|할인|세일|저렴|싸게|(?<![가-힣])싼|비싸|비싼|인상|인하|\d[\d,.]*\s*[십백천만]*\s*원|[일이삼사오육칠팔구십백천만]*[십백천만]\s*원|\d\s*(?:%|퍼센트)/g,
  shipping:/배송|택배|출고|발송/g,
  shippingFee:/배송비|배송료|택배비|무료\s*배송|(?:배송|택배)[^,.\n]{0,12}(?:무료|\d\s*[천만]?\s*원|기준|이상)/g,
  returns:/교환|반품|환불/g,
  date:/날짜|시간|일시|일정|요일|기간|장소|하단|오전|오후|주말|평일|\d\s*(?:년|월|일|시|분)|\d{1,2}[:/]\d{1,2}/g,
  contact:/연락|문의|전화|이메일|메일|카톡|카카오톡|주소|위치/g,
  brand:/상호(?!\s*작용)|브랜드(?!\s*(?:색|컬러|느낌|분위기|톤|이미지))|(?:가게|회사|상점|업체|앱|서비스)\s*(?:이름|명)|(?<!(?:상품|제품|메뉴|탭|칸|분류|항목|단계|특징)들?의?\s*)이름|네이밍/g,
  remove:/빼|삭제|제거|없애|지워|지우|줄여|줄이|내려|\d\s*개만|개로/g,
  structure:/빼|삭제|제거|없애|지워|지우|줄여|줄이|추가|더해|더하|더\s*넣|넣어|늘려|늘리|개로|\d\s*개만|정리/g,
};
const kept = /그대로|유지|건드리지|바꾸지|변경하지|손대지|고치지|수정하지|제외|빼고|말고|놔두|놔둬|내버려/;

// "가격을 내려", "문구를 줄여"는 상품이 아니라 그 값이나 글을 두고 한 말이다. 조사가 없으면 바로 앞이거나 '좀·조금' 같은 말만 사이에 있을 때만 본다.
const attribute='(?:가격|금액|값|할인|배송비|배송료|택배비|기준|문구|문장|설명|소개|제목|글|글자|글씨|내용|안내|여백|간격|크기|색|색상|배경|그림자|사진|이미지|표시|배지|뱃지|버튼|질문|답변|이모지|느낌표)';
const aboutAttribute=new RegExp(attribute+'(?:[을를]\\s(?!.*(?:상품|제품|메뉴|품목|종류)).*|[은는도만]?\\s*(?:(?:좀|조금|더|살짝|많이|다|전부|모두|짧게)\\s*)*)$');

// "가격은 그대로 두고 색만 바꿔"처럼 말은 나왔지만 바꾸지 말라는 뜻이면 말한 것으로 치지 않는다.
export function mentions(instruction:string,topic:Topic){
  // "배송비 3천 원", "5만 원 이상 무료배송"의 금액은 상품 가격 지시가 아니다.
  const text=topic==='price'
    ?instruction.replace(/(?:배송비|배송료|택배비|무료\s*배송)[^,.\n]*?원/g,' ').replace(/[\d,십백천만]+\s*[십백천만]*\s*원\s*(?:이상|부터|넘)[^,.\n]*?배송/g,' ')
    :instruction;
  for(const match of text.matchAll(topics[topic])){
    // 뒤따르는 말은 이어지는 절 하나까지만 본다("가격은 낮추고 색은 그대로"의 '그대로'는 색 이야기다).
    const rest=text.slice(match.index+match[0].length);
    const clause=rest.match(/^[^,.;!\n]*?(?:(?:고|며|지만|되)(?=\s)|(?=[,.;!\n])|$)/)?.[0]??rest;
    if(topic==='remove'&&aboutAttribute.test(text.slice(0,match.index).split(/[,.;!\n]|(?:고|며|지만)\s/).at(-1)!))continue;
    const wantsRemoval=topic==='remove'||topic==='structure';
    if(!(wantsRemoval?/^\s*(?:지\s*말|하지\s*말|지\s*않)/.test(rest):kept.test(clause)))return true;
  }
  return false;
}

// 글 속에 박힌 약속(날짜·시간·금액·연락처). 있던 것이 사라지거나 다른 값으로 바뀌었는지 본다.
const facts:[Topic,RegExp][] = [
  ['price',/\d[\d,.]*\s*[십백천만]*\s*원|\d[\d.]*\s*%/g],
  ['date',/\d{1,4}\s*(?:년|월|일|시|분)(?!\d)|\d{1,2}:\d{2}|\d{1,2}[./]\d{1,2}(?!\d)|[월화수목금토일]요일/g],
  ['contact',/[\w.+-]+@[\w-]+\.[\w.-]+|0\d{1,2}[-.\s]?\d{3,4}[-.\s]?\d{4}|https?:\/\/\S+/g],
];
const plain = (value:string) => value.replace(/[\s,]+/g,'');
function lostFacts(before:string,after:string):Topic[]{
  const now=plain(after);
  return facts.filter(([,pattern])=>(before.match(pattern)??[]).some(fact=>!now.includes(plain(fact)))).map(([topic])=>topic);
}
const policyTopics = (text:string):Topic[] => [...(/배송|택배/.test(text)?['shipping' as const]:[]),...(/교환|반품|환불/.test(text)?['returns' as const]:[])];

// 상품을 콕 집은 가격 지시("첫 상품", 상품 이름)면 그 상품만 바꾼다. 집은 상품이 없으면 null(전체).
const ordinals = [/첫\s*(?:번째)?|1\s*번/,/두\s*번째|2\s*번/,/세\s*번째|3\s*번/,/네\s*번째|4\s*번/,/다섯\s*번째|5\s*번/,/여섯\s*번째|6\s*번/];
function priceTargets(instruction:string,products:ShopContent['products']):Set<number>|null{
  if(/전체|모든|모두|전부|일괄|각각|나머지|다른|상품들|가격대/.test(instruction))return null;
  const found=new Set<number>(),text=plain(instruction);
  const words=products.map(p=>p.name.split(/\s+/).filter(w=>[...w].length>1));
  products.forEach((product,i)=>{
    const own=words[i].filter(word=>!words.some((other,j)=>j!==i&&other.includes(word)));
    if(text.includes(plain(product.name))||own.some(word=>text.includes(plain(word))))found.add(i);
  });
  ordinals.forEach((pattern,i)=>{if(i<products.length&&new RegExp('(?:'+pattern.source+')\\s*(?:상품|제품|메뉴)').test(instruction))found.add(i);});
  if(/(?:마지막|맨\s*끝)\s*(?:상품|제품|메뉴)/.test(instruction))found.add(products.length-1);
  return found.size?found:null;
}

type Json = Record<string,unknown>;
// jsonb에서 읽은 내용은 키 순서가 달라지므로 문자열이 아니라 값으로 비교한다.
const same = (a:unknown,b:unknown) => isDeepStrictEqual(a,b);

/** before → after 가운데 지시에 없는 보호 변경을 되돌린 내용과, 보류한 변경 목록(content 기준 위치)을 돌려준다. */
export function holdUnasked(k:CreateKind,before:CreateContent,after:CreateContent,instruction:string):{content:CreateContent;held:HeldEdit[]}{
  const content=structuredClone(after) as unknown as Json,old=before as unknown as Json,held:HeldEdit[]=[];
  const said=new Map<Topic,boolean>();
  const allowed=(topic:Topic)=>{if(!said.has(topic))said.set(topic,mentions(instruction,topic));return said.get(topic)!;};
  // 새 값 자체가 지시에 적혀 있으면 직접 말한 변경이다.
  const quoted=(value:unknown)=>typeof value==='number'?value>=100&&new RegExp('(?<!\\d)'+value+'(?!\\d)').test(plain(instruction))
    :typeof value==='string'&&plain(value).length>1&&plain(instruction).includes(plain(value));
  const hold=(node:Json,key:string,was:unknown,path:string)=>{held.push({path,value:node[key]});node[key]=was;};
  const field=(key:string,topic:Topic)=>{if(!same(old[key],content[key])&&!allowed(topic)&&!quoted(content[key]))hold(content,key,old[key],key);};

  // 핵심 정보 표(일시·장소·가격·정원)는 손님과의 약속이다. 값이 달라졌는데 지시가 그런 이야기를 하지 않았으면 통째로 보류한다.
  const table=(key:string)=>{
    const was=(old[key]??[]) as {value?:string}[],now=(content[key]??[]) as {value?:string}[];
    if(same(was,now)||(['date','contact','price','structure'] as const).some(allowed))return;
    if(now.length===was.length&&now.every((row,i)=>same(row,was[i])||quoted(row.value)))return;
    hold(content,key,old[key],key);
  };

  if(k==='shop'){
    field('brand','brand');field('freeShippingOver','shippingFee');field('shippingFee','shippingFee');field('shippingNote','shipping');field('returnNote','returns');
    // 상품은 순서가 아니라 이름으로 맞춘다. 이름이 바뀐 상품은 같은 자리의 옛 상품으로 본다.
    const was=(before as ShopContent).products,now=(content as unknown as ShopContent).products;
    const used=new Set<number>();
    const match=now.map(p=>{const i=was.findIndex((q,j)=>!used.has(j)&&q.name===p.name);if(i>=0)used.add(i);return i;});
    match.forEach((m,i)=>{if(m<0&&was.length===now.length&&!used.has(i)){match[i]=i;used.add(i);}});
    const targets=priceTargets(instruction,was);
    // 말없이 빠진 상품은 원래 자리에 되살리고 '빼기'를 보류한다. 최대 개수를 넘으면 검증에서 걸려 AI가 다시 고친다.
    if(!allowed('remove'))was.forEach((product,j)=>{
      if(used.has(j))return;
      const at=Math.min(j,now.length);
      now.splice(at,0,structuredClone(product));match.splice(at,0,-2);
    });
    now.forEach((product,i)=>{
      if(match[i]===-2)held.push({path:'products['+i+']',remove:true});
      else if(match[i]>=0&&product.price!==was[match[i]].price&&!quoted(product.price)&&(!allowed('price')||targets&&!targets.has(match[i])))
        hold(product as unknown as Json,'price',was[match[i]].price,'products['+i+'].price');
    });
  }
  if(k==='landing'){field('brand','brand');field('contactNote','contact');table('facts');}
  if(k==='app')field('name','brand');
  if(k==='poster'){
    table('details');
    const footer=(content as unknown as PosterContent).footer;
    if(footer!==old.footer&&!allowed('date')&&!allowed('contact')&&!quoted(footer))hold(content,'footer',old.footer,'footer');
  }

  // 나머지 글: 적혀 있던 날짜·금액·연락처가 말없이 사라지거나 바뀐 경우, 배송·교환 문답이 바뀐 경우만 보류한다.
  const skip=new Set(['imagePrompt','videoPrompt','palette','brand','shippingNote','returnNote','contactNote','footer']);
  const walk=(a:unknown,b:unknown,parent:Json,key:string,path:string)=>{
    if(typeof a==='string'&&typeof b==='string'){
      if(a!==b&&lostFacts(a,b).some(topic=>!allowed(topic)))hold(parent,key,a,path);
      return;
    }
    if(Array.isArray(a)&&Array.isArray(b)){
      if(path==='products'){
        const was=(before as ShopContent).products;
        b.forEach((row,i)=>{const origin=was.find(p=>p.name===(row as Json).name)??(a.length===b.length?was[i]:undefined);if(origin)walk(origin,row,b as unknown as Json,String(i),path+'['+i+']');});
        return;
      }
      if(a.length!==b.length){
        if(!allowed('structure')&&lostFacts(JSON.stringify(a),JSON.stringify(b)).some(topic=>!allowed(topic)))hold(parent,key,a,path);
        else if(path==='faq'){
          const lost=a.filter(row=>!b.some(next=>same(row,next)));
          if(!allowed('structure')&&lost.some(row=>policyTopics(JSON.stringify(row)).some(topic=>!allowed(topic))))hold(parent,key,a,path);
        }
        return;
      }
      a.forEach((row,i)=>{
        if(path==='faq'&&!same(row,b[i])&&policyTopics(JSON.stringify([row,b[i]])).some(topic=>!allowed(topic)))hold(b as unknown as Json,String(i),row,path+'['+i+']');
        else walk(row,b[i],b as unknown as Json,String(i),path+'['+i+']');
      });
      return;
    }
    if(a&&b&&typeof a==='object'&&typeof b==='object')for(const name of Object.keys(b)){
      if(!path&&skip.has(name))continue;
      walk((a as Json)[name],(b as Json)[name],b as Json,name,path?path+'.'+name:name);
    }
  };
  walk(old,content,{},'','');
  return {content:content as unknown as CreateContent,held};
}

const parts = (path:string) => [...path.matchAll(/([A-Za-z]+)|\[(\d+)\]/g)].map(m=>m[1]??Number(m[2]));
/** 보류한 변경 가운데 고른 것만 적용한 내용과, 남은 보류 목록(새 내용 기준 위치)을 돌려준다. */
export function applyHeld(current:CreateContent,held:HeldEdit[],paths:string[]):{content:CreateContent;rest:HeldEdit[]}|null{
  const content=structuredClone(current),chosen=held.filter(h=>paths.includes(h.path));
  let rest=held.filter(h=>!paths.includes(h.path));
  // 값 바꾸기를 먼저, 항목 빼기는 뒤 번호부터 해서 남은 번호가 밀리지 않게 한다.
  const removals=chosen.filter(h=>h.remove).sort((a,b)=>Number(parts(b.path).at(-1))-Number(parts(a.path).at(-1)));
  for(const edit of [...chosen.filter(h=>!h.remove),...removals]){
    const steps=parts(edit.path),last=steps.pop();
    let node:unknown=content;
    for(const step of steps)node=node&&typeof node==='object'&&Object.hasOwn(node,step)?(node as Json)[step]:undefined;
    if(!node||typeof node!=='object'||last===undefined||!Object.hasOwn(node,last))return null;
    if(!edit.remove){(node as Json)[last]=structuredClone(edit.value);continue;}
    if(!Array.isArray(node)||typeof last!=='number')return null;
    node.splice(last,1);
    const prefix=edit.path.slice(0,edit.path.lastIndexOf('['));
    rest=rest.map(h=>{
      const m=h.path.startsWith(prefix+'[')?h.path.slice(prefix.length).match(/^\[(\d+)\](.*)$/):null;
      return m&&Number(m[1])>last?{...h,path:prefix+'['+(Number(m[1])-1)+']'+m[2]}:h;
    });
  }
  return {content,rest};
}
