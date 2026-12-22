import assert from 'node:assert/strict';
import test from 'node:test';
import {NextRequest} from 'next/server';
import {PATCH} from '../src/app/api/auth/route';

const origin='https://auth.example.invalid';
const token=(method:string,ageSeconds=0)=>['e30',Buffer.from(JSON.stringify({amr:[{method,timestamp:Math.floor(Date.now()/1000)-ageSeconds}]})).toString('base64url'),'sig'].join('.');

test('changing the password of a signed-in account needs the current password or a fresh passwordless sign-in',async t=>{
  const previousFetch=globalThis.fetch,previousEnv={...process.env};
  const accounts:Record<string,{id:string;email:string;email_confirmed_at:string;identities?:{provider:string}[]}>={};
  let calls:string[]=[],updates:unknown[]=[],loginStatus=0,grantUser='';
  const session=(name:string,user:string,identities:string[]|undefined,jwt:string)=>{
    accounts[jwt]={id:user,email:name+'@example.invalid',email_confirmed_at:'2026-01-01T00:00:00Z',...(identities?{identities:identities.map(provider=>({provider}))}:{})};
    return jwt;
  };
  const change=(jwt:string,payload:object,ip='192.0.2.1',from=origin)=>PATCH(new NextRequest(origin+'/api/auth',{method:'PATCH',
    headers:{origin:from,cookie:'nh_access='+jwt,'x-real-ip':ip},body:JSON.stringify(payload)}));
  const password='brand-new-password',currentPassword=' right one ';
  t.beforeEach(()=>{calls=[];updates=[];loginStatus=0;grantUser='';});
  try{
    delete process.env.DATABASE_URL;
    Object.assign(process.env,{MARKET_MODE:'test',MARKET_ORIGIN:origin,SUPABASE_URL:origin,SUPABASE_PUBLISHABLE_KEY:'test-only'});
    globalThis.fetch=async(input,init)=>{
      const path=String(input).replace(origin+'/auth/v1/',''),method=init?.method??'GET',jwt=new Headers(init?.headers).get('authorization')?.slice(7)??'';
      const sent=init?.body?JSON.parse(String(init.body)):null;
      calls.push(method+' '+path+(jwt==='temporary'?' temporary':''));
      if(path==='user'&&method==='GET')return accounts[jwt]?Response.json(accounts[jwt]):Response.json({},{status:401});
      if(path==='user'&&method==='PUT'){updates.push(sent);return Response.json({});}
      if(path==='token?grant_type=password'){
        if(loginStatus)return Response.json({},{status:loginStatus});
        const user=Object.values(accounts).find(account=>account.email===sent.email);
        return sent.password===currentPassword?Response.json({access_token:'temporary',user:{id:grantUser||user!.id}}):Response.json({},{status:400});
      }
      if(path==='logout?scope=local')return new Response(null,{status:204});
      throw new Error('unexpected '+path);
    };

    await t.test('a password account must prove the current password',async()=>{
      const jwt=session('owner','u1',['email','google'],token('oauth'));
      const missing=await change(jwt,{password});
      assert.equal(missing.status,400);assert.match((await missing.json()).error,/현재 비밀번호/);
      const wrong=await change(jwt,{password,currentPassword:'wrong'});
      assert.equal(wrong.status,400);assert.match((await wrong.json()).error,/현재 비밀번호가 맞지 않습니다/);
      assert.deepEqual(updates,[]);
      calls=[];
      assert.equal((await change(jwt,{password,currentPassword})).status,200);
      assert.deepEqual(updates,[{password}],'the exact current password is checked and never forwarded');
      assert.deepEqual(calls,['GET user','POST token?grant_type=password','POST logout?scope=local temporary','PUT user'],'the session used for checking is closed');
    });
    await t.test('a missing identity list is treated as a password account',async()=>{
      assert.equal((await change(session('unknown','u2',undefined,token('oauth',5)),{password})).status,400);assert.deepEqual(updates,[]);
    });
    await t.test('a Google-only account sets its first password right after signing in',async()=>{
      assert.equal((await change(session('google','u3',['google'],token('oauth',60)),{password})).status,200);assert.equal(updates.length,1);
      const old=await change(session('google','u3',['google'],token('oauth',3600)),{password});
      assert.equal(old.status,400);assert.match((await old.json()).error,/다시 로그인/);assert.equal(updates.length,1);
    });
    await t.test('a fresh passkey sign-in replaces the current password',async()=>{
      assert.equal((await change(session('passkey','u4',['email'],token('passkey',60)),{password})).status,200);
      assert.equal((await change(session('passkey','u4',['email'],token('passkey',3600)),{password})).status,400);
      assert.equal((await change(session('passkey','u4',['email'],'not-a-jwt'),{password})).status,400);
      assert.equal(updates.length,1);
    });
    await t.test('provider trouble and a mismatched account never change the password',async()=>{
      const jwt=session('trouble','u5',['email'],token('password',9));
      loginStatus=503;assert.equal((await change(jwt,{password,currentPassword})).status,503);
      loginStatus=429;assert.equal((await change(jwt,{password,currentPassword})).status,429);
      loginStatus=0;grantUser='someone-else';assert.equal((await change(jwt,{password,currentPassword})).status,400);
      assert.deepEqual(updates,[]);
    });
    await t.test('guesses are limited per account and caller, and only a signed-in session can spend them',async()=>{
      const jwt=session('guess','u6',['email'],token('password',10)),neighbour=session('next','u7',['email'],token('password',11));
      for(let i=0;i<5;i++)assert.equal((await change(jwt,{password,currentPassword:'wrong'},'192.0.2.9')).status,400);
      assert.equal((await change(jwt,{password,currentPassword},'192.0.2.9')).status,429);
      assert.equal((await change('no-session',{password,currentPassword},'192.0.2.9')).status,401);
      assert.equal((await change(jwt,{password,currentPassword},'192.0.2.9','https://evil.invalid')).status,403);
      assert.equal((await change(jwt,{password,currentPassword},'192.0.2.10')).status,200,'the owner on another connection is not locked out');
      assert.equal((await change(neighbour,{password,currentPassword},'192.0.2.9')).status,200,'another account is not affected');
    });
  }finally{
    globalThis.fetch=previousFetch;for(const key of Object.keys(process.env))if(!(key in previousEnv))delete process.env[key];Object.assign(process.env,previousEnv);
  }
});
