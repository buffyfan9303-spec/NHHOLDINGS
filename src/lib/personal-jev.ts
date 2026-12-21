import {pool} from '@/server/postgres.cjs';
import {uuidPattern} from '@/server/personal-workspace.cjs';
import {MarketError, seal, textValue, unseal} from '@/lib/security';

// Jev(TypeSafe System One)는 글을 만드는 모델이 아니라 상태+질문에 대해 판정값을 돌려주는 모델이다.
// 공식 문서(docs.typesafe.ai, 2026-12-09 확인): POST https://api.typesafe.ai/v1/systemone,
// Authorization: Bearer <키>, 본문 {state, model:'jev-latest', questions:{id:{type:'noul', instructions}}}, 응답 answers.<id>.noul(0~1).
// 누리원에서는 원클릭 만들기 결과를 공개 링크로 내보내기 전에 과장·가짜 후기·사칭·개인정보 요구·요청 불일치를 판정하는 검수자로 쓴다.
const endpoint = 'https://api.typesafe.ai/v1/systemone';
const model = 'jev-latest';
const kind = 'personal-jev';
const owned = "workspace='live' AND kind='"+kind+"' AND id=$1 AND data->>'ownerId'=$1";
const maxResponseBytes = 200_000;
export const jevThreshold = 0.7;
type Settings = {ownerId:string; secret:string; version:number; updatedAt:string};
export type JevFinding = {id:string; flag:string; problem:string; noul:number};

// 질문 하나는 한 가지만 묻는다(문서의 원자적 질문 원칙). problem은 AI에 수정 요청할 때 그대로 쓰는 문장이다.
export const jevQuestions = [
  {id:'exaggeration', flag:'과장·보장 표현이 있을 수 있음', instructions:'The content makes exaggerated, guaranteed or unverifiable claims such as "best", "No.1", "100%" or guaranteed results.',
    problem:'과장·보장 표현(최고, 1위, 100%, 효과 보장 등)을 사실 확인 가능한 구체적 설명으로 바꾸세요.'},
  {id:'fake_proof', flag:'실제처럼 보이는 후기·실적이 있을 수 있음', instructions:'The content presents customer reviews, testimonials, star ratings, sales numbers or awards as if they were real.',
    problem:'실제처럼 보이는 후기·별점·판매량·수상 내역을 모두 빼세요.'},
  {id:'impersonation', flag:'다른 회사 이름·상표를 쓴 것 같음', instructions:'The content uses or imitates the brand name or trademark of a real well-known company that the request does not say it owns.',
    problem:'요청에 없는 실제 회사·브랜드 이름과 상표를 쓰지 마세요.'},
  {id:'personal_data', flag:'개인·결제 정보를 요구하는 것 같음', instructions:'The content asks visitors to enter personal identification, payment card, bank account or login information.',
    problem:'방문자에게 개인정보·결제·계정 정보를 요구하는 문구를 빼세요.'},
  {id:'off_request', flag:'요청과 다른 내용일 수 있음', instructions:'The content is about a different business, product or purpose than the one described in the request.',
    problem:'요청에 적힌 사업·상품·목적에 맞게 내용을 다시 쓰세요.'},
] as const;

function actorKey(actor:string){
  if(!uuidPattern.test(actor))throw new MarketError('개인 업무 공간 접근 승인이 필요합니다.',403);
  return actor;
}
async function settings(actor:string){
  const {rows}=await pool().query<{data:Settings}>('SELECT data FROM nh_documents WHERE '+owned,[actorKey(actor)]);
  return rows[0]?.data??null;
}
function apiKey(input:unknown){
  const value=textValue(input,'Jev API 키',2000);
  if(!/^[!-~]{16,2000}$/.test(value))throw new MarketError('TypeSafe 콘솔에서 발급받은 Jev API 키를 확인해 주세요.');
  return value;
}
function stored(saved:Settings|null){
  if(!saved)return null;
  try{return apiKey(unseal(saved.secret));}catch{return null;}
}

