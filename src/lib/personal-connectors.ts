import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {NextRequest, NextResponse} from 'next/server';
import type {PoolClient} from 'pg';
import {pool} from '@/server/postgres.cjs';
import {personalWorkspace, uuidPattern} from '@/server/personal-workspace.cjs';
import {editPersonalMail} from './personal-mail';
import {clip,sameMailTopic,senderAddress,type MailOrigin} from './personal-mail-accounts';
import {readWorkbenchProjects,workbenchProject} from './personal-workbench';
import {hash, MarketError, marketOrigin, seal, textValue, unseal} from './security';

const names = {calendar:'Google Calendar', gmail:'Gmail', analytics:'YouTube Analytics · GA4',
  kakao:'카카오톡', notion:'Notion', github:'GitHub'} as const;
type Provider = keyof typeof names;
type OAuthProvider = 'calendar'|'gmail'|'analytics'|'kakao';
type Input = Record<string,unknown>;
type App = {clientId:string;clientSecret:string};
type Token = {accessToken:string;refreshToken?:string;expiresAt?:number;resource?:string;connectionId:string};
// expiredAt은 Google이 갱신 토큰을 거절해 다시 연결해야 한다는 표시다. 토큰을 새로 저장하면 지워진다.
type Settings = {app?:string;token?:string;flow?:string;expiredAt?:string};
type WorkSource = {label:string;contact:string};
type Proposal = {id:string;taskId:string;taskVersion:number;title:string;start:string;end:string;connectionId:string;expiresAt:number;
  projectId?:string;source?:WorkSource;eventId?:string;origin?:'mail-rule';mail?:MailOrigin};
type Receipt = {eventId:string;confirmedAt:string;via:'created'|'found';link?:string};
type FailureCode = 'cancelled'|'permission'|'not-created'|'rejected'|'unreachable'|'unconfirmed'|'account-changed'|'dismissed';
// applied는 2026-11-24 계약(등록 완료)이다. state·receipt·failure는 같은 문서에 더한 값이며 예전 문서는 applied만으로 등록 완료로 읽는다.
type Approval = {proposal:Proposal;applied?:boolean;state?:'registered'|'uncertain'|'failed';createdAt?:string;approvedAt?:string;
  attempts?:number;receipt?:Receipt;failure?:{at:string;code:FailureCode};
  // claim은 외부 호출 중인 실행 하나만 결과를 적게 하는 선점 표시다. 도중에 멈추면 until 뒤에 ‘결과 모름’으로 남는다.
  claim?:{id:string;until:number};nextAttemptAt?:string;autoRetry?:boolean};
export type CalendarApprovalState = 'proposed'|'expired'|'registered'|'uncertain'|'failed';
const doc = "workspace='live' AND kind=$1 AND id=$2 AND data->>'ownerId'=$3";
const headers = {'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'};
const callbackPath = '/api/personal/connectors/oauth';
const cookieName = 'nh_personal_connect';
const enc = encodeURIComponent;
export const connectorCallback = () => marketOrigin()+callbackPath;
const integrationKind = 'personal-connectors';
const approvalKind = 'personal-calendar-approval';
const sourceKind = 'personal-work-source';
const googleScopes = {
  calendar:['https://www.googleapis.com/auth/calendar.freebusy','https://www.googleapis.com/auth/calendar.events.owned'],
  gmail:['https://www.googleapis.com/auth/gmail.readonly'],
  analytics:['https://www.googleapis.com/auth/yt-analytics.readonly','https://www.googleapis.com/auth/youtube.readonly','https://www.googleapis.com/auth/analytics.readonly'],
};
const needConnection = () => new MarketError('본인 서비스 계정을 연결해 주세요.',412);
const connectionChanged = () => new MarketError('연결이 바뀌었습니다. 화면을 새로고침해 주세요.',409);

async function document<T>(owner:string,id:string,kind=integrationKind) {
  return (await pool().query<{data:T}>('SELECT data FROM nh_documents WHERE '+doc,[kind,owner+':'+id,owner])).rows[0]?.data;
}

async function put(owner:string,id:string,data:Input,remove:string[]=[],kind=integrationKind) {
  await pool().query(
    "INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live',$1,$2,$3) " +
    "ON CONFLICT(workspace,kind,id) DO UPDATE SET data=(nh_documents.data - $4::text[]) || excluded.data,updated=clock_timestamp() WHERE nh_documents.data->>'ownerId'=$5",
    [kind,owner+':'+id,JSON.stringify({...data,ownerId:owner}),remove,owner]);
}

async function setToken(owner:string,provider:Provider,token:Token,field:string,value:string) {
  const result=await pool().query("UPDATE nh_documents SET data=jsonb_set(data - 'expiredAt','{token}',to_jsonb($6::text)),updated=clock_timestamp() WHERE "+doc+" AND data->>$4=$5",
    [integrationKind,owner+':'+provider,owner,field,value,seal(JSON.stringify(token))]);
  if(result.rowCount!==1) throw connectionChanged();
}

function providerOf(value:unknown):Provider {
  if(typeof value!=='string'||!Object.hasOwn(names,value)) throw new MarketError('연결할 서비스를 선택해 주세요.');
  return value as Provider;
}

function oauthProvider(provider:Provider):provider is OAuthProvider {
  return provider!=='notion'&&provider!=='github';
}

function credential<T>(input?:string):T {
  if(!input) throw needConnection();
  return JSON.parse(unseal(input)) as T;
}

async function upstream(url:string, options:RequestInit={}) {
  try {
    return await fetch(url,{...options,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)});
  } catch {
    throw new MarketError('서비스 응답이 지연됐습니다. 잠시 후 다시 시도해 주세요.',502);
  }
}

async function providerJSON<T>(url:string, token:string, options:RequestInit={}, answered?:(status:number)=>void) {
  const response=await upstream(url,{...options,headers:{Authorization:'Bearer '+token,Accept:'application/json',...options.headers}});
  answered?.(response.status);
  if(response.status===401||response.status===403) throw new MarketError('서비스 연결과 접근 권한을 확인해 주세요.',412);
  if(!response.ok) throw new MarketError('서비스에서 요청을 처리하지 못했습니다. 설정과 연결 대상을 확인해 주세요.',502);
  return await response.json() as T;
}

const post = (payload:unknown):RequestInit => ({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});

export async function connectorOverview(owner:string) {
  const records=await Promise.all(Object.keys(names).map(async id=>[id,await document<Settings>(owner,id)] as const));
  const [items,projects]=await Promise.all([personalWorkspace(owner).list(),readWorkbenchProjects(owner)]);
  return {projects:projects.map(({id,name})=>({id,name})),callback:connectorCallback(),services:records.map(([id,state])=>({id,label:names[id as Provider],connected:!!state?.token&&!state.expiredAt,expired:!!state?.token&&!!state.expiredAt,
    config:state?.app ? credential<App>(state.app).clientId : undefined})),
    tasks:items.filter(item=>item.kind==='task'&&!item.done).slice(0,100).map(({id,title})=>({id,title}))};
}

export async function calendarConnectionStatus(owner:string) {
  const settings=await document<Settings>(owner,'calendar');
  return {connected:!!settings?.token&&!settings.expiredAt,expired:!!settings?.token&&!!settings.expiredAt};
}

export function oauthSession(req:NextRequest) {
  const jwt=req.cookies.get('nh_access')?.value??'';
  try {
    if(jwt.length>20_000||!/^[-\w]+\.[-\w]+\.[-\w]+$/.test(jwt)) throw Error();
    const session=JSON.parse(Buffer.from(jwt.split('.')[1],'base64url').toString('utf8')).session_id;
    if(typeof session==='string'&&uuidPattern.test(session)) return hash(session.toLowerCase());
  } catch {}
  throw new MarketError('로그인 세션을 확인해 주세요.',403);
}

type Flow = {provider:OAuthProvider;state:string;verifier:string;session:string;deadline:number;appHash:string};
function flowCookie(req:NextRequest,maxAge:number) {
  return {httpOnly:true,sameSite:'lax' as const,secure:req.nextUrl.protocol==='https:',path:callbackPath,maxAge};
}

