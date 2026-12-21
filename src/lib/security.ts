import {identity,isOwner} from './auth';
import {createHash,createHmac,timingSafeEqual,randomBytes,createCipheriv,createDecipheriv,randomUUID} from 'node:crypto';
import {NextRequest,NextResponse} from 'next/server';
export class MarketError extends Error {constructor(message:string,public status=400){super(message);}}
export const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
export function equal(a:string,b:string){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);}
function secret(){const s=process.env.SESSION_SECRET;if(!s||s.length<32)throw new MarketError('서버 보안 키를 설정해주세요.',503);return s;}
export const orderToken=(id:string)=>createHmac('sha256',secret()).update(`order:${id}`).digest('hex');
export async function adminAuthenticated(req:NextRequest){return isOwner(await identity(req));}
export async function requireAdmin(req:NextRequest){if(!await adminAuthenticated(req))throw new MarketError('운영자 로그인이 필요합니다.',401);}
export function marketOrigin(){const configured=process.env.MARKET_ORIGIN;if(process.env.MARKET_MODE==='live'&&!configured)throw new MarketError('운영 사이트 HTTPS 주소를 설정해주세요.',503);const value=configured??'http://127.0.0.1:3110';let url:URL;try{url=new URL(value);}catch{throw new MarketError('사이트 주소 설정을 확인해주세요.',503);}if(url.origin!==value||!['http:','https:'].includes(url.protocol)||(process.env.MARKET_MODE==='live'&&url.protocol!=='https:'))throw new MarketError('사이트 주소와 HTTPS 설정을 확인해주세요.',503);return value;}
export function requireOrigin(req:NextRequest){const allowed=[marketOrigin(),process.env.VERCEL_URL?`https://${process.env.VERCEL_URL}`:'',...(process.env.ALLOWED_ORIGINS??'').split(',')].filter(Boolean);if(!allowed.includes(req.headers.get('origin')??''))throw new MarketError('허용되지 않은 요청 출처입니다.',403);}
export async function readBytes(req:Request,max:number){if(Number(req.headers.get('content-length')??0)>max)throw new MarketError('요청이 너무 큽니다.',413);const reader=req.body?.getReader(),chunks:Uint8Array[]=[];let size=0;if(reader){try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>max){await reader.cancel();throw new MarketError('요청이 너무 큽니다.',413);}chunks.push(value);}}finally{reader.releaseLock();}}return Buffer.concat(chunks);}
export async function body(req:NextRequest){const raw=(await readBytes(req,100_000)).toString('utf8');try{const value=JSON.parse(raw);if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();return value as Record<string,unknown>;}catch{throw new MarketError('올바른 JSON 요청이 필요합니다.');}}
export function textValue(value:unknown,label:string,max=200,optional=false){if(typeof value!=='string'||(!optional&&!value.trim())||value.length>max)throw new MarketError(`${label}을 확인해주세요.`);return value.trim();}
export function integer(value:unknown,label:string,min=0,max=100_000_000){if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)throw new MarketError(`${label}을 확인해주세요.`);return value;}
export function seal(value:string){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(hash(secret()),'hex'),iv);return Buffer.concat([iv,cipher.update(value,'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64');}
export function unseal(value:string){const b=Buffer.from(value,'base64');if(b.length<29||b.toString('base64')!==value)throw new MarketError('보안 정보를 확인해주세요.');const decipher=createDecipheriv('aes-256-gcm',Buffer.from(hash(secret()),'hex'),b.subarray(0,12));decipher.setAuthTag(b.subarray(-16));return Buffer.concat([decipher.update(b.subarray(12,-16)),decipher.final()]).toString('utf8');}
// limit() is per process. Sign-in, recovery and order paths use sharedLimit() so all instances count together.
const attempts=new Map<string,{count:number;until:number}>();
export function limit(key:string,max=30){const now=Date.now();if(attempts.size>5000)for(const [k,v]of attempts)if(v.until<now)attempts.delete(k);const item=attempts.get(key);if(!item||item.until<now){attempts.set(key,{count:1,until:now+60_000});return;}if(++item.count>max)throw new MarketError('잠시 후 다시 시도해주세요.',429);}
export function blocked(key:string,max:number){const item=attempts.get(key);return !!item&&item.until>=Date.now()&&item.count>=max;}
export const clientSource=(req:Request)=>hash(req.headers.get('x-real-ip')??req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()??'unknown');
// The personal- prefix keeps these counters out of the dashboard context, which loads every other document kind.
const limitKind='personal-rate-limit';
async function sharedQuery(sql:string,params:unknown[]){
 const {pool}=await import('../server/postgres.cjs');
 let timer:NodeJS.Timeout|undefined;
 // The pool has one connection: a short deadline means a busy or broken database never stalls a request.
 try{return await Promise.race([pool().query<{count:number}>(sql,params),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('rate limit store timeout')),1500);})]);}
 finally{clearTimeout(timer);}
}
// Do not call while holding a transaction on the pooled connection. Keys are stored hashed.
export async function sharedLimit(key:string,max=30){
 limit(key,max);
 if(!process.env.DATABASE_URL)return;
 const now=Date.now();let count:number;
 try{
  count=Number((await sharedQuery("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live',$1,$2,jsonb_build_object('count',1,'until',$3::bigint)) ON CONFLICT(workspace,kind,id) DO UPDATE SET data=CASE WHEN (nh_documents.data->>'until')::bigint<$4::bigint THEN excluded.data ELSE jsonb_set(nh_documents.data,'{count}',to_jsonb((nh_documents.data->>'count')::int+1)) END,updated=now() RETURNING (data->>'count')::int AS count",[limitKind,hash(key),now+60_000,now])).rows[0].count);
 }catch(error){console.error('[limit]',JSON.stringify(safeError(error)));return;}
 if(count>max)throw new MarketError('잠시 후 다시 시도해주세요.',429);
}
export async function purgeLimits(){
 if(process.env.DATABASE_URL)await sharedQuery("DELETE FROM nh_documents WHERE workspace='live' AND kind=$1 AND (data->>'until')::bigint<$2::bigint",[limitKind,Date.now()]);
}
// Logs need the cause, never secrets or message content: quoted text, addresses, URLs, tokens and long numbers are removed.
export function safeError(error:unknown){
 const source=(error&&typeof error==='object'?error:{message:typeof error==='string'?error:''}) as {name?:unknown;message?:unknown;code?:unknown};
 const safe=(value:unknown)=>(typeof value==='string'||typeof value==='number')&&/^[\w.-]{1,60}$/.test(String(value))?String(value):undefined;
 const message=String(source.message??'')
  .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi,'[url]')
  .replace(/[^\s"'<>()]+@[^\s"'<>()]+/g,'[email]')
  .replace(/\bBearer\s+\S+/gi,'Bearer [secret]')
  .replace(/(password|secret|token|authorization|api[_-]?key)(\s*[=:]\s*)\S+/gi,'$1$2[secret]')
  .replace(/(["'`])(?:(?!\1)[\s\S])*\1?/g,quoted=>/^.(?:nh|mkt)_[a-z0-9_]+.$/.test(quoted)?quoted:'[text]')
  .replace(/[A-Za-z0-9_+/=.-]{24,}/g,'[secret]')
  .replace(/\d{7,}/g,'[number]')
  .replace(/\s+/g,' ').trim().slice(0,160);
 const code=safe(source.code);
 return {name:safe(source.name)??'Error',...(code?{code}:{}),message};
}
export function failure(error:unknown,req?:NextRequest){
 if(error instanceof MarketError)return NextResponse.json({error:error.message},{status:error.status});
 const ref=randomUUID().slice(0,8);
 console.error('[market]',JSON.stringify({ref,...(req?{method:req.method,path:req.nextUrl.pathname}:{}),...safeError(error)}));
 return NextResponse.json({error:'처리 중 문제가 발생했습니다. 잠시 후 다시 시도해주세요.'},{status:500,headers:{'X-Error-Ref':ref}});
}
