import {NextResponse} from 'next/server';
import {mode} from '@/lib/commerce';
import {safeError} from '@/lib/security';
import {pool} from '@/server/postgres.cjs';
export const dynamic='force-dynamic';
type DatabaseState='ok'|'error'|'unconfigured';
const state=globalThis as typeof globalThis&{nhHealth?:{at:number;result:Promise<DatabaseState>}};
async function probe():Promise<DatabaseState>{
 if(!process.env.DATABASE_URL)return 'unconfigured';
 let timer:NodeJS.Timeout|undefined;
 try{await Promise.race([pool().query('SELECT 1'),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('health check timeout')),2000);})]);return 'ok';}
 catch(error){console.error('[health]',JSON.stringify(safeError(error)));return 'error';}
 finally{clearTimeout(timer);}
}
// 공개 주소이므로 요청이 몰려도 인스턴스당 15초에 한 번만 DB를 확인한다.
function database(){
 const now=Date.now();
 if(!state.nhHealth||now-state.nhHealth.at>15_000)state.nhHealth={at:now,result:probe()};
 return state.nhHealth.result;
}
// 비밀·개인정보 없이 배포 식별자, 모드, DB 응답 여부만 알린다. DB 이상은 외부 감시가 알 수 있게 503이다.
export async function GET(){const db=await database(),ok=db!=='error';return NextResponse.json({ok,commit:(process.env.VERCEL_GIT_COMMIT_SHA??'local').slice(0,7),mode:mode(),db},{status:ok?200:503,headers:{'Cache-Control':'no-store'}});}
