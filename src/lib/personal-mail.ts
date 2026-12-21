import {randomUUID} from 'node:crypto';
import {pool} from '@/server/postgres.cjs';
import {MarketError} from '@/lib/security';
import {canRunPersonalAutomation} from './personal-automation-access';
import {mailAccessToken, mailConnection} from './personal-mail-auth';
import {uuidPattern} from '@/server/personal-workspace.cjs';
import {workbenchProject} from './personal-workbench';

type MailStatus = 'draft' | 'scheduled' | 'sending' | 'sent' | 'review' | 'cancelled';
type MailDraft = {to: string; subject: string; body: string};
type MailItem = MailDraft & {
  id: string; ownerId: string; ownerEmail:string; version: number; status: MailStatus; createdAt: string; updatedAt: string;
  scheduledAt: string | null; connectionId: string | null; retryable?: boolean; sentAt?: string | null; reason?: string | null; messageId?: string | null;
  projectId?: string; copiedTo?: string | null;
};

const documentScope = "workspace='live' AND kind='personal-mail-item'";
const ownScope = documentScope + " AND id=$1 AND data->>'ownerId'=$2";
const changed = () => new MarketError('저장 내용이 바뀌었습니다. 새로고침 후 다시 시도해 주세요.', 409);
const iso = () => new Date().toISOString();

function itemID(value: unknown) {
  if (typeof value !== 'string' || !uuidPattern.test(value)) throw new MarketError('메일 항목을 확인해 주세요.');
  return value;
}

function cleanText(value: unknown, limit: number, label: string) {
  if (typeof value !== 'string' || value.length>limit || !value.trim() || value.includes('\0')) {
    throw new MarketError(label+'을 확인해 주세요.');
  }
  return value.trim();
}

export function mailDraft(input: Record<string,unknown>): MailDraft {
  const to = cleanText(input.to,254,'받는 주소');
  if (!/^[A-Za-z0-9.!#$%&'*+/?=^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(to) || to.includes('..')) {
    throw new MarketError('받는 사람은 이메일 주소 한 개를 입력해 주세요.');
  }
  const subject = cleanText(input.subject,160,'제목');
  if (/[\r\n]/.test(subject)) throw new MarketError('제목은 한 줄로 입력해 주세요.');
  return {to,subject,body:cleanText(input.body,16000,'내용')};
}

// AI-created drafts keep an owner-scoped project link so the assistant can continue work across menus.
// undefined keeps the stored link, null or '' removes it, a string must name a project the owner holds.
async function linkedProject(owner: string, value: unknown) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 100) throw new MarketError('연결할 프로젝트를 확인해 주세요.');
  return (await workbenchProject(owner, value)).id;
}

const visibleItem = ({ownerId,ownerEmail,connectionId,messageId,...item}:MailItem) => item;

export async function listPersonalMail(actor: string) {
  const db=pool();
  const rows=await db.query<{data:MailItem}>(
    "SELECT data FROM nh_documents WHERE "+documentScope+" AND id LIKE $1 AND data->>'ownerId'=$2 ORDER BY updated DESC,id LIMIT 200",
    [actor+':%',actor],
  );
  return rows.rows.map(r=>visibleItem(r.data));
}

async function getItem(actor: string, id: string) {
  const db=pool();
  const row=(await db.query<{data:MailItem}>('SELECT data FROM nh_documents WHERE '+ownScope,[actor+':'+id,actor])).rows[0];
  if(!row)throw new MarketError('메일 항목을 찾을 수 없습니다.',404);
  return row.data;
}

async function changeItem(previous:MailItem, patch:Partial<MailItem>){
  const next={...previous,...patch,version:previous.version+1,updatedAt:iso()};
  const db=pool();
  const saved=await db.query(
    "UPDATE nh_documents SET data=$3,updated=clock_timestamp() WHERE "+ownScope+" AND data->>'version'=$4",
    [previous.ownerId+':'+previous.id,previous.ownerId,JSON.stringify(next),String(previous.version)],
  );
  return saved.rowCount===1?next:null;
}