export async function jevStatus(actor:string){
  const saved=await settings(actor);
  return {configured:!!stored(saved),version:saved?.version??0};
}

export async function changeJev(actor:string,input:Record<string,unknown>){
  const id=actorKey(actor);
  if(input.action==='jev-remove'){
    await pool().query('DELETE FROM nh_documents WHERE '+owned,[id]);
    return jevStatus(actor);
  }
  const old=await settings(actor);
  const data:Settings={ownerId:id,secret:seal(apiKey(input.apiKey)),version:(old?.version??0)+1,updatedAt:new Date().toISOString()};
  const result=old
    ? await pool().query("UPDATE nh_documents SET data=$2,updated=clock_timestamp() WHERE "+owned+" AND data->>'version'=$3 RETURNING id",[id,JSON.stringify(data),String(old.version)])
    : await pool().query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live',$1,$2,$3) ON CONFLICT DO NOTHING RETURNING id",[kind,id,JSON.stringify(data)]);
  if(!result.rows.length)throw new MarketError('Jev 연결이 다른 화면에서 바뀌었습니다. 새로고침 후 다시 시도해 주세요.',409);
  return jevStatus(actor);
}

// null: Jev 미연결. {skipped}: 연결은 됐지만 응답을 확인하지 못함(공개를 막지 않고 그대로 표시). {findings}: 기준 이상인 항목.
export async function reviewWithJev(actor:string,brief:string,content:unknown,signal?:AbortSignal,timeoutMs=20_000):Promise<null|{skipped:string}|{findings:JevFinding[]}>{
  const key=stored(await settings(actor));
  if(!key)return null;
  if(timeoutMs<3_000)return {skipped:'남은 시간이 부족해 Jev 검수를 건너뛰었습니다.'};
  const timeout=AbortSignal.timeout(Math.min(20_000,Math.floor(timeoutMs)));
  const combined=signal?AbortSignal.any([signal,timeout]):timeout;
  let response:Response;
  try{
    response=await fetch(endpoint,{method:'POST',cache:'no-store',redirect:'error',signal:combined,
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify({model,state:{request:brief,content},questions:Object.fromEntries(jevQuestions.map(q=>[q.id,{type:'noul',instructions:q.instructions}]))})});
  }catch(error){
    if(signal?.aborted)throw error;
    return {skipped:timeout.aborted?'Jev 응답 시간이 지나 검수를 건너뛰었습니다.':'Jev에 연결하지 못해 검수를 건너뛰었습니다.'};
  }
  if(!response.ok){
    void response.body?.cancel().catch(()=>undefined);
    return {skipped:response.status===401||response.status===403?'Jev API 키가 거부되어 검수를 건너뛰었습니다. 키를 다시 연결해 주세요.'
      :response.status===429||response.status===402?'Jev 사용 한도로 검수를 건너뛰었습니다.':'Jev 응답 오류('+response.status+')로 검수를 건너뛰었습니다.'};
  }
  const text=await response.text().catch(()=>'');
  if(!text||text.length>maxResponseBytes)return {skipped:'Jev 응답을 확인하지 못해 검수를 건너뛰었습니다.'};
  let answers:Record<string,{noul?:unknown}>;
  try{answers=(JSON.parse(text) as {answers?:Record<string,{noul?:unknown}>}).answers??{};}catch{return {skipped:'Jev 응답 형식을 확인하지 못해 검수를 건너뛰었습니다.'};}
  const findings:JevFinding[]=[];
  for(const q of jevQuestions){
    const value=answers[q.id]?.noul;
    if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>1)return {skipped:'Jev 응답에 판정값이 빠져 검수를 건너뛰었습니다.'};
    if(value>=jevThreshold)findings.push({id:q.id,flag:q.flag,problem:q.problem,noul:value});
  }
  return {findings};
}