async function authorize(req:NextRequest,owner:string,provider:OAuthProvider,settings:Settings) {
  if(req.nextUrl.origin!==marketOrigin()) throw new MarketError('운영 누리원 주소에서 연결해 주세요.',403);
  const app=credential<App>(settings.app);
  const flow:Flow={provider,state:randomBytes(32).toString('base64url'),verifier:randomBytes(32).toString('base64url'),
    session:oauthSession(req),deadline:Date.now()+600_000,appHash:hash(settings.app!)};
  await put(owner,provider,{flow:hash(flow.state)});
  const kakao=provider==='kakao';
  const url=new URL(kakao?'https://kauth.kakao.com/oauth/authorize':'https://accounts.google.com/o/oauth2/v2/auth');
  url.search=new URLSearchParams({response_type:'code',client_id:app.clientId,redirect_uri:connectorCallback(),state:flow.state,
    ...(kakao?{scope:'talk_message'}:{scope:googleScopes[provider].join(' '),prompt:'consent select_account',access_type:'offline',
      code_challenge_method:'S256',code_challenge:createHash('sha256').update(flow.verifier).digest('base64url')})}).toString();
  const response=NextResponse.json({url:url.href},{headers});
  response.cookies.set(cookieName,seal(JSON.stringify({owner,...flow})),flowCookie(req,600));
  return response;
}

// 다시 연결해야만 풀리는 거절. 시간 초과·429·5xx 같은 일시 오류와 구분한다.
class ReconnectRequired extends MarketError {
  constructor() {super('서비스 연결이 만료됐습니다. 다시 연결해 주세요.',412);}
}
const reconnectErrors=new Set(['invalid_grant','invalid_client','unauthorized_client']);

async function tokenExchange(provider:OAuthProvider,app:App,fields:Record<string,string>,prior?:Token):Promise<Token> {
  const kakao=provider==='kakao';
  const response=await upstream(kakao?'https://kauth.kakao.com/oauth/token':'https://oauth2.googleapis.com/token',{
    method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({client_id:app.clientId,...(app.clientSecret?{client_secret:app.clientSecret}:{}),...fields})});
  const token=await response.json().catch(()=>null);
  if(response.status===429||response.status>=500||!token||typeof token!=='object') throw new MarketError('서비스 응답이 지연됐습니다. 잠시 후 다시 시도해 주세요.',502);
  if(!response.ok&&reconnectErrors.has(token.error)) throw new ReconnectRequired();
  const refresh=token.refresh_token??prior?.refreshToken;
  const required=kakao?['talk_message']:googleScopes[provider];
  const granted=typeof token.scope==='string'?token.scope.split(/\s+/):[];
  if(!response.ok||typeof token.access_token!=='string'||!token.access_token||typeof refresh!=='string'||
    !Number.isSafeInteger(token.expires_in)||token.expires_in<1||token.expires_in>86_400||
    (!prior||granted.length>0)&&!required.every(scope=>granted.includes(scope))) {
    throw new MarketError('서비스에서 승인한 권한을 확인해 주세요.',412);
  }
  return {accessToken:token.access_token,refreshToken:refresh,expiresAt:Date.now()+token.expires_in*1000,
    connectionId:prior?.connectionId??randomUUID()};
}

export async function finishConnector(req:NextRequest,owner:string) {
  const flow=credential<Flow&{owner:string}>(req.cookies.get(cookieName)?.value);
  const state=req.nextUrl.searchParams.get('state');
  const code=req.nextUrl.searchParams.get('code');
  if(!state||!code||state!==flow.state||flow.owner!==owner||flow.session!==oauthSession(req)||flow.deadline<Date.now()) throw connectionChanged();
  const settings=await document<Settings>(owner,flow.provider);
  if(!settings?.app||hash(settings.app)!==flow.appHash||settings.flow!==hash(state)) throw connectionChanged();
  const claimed=hash(randomBytes(32).toString('hex'));
  const affected=await pool().query("UPDATE nh_documents SET data=jsonb_set(data,'{flow}',to_jsonb($5::text)),updated=clock_timestamp() WHERE "+doc+" AND data->>'flow'=$4",
    [integrationKind,owner+':'+flow.provider,owner,settings.flow,claimed]);
  if(affected.rowCount!==1) throw connectionChanged();
  const token=await tokenExchange(flow.provider,credential<App>(settings.app),{
    grant_type:'authorization_code',code,redirect_uri:connectorCallback(),...(flow.provider==='kakao'?{}:{code_verifier:flow.verifier})});
  await setToken(owner,flow.provider,token,'flow',claimed);
  return flow.provider;
}

export function connectorRedirect(req:NextRequest,provider?:OAuthProvider) {
  const target=new URL('/personal#connector-workflow',marketOrigin());
  target.searchParams.set('connect',provider?'connected':'failed');
  if(provider) target.searchParams.set('provider',provider);
  const response=NextResponse.redirect(target);
  Object.entries(headers).forEach(([key,value])=>response.headers.set(key,value));
  response.cookies.set(cookieName,'',flowCookie(req,0));
  return response;
}

async function access(owner:string,provider:Provider) {
  const settings=await document<Settings>(owner,provider);
  const token=credential<Token>(settings?.token);
  if(settings?.expiredAt) throw new ReconnectRequired();
  if(!oauthProvider(provider)||(token.expiresAt??0)>Date.now()+30_000) return token;
  // 거절을 확인한 그 토큰이 아직 저장돼 있을 때만 표시한다. 그 사이 다시 연결했으면 건드리지 않는다.
  const expire=()=>pool().query("UPDATE nh_documents SET data=jsonb_set(data,'{expiredAt}',to_jsonb($5::text)),updated=clock_timestamp() WHERE "+doc+" AND data->>'token'=$4",
    [integrationKind,owner+':'+provider,owner,settings!.token,new Date().toISOString()]);
  if(!token.refreshToken) {await expire();throw new ReconnectRequired();}
  let fresh:Token;
  try {fresh=await tokenExchange(provider,credential<App>(settings?.app),{grant_type:'refresh_token',refresh_token:token.refreshToken},token);}
  catch(error) {
    if(error instanceof ReconnectRequired) await expire();
    throw error;
  }
  try {await setToken(owner,provider,fresh,'token',settings!.token!);}
  catch(error) {
    // 다른 요청이 먼저 갱신했으면 저장된 토큰을 쓴다. 그 사이 연결 자체가 바뀌었으면 그대로 거절한다.
    const current=await document<Settings>(owner,provider);
    const stored=current?.token&&!current.expiredAt?credential<Token>(current.token):undefined;
    if(!stored||stored.connectionId!==token.connectionId||(stored.expiresAt??0)<=Date.now()+30_000) throw error;
    return stored;
  }
  return fresh;
}

const notionRoot='https://api.notion.com/v1/blocks/';
const githubRoot='https://api.github.com/repos/';
const notionOptions={headers:{'Notion-Version':'2026-03-11'}};
async function connectToken(owner:string,provider:'notion'|'github',input:Input) {
  const token=textValue(input.token,'토큰',2000),resource=textValue(input.resource,'연결 대상',210);
  if(!/^[!-~]+$/.test(token)) throw new MarketError('서비스 토큰을 확인해 주세요.');
  if(provider==='notion'){
    if(!/^[0-9a-f]{32}$/i.test(resource)&&!uuidPattern.test(resource)) throw new MarketError('Notion 페이지 ID를 입력해 주세요.');
    await providerJSON('https://api.notion.com/v1/pages/'+enc(resource),token,notionOptions);
  }else{
    if(!/^[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}$/i.test(resource)||/\/(?:\.|\.\.)$/.test(resource)) throw new MarketError('GitHub 저장소를 owner/repo 형식으로 입력해 주세요.');
    await providerJSON(githubRoot+resource,token);
  }
  await put(owner,provider,{token:seal(JSON.stringify({accessToken:token,resource,connectionId:randomUUID()}))},['expiredAt']);
}

const gmailRoot='https://gmail.googleapis.com/gmail/v1/users/me/';
type Message = {id:string;labelIds?:string[];snippet?:string;payload?:{headers?:{name:string;value:string}[]}};
async function inboxLabel(token:string) {
  const data=await providerJSON<{labels?:{name:string;id:string}[]}>(gmailRoot+'labels',token);
  const label=data.labels?.find(row=>row.name==='누리원');
  if(!label) throw new MarketError('Gmail에서 ‘누리원’ 라벨을 만들고 가져올 메일에 붙여 주세요.',412);
  return label.id;
}

async function gmailMessage(token:string,id:unknown,label:string) {
  if(typeof id!=='string'||!/^[a-f\d]{8,64}$/i.test(id)) throw new MarketError('메일을 다시 선택해 주세요.');
  const query='?format=metadata&metadataHeaders=Subject&metadataHeaders=From';
  const row=await providerJSON<Message>(gmailRoot+'messages/'+id+query,token);
  if(!row.labelIds?.includes(label)||row.id!==id) throw new MarketError('누리원 라벨이 붙은 메일을 선택해 주세요.',404);
  const header=(name:string)=>row.payload?.headers?.find(item=>item.name.toLowerCase()===name.toLowerCase())?.value?.replace(/[\r\n\x00-\x1f]/g,' ').trim()||'';
  const from=clip(header('From'),300);
  const address=/<([^<>\s]+)>$/.exec(from)?.[1]??from;
  return {id,title:clip(header('Subject'),150)||'제목 없는 메일',from,
    address:/^[^@\s<>]+@[^@\s<>]+$/.test(address)?address:'',snippet:(row.snippet??'').slice(0,480)};
}

