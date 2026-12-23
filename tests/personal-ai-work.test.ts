import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {NextRequest} from 'next/server';
import {POST as configure} from '../src/app/api/personal/ai/providers/route';
import {GET as history,POST as chat} from '../src/app/api/personal/ai/chat/route';
import {GET as getProfile, POST as writeProfile} from '../src/app/api/personal/ai/profile/route';
import {personalWorkspace} from '../src/server/personal-workspace.cjs';
import {listPersonalMail} from '../src/lib/personal-mail';
import {getPersonalCard} from '../src/lib/personal-cards';

test('approved cloud AI streams responses and writes only explicitly selected private tools',async t=>{
  const origin='https://personal.example.invalid',auth='https://auth.example.invalid';
  const ids=['99ba882a-9152-4d90-84cf-65035dfd7b29','62320139-42e9-437f-b65a-ac0ffadf16f4','435cfe31-de4d-4699-a022-79fbc930c540'];
  const local={MARKET_ORIGIN:origin,SUPABASE_URL:auth,SUPABASE_PUBLISHABLE_KEY:'synthetic-local',DATABASE_URL:'postgres://synthetic.invalid/secure',SESSION_SECRET:'synthetic-chat-test-only-32-characters'};
  const savedEnv=Object.fromEntries(Object.keys(local).map(key=>[key,process.env[key]]));
  Object.assign(process.env,local);
  const db=new PGlite(), g=globalThis as typeof globalThis & {nhPool?:unknown};
  const prior=g.nhPool;
  t.after(async()=>{
    for(const [k,v] of Object.entries(savedEnv))if(v===undefined)delete process.env[k];else process.env[k]=v;
    g.nhPool=prior;
    await db.close();
  });
  await db.exec("CREATE TABLE nh_documents(workspace text,kind text,id text,data jsonb,updated timestamptz DEFAULT now(),PRIMARY KEY(workspace,kind,id))");
  const email=(id:string)=>id.slice(0,8)+'@example.invalid';
  for(const [i,id] of ids.entries())await db.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','access',$1,$2)",[
    id,JSON.stringify({email:email(id),status:i===2?'pending':'approved',scope:'personal'}),
  ]);
  let onInsert:((args:unknown[])=>void)|null=null;
  g.nhPool={query:async (statement:string,args:unknown[]=[])=>{
    if(/^\s*INSERT/i.test(statement)&&args[0]!=='personal-rate-limit')onInsert?.(args);
    const result=await db.query(statement,args);
    return {...result,rowCount:result.rows.length||result.affectedRows};
  }};

  let calls=0;
  let providerInput='';
  let upstreamStopped=false,asked:(()=>void)|null=null;
  t.mock.method(globalThis,'fetch',async (input:string,init?:RequestInit)=>{
    if(input===auth+'/auth/v1/user'){
      const token=new Headers(init?.headers).get('Authorization')?.slice(7)||'';
      if(!ids.includes(token))return new Response(null,{status:401});
      return Response.json({id:token,email:email(token),email_confirmed_at:'2026-11-19'});
    }
    assert.equal(input,'https://api.openai.com/v1/responses');
    assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer api-fixture-one');
    calls++;
    if(String(init?.body).includes('멈춤 테스트')){
      asked?.();
      return new Promise<Response>((_,reject)=>init!.signal!.addEventListener('abort',()=>{upstreamStopped=true;reject(init!.signal!.reason);},{once:true}));
    }
    providerInput=String(init?.body);
    const payload=JSON.parse(providerInput);
    if(payload.stream){
      assert.match(JSON.stringify(payload),/표로 요약하는 편을 선호합니다/);
      return new Response('data: '+JSON.stringify({type:'response.output_text.delta',delta:'다듬은 일정입니다.'})+'\n\ndata: {"type":"response.completed"}\n\n',
        {headers:{'Content-Type':'text/event-stream'}});
    }
    const message=String(init?.body);
    if(message.includes('설명 붙은 결과'))return Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',
      text:'요청하신 할 일입니다.\n```json\n{"title":"설명 뒤의 할 일","detail":"중괄호 {예시}"}\n```\n확인해 주세요.'}]}]});
    const result=message.includes('카드 테스트')?{title:'세 줄 안내',theme:'mint',slides:[{headline:'첫 장',body:'합성 이미지용',label:'안내'}]}:
      message.includes('일정 테스트')?{title:'고객 미팅',detail:'업무 협의',dueOn:'2026-11-20',dueTime:'14:20'}:
      message.includes('메일 테스트')?{subject:'시험 안내',body:'발송 전 검토용'}:{title:'회의 준비',detail:'다음 안건을 확인',dueOn:null};
    return Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(result)}]}]});
  });

  function request(path:string,id:string,options:{method?:string;body?:unknown;actor?:string}={}){
    const method=options.method||'GET';
    return new NextRequest(origin+path,{method,headers:{
      Origin:origin,Cookie:'nh_access='+id,'X-Personal-Account':options.actor||id,'Content-Type':'application/json',
    },...(options.body?{body:JSON.stringify(options.body)}:{})});
  }
  assert.equal((await history(request('/api/personal/ai/chat',ids[2]))).status,403);
  assert.equal((await history(request('/api/personal/ai/chat',ids[0],{actor:ids[1]}))).status,409);
  const saved=await configure(request('/api/personal/ai/providers',ids[0],{method:'POST',body:{action:'save',provider:'openai',model:'gpt-4.1-mini',apiKey:'api-fixture-one'}}));
  assert.equal(saved.status,200);
  assert.doesNotMatch(await saved.text(),/api-fixture-one/);
  assert.equal(calls,0);
  const profilePath='/api/personal/ai/profile';
  const preference='표로 요약하는 편을 선호합니다.';
  const change=(id:string,instructions:string,version:number)=>writeProfile(request(profilePath,id,{method:'POST',body:{instructions,version}}));
  assert.equal((await getProfile(request(profilePath,ids[2]))).status,403);
  assert.equal((await getProfile(request(profilePath,ids[0],{actor:ids[1]}))).status,409);
  assert.deepEqual(await (await change(ids[0],preference,0)).json(),{instructions:preference,version:1});
  assert.equal((await change(ids[0],'이전 화면의 수정',0)).status,409);
  assert.deepEqual(await (await getProfile(request(profilePath,ids[1]))).json(),{instructions:'',version:0});
  await personalWorkspace(ids[0]).create({kind:'task',title:'사용자 A의 업무',detail:'외부 요청에는 포함하지 않는 본문',dueOn:null,dueTime:null,done:false});
  const personalContext=await (await getProfile(request(profilePath+'?today=1',ids[0]))).text();
  assert.match(personalContext,/사용자 A의 업무/);
  assert.doesNotMatch(personalContext,/외부 요청에는 포함하지 않는 본문|표로 요약/);
  assert.doesNotMatch(await (await getProfile(request(profilePath+'?today=1',ids[1]))).text(),/사용자 A의 업무/);
  assert.equal(calls,0);
  const ask=(mode:string,prompt:string,id=ids[0],skill?:string)=>chat(request('/api/personal/ai/chat',id,{method:'POST',body:{mode,prompt,provider:'openai',skill}}));
  assert.equal((await ask('chat','연결 없는 계정',ids[1])).status,409);
  assert.equal((await ask('mail','구분되지 않은 받는 주소')).status,400);
  assert.equal((await ask('chat','알 수 없는 프리셋',ids[0],'__proto__')).status,400);
  assert.equal(calls,0);
  async function run(mode:string,prompt:string,skill?:string){
    const response=await ask(mode,prompt,ids[0],skill);
    assert.equal(response.status,200);
    assert(response.headers.get('Content-Type')?.startsWith('text/event-stream'));
    const text=await response.text();
    assert(!text.includes('event: error'),text);
    const record=text.split('\n').find((line,i,arr)=>line.startsWith('data: ')&&arr[i-1]==='event: done');
    assert(record);
    return JSON.parse(record.slice(6)).message;
  }
  assert.equal((await run('chat','안녕','weekly')).response,'다듬은 일정입니다.');
  assert.match(providerInput,/답변 프리셋: 주간 리뷰/);
  assert.equal((await personalWorkspace(ids[0]).list()).length,1,'a chat skill does not create tasks');
  assert.equal((await run('task','회의 준비 할 일을 추가')).action.kind,'task');
  assert.match(providerInput,/답변 프리셋: 실행 계획/);
  assert((await personalWorkspace(ids[0]).list()).some(task=>task.title==='회의 준비'));
  assert.equal((await personalWorkspace(ids[1]).list()).length,0);
  assert.equal((await run('schedule','일정 테스트','none')).action.kind,'schedule');
  assert.doesNotMatch(providerInput,/답변 프리셋:/);
  assert((await personalWorkspace(ids[0]).list()).some(item=>item.title==='고객 미팅'&&item.dueTime==='14:20'));
  const result=await run('cards','카드 테스트');
  assert.equal(result.action.slides,1);
  assert.equal((await getPersonalCard(ids[0],result.action.id)).title,'세 줄 안내');
  await assert.rejects(()=>getPersonalCard(ids[1],result.action.id),{status:404});
  assert.equal((await run('mail','메일 테스트 reader@example.invalid')).action.kind,'mail');
  assert.equal((await listPersonalMail(ids[0]))[0].status,'draft');
  assert.equal((await listPersonalMail(ids[1])).length,0);
  assert.equal((await (await history(request('/api/personal/ai/chat',ids[0]))).json()).messages.length,5);
  assert.equal((await (await history(request('/api/personal/ai/chat',ids[1]))).json()).messages.length,0);
  assert.equal(calls,5);

  // 중단: 화면에서 멈추면 AI 호출도 멈추고 아무것도 저장하지 않는다.
  const messages=async()=>(await (await history(request('/api/personal/ai/chat',ids[0]))).json()).messages;
  const until=async(check:()=>boolean|Promise<boolean>)=>{for(let i=0;i<200;i++){if(await check())return;await new Promise(done=>setTimeout(done,10));}assert.fail('timed out');};
  const stoppable=async(mode:string,prompt:string,stop:AbortController)=>chat(new NextRequest(origin+'/api/personal/ai/chat',{method:'POST',signal:stop.signal,headers:{
    Origin:origin,Cookie:'nh_access='+ids[0],'X-Personal-Account':ids[0],'Content-Type':'application/json'},body:JSON.stringify({mode,prompt,provider:'openai'})}));
  for(const mode of ['chat','task']){
    const stop=new AbortController();upstreamStopped=false;
    const started=new Promise<void>(resolve=>{asked=resolve;});
    const response=await stoppable(mode,'멈춤 테스트',stop);
    await started;stop.abort();
    await response.text().catch(()=>'');
    assert.equal(upstreamStopped,true,mode+' stops the provider call');
    assert.equal((await messages()).length,5,mode+' stores nothing after a stop');
  }
  // 할 일을 만드는 순간에 멈춰도 만든 일과 대화 기록이 함께 남는다(기록 없는 할 일이 생기지 않게).
  const late=new AbortController(),before=(await personalWorkspace(ids[0]).list()).length;
  onInsert=()=>{onInsert=null;late.abort();};
  const partial=await stoppable('task','회의 준비 한 번 더',late);
  await partial.text().catch(()=>'');
  await until(async()=>(await messages()).length===6);
  assert.equal((await personalWorkspace(ids[0]).list()).length,before+1);
  assert.equal((await messages()).some((message:{action?:{kind:string},prompt:string})=>message.prompt==='회의 준비 한 번 더'&&message.action?.kind==='task'),true);
  // 같은 요청 ID를 다시 보내면 AI도 다시 부르지 않고 저장된 결과를 돌려준다. 실패한 요청은 다시 받을 수 있다.
  const requestId='00000000-0000-4000-8000-0000000000aa';
  const now=Date.now;Date.now=()=>now()+61_000; // past the per-minute chat limit used up above
  const repeat=(id=ids[0],mode='task',key:unknown=requestId)=>chat(request('/api/personal/ai/chat',id,{method:'POST',body:{mode,prompt:'같은 요청',provider:'openai',requestId:key}}));
  const tasks=async()=>(await personalWorkspace(ids[0]).list()).length,start=await tasks(),spent=calls;
  const first=await(await repeat()).text(),second=await(await repeat()).text();
  const doneOf=(text:string)=>JSON.parse(text.split('event: done\ndata: ')[1].split('\n')[0]).message;
  assert.deepEqual(doneOf(second),doneOf(first));
  assert.equal(await tasks(),start+1);assert.equal(calls,spent+1);
  assert.equal((await repeat(ids[0],'task','bad')).status,400);
  const mark=(data:string,age:string)=>db.query("UPDATE nh_documents SET data=$1,updated=now()-$2::interval WHERE kind='personal-ai-request' AND id=$3",[data,age,ids[0]+':'+requestId]);
  await mark(JSON.stringify({ownerId:ids[0]}),'10 seconds');
  assert.equal((await repeat()).status,425,'a request still being handled is not run twice');
  assert.equal(await tasks(),start+1);
  await mark(JSON.stringify({ownerId:ids[0]}),'3 minutes');
  assert.match(await(await repeat()).text(),/event: done/,'a killed request can be taken over');
  assert.equal(await tasks(),start+2);
  const failedId='00000000-0000-4000-8000-0000000000bb',stopped=new AbortController();
  const begun=new Promise<void>(resolve=>{asked=resolve;});
  const cut=await chat(new NextRequest(origin+'/api/personal/ai/chat',{method:'POST',signal:stopped.signal,headers:{
    Origin:origin,Cookie:'nh_access='+ids[0],'X-Personal-Account':ids[0],'Content-Type':'application/json'},body:JSON.stringify({mode:'task',prompt:'멈춤 테스트',provider:'openai',requestId:failedId})}));
  await begun;stopped.abort();await cut.text().catch(()=>'');
  await until(async()=>!(await db.query("SELECT 1 FROM nh_documents WHERE kind='personal-ai-request' AND id=$1",[ids[0]+':'+failedId])).rows.length);
  assert.equal(await tasks(),start+2,'a stopped request stores nothing and frees its ID');
  // 모델이 JSON 앞뒤에 설명을 붙여도 다시 부르지 않고 저장한다.
  Date.now=()=>now()+122_000;
  const wrapped=calls;
  assert.equal((await run('task','설명 붙은 결과')).action.title,'설명 뒤의 할 일');
  assert.equal(calls,wrapped+1);
  // 시간이 다 되어 끝난 요청은 화면에 이유를 알린다(사용자가 멈춘 것과 다르다).
  const deadline=new AbortController(),timeout=AbortSignal.timeout.bind(AbortSignal);
  const clock=t.mock.method(AbortSignal,'timeout',(ms:number)=>ms===75_000?deadline.signal:timeout(ms));
  const waiting=new Promise<void>(resolve=>{asked=resolve;});
  const slow=await ask('chat','멈춤 테스트');
  await waiting;deadline.abort(new DOMException('timeout','TimeoutError'));
  assert.match(await slow.text(),/event: error\ndata: .*시간/);
  clock.mock.restore();
  // 긴 대화와 자료가 많은 프로젝트: 한도를 넘으면 오래된 대화부터 덜 보내고 계속 답한다.
  const long=(n:number)=>'가'.repeat(n),projectId='00000000-0000-4000-8000-0000000000cc';
  await db.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','personal-workbench',$1,$2)",[ids[0],JSON.stringify({ownerId:ids[0],decisions:[],projects:[{
    id:projectId,name:'긴 프로젝트',rules:long(1600),version:1,sources:Array.from({length:12},(_,i)=>({id:String(i),label:long(80),ref:long(300),addedAt:''}))}]})]);
  for(let i=0;i<6;i++)await db.query("INSERT INTO nh_documents(workspace,kind,id,data,updated) VALUES('live','personal-ai-message',$1,$2,now()+$3::interval)",[
    ids[0]+':long-'+i,JSON.stringify({id:'long-'+i,ownerId:ids[0],projectId,provider:'openai',mode:'chat',prompt:'지난 질문 '+i+long(2000),response:long(2000),createdAt:''}),i+' seconds']);
  const answer=await(await chat(request('/api/personal/ai/chat',ids[0],{method:'POST',body:{mode:'chat',prompt:long(5990)+'새 질문',provider:'openai',projectId}}))).text();
  assert.match(answer,/event: done/);
  assert.match(providerInput,/새 질문/);assert.match(providerInput,/지난 질문 5/);assert.doesNotMatch(providerInput,/지난 질문 0/);
  Date.now=now;
  // 서버 취소 설정은 채팅에만 켠다. 원클릭 만들기는 화면을 떠나도 끝까지 만들고 저장해야 한다.
  const deployment=JSON.parse(readFileSync('vercel.json','utf8'));
  assert.deepEqual(deployment.functions,{'src/app/api/personal/ai/chat/route.ts':{supportsCancellation:true}});
});
