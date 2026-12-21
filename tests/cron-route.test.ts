import assert from 'node:assert/strict';
import test from 'node:test';
import {createECDH,randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import dns from 'node:dns';
import {createRequire} from 'node:module';
import {NextRequest} from 'next/server';
import {PGlite} from '@electric-sql/pglite';
import type {Database,Queryable} from '../src/lib/db';

// web-push is captured when operator-push loads, so replace it before the route is imported.
const load=createRequire(import.meta.url);
const webpush=load('web-push') as {generateVAPIDKeys():{publicKey:string;privateKey:string}};
const sent:{type:string;stages:string[]}[]=[];
load.cache[load.resolve('web-push')]!.exports={...webpush,sendNotification:async(_:unknown,payload:string)=>{sent.push(JSON.parse(payload));}};

const vapid=webpush.generateVAPIDKeys(),owner='owner@example.invalid';
const env={CRON_SECRET:'cron-test-secret',SESSION_SECRET:'s'.repeat(40),DATABASE_URL:'postgres://unused.invalid/x',OPERATOR_EMAIL:owner,
  ONE_PUSH_PUBLIC_KEY:vapid.publicKey,ONE_PUSH_PRIVATE_KEY:vapid.privateKey,ONE_PUSH_SUBJECT:'mailto:'+owner};

test('cron records causes, separates partial from failed, detects killed runs and alerts once per failing stretch',async t=>{
  const db=new PGlite(),g=globalThis as typeof globalThis&{nhPool?:unknown;nuriMarketDB?:Promise<Database>};
  const previous={pool:g.nhPool,market:g.nuriMarketDB,fetch:g.fetch,lookup:dns.promises.lookup,env:{...process.env}};
  let broken='';
  const run=async(sql:string,args?:unknown[])=>{
    if(broken&&sql.includes(broken))throw Object.assign(new Error('connection lost for "private mail subject"'),{code:'ECONNRESET'});
    const result=await db.query(sql,args as never);return {rows:result.rows,rowCount:result.rows.length||result.affectedRows||0};
  };
  const logs:string[]=[];
  for(const level of ['error','warn'] as const)t.mock.method(console,level,(...args:unknown[])=>{logs.push(args.join(' '));});
  try{
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE nh_web;');
    await db.exec(await readFile('db/schema.sql','utf8'));
    await db.exec(await readFile('db/dashboard.sql','utf8'));
    Object.assign(process.env,env);
    g.nhPool={query:run,connect:async()=>({query:run,release(){}})};
    const market={query:run} as unknown as Queryable;
    g.nuriMarketDB=Promise.resolve({...market,transaction:async work=>work(market),close:async()=>{}} as Database);
    g.fetch=async()=>new Response(null,{status:503});
    dns.promises.lookup=(async()=>{throw new Error('offline test');}) as unknown as typeof dns.promises.lookup;
    const {GET}=await import('../src/app/api/cron/route');
    const {context}=await import('../src/server/context.cjs');
    const push=await import('../src/server/operator-push.cjs') as unknown as {update(ctx:unknown,input:unknown,email:string):Promise<void>};
    const ec=createECDH('prime256v1');
    await push.update(await context('live'),{enabled:true,subscription:{endpoint:'https://fcm.googleapis.com/fcm/send/fixture',
      keys:{p256dh:ec.generateKeys().toString('base64url'),auth:randomBytes(16).toString('base64url')}}},owner);

    const call=async(authorization='Bearer '+env.CRON_SECRET)=>{const response=await GET(new NextRequest('http://localhost/api/cron',{headers:{authorization}}));return {status:response.status,body:await response.json()};};
    const state=async()=>(await db.query<{data:Record<string,any>}>("SELECT data FROM nh_documents WHERE kind='system' AND id='cron'")).rows[0].data;
    assert.equal((await call('Bearer wrong')).status,401);

    let result=await call();
    assert.equal(result.status,200,JSON.stringify(result.body));
    assert.deepEqual([result.body.ok,result.body.failures,result.body.partial],[true,{},{}]);
    const healthy=await state();
    assert.equal(healthy.runningSince,null);assert.ok(healthy.lastSuccessAt);

    // One stage fails: the cause is kept, redacted, and the third consecutive failure sends one alert.
    broken='personal-social-post';
    for(let attempt=1;attempt<=4;attempt++){
      result=await call();
      assert.equal(result.status,500);
      assert.equal(result.body.stages.personalSocial,false);assert.equal(result.body.stages.personalMail,true);
      assert.equal(sent.length,attempt<3?0:1,'attempt '+attempt);
    }
    assert.deepEqual(sent[0],{type:'ops-alert',stages:['personalSocial']});
    let saved=await state();
    assert.equal(saved.failures.personalSocial.code,'ECONNRESET');
    assert.equal(saved.streaks.personalSocial.count,4);
    assert.equal(saved.lastSuccessAt,(await state()).lastSuccessAt);
    assert.ok(logs.some(line=>line.includes('personalSocial')&&line.includes('ECONNRESET')));
    assert.ok(!JSON.stringify([saved,logs]).includes('private mail subject'));

    broken='';
    assert.equal((await call()).status,200);
    saved=await state();
    assert.deepEqual([saved.streaks,saved.failures],[{},{}]);

    // A failed recurring task is our own database failing, so the stage fails and counts towards the alert.
    const id='00000000-0000-4000-8000-000000000001';
    await db.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','personal-workbench',$1,$2),('live','personal-recurring-task','00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-000000000002',$3)",
      [id,JSON.stringify({ownerId:id,projects:[{id:'p'}]}),JSON.stringify({ownerId:id,projectId:'p',active:true,nextOn:'2020-01-01',email:'a@example.invalid'})]);
    broken="kind='access'";
    result=await call();
    assert.equal(result.status,500,JSON.stringify(result.body));
    assert.deepEqual([result.body.ok,result.body.stages.recurringTasks,result.body.partial],[false,false,{recurringTasks:1}]);
    assert.deepEqual((await state()).streaks,{recurringTasks:{count:1}});assert.equal(sent.length,1);
    broken='';
    await db.query("DELETE FROM nh_documents WHERE kind='personal-recurring-task'");

    // A run that never finished is counted and alerted by the following run.
    const stale=new Date(Date.now()-10*60_000).toISOString();
    await db.query("UPDATE nh_documents SET data=data||$1::jsonb WHERE kind='system' AND id='cron'",
      [JSON.stringify({startedAt:stale,runningSince:stale,streaks:{execution:{count:2}}})]);
    logs.length=0;
    assert.equal((await call()).status,200);
    assert.deepEqual(sent.at(-1),{type:'ops-alert',stages:['execution']});
    assert.ok(logs.some(line=>line.includes('did not finish')));
    saved=await state();
    assert.equal(saved.interruptedAt,stale);assert.deepEqual(saved.streaks,{});
  }finally{
    g.nhPool=previous.pool;g.nuriMarketDB=previous.market;g.fetch=previous.fetch;dns.promises.lookup=previous.lookup;
    for(const key of Object.keys(process.env))if(!(key in previous.env))delete process.env[key];
    Object.assign(process.env,previous.env);await db.close();
  }
});