async function listInbox(token:string) {
  const label=await inboxLabel(token);
  const data=await providerJSON<{messages?:{id:string}[]}>(gmailRoot+'messages?maxResults=10&labelIds='+enc(label),token);
  return Promise.all((data.messages??[]).slice(0,10).map(row=>gmailMessage(token,row.id,label)));
}

export function stableId(key:string) {
  const value=hash(key).slice(0,32);
  return value.slice(0,8)+'-'+value.slice(8,12)+'-5'+value.slice(13,16)+'-a'+value.slice(17,20)+'-'+value.slice(20,32);
}

const calendarRoot='https://www.googleapis.com/calendar/v3/';
const seoulDay=(time:number)=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(time);
function calendarDay(input:unknown) {
  if(typeof input!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(input)) throw new MarketError('날짜를 입력해 주세요.');
  if(input<seoulDay(Date.now())||input>seoulDay(Date.now()+90*86400_000)) throw new MarketError('오늘부터 90일 이내의 날짜를 선택해 주세요.');
  const value=new Date(input+'T12:00:00+09:00');
  if(!Number.isFinite(+value)||seoulDay(+value)!==input) throw new MarketError('유효한 날짜를 선택해 주세요.');
  return input;
}

function taskDay(input:unknown) {
  if(typeof input!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(input)) throw new MarketError('기한 날짜를 확인해 주세요.');
  const value=new Date(input+'T12:00:00+09:00');
  if(!Number.isFinite(+value)||seoulDay(+value)!==input) throw new MarketError('유효한 기한 날짜를 선택해 주세요.');
  if(input<seoulDay(Date.now())||input>seoulDay(Date.now()+366*86400_000)) throw new MarketError('기한은 오늘부터 1년 이내로 선택해 주세요.');
  return input;
}

async function busy(token:string,timeMin:string,timeMax:string) {
  const response=await providerJSON<{calendars?:Record<string,{errors?:unknown[];busy?:{start:string;end:string}[]}>}>(
    calendarRoot+'freeBusy',token,post({timeMin,timeMax,items:[{id:'primary'}]}));
  const calendars=Object.values(response.calendars??{});
  const primary=calendars.length===1?calendars[0]:undefined;
  if(!primary||primary.errors?.length||!Array.isArray(primary.busy)) throw new MarketError('Google Calendar의 빈 시간을 확인하지 못했습니다.',502);
  return primary.busy;
}
const validId=(id:unknown):id is string=>typeof id==='string'&&uuidPattern.test(id);
const overlaps = (items:{start:string;end:string}[],start:number,end:number) =>
  items.some(item=> Date.parse(item.start)<end&&Date.parse(item.end)>start);

// 메일에서 만든 할 일의 연락·출처. 메일 본문·지시문은 저장하지 않으며 사용자가 확인·편집한 짧은 표시 문구만 보관한다.
async function workSource(owner:string,taskId:string):Promise<WorkSource|undefined> {
  const saved=await document<WorkSource>(owner,taskId,sourceKind);
  return saved?{label:String(saved.label??'').slice(0,200),contact:String(saved.contact??'').slice(0,200)}:undefined;
}

function approvalState(row:Approval,now=Date.now()):CalendarApprovalState {
  if(row.applied||row.state==='registered') return 'registered';
  if(row.state==='uncertain'||row.state==='failed') return row.state;
  return row.proposal.expiresAt<now||Date.parse(row.proposal.start)<=now?'expired':'proposed';
}

const failureText:Record<FailureCode,string>={
  cancelled:'Google Calendar에서 이 일정이 삭제된 상태입니다. 등록 완료로 처리하지 않았습니다. 새 일정 제안을 만들어 주세요.',
  permission:'Google Calendar 접근 권한을 확인하지 못해 등록하지 않았습니다. 연결을 확인한 뒤 다시 시도해 주세요.',
  'not-created':'Google Calendar에 등록되지 않은 것을 확인했습니다. 등록 완료로 처리하지 않았습니다.',
  rejected:'Google Calendar가 요청을 받지 않아 등록하지 않았습니다. 새 일정 제안을 만들어 주세요.',
  unreachable:'Google Calendar에 연결하지 못해 등록하지 않았습니다. 잠시 후 다시 시도해 주세요.',
  unconfirmed:'Google Calendar 등록 여부를 확인하지 못했습니다. 등록 완료로 처리하지 않았습니다. ‘등록 여부 다시 확인’으로 같은 일정을 다시 조회해 주세요.',
  'account-changed':'Google 연결이 바뀌어 처음 등록을 요청한 캘린더인지 확인하지 못했습니다. 지금 연결된 캘린더에는 이 일정이 없습니다. 처음 쓰던 Google 계정으로 다시 연결해 확인하거나, 그 캘린더에 일정이 없음을 직접 확인한 뒤 ‘등록 안 됨으로 정리’를 눌러 주세요.',
  dismissed:'사용자가 Google Calendar에 등록되지 않은 것을 확인해 정리했습니다. 새 일정을 제안할 수 있습니다.',
};
// 같은 제안으로 다시 시도할 수 있는 실패. 재시도도 같은 이벤트 ID를 먼저 조회하므로 일정이 두 번 생기지 않는다.
// cron이 스스로 다시 시도하는 일시 오류. 권한 거부·취소·사용자 정리는 자동으로 되살리지 않는다.
const maxAttempts=5, retryDelays=[5,15,60,240];
const transientFailure=(state:string|undefined,code:FailureCode|undefined)=>state==='failed'?code==='unreachable'||code==='not-created':state==='uncertain'&&code==='unconfirmed';
const nextAttempt=(attempts:number,now:number)=>attempts<maxAttempts?new Date(now+retryDelays[Math.min(attempts,retryDelays.length)-1]*60_000).toISOString():undefined;
const retryableFailure=(code:FailureCode)=>code==='permission'||code==='not-created'||code==='unreachable'||code==='unconfirmed';

function publicApproval(id:string,row:Approval,now=Date.now()) {
  const state=approvalState(row,now), plan=row.proposal;
  const code=state==='failed'||state==='uncertain'?row.failure?.code??'unconfirmed':null;
  const waiting=plan.origin==='mail-rule'&&row.autoRetry!==false&&transientFailure(row.state,row.failure?.code)&&(row.attempts??1)<maxAttempts&&Date.parse(plan.start)>now;
  // itemId는 이 등록과 짝인 누리원 일정(personal-item) ID다. 화면이 이미 등록한 일정인지 알 수 있다.
  return {id,itemId:state==='registered'?linkedItemId(row):null,taskId:plan.taskId,projectId:plan.projectId??null,title:plan.title,start:plan.start,end:plan.end,state,
    source:plan.source??null,createdAt:row.createdAt??null,approvedAt:row.approvedAt??null,
    receipt:state==='registered'?{confirmedAt:row.receipt?.confirmedAt??null,via:row.receipt?.via??null,link:row.receipt?.link??null}:null,
    failure:code?{code,message:failureText[code],at:row.failure?.at??null,
      ...(waiting&&row.nextAttemptAt?{autoRetryAt:row.nextAttemptAt}:{}),
      retryable:retryableFailure(code)&&plan.expiresAt>=now&&Date.parse(plan.start)>now||state==='uncertain'}:null};
}
const linkedItemId=(row:Approval)=>row.receipt?.eventId?stableId('linked-calendar:'+row.receipt.eventId):null;
export type CalendarApproval = ReturnType<typeof publicApproval>;