// 원본 정리와 새 초안 만들기를 한 문장으로 처리해 두 번 눌러도 초안은 하나만 생긴다.
async function copyDraft(previous:MailItem){
  const now=iso(),id=randomUUID(),{to,subject,body,ownerId,ownerEmail,projectId}=previous;
  const draft:MailItem={to,subject,body,...(projectId?{projectId}:{}),id,ownerId,ownerEmail,status:'draft',version:1,createdAt:now,updatedAt:now,scheduledAt:null,connectionId:null};
  const original:MailItem={...previous,status:'cancelled',retryable:false,scheduledAt:null,connectionId:null,copiedTo:id,
    reason:'발송되지 않은 것을 확인해 새 초안으로 복사했습니다.',version:previous.version+1,updatedAt:now};
  const db=pool();
  const saved=await db.query(
    "WITH closed AS (UPDATE nh_documents SET data=$3::jsonb,updated=clock_timestamp() WHERE "+ownScope+" AND data->>'version'=$4 RETURNING id) "+
    "INSERT INTO nh_documents(workspace,kind,id,data) SELECT 'live','personal-mail-item',$5::text,$6::jsonb FROM closed RETURNING id",
    [ownerId+':'+previous.id,ownerId,JSON.stringify(original),String(previous.version),ownerId+':'+id,JSON.stringify(draft)],
  );
  if(!saved.rows.length)throw changed();
  return draft;
}

export async function editPersonalMail(actor:string,input:Record<string,unknown>,ownerEmail:string){
  const action=input.action;
  if(action==='draft'&&!input.id){
    const project=await linkedProject(actor,input.projectId);
    const id=randomUUID(), now=iso();
    const item={...mailDraft(input),...(project?{projectId:project}:{}),id,ownerId:actor,ownerEmail,status:'draft' as const,version:1,createdAt:now,updatedAt:now,scheduledAt:null,connectionId:null};
    const db=pool();
    await db.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','personal-mail-item',$1,$2)",
      [actor+':'+id,JSON.stringify(item)]);
    return visibleItem(item);
  }
  if(action!=='draft'&&action!=='schedule'&&action!=='cancel'&&action!=='mark-sent'&&action!=='copy-draft')throw new MarketError('메일 작업을 확인해 주세요.');
  const previous=await getItem(actor,itemID(input.id));
  if(previous.version!==input.version)throw changed();
  // 새 초안으로 복사해 정리한 원본은 다시 보낼 수 없다. 같은 메일이 두 번 나가지 않게 한다.
  if(previous.copiedTo)throw new MarketError('새 초안으로 복사한 메일입니다. 새 초안에서 이어서 작업해 주세요.',409);
  // 결과를 알 수 없는 발송은 사용자가 보낸편지함을 확인한 뒤 직접 정리한다. 어느 쪽도 메일을 보내지 않는다.
  if((action==='mark-sent'||action==='copy-draft')&&!(previous.status==='review'&&previous.retryable!==true)){
    throw new MarketError('발송 결과를 확인해야 하는 메일에서만 사용할 수 있습니다.',409);
  }
  if(action==='copy-draft')return visibleItem(await copyDraft(previous));
  let patch:Partial<MailItem>;
  if(action==='draft'){
    if(!['draft','cancelled'].includes(previous.status))throw new MarketError('발송을 준비 중이거나 결과가 있는 메일은 복사해 새 초안으로 작성해 주세요.',409);
    const project=await linkedProject(actor,input.projectId);
    patch={...mailDraft(input),status:'draft',reason:null,scheduledAt:null,connectionId:null,...(project===undefined?{}:{projectId:project??undefined})};
  }else if(action==='mark-sent'){
    patch={status:'sent',retryable:false,sentAt:null,connectionId:null,reason:'보낸편지함에서 확인해 발송됨으로 표시했습니다.'};
  }else if(action==='schedule'){
    if(!['draft','cancelled'].includes(previous.status)&&!(previous.status==='review'&&previous.retryable===true))throw new MarketError('현재 상태에서 예약할 수 없습니다.',409);
    if(input.approved!==true)throw new MarketError('받는 주소, 제목, 본문과 발송 시각을 확인해 주세요.');
    const stamp=typeof input.at==='string'?Date.parse(input.at):NaN;
    if(!Number.isFinite(stamp)||stamp<=Date.now())throw new MarketError('앞으로의 발송 시각을 선택해 주세요.');
    const connection=await mailConnection(actor);
    if(!connection.connected||connection.paused||!connection.connectionId)throw new MarketError('Gmail을 연결하고 자동화를 켜 주세요.',409);
    patch={status:'scheduled',scheduledAt:new Date(stamp).toISOString(),connectionId:connection.connectionId,reason:null,retryable:false};
  }else{
    if(previous.status!=='scheduled')throw new MarketError('예약 중인 메일만 취소할 수 있습니다.',409);
    patch={status:'cancelled',scheduledAt:null,connectionId:null,reason:null};
  }
  const saved=await changeItem(previous,patch);
  if(!saved)throw changed();
  return visibleItem(saved);
}

