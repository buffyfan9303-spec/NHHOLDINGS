import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {NextRequest} from 'next/server';
import {PGlite} from '@electric-sql/pglite';
import {MarketError,purgeLimits,sharedLimit} from '../src/lib/security';
import type {Database,Queryable} from '../src/lib/db';

const limited=(error:unknown)=>error instanceof MarketError&&error.status===429;
const g=globalThis as typeof globalThis&{nhPool?:unknown;nuriMarketDB?:Promise<Database>};
async function fixture(){
  const db=new PGlite();
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE nh_web;');
  await db.exec(await readFile('db/schema.sql','utf8'));
  await db.exec(await readFile('db/dashboard.sql','utf8'));
  return db;
}

test('limits are shared through nh_documents, store no raw identifiers, expire and survive a database outage',async t=>{
  const db=await fixture(),previous={pool:g.nhPool,url:process.env.DATABASE_URL,now:Date.now};
  try{
    process.env.DATABASE_URL='postgres://unused.invalid/x';
    g.nhPool={query:(sql:string,args?:unknown[])=>db.query(sql,args as never)};
    await sharedLimit('login:person@example.com',2);
    // Another instance has already used the second attempt: only the stored counter knows.
    await db.query("UPDATE nh_documents SET data=jsonb_set(data,'{count}','2') WHERE kind='personal-rate-limit'");
    await assert.rejects(sharedLimit('login:person@example.com',2),limited);
    const stored=(await db.query('SELECT id,data::text AS data FROM nh_documents')).rows;
    assert.equal(stored.length,1);assert.ok(!JSON.stringify(stored).includes('person@example.com'));

    // Expired windows restart and are purged.
    Date.now=()=>previous.now()+120_000;
    await sharedLimit('login:person@example.com',2);
    await purgeLimits();
    assert.equal((await db.query('SELECT id FROM nh_documents')).rows.length,1);
    Date.now=()=>previous.now()+300_000;
    await purgeLimits();
    assert.equal((await db.query('SELECT id FROM nh_documents')).rows.length,0);

    // A broken or hanging database falls back to the in-process counter instead of blocking.
    const errors=t.mock.method(console,'error',()=>{});
    for(const query of [async()=>{throw new Error('down');},()=>new Promise(()=>{})]){
      g.nhPool={query};
      const key='outage:'+Math.random();
      await sharedLimit(key,1);
      await assert.rejects(sharedLimit(key,1),limited);
    }
    assert.ok(errors.mock.callCount()>0);
  }finally{
    Date.now=previous.now;g.nhPool=previous.pool;
    if(previous.url===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=previous.url;
    await db.close();
  }
});

test('order routes and the payment webhook are limited per caller, and only failed webhook checks count',async t=>{
  const db=await fixture(),previous={market:g.nuriMarketDB,url:process.env.DATABASE_URL};
  try{
    delete process.env.DATABASE_URL;
    const query=async(sql:string,args?:unknown[])=>({rows:(await db.query(sql,args as never)).rows});
    g.nuriMarketDB=Promise.resolve({query,transaction:async(work:(tx:Queryable)=>unknown)=>work({query} as Queryable)} as unknown as Database);
    const orders=await import('../src/app/api/orders/route');
    const webhook=await import('../src/app/api/payments/webhook/route');
    const lookup=async(ip:string)=>(await orders.GET(new NextRequest('http://localhost/api/orders?id=x',{headers:{'x-real-ip':ip}}))).status;
    for(let i=0;i<100;i++)assert.equal(await lookup('10.0.0.1'),401);
    assert.equal(await lookup('10.0.0.1'),429);
    assert.equal(await lookup('10.0.0.2'),401,'another caller is not affected');

    const notify=async(ip:string,body:unknown)=>(await webhook.POST(new NextRequest('http://localhost/api/payments/webhook',{method:'POST',headers:{'x-real-ip':ip},body:JSON.stringify(body)}))).status;
    // Malformed bodies are not secret failures and do not use the failure budget.
    for(let i=0;i<40;i++)assert.equal(await notify('10.0.1.1',{}),400);
    for(let i=0;i<30;i++)assert.equal(await notify('10.0.1.1',{orderId:'unknown',secret:'guess'}),403);
    assert.equal(await notify('10.0.1.1',{orderId:'unknown',secret:'guess'}),429);
    assert.equal(await notify('10.0.1.2',{orderId:'unknown',secret:'guess'}),403);
  }finally{
    g.nuriMarketDB=previous.market;
    if(previous.url!==undefined)process.env.DATABASE_URL=previous.url;
    await db.close();
  }
});

test('sign-in is also limited per account, so changing the caller address does not help',async()=>{
  const previous={url:process.env.DATABASE_URL,origin:process.env.MARKET_ORIGIN,supabase:process.env.SUPABASE_URL,fetch:globalThis.fetch},origin='http://127.0.0.1:3120';
  try{
    delete process.env.DATABASE_URL;delete process.env.SUPABASE_URL;process.env.MARKET_ORIGIN=origin;
    globalThis.fetch=async()=>new Response('{}',{status:400});
    const {POST}=await import('../src/app/api/auth/route');
    const attempt=async(n:number,email:string)=>(await POST(new NextRequest(origin+'/api/auth',{method:'POST',headers:{origin,'x-real-ip':'10.0.2.'+n},body:JSON.stringify({action:'login',portal:'market',email,password:'wrong-password-123'})}))).status;
    // One caller is stopped after ten tries and cannot lock the account for anyone else.
    for(let i=0;i<10;i++)assert.notEqual(await attempt(1,'target@example.invalid'),429);
    for(let i=0;i<15;i++)assert.equal(await attempt(1,'Target@example.invalid'),429);
    assert.notEqual(await attempt(2,'target@example.invalid'),429);
    // Many callers together still hit the account ceiling (11 tries counted so far).
    for(let n=3;n<=91;n++)assert.notEqual(await attempt(n,'target@example.invalid'),429);
    assert.equal(await attempt(92,'target@example.invalid'),429);
    assert.notEqual(await attempt(93,'other@example.invalid'),429);
  }finally{
    globalThis.fetch=previous.fetch;
    for(const [key,value] of [['DATABASE_URL',previous.url],['MARKET_ORIGIN',previous.origin],['SUPABASE_URL',previous.supabase]] as const)if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
});

test('sign-up is limited per caller before the shared auth server is asked',async()=>{
  const previous={url:process.env.DATABASE_URL,origin:process.env.MARKET_ORIGIN,supabase:process.env.SUPABASE_URL,key:process.env.SUPABASE_PUBLISHABLE_KEY,fetch:globalThis.fetch},origin='http://127.0.0.1:3120';let sent=0;
  try{
    delete process.env.DATABASE_URL;Object.assign(process.env,{MARKET_ORIGIN:origin,SUPABASE_URL:'https://auth.example.invalid',SUPABASE_PUBLISHABLE_KEY:'test-only'});
    globalThis.fetch=async()=>{sent++;return new Response('{}',{status:400});};
    const {POST}=await import('../src/app/api/auth/route');
    const join=async(ip:string,n:number)=>(await POST(new NextRequest(origin+'/api/auth',{method:'POST',headers:{origin,'x-real-ip':ip},body:JSON.stringify({action:'signup',portal:'market',email:'new'+n+'@example.invalid',password:'long-enough-123'})}))).status;
    for(let i=0;i<10;i++)assert.notEqual(await join('10.0.3.1',i),429);
    const before=sent;assert.equal(before,10);
    assert.equal(await join('10.0.3.1',10),429);assert.equal(sent,before);
    assert.notEqual(await join('10.0.3.2',11),429);
  }finally{
    globalThis.fetch=previous.fetch;
    for(const [key,value] of [['DATABASE_URL',previous.url],['MARKET_ORIGIN',previous.origin],['SUPABASE_URL',previous.supabase],['SUPABASE_PUBLISHABLE_KEY',previous.key]] as const)if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
});

test('paid AI calls count together across server instances',async()=>{
  const db=await fixture(),previous={pool:g.nhPool,fetch:globalThis.fetch,env:{...process.env}},origin='http://127.0.0.1:3120';
  const actor={id:'00000000-0000-4000-8000-000000000001',email:'owner@example.invalid',email_confirmed_at:new Date().toISOString()};
  let outside=0;
  try{
    Object.assign(process.env,{DATABASE_URL:'postgres://unused.invalid/x',MARKET_MODE:'test',MARKET_ORIGIN:origin,SUPABASE_URL:'https://auth.example.invalid',SUPABASE_PUBLISHABLE_KEY:'test-only',SESSION_SECRET:'test-only-shared-limit-secret-32-characters',OPERATOR_EMAIL:actor.email,OPERATOR_USER_ID:actor.id});
    const query=async(sql:string,args?:unknown[])=>{if(sql.startsWith('SELECT pg_advisory'))return {rows:[],rowCount:1};const result=await db.query(sql,args as never);return {...result,rowCount:result.affectedRows??result.rows.length};};
    g.nhPool={query,connect:async()=>({query,release(){}})};
    globalThis.fetch=async input=>{if(String(input)==='https://auth.example.invalid/auth/v1/user')return Response.json(actor);outside++;return new Response('{}',{status:500});};
    const [chat,create,providers]=await Promise.all([import('../src/app/api/personal/ai/chat/route'),import('../src/app/api/personal/create/route'),import('../src/app/api/personal/ai/providers/route')]);
    const call=async(route:{POST(req:NextRequest):Promise<Response>},body:unknown)=>(await route.POST(new NextRequest(origin+'/api/personal',{method:'POST',headers:{origin,cookie:'nh_access=token','x-personal-account':actor.id},body:JSON.stringify(body)}))).status;
    assert.equal(await call(providers,{action:'save',provider:'openai',model:'gpt-4.1-mini',apiKey:'api-fixture-one'}),200);
    const calls:[string,{POST(req:NextRequest):Promise<Response>},unknown][]=[['chat',chat,{provider:'openai',mode:'chat',prompt:'안녕하세요'}],['create',create,{action:'create'}],['refine',create,{action:'refine'}],['verify',providers,{action:'verify',provider:'openai'}]];
    for(const [name,route,body] of calls)assert.notEqual(await call(route,body),429,name);
    // The other instances have used up the minute; this one has made a single call of each kind.
    await db.query("UPDATE nh_documents SET data=jsonb_set(data,'{count}','99') WHERE kind='personal-rate-limit'");
    outside=0;
    for(const [name,route,body] of calls)assert.equal(await call(route,body),429,name);
    assert.equal(outside,0,'a refused request never reaches the AI provider');
  }finally{
    g.nhPool=previous.pool;globalThis.fetch=previous.fetch;
    for(const key of Object.keys(process.env))if(!(key in previous.env))delete process.env[key];
    Object.assign(process.env,previous.env);
    await db.close();
  }
});