// 본인 계정의 일정 제안·승인·등록·실패 기록. 주간 리뷰는 프로젝트와 주(한국 시간)를 넘겨 그 범위만 읽는다.
// 결과를 모르는 등록은 같은 할 일의 새 제안을 막으므로 최신 등록에 밀려 보이지 않게 되지 않도록 맨 앞에 둔다.
export async function calendarApprovals(owner:string,filter:{projectId?:string;from?:string;until?:string;limit?:number}={}) {
  const {rows}=await pool().query<{id:string;data:Approval}>(
    "SELECT id,data FROM nh_documents WHERE workspace='live' AND kind=$1 AND id LIKE $2||':%' AND data->>'ownerId'=$2 ORDER BY (data->>'state'='uncertain') IS TRUE DESC,updated DESC,id LIMIT 200",
    [approvalKind,owner]);
  const inWindow=(value?:string|null)=>{
    if(!value||!Number.isFinite(Date.parse(value))) return false;
    const day=seoulDay(Date.parse(value));
    return day>=filter.from!&&day<=filter.until!;
  };
  return rows.filter(({data})=>data?.proposal&&(!filter.projectId||data.proposal.projectId===filter.projectId)&&
    (!filter.from||!filter.until||inWindow(data.proposal.start)||inWindow(data.createdAt)||inWindow(data.approvedAt)))
    .slice(0,filter.limit??50).map(({id,data})=>publicApproval(id.slice(owner.length+1),data));
}

// Google Calendar에 등록한 누리원 일정의 실제 시작·끝과 링크. 구독 달력의 길이와 ‘이미 등록됨’ 표시에 쓴다.
export async function linkedCalendarItems(owner:string,from='') {
  const {rows}=await pool().query<{data:Approval}>(
    "SELECT data FROM nh_documents WHERE workspace='live' AND kind=$1 AND id LIKE $2||':%' AND data->>'ownerId'=$2 AND data->'receipt'->>'eventId' IS NOT NULL "+
    "AND data->'proposal'->>'end'>=$3 ORDER BY updated DESC,id LIMIT 2000",[approvalKind,owner,from]);
  return rows.map(({data})=>({itemId:linkedItemId(data)!,start:data.proposal.start,end:data.proposal.end,link:data.receipt?.link??null}));
}

// 등록 여부를 모르는 이전 승인이 남아 있으면 같은 할 일로 새 제안을 만들지 않는다. 연결(connectionId)이 바뀌어도 owner+할 일 기준으로 막는다.
// 등록 완료·실패로 닫힌 승인은 막지 않는다(정상적인 일정 재계획).
type Queryable = {query:(text:string,values?:unknown[])=>Promise<{rows:unknown[]}>};
async function assertNoOpenApproval(db:Queryable,owner:string,taskId:string,except?:string) {
  const open=await db.query(
    "SELECT 1 FROM nh_documents WHERE workspace='live' AND kind=$1 AND id LIKE $2||':%' AND data->>'ownerId'=$2 "+
    "AND data->>'state'='uncertain' AND data->'proposal'->>'taskId'=$3 AND id<>$4 LIMIT 1",
    [approvalKind,owner,taskId,owner+':'+(except??'')]);
  if(open.rows.length) throw new MarketError('이 할 일의 이전 일정 등록 결과를 먼저 확인해 주세요. 일정 등록 내역에서 ‘등록 여부 다시 확인’을 누르세요.',409);
}

async function propose(owner:string,token:Token,input:Input) {
  const day=calendarDay(input.date), workspace=personalWorkspace(owner);
  const all=await workspace.list();
  const task=all.find(item=>item.id===input.taskId&&item.kind==='task'&&!item.done);
  if(!task) throw new MarketError('미완료 할 일을 선택해 주세요.');
  await assertNoOpenApproval(pool(),owner,task.id);
  const from=Date.parse(day+'T09:00:00+09:00'),until=Date.parse(day+'T18:00:00+09:00'),slot=30*60_000;
  const occupied=await busy(token.accessToken,new Date(from).toISOString(),new Date(until).toISOString());
  for(const item of all) {
    const time=item.kind==='schedule'&&item.dueOn===day?item.dueTime:item.focusOn===day&&!item.done?item.focusTime:null;
    if(item.kind==='schedule'&&item.dueOn===day&&!item.dueTime) throw new MarketError('선택한 날에 누리원 종일 일정이 있습니다.',409);
    if(time) {
      const start=new Date(day+'T'+time+':00+09:00');
      occupied.push({start:start.toISOString(),end:new Date(+start+slot).toISOString()});
    }
  }
  const source=await workSource(owner,task.id);
  for(let time=from;time+slot<=until;time+=slot) {
    if(time<Date.now()||overlaps(occupied,time,time+slot)) continue;
    const proposal:Proposal={id:randomUUID(),taskId:task.id,taskVersion:task.version,title:task.title,start:new Date(time).toISOString(),
      end:new Date(time+slot).toISOString(),connectionId:token.connectionId,expiresAt:Date.now()+900_000,
      ...(task.projectId?{projectId:task.projectId}:{}),...(source?{source}:{})};
    // 승인과 같은 owner 잠금 안에서 다시 확인하고 저장한다. 진행 중인 승인이 끝나 상태를 남기기 전에 새 제안이 끼어들지 못한다.
    const client=await pool().connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['connector-calendar:'+owner]);
      await assertNoOpenApproval(client,owner,task.id);
      await client.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live',$1,$2,$3)",
        [approvalKind,owner+':'+proposal.id,JSON.stringify({proposal,createdAt:new Date().toISOString(),ownerId:owner})]);
      await client.query('COMMIT');
    } catch(error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {client.release();}
    return {proposal:{id:proposal.id,title:proposal.title,start:proposal.start,end:proposal.end,expiresAt:proposal.expiresAt,source:source??null}};
  }
  throw new MarketError('선택한 날 오전 9시부터 오후 6시 사이에 빈 30분이 없습니다.',409);
}

type Lookup = {status:'found';link?:string}|{status:'absent'|'cancelled'|'denied'|'unknown'};
const calendarLink=(value:unknown)=>{
  try {
    const url=new URL(String(value));
    return url.protocol==='https:'&&/(^|\.)google\.com$/.test(url.hostname)&&!url.username&&!url.password&&url.href.length<=600?url.href:undefined;
  } catch {return undefined;}
};

// 403은 권한 거부와 사용량 제한이 함께 쓴다. 이유가 분명히 사용량 제한일 때만 일시 오류로 본다.
async function rateLimited(response:Response) {
  if(response.status!==403) return false;
  const body=await response.json().catch(()=>null) as {error?:{errors?:{reason?:unknown}[]}}|null;
  const reasons=Array.isArray(body?.error?.errors)?body.error.errors.map(item=>item?.reason):[];
  return reasons.length>0&&reasons.every(reason=>reason==='rateLimitExceeded'||reason==='userRateLimitExceeded'||reason==='quotaExceeded');
}

// 누리원이 정한 이벤트 ID로만 조회한다. 응답을 읽지 못하면 있다고도 없다고도 하지 않는다.
async function lookupEvent(target:string,event:string,accessToken:string):Promise<Lookup> {
  let response:Response;
  try {response=await upstream(target+'/'+event,{headers:{Authorization:'Bearer '+accessToken,Accept:'application/json'}});}
  catch {return {status:'unknown'};}
  if(response.status===404||response.status===410) return {status:'absent'};
  if(response.status===401||response.status===403) return {status:await rateLimited(response)?'unknown':'denied'};
  if(!response.ok) return {status:'unknown'};
  const body=await response.json().catch(()=>null) as {id?:unknown;status?:unknown;htmlLink?:unknown}|null;
  if(!body||body.id!==event) return {status:'unknown'};
  return body.status==='cancelled'?{status:'cancelled'}:{status:'found',link:calendarLink(body.htmlLink)};
}

type CreateResult = {state:'registered';via:Receipt['via'];link?:string}|{state:'failed'|'uncertain';code:FailureCode};
function settle(found:Lookup,absent:FailureCode):CreateResult {
  if(found.status==='found') return {state:'registered',via:'found',link:found.link};
  if(found.status==='cancelled') return {state:'failed',code:'cancelled'};
  if(found.status==='absent') return {state:'failed',code:absent};
  return {state:'uncertain',code:'unconfirmed'};
}