function mimeSubject(subject:string){
  const parts=[];
  let part='';
  for(const char of subject){
    if(Buffer.byteLength(part+char)>42){parts.push(part);part='';}
    part+=char;
  }
  if(part)parts.push(part);
  return parts.map(value=>'=?UTF-8?B?'+Buffer.from(value).toString('base64')+'?=').join('\r\n ');
}

export function gmailRaw(item:MailDraft){
  const textLines=Buffer.from(item.body,'utf8').toString('base64').match(/.{1,76}/g)||[];
  const mime=[
    'To: '+item.to,'Subject: '+mimeSubject(item.subject),'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',...textLines,
  ].join('\r\n');
  return Buffer.from(mime,'utf8').toString('base64url');
}

type SenderOptions = {
  canRun?: (actor:string,email:string)=>Promise<boolean>;
  token?: (actor:string,id:string)=>Promise<string>;
  request?: typeof fetch;
  budgetMs?: number;
};

// 이보다 늦은 예약은 상황이 달라졌을 수 있어 보내지 않고 다시 승인받는다.
const lateLimit=2*60*60_000;
// Gmail이 요청을 받지 않았다고 분명히 답한 경우. 메일이 나가지 않았으므로 다시 승인해 예약할 수 있다.
const refusals:Record<number,string>={
  400:'Gmail이 메일을 받지 않아 발송하지 않았습니다. 받는 주소와 내용을 확인한 뒤 다시 승인해 주세요.',
  401:'Gmail 연결이 만료되어 발송하지 않았습니다. 다시 연결한 뒤 승인해 주세요.',
  403:'Gmail이 발송을 허용하지 않아 보내지 않았습니다. 연결 권한과 발송 한도를 확인한 뒤 다시 승인해 주세요.',
  429:'Gmail 발송 한도를 넘어 보내지 않았습니다. 잠시 뒤 다시 승인해 주세요.',
};