async function createEvent(target:string,event:string,accessToken:string,plan:Proposal):Promise<CreateResult> {
  const description=clip(['누리원에서 승인한 일정',plan.source?.label?'출처: '+plan.source.label:'',plan.source?.contact?'연락: '+plan.source.contact:'']
    .filter(Boolean).join('\n'),600);
  let response:Response;
  const verify=async()=>settle(await lookupEvent(target,event,accessToken),'not-created');
  try {
    response=await upstream(target+'?sendUpdates=none',{...post({id:event,summary:plan.title,description,start:{dateTime:plan.start},end:{dateTime:plan.end}}),
      headers:{Authorization:'Bearer '+accessToken,Accept:'application/json','Content-Type':'application/json'}});
  } catch {
    // 요청이 Google에 닿았는지 알 수 없다. 같은 ID로 조회한 결과만 믿는다.
    return verify();
  }
  if(response.status===401||response.status===403) return {state:'failed',code:await rateLimited(response)?'unreachable':'permission'};
  if(response.status===409) {
    // 409는 같은 ID가 이미 쓰였다는 뜻이다. 조회에서 못 찾아도 ‘등록 안 됨’으로 단정하지 않는다.
    const found=await lookupEvent(target,event,accessToken);
    return found.status==='absent'?{state:'uncertain',code:'unconfirmed'}:settle(found,'unconfirmed');
  }
  if(response.status>=400&&response.status<500&&response.status!==408) return {state:'failed',code:response.status===429?'unreachable':'rejected'};
  if(!response.ok) return verify();
  const body=await response.json().catch(()=>null) as {id?:unknown;status?:unknown;htmlLink?:unknown}|null;
  if(body?.id===event&&body.status!=='cancelled') return {state:'registered',via:'created',link:calendarLink(body.htmlLink)};
  return verify();
}

const eventsUrl=calendarRoot+'calendars/primary/events';
const claimMs=60_000;
const ownClaim=doc+" AND data->'claim'->>'id'=$4";
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

// DB 작업만 하는 짧은 owner 잠금. 풀은 인스턴스당 연결이 하나라서 이 안에서 외부 호출을 하지 않는다.
async function ownerLocked<T>(owner:string,work:(client:PoolClient)=>Promise<T>) {
  const client=await pool().connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['connector-calendar:'+owner]);
    const value=await work(client);
    await client.query('COMMIT');
    return value;
  } catch(error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {client.release();}
}

// 선점한 실행만 결과를 적는다. 등록을 확인했으면 짝이 되는 누리원 일정도 같은 트랜잭션에서 한 번만 만든다.
async function settleClaim(owner:string,id:string,claim:string,next:Approval) {
  const {claim:_claim,...row}=next;
  return ownerLocked(owner,async client=>{
    const saved=await client.query('UPDATE nh_documents SET data=$5::jsonb,updated=clock_timestamp() WHERE '+ownClaim+' RETURNING id',
      [approvalKind,owner+':'+id,owner,claim,JSON.stringify({...row,ownerId:owner})]);
    if(saved.rows.length!==1) return false;
    const event=row.state==='registered'?row.receipt?.eventId:undefined;
    if(event) {
      const plan=row.proposal,stamp=new Date(plan.start),now=row.receipt!.confirmedAt;
      const dueTime=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(stamp);
      const detail=[plan.origin==='mail-rule'?'Gmail 규칙으로 자동 등록한 일정':'Google Calendar에서 승인해 등록한 일정',
        plan.source?.label?'출처: '+plan.source.label:'',plan.source?.contact?'연락: '+plan.source.contact:''].filter(Boolean).join('\n');
      await client.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','personal-item',$1,$2) ON CONFLICT DO NOTHING",
        [owner+':'+stableId('linked-calendar:'+event),JSON.stringify({ownerId:owner,kind:'schedule',title:plan.title,detail,
          dueOn:seoulDay(+stamp),dueTime,done:false,projectId:plan.projectId,createdAt:now,updatedAt:now,version:1})]);
    }
    return true;
  });
}

function outcome(result:CreateResult,event:string):Partial<Approval> {
  const at=new Date().toISOString();
  return result.state==='registered'
    ?{applied:true,state:'registered',receipt:{eventId:event,confirmedAt:at,via:result.via,...(result.link?{link:result.link}:{})}}
    :{state:result.state,failure:{at,code:result.code}};
}

// 시도 한 번의 결과를 기록 모양으로 만든다. 메일 규칙의 일시 오류에는 다음 자동 시도 시각을 붙인다.
function attempted(saved:Approval,next:Partial<Approval>,now=Date.now()):Approval {
  const attempts=(saved.attempts??0)+1;
  const row:Approval={...saved,approvedAt:saved.approvedAt??new Date(now).toISOString(),attempts,...next};
  delete row.nextAttemptAt;
  if(row.state==='registered') delete row.failure;
  const at=row.proposal.origin==='mail-rule'&&row.proposal.mail&&row.autoRetry!==false&&transientFailure(row.state,row.failure?.code)?nextAttempt(attempts,now):undefined;
  return at?{...row,nextAttemptAt:at}:row;
}

async function approve(owner:string,token:Token,input:Input) {
  if(!validId(input.proposalId)) throw new MarketError('일정 제안을 먼저 확인해 주세요.');
  const id=input.proposalId, key=[approvalKind,owner+':'+id,owner];
  const done=(row:Approval)=>({...publicApproval(id,row),saved:approvalState(row)==='registered'});
  const read=async(db:Queryable)=>(await db.query('SELECT data FROM nh_documents WHERE '+doc,key)).rows[0] as {data:Approval}|undefined;
  const sameConnection=async(db:Queryable)=>{
    const current=(await db.query('SELECT data FROM nh_documents WHERE '+doc,[integrationKind,owner+':calendar',owner])).rows[0] as {data:Settings}|undefined;
    if(credential<Token>(current?.data.token).connectionId!==token.connectionId) throw connectionChanged();
  };
  // 1) 짧은 잠금 안에서 확인하고 ‘결과 모름’으로 선점한 뒤 연결을 놓는다. 이 사용자의 다른 승인이 Google을 부르는 중이면 끝날 때까지 기다린다.
  const claim=randomUUID(), deadline=Date.now()+45_000;
  let begun:{saved:Approval;prior:CalendarApprovalState;reconnected:boolean}|undefined;
  while(!begun) {
    const step=await ownerLocked(owner,async client=>{
      await sameConnection(client);
      const found=(await read(client))?.data;
      if(!found?.proposal) throw new MarketError('이 계정의 일정 제안을 확인해 주세요.',404);
      const {claim:held,...saved}=found;
      const prior=approvalState(saved);
      // 연결이 바뀐 뒤에는 결과를 모르는 승인을 ‘조회만’ 허용한다. 새로 만들지 않는다.
      let reconnected=saved.proposal.connectionId!==token.connectionId;
      if(reconnected&&saved.proposal.origin==='mail-rule'&&prior==='failed') {
        // 메일 규칙 일정은 다시 제안할 수 없다. 등록되지 않은 것이 확인된 실패만 지금 연결된 캘린더로 다시 시도한다.
        saved.proposal={...saved.proposal,connectionId:token.connectionId};
        reconnected=false;
      }
      if(reconnected&&prior!=='uncertain'&&prior!=='registered') throw new MarketError('이 계정의 일정 제안을 확인해 주세요.',404);
      // 이미 등록을 확인한 제안은 외부 호출 없이 같은 영수증을 돌려준다.
      if(prior==='registered') return {result:done(saved)};
      const now=Date.now();
      if((held?.until??0)>now) return {wait:true};
      const other=await client.query("SELECT 1 FROM nh_documents WHERE workspace='live' AND kind=$1 AND id LIKE $2||':%' AND data->>'ownerId'=$2 "+
        "AND coalesce(data->'proposal'->>'origin','')<>'mail-rule' AND (data->'claim'->>'until')::bigint>$3 LIMIT 1",[approvalKind,owner,now]);
      if(other.rows.length) return {wait:true};
      const write=(row:Approval)=>client.query('UPDATE nh_documents SET data=$4::jsonb,updated=clock_timestamp() WHERE '+doc,[...key,JSON.stringify({...row,ownerId:owner})]);
      // 사용자가 직접 ‘등록 안 됨’을 확인한 경우에만 외부 호출 없이 닫는다. 결과를 모르는 승인에만 허용한다.
      if(input.resolve==='not-created') {
        if(prior!=='uncertain') throw new MarketError('정리할 수 있는 일정 등록 기록이 아닙니다.',409);
        const row=attempted(saved,{state:'failed',failure:{at:new Date(now).toISOString(),code:'dismissed'}});
        await write(row);
        return {result:done(row)};
      }
      await write({...saved,state:'uncertain',failure:{at:new Date(now).toISOString(),code:'unconfirmed'},claim:{id:claim,until:now+claimMs}});
      return {begun:{saved,prior,reconnected}};
    });
    if(step.result) return step.result;
    begun=step.begun;
    if(!begun) {
      if(Date.now()>deadline) throw new MarketError('다른 일정 등록을 처리하고 있습니다. 잠시 후 다시 시도해 주세요.',409);
      await pause(200);
    }
  }
  const {saved,prior,reconnected}=begun, plan=saved.proposal;
  // 메일 규칙이 만든 기록은 처음 정한 결정적 이벤트 ID로 다시 조회한다.
  const event=plan.eventId??hash(owner+':'+plan.taskId+':'+plan.start).slice(0,48);
  const finish=async(next:Partial<Approval>)=>{
    const row=attempted(saved,next);
    if(await settleClaim(owner,id,claim,row)) return done(row);
    // 선점 시간이 지나 다른 실행이 맡았다. 그 실행이 적은 상태가 정본이다.
    const current=(await read(pool()))?.data;
    if(!current) throw connectionChanged();
    return done(current);
  };
  const fail=(state:'failed'|'uncertain',code:FailureCode)=>finish({state,failure:{at:new Date().toISOString(),code}});
  // 같은 할 일의 다른 승인이 결과 불명이거나, 이 제안을 만든 뒤 다른 제안이 이미 등록됐으면 새로 만들지 않는다.
  const check=async()=>{
    if(plan.expiresAt<Date.now()||Date.parse(plan.start)<=Date.now()) throw new MarketError('일정 제안이 만료됐습니다. 빈 시간을 다시 찾으세요.',409);
    // 메일 규칙 일정은 짝이 되는 할 일이 없다. 할 일·빈 시간 검사는 사용자가 할 일로 만든 제안에만 한다.
    if(plan.origin==='mail-rule') return;
    const task=(await pool().query<{data:{kind:string;done:boolean;version:number}}>('SELECT data FROM nh_documents WHERE '+doc,['personal-item',owner+':'+plan.taskId,owner])).rows[0]?.data;
    if(!task||task.kind!=='task'||task.done||task.version!==plan.taskVersion) throw new MarketError('할 일이 변경됐습니다. 일정을 다시 제안해 주세요.',409);
    await assertNoOpenApproval(pool(),owner,plan.taskId,id);
    const newer=await pool().query(
      "SELECT 1 FROM nh_documents WHERE workspace='live' AND kind=$1 AND id LIKE $2||':%' AND data->>'ownerId'=$2 AND id<>$3 "+
      "AND data->'proposal'->>'taskId'=$4 AND (data->>'applied'='true' OR data->>'state'='registered') AND data->>'approvedAt'>=$5 LIMIT 1",
      [approvalKind,owner,owner+':'+id,plan.taskId,saved.createdAt??'']);
    if(newer.rows.length) throw new MarketError('이 할 일은 다른 제안으로 이미 일정이 등록됐습니다. 다시 계획하려면 새로 제안해 주세요.',409);
  };
  // 2) 연결을 놓은 채 Google을 부른다. 3) 결과는 선점이 유효할 때만 적는다.
  let sent=false;
  try {
    const existing=await lookupEvent(eventsUrl,event,token.accessToken);
    if(reconnected&&existing.status!=='found'&&existing.status!=='cancelled') {
      // 지금 캘린더에 없다는 것만으로는 처음 캘린더에 없다고 볼 수 없다.
      return await fail('uncertain',existing.status==='absent'?'account-changed':'unconfirmed');
    }
    if(existing.status==='found') return await finish(outcome({state:'registered',via:'found',link:existing.link},event));
    if(existing.status==='cancelled') return await fail('failed','cancelled');
    if(existing.status==='denied') return await (prior==='uncertain'?fail('uncertain','unconfirmed'):fail('failed','permission'));
    if(existing.status==='unknown') return await (prior==='uncertain'?fail('uncertain','unconfirmed'):fail('failed','unreachable'));
    // 여기부터는 같은 ID의 일정이 Google에 없다는 것을 확인한 상태다.
    try {
      await check();
      if(plan.origin!=='mail-rule') {
        if(overlaps(await busy(token.accessToken,plan.start,plan.end),Date.parse(plan.start),Date.parse(plan.end))) {
          throw new MarketError('해당 시간이 이미 사용 중입니다. 다시 제안해 주세요.',409);
        }
        await check();
      }
    } catch(error) {
      // 결과를 모르던 승인은 ‘등록 안 됨’으로 닫아 새 제안을 만들 수 있게 한다. 처음 승인이라면 아무것도 바꾸지 않고 사유만 알린다.
      if(prior==='uncertain'&&error instanceof MarketError) return await fail('failed','not-created');
      throw error;
    }
    await sameConnection(pool());
    sent=true;
    return await finish(outcome(await createEvent(eventsUrl,event,token.accessToken,plan),event));
  } catch(error) {
    // 등록 요청을 보내기 전에 멈췄으면 승인 전 상태로 되돌린다. 보낸 뒤라면 ‘결과 모름’을 그대로 둔다.
    if(!sent) await pool().query('UPDATE nh_documents SET data=$5::jsonb,updated=clock_timestamp() WHERE '+ownClaim,
      [...key,claim,JSON.stringify({...saved,ownerId:owner})]);
    throw error;
  }
}

async function readAnalytics(owner:string,token:string,input:Input) {
  const property=typeof input.property==='string'?input.property.trim():'';
  if(property&&!/^\d{1,20}$/.test(property)) throw new MarketError('GA4 속성 ID를 숫자로 입력해 주세요.');
  const project=input.projectId ? await workbenchProject(owner,input.projectId) : null;
  const latest=seoulDay(Date.now()-86400_000);
  const reference=new Date(latest+'T00:00:00Z');
  const monday=new Date(+reference-((reference.getUTCDay()+6)%7)*86400_000).toISOString().slice(0,10);
  const day=latest;
  const previous=project?monday:seoulDay(Date.now()-7*86400_000);
  const query=new URLSearchParams({ids:'channel==MINE',startDate:previous,endDate:day,metrics:'views,estimatedMinutesWatched'});
  const [channel,site]=await Promise.allSettled([
    providerJSON<{rows?:number[][]}>('https://youtubeanalytics.googleapis.com/v2/reports?'+query,token),
    property?providerJSON<{rows?:{metricValues:{value:string}[]}[]}>('https://analyticsdata.googleapis.com/v1beta/properties/'+property+':runReport',token,
      post({dateRanges:[{startDate:previous,endDate:day}],metrics:[{name:'sessions'},{name:'totalUsers'}]})):null,
  ]);
  if(channel.status==='rejected'&&site.status==='rejected') throw new MarketError('YouTube 및 GA4 접근 권한을 확인해 주세요.',412);
  const data={channel:channel.status==='fulfilled'?(channel.value.rows??[]).map(([views,minutes])=>({views,minutes})):[],
    site:site.status==='fulfilled'?(site.value?.rows??[]).map(row=>({sessions:Number(row.metricValues[0]?.value??0),users:Number(row.metricValues[1]?.value??0)})):[],
    period:{start:previous,end:day},unavailable:[...(channel.status==='rejected'?['YouTube']:[]),...(site.status==='rejected'?['GA4']:[])]};
  if(project&&(data.channel.length||data.site.length)) {
    await put(owner,project.id+':'+monday,{performance:data},[],'personal-project-performance');
  }
  return data;
}

type Performance = Awaited<ReturnType<typeof readAnalytics>>;
export async function projectPerformance(owner:string,projectId:string,week:string) {
  return (await document<{performance:Performance}>(owner,projectId+':'+week,'personal-project-performance'))?.performance??null;
}

type NotionBlock={type:string;[key:string]:unknown};
async function readNotion(token:Token) {
  const data=await providerJSON<{results:NotionBlock[]}>(notionRoot+enc(token.resource!)+'/children?page_size=30',token.accessToken,notionOptions);
  return {blocks:data.results.flatMap(block=>{
    const value=block[block.type] as {rich_text?:{plain_text?:string}[]}|undefined;
    return value?.rich_text?[clip(value.rich_text.map(text=>text.plain_text??'').join(''),800)].filter(Boolean):[];
  })};
}

async function readGithub(token:Token) {
  const base=githubRoot+token.resource!;
  const [runs,pulls]=await Promise.all([
    providerJSON<{workflow_runs:{name:string;status:string;conclusion:string|null;html_url:string}[]}>(base+'/actions/runs?per_page=8',token.accessToken),
    providerJSON<{title:string;html_url:string}[]>(base+'/pulls?state=open&per_page=8',token.accessToken),
  ]);
  return {runs:runs.workflow_runs.map(row=>({name:row.name,status:row.conclusion??row.status,url:row.html_url})),
    pulls:pulls.map(row=>({title:row.title,url:row.html_url}))};
}