type SendTools = Required<Pick<SenderOptions,'canRun'|'token'|'request'>>;
type SendResult = {status:'sent';messageId:string}|{status:'review';retryable:boolean;reason:string};
async function transmit(item:MailItem,{canRun,token,request}:SendTools):Promise<SendResult>{
  let submitted=false;
  try{
    if(!item.connectionId||!await canRun(item.ownerId,item.ownerEmail))throw new Error('Access unavailable');
    const access=await token(item.ownerId,item.connectionId);
    if(!await canRun(item.ownerId,item.ownerEmail))throw new Error('Access unavailable');
    submitted=true;
    const response=await request('https://gmail.googleapis.com/gmail/v1/users/me/messages/send',{
      method:'POST',headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},
      body:JSON.stringify({raw:gmailRaw(item)}),signal:AbortSignal.timeout(12_000),redirect:'error',
    });
    if(Object.hasOwn(refusals,response.status))return {status:'review',retryable:true,reason:refusals[response.status]};
    if(!response.ok)throw new Error('Gmail send unconfirmed');
    const result=await response.json();
    if(typeof result.id!=='string'||!result.id)throw new Error('Gmail result unconfirmed');
    return {status:'sent',messageId:result.id.slice(0,160)};
  }catch{
    return {status:'review',retryable:!submitted,reason:submitted?'Gmail의 보낸편지함에서 발송 여부를 확인하세요.':'계정 승인 또는 Gmail 연결을 다시 확인하세요.'};
  }
}

// failed는 이번 실행에서 발송하지 못했거나 결과를 확인하지 못한 건수, late는 너무 늦어 다시 승인받기로 한 건수, pending은 시간이 다 되어 남긴 건수다.
export async function runPersonalMail({canRun=canRunPersonalAutomation,token=mailAccessToken,request=fetch,budgetMs=60_000}:SenderOptions={}){
  const db=pool(),started=Date.now(),deadline=started+budgetMs;
  const result={checked:0,sent:0,review:0,failed:0,late:0,pending:0};
  const overdue=await db.query<{data:MailItem}>(
    "SELECT data FROM nh_documents WHERE "+documentScope+" AND data->>'status'='sending' AND data->>'updatedAt'<$1 ORDER BY updated LIMIT 12",
    [new Date(started-15*60_000).toISOString()],
  );
  for(const {data:item} of overdue.rows){
    if(await changeItem(item,{status:'review',retryable:false,reason:'이전 발송 결과를 확인하세요.'})){result.review++;result.failed++;}
  }
  for(;;){
    // 사용자마다 가장 이른 예약을 한 통씩 돌아가며 처리해 한 사용자의 많은 예약이 다른 사용자를 막지 않는다.
    const due=await db.query<{data:MailItem;total:string|number}>(
      "SELECT data,count(*) OVER () AS total FROM nh_documents WHERE "+documentScope+" AND data->>'status'='scheduled' AND data->>'scheduledAt'<=$1 "+
      "ORDER BY row_number() OVER (PARTITION BY data->>'ownerId' ORDER BY data->>'scheduledAt',id),data->>'scheduledAt',id LIMIT 12",
      [iso()],
    );
    let moved=0;
    for(const [index,{data:item,total}] of due.rows.entries()){
      if(Date.now()>=deadline){result.pending=Number(total)-index;return result;}
      try{
        if(!(Date.now()-Date.parse(item.scheduledAt??'')<lateLimit)){
          if(await changeItem(item,{status:'review',retryable:true,reason:'예약 시각보다 2시간 넘게 늦어져 발송하지 않았습니다. 내용을 확인하고 다시 승인해 주세요.'})){moved++;result.review++;result.late++;}
          continue;
        }
        const claim=await changeItem(item,{status:'sending'});
        if(!claim)continue;
        moved++;
        result.checked++;
        const outcome=await transmit(claim,{canRun,token,request});
        if(outcome.status==='sent'){
          if(await changeItem(claim,{...outcome,sentAt:iso(),reason:null}))result.sent++;
        }else{
          result.failed++;
          if(await changeItem(claim,outcome))result.review++;
        }
      }catch{
        // 저장하지 못한 건은 ‘발송 중’으로 남아 15분 뒤 결과 확인으로 바뀐다. 다시 보내지 않는다.
        result.failed++;
      }
    }
    // 더 없거나, 다른 실행이 모두 가져갔으면 끝낸다.
    if(!moved)return result;
  }
}