async function deliverKakao(owner:string,token:Token) {
  const today=seoulDay(Date.now());
  const tasks=(await personalWorkspace(owner).list()).filter(item=>item.kind==='task'&&!item.done&&item.dueOn&&item.dueOn<=today);
  const claim=await pool().query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','personal-kakao-delivery',$1,$2) ON CONFLICT DO NOTHING",
    [owner+':'+today,JSON.stringify({ownerId:owner})]);
  if(claim.rowCount!==1) throw new MarketError('오늘의 알림 요청을 이미 처리했습니다.',409);
  const text=clip(['누리원 오늘 마감 '+tasks.length+'건',...tasks.slice(0,4).map(item=>item.title)].join('\n'),180);
  const options={method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({template_object:JSON.stringify({object_type:'text',text,link:{web_url:marketOrigin()+'/personal',
      mobile_web_url:marketOrigin()+'/personal'},button_title:'누리원 열기'})})};
  let refused=false;
  const data=await providerJSON<{result_code:number}>('https://kapi.kakao.com/v2/api/talk/memo/default/send',token.accessToken,options,
    status=>{refused=status>=400&&status<500&&status!==408;}).catch(async error=>{
    // 카카오가 분명히 거절했으면 보내지 않은 것이므로 오늘 다시 시도할 수 있게 한다. 응답이 끊겼거나 5xx면 중복을 막기 위해 그대로 둔다.
    if(refused) await pool().query('DELETE FROM nh_documents WHERE '+doc,['personal-kakao-delivery',owner+':'+today,owner]);
    throw error;
  });
  if(data.result_code!==0) throw new MarketError('카카오톡에서 알림을 확인하지 못했습니다.',502);
  return {sent:true};
}

export async function changeConnector(req:NextRequest,actor:{id:string;email:string},input:Input) {
  const owner=actor.id,provider=providerOf(input.provider);
  if(input.action==='disconnect') {
    await put(owner,provider,{},['token','flow','app','expiredAt']);
    return connectorOverview(owner);
  }
  if(input.action==='configure'&&oauthProvider(provider)) {
    const clientId=textValue(input.clientId,'Client ID',250);
    const clientSecret=textValue(input.clientSecret??'','Client Secret',1024,provider==='kakao');
    if(provider==='kakao'?!/^[a-f0-9]{32}$/i.test(clientId):!/^[-\w]+\.apps\.googleusercontent\.com$/.test(clientId)) {
      throw new MarketError('제공사 웹 앱 Client ID를 확인해 주세요.');
    }
    await put(owner,provider,{app:seal(JSON.stringify({clientId,clientSecret}))},['flow','token','expiredAt']);
    return connectorOverview(owner);
  }
  if(input.action==='connect'&&!oauthProvider(provider)) {
    await connectToken(owner,provider,input);
    return connectorOverview(owner);
  }
  if(input.action==='authorize'&&oauthProvider(provider)) {
    return authorize(req,owner,provider,await document<Settings>(owner,provider)??{});
  }
  if(input.action==='draft'&&provider==='gmail') {
    await access(owner,provider);
    return {draft:await editPersonalMail(owner,{action:'draft',to:input.to,subject:input.subject,body:input.body},actor.email)};
  }
  const token=await access(owner,provider);
  if(input.action==='read') {
    if(provider==='gmail') return {data:await listInbox(token.accessToken)};
    if(provider==='analytics') return {data:await readAnalytics(owner,token.accessToken,input)};
    if(provider==='notion') return {data:await readNotion(token)};
    if(provider==='github') return {data:await readGithub(token)};
  }
  if(input.action==='task'&&provider==='gmail') {
    const message=await gmailMessage(token.accessToken,input.messageId,await inboxLabel(token.accessToken));
    const itemId=stableId('gmail-task:'+message.id);
    const workspace=personalWorkspace(owner);
    const prior=await workspace.get(itemId);
    // 같은 메일은 할 일 하나만 만든다. 이미 있으면 새 입력으로 덮어쓰지 않고 저장된 할 일과 출처를 그대로 돌려준다.
    if(prior) return {task:prior,existing:true,source:await workSource(owner,itemId)??null};
    // 제목·연락·기한·출처는 사용자가 화면에서 확인하고 고친 값이다. 메일 본문은 저장하지 않는다.
    const plain=(value:unknown,label:string,max:number,fallback:string)=>
      clip((value===undefined?fallback:textValue(value,label,max,true)).replace(/[\r\n\x00-\x1f\x7f]+/g,' ').trim(),max);
    const title=plain(input.title,'제목',160,message.title)||message.title;
    const contact=plain(input.contact,'연락처',200,message.address||message.from);
    const label=plain(input.source,'출처',200,'Gmail · '+message.from)||'Gmail';
    const dueOn=input.dueOn===undefined||input.dueOn===null||input.dueOn===''?null:taskDay(input.dueOn);
    const project=input.projectId?await workbenchProject(owner,input.projectId):null;
    const detail=[contact?'연락: '+contact:'','출처: '+label].filter(Boolean).join('\n');
    const task=await workspace.create({kind:'task',title,detail,dueOn,dueTime:null,done:false,...(project?{projectId:project.id}:{})},itemId)
      ??await workspace.get(itemId);
    if(!task) throw new MarketError('할 일을 저장하지 못했습니다. 다시 시도해 주세요.',409);
    await pool().query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live',$1,$2,$3) ON CONFLICT DO NOTHING",
      [sourceKind,owner+':'+itemId,JSON.stringify({ownerId:owner,kind:'gmail',messageId:message.id,label,contact,savedAt:new Date().toISOString()})]);
    return {task,existing:false,source:await workSource(owner,itemId)??null};
  }
  if(input.action==='save-reference'&&provider==='notion') {
    const project=await workbenchProject(owner,input.projectId);
    const {blocks}=await readNotion(token);
    if(!blocks.length) throw new MarketError('저장할 텍스트가 없습니다.',422);
    const workspace=personalWorkspace(owner);
    const id=stableId('notion:'+project.id+':'+token.resource);
    const existing=await workspace.get(id);
    const title=clip('Notion 참고 자료 · '+project.name,160);
    const draft={kind:'note' as const,title,detail:clip(blocks.join('\n'),4000),dueOn:null,dueTime:null,done:false,projectId:project.id};
    const note=existing?await workspace.update(existing,draft):await workspace.create(draft,id);
    if(!note) throw new MarketError('참고 자료가 바뀌었습니다. 다시 확인해 주세요.',409);
    return {saved:true};
  }
  if(input.action==='propose'&&provider==='calendar') return propose(owner,token,input);
  if(input.action==='approve'&&provider==='calendar') return approve(owner,token,input);
  if(input.action==='deliver'&&provider==='kakao') return deliverKakao(owner,token);
  throw new MarketError('지원하는 작업을 선택해 주세요.');
}
// --- 받은편지함 다계정 연동(personal-mail-inbox)이 쓰는 좁은 진입점 ------------------------------------------
// 사용자가 이미 저장한 Google 웹 앱(Gmail 연동 우선, 없으면 Calendar 연동)을 그대로 쓴다. 새 공급자·과금 설정을 만들지 않는다.
export async function googleConnectorApp(owner:string) {
  for(const provider of ['gmail','calendar'] as const) {
    const settings=await document<Settings>(owner,provider);
    if(settings?.app) return {provider,app:credential<App>(settings.app),appHash:hash(settings.app)};
  }
  return null;
}

export type MailRuleEvent = {key:string;eventId:string;title:string;start:string;end:string;source:WorkSource;mail?:MailOrigin};
export type MailRuleResult = {state:'registered'|'failed'|'uncertain'|'exists'|'no-calendar';code?:FailureCode};
const mailApprovalId=(key:string)=>stableId('mail-rule:'+key);

// 사용자가 켠 메일 규칙이 확정한 일정 하나를 기존 승인·영수증 문서(personal-calendar-approval)로 남기고 primary 캘린더에 등록한다.
// 같은 메일은 같은 문서 ID·같은 이벤트 ID라서 cron이 겹치거나 재시도해도 한 번만 만든다. 결과를 모르면 ‘등록 완료’로 적지 않는다.
export async function registerMailRuleEvent(owner:string,plan:MailRuleEvent,at=Date.now()):Promise<MailRuleResult> {
  if(!/^[a-v0-9]{5,1024}$/.test(plan.eventId)) throw new MarketError('일정 ID를 확인하지 못했습니다.',500);
  let token:Token;
  try {token=await access(owner,'calendar');}
  catch {return {state:'no-calendar'};}
  const id=mailApprovalId(plan.key), claim=randomUUID();
  const now=new Date(at).toISOString();
  const proposal:Proposal={id,taskId:'mail-rule:'+plan.key.slice(0,40),taskVersion:0,title:clip(plan.title,150),start:plan.start,end:plan.end,
    connectionId:token.connectionId,expiresAt:Date.parse(plan.start),source:plan.source,eventId:plan.eventId,origin:'mail-rule',
    // 뒤에 오는 변경·취소 메일을 이 일정과 이어 보기 위한 최소 정보. 본문·미리보기는 남기지 않는다.
    ...(plan.mail?{mail:{...plan.mail,from:senderAddress(plan.mail.from)??'',subject:clip(plan.mail.subject,150)}}:{})};
  const base:Approval={proposal,createdAt:now,approvedAt:now};
  // 먼저 ‘결과 모름’으로 선점한다. 외부 호출 도중 멈춰도 기록은 사실(확인 전)과 맞고, 다음 시도 시각이 있어 cron이 이어서 확인한다.
  const claimed=await pool().query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live',$1,$2,$3) ON CONFLICT DO NOTHING",
    [approvalKind,owner+':'+id,JSON.stringify({...attempted(base,{state:'uncertain',failure:{at:now,code:'unconfirmed'}},at),claim:{id:claim,until:Date.now()+claimMs},ownerId:owner})]);
  if(claimed.rowCount!==1) return {state:'exists'};
  const row=attempted(base,outcome(await createEvent(eventsUrl,plan.eventId,token.accessToken,proposal),plan.eventId),at);
  await settleClaim(owner,id,claim,row);
  return row.state==='registered'?{state:'registered'}:{state:row.state!,code:row.failure?.code};
}

// 일시 오류로 못 만든 메일 규칙 일정을 같은 이벤트 ID로 다시 시도한다. 먼저 조회하므로 이미 만들어졌으면 새로 만들지 않는다.
// 메일 정보가 없는 옛 기록은 어느 계정의 메일인지, 뒤에 변경됐는지 알 수 없어 자동으로 되살리지 않는다. 사용자는 직접 다시 시도할 수 있다.
export async function retryMailRuleEvents(owner:string,{accounts,now=Date.now(),limit=5,until=Infinity}:{accounts:string[];now?:number;limit?:number;until?:number}) {
  const totals={created:0,failed:0,calendar:true};
  const stamp=new Date(now).toISOString();
  // 저장된 연결 ID만 읽는다. 토큰 갱신은 다시 시도할 일정이 있을 때만 한다(갱신해도 연결 ID는 같다).
  const settings=await document<Settings>(owner,'calendar');
  if(!settings?.token) return totals;
  const connection=credential<Token>(settings.token).connectionId;
  // 결과를 모르는 등록은 처음 연결로만 확인할 수 있다. 이전 연결의 기록이 LIMIT를 차지하지 않게 여기서 거른다.
  const {rows}=await pool().query<{id:string;data:Approval}>(
    "SELECT id,data FROM nh_documents WHERE workspace='live' AND kind=$1 AND id LIKE $2||':%' AND data->>'ownerId'=$2 AND data->'proposal'->>'origin'='mail-rule' "+
    "AND (data->>'state'='failed' AND data->'failure'->>'code' IN ('unreachable','not-created') OR data->>'state'='uncertain' AND data->'failure'->>'code'='unconfirmed') "+
    "AND coalesce(data->>'autoRetry','true')<>'false' AND coalesce((data->>'attempts')::int,1)<$3 AND data->'proposal'->>'start'>$4 "+
    "AND coalesce(data->>'nextAttemptAt','')<=$4 AND coalesce((data->'claim'->>'until')::bigint,0)<=$5 "+
    "AND data->'proposal'->'mail'->>'accountId'=ANY($6::text[]) AND (data->>'state'='failed' OR data->'proposal'->>'connectionId'=$8) ORDER BY coalesce(data->>'nextAttemptAt',''),id LIMIT $7",
    [approvalKind,owner,maxAttempts,stamp,Date.now(),accounts,limit,connection]);
  if(!rows.length) return totals;
  let token:Token;
  try {token=await access(owner,'calendar');}
  catch {return {...totals,failed:1,calendar:false};}
  for(const {id:documentId,data} of rows) {
    if(Date.now()>=until) break;
    const {claim:_old,...saved}=data, id=documentId.slice(owner.length+1), event=saved.proposal.eventId;
    // 목록을 읽은 뒤 연결이 바뀌었으면 건너뛴다. 등록되지 않은 것이 확인된 실패는 지금 연결로 이어간다.
    if(!event||saved.proposal.connectionId!==token.connectionId&&saved.state==='uncertain') continue;
    saved.proposal={...saved.proposal,connectionId:token.connectionId};
    const claim=randomUUID();
    const held=attempted(saved,{state:'uncertain',failure:{at:stamp,code:'unconfirmed'}},now);
    const claimed=await pool().query('UPDATE nh_documents SET data=$4::jsonb,updated=clock_timestamp() WHERE '+doc+' AND data=$5::jsonb',
      [approvalKind,documentId,owner,JSON.stringify({...held,claim:{id:claim,until:Date.now()+claimMs},ownerId:owner}),JSON.stringify(data)]);
    if(claimed.rowCount!==1) continue;
    const existing=await lookupEvent(eventsUrl,event,token.accessToken);
    const result:CreateResult=existing.status==='found'?{state:'registered',via:'found',link:existing.link}
      :existing.status==='absent'?await createEvent(eventsUrl,event,token.accessToken,saved.proposal)
      :existing.status==='cancelled'?{state:'failed',code:'cancelled'}
      :saved.state==='uncertain'?{state:'uncertain',code:'unconfirmed'}
      :{state:'failed',code:existing.status==='denied'?'permission':'unreachable'};
    await settleClaim(owner,id,claim,attempted(saved,outcome(result,event),now));
    if(result.state==='registered') totals.created++;
    else totals.failed++;
  }
  return totals;
}

export type RelatedMailEvent = {id:string;title:string;start:string;end:string;link:string|null;registered:boolean};
// 이 메일이 가리키는, 아직 끝나지 않은 메일 규칙 일정. own이면 이 메일 자체로 만든 기록이 이미 있다.
export async function relatedMailEvent(owner:string,key:string,mail:MailOrigin&{date:string},notice:boolean,label:string):Promise<{own:boolean;ambiguous?:boolean;event?:RelatedMailEvent&{sameThread:boolean}}> {
  const own=mailApprovalId(key);
  if(await document<Approval>(owner,own,approvalKind)) return {own:true};
  const {rows}=await pool().query<{id:string;data:Approval}>(
    "SELECT id,data FROM nh_documents WHERE workspace='live' AND kind=$1 AND id LIKE $2||':%' AND data->>'ownerId'=$2 AND data->'proposal'->>'origin'='mail-rule' "+
    "AND data->'proposal'->>'end'>$3 AND (data->'proposal'->'mail'->>'accountId'=$4 OR data->'proposal'->'mail' IS NULL AND data->'proposal'->'source'->>'label'=$5) "+
    "ORDER BY (data->>'state'='registered') DESC,updated DESC,id LIMIT 500",[approvalKind,owner,mail.date,mail.accountId,label]);
  const matches=rows.flatMap(row=>{
    const {data}=row;
    // 등록했거나, 등록됐을 수 있거나, cron이 곧 다시 만들 일정만 본다. 권한 거부 등으로 닫힌 기록은 일정이 아니다.
    if(data.state==='failed'&&(!data.proposal.mail||data.autoRetry===false||!transientFailure(data.state,data.failure?.code)||(data.attempts??1)>=maxAttempts)) return [];
    const prior=data.proposal.mail??{from:data.proposal.source?.contact??'',subject:data.proposal.title};
    const topic=sameMailTopic(prior,mail,notice);
    return topic?[{row,topic}]:[];
  });
  const thread=matches.find(({topic})=>topic==='thread'), match=(thread??matches[0])?.row;
  if(!match) return {own:false};
  // 제목만으로 여러 일정과 묶이면 어느 일정인지 고르지 않는다.
  if(!thread&&matches.length>1) return {own:false,ambiguous:true};
  const {proposal,receipt}=match.data;
  return {own:false,event:{sameThread:!!thread,id:match.id.slice(owner.length+1),title:proposal.title,start:proposal.start,end:proposal.end,link:receipt?.link??null,registered:match.data.state==='registered'}};
}

// 변경·취소 메일이 온 일정을 예전 시각으로 자동 등록하지 않는다. 사용자가 직접 다시 시도하는 것은 그대로 할 수 있다.
export async function holdMailRuleRetry(owner:string,id:string) {
  await pool().query("UPDATE nh_documents SET data=jsonb_set(data - 'nextAttemptAt','{autoRetry}','false'::jsonb),updated=clock_timestamp() WHERE "+doc+
    " AND data->>'state' IN ('failed','uncertain')",[approvalKind,owner+':'+id,owner]);
}
