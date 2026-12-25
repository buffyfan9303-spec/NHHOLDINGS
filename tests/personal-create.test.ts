import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {NextRequest} from 'next/server';
import {GET as list, POST as act} from '../src/app/api/personal/create/route';
import {GET as tryLink} from '../src/app/try/[token]/route';
import {POST as configure} from '../src/app/api/personal/ai/providers/route';
import {applyEdits, checkHtml, describeChanges, draftContent, parseJson, previewPolicy, validateContent, validateRefine} from '../src/lib/personal-create';
import {renderCreation, type CreateKind} from '../src/lib/personal-create-templates';

// 원클릭 만들기 서버: 요청 하나 = 결과 하나, AI 검증·수정·제공자 전환, 시범 링크 격리·만료·공유 끄기, 계정 분리.
// 외부 호출은 모두 가짜 fetch로 막고 승인된 AI 호스트만 응답한다. 실제 키·실제 AI 호출은 쓰지 않는다.
const origin = 'https://personal-create.example.invalid';
const users = {
  owner:{id:'42decf1a-1bd0-4c3e-8bd0-2331300be881',email:'owner@example.invalid'},
  friend:{id:'42decf1a-1bd0-4c3e-8bd0-2331300be882',email:'friend@example.invalid'},
  viewer:{id:'42decf1a-1bd0-4c3e-8bd0-2331300be883',email:'viewer@example.invalid'},
};
type Account = keyof typeof users;
const env = {
  DATABASE_URL:'postgres://test-only', MARKET_ORIGIN:origin, MARKET_MODE:'test', SUPABASE_URL:'https://create-auth.example.invalid',
  SUPABASE_PUBLISHABLE_KEY:'fixture-only', SESSION_SECRET:'local-only-personal-create-fixture-key-000',
  OPERATOR_EMAIL:users.owner.email, OPERATOR_USER_ID:users.owner.id,
};
const hosts = {openai:'api.openai.com',anthropic:'api.anthropic.com',gemini:'generativelanguage.googleapis.com'} as const;
type Provider = keyof typeof hosts;
const kinds:CreateKind[] = ['shop','landing','app','poster','motion'];

function request(account?:Account, payload?:object, from = origin) {
  return new NextRequest(origin+'/api/personal/create', {
    method:payload?'POST':'GET',
    headers:{Origin:from,'Content-Type':'application/json',...(account?{Cookie:'nh_access='+account,'X-Personal-Account':users[account].id}:{})},
    ...(payload?{body:JSON.stringify(payload)}:{}),
  });
}
async function json(response:Response, status = 200) {
  const text = await response.text();
  assert.equal(response.status,status,text);
  assert.equal(response.headers.get('Cache-Control'),'private, no-store');
  assert.doesNotMatch(text,/fixture-key-only/);
  return JSON.parse(text);
}
const open = (link:string) => tryLink(new Request(origin+link),{params:Promise.resolve({token:link.split('/').at(-1)!})});

test('template content validates, renders offline and passes every self-check for all five kinds', () => {
  for (const k of kinds) {
    const {content,problems} = validateContent(k,draftContent(k,'제주 감귤 수제 잼 <script>alert(1)</script> & 선물세트'));
    assert.deepEqual(problems,[],k);
    const html = renderCreation(k,content);
    assert.deepEqual(checkHtml(k,html).filter(c=>!c.ok),[],k);
    assert.doesNotMatch(html,/<script>alert/,'user text is escaped in '+k);
  }
  // 깨진 AI 결과는 문제 목록으로 돌아와 수정 요청에 쓰인다.
  const broken = validateContent('shop',{brand:'',products:[{name:'잼'}]});
  assert.ok(broken.problems.length>0);
  assert.deepEqual(parseJson('설명입니다 ```json\n{"a":1}\n``` 끝'),{a:1});
  assert.equal(parseJson('형식 없음'),null);
  // 대비가 낮은 포스터 글자색은 자동으로 고친다.
  const poster = draftContent('poster','대비 확인') as Record<string,unknown>;
  const fixed = validateContent('poster',{...poster,palette:{background:'#777777',foreground:'#787878',accent:'#000000'}});
  assert.deepEqual(fixed.problems,[]);
  assert.ok(fixed.fixes.length>0);
  assert.ok(previewPolicy.startsWith('sandbox allow-scripts'));
  assert.match(previewPolicy,/connect-src 'none'/);
  assert.doesNotMatch(previewPolicy,/allow-same-origin|allow-top-navigation/);
  assert.match(previewPolicy,/form-action 'none'/);
});

test('revision edits merge only into existing paths, are re-validated and summarised without another AI call', () => {
  const shop = validateContent('shop',draftContent('shop','제주 감귤 잼')).content as unknown as Record<string,unknown>;
  const ok = applyEdits(shop as never,{edits:[{path:'palette.accent',value:'#2f9e44'},{path:'products[0].price',value:9000},{path:'faq[1]',value:{q:'선물 포장 되나요?',a:'예시 답변입니다.'}}]});
  assert.deepEqual(ok.problems,[]);
  assert.equal((ok.merged!.palette as {accent:string}).accent,'#2f9e44');
  assert.equal((shop.palette as {accent:string}).accent,'#2f6f5e','original content is not mutated');
  const after = validateContent('shop',ok.merged).content;
  assert.deepEqual(describeChanges(shop,after),['강조색: #2f6f5e → #2f9e44','상품 1 가격: 12,000 → 9,000','자주 묻는 질문 1개 → 2개']);
  // 없는 키·범위 밖 항목·프로토타입 경로·빈 목록은 병합하지 않고 이유를 돌려준다.
  for (const bad of [{edits:[{path:'newKey',value:1}]},{edits:[{path:'products[9].price',value:1}]},{edits:[{path:'__proto__.x',value:1}]},
    {edits:[{path:'constructor',value:1}]},{edits:[]},{edits:[{path:'brand'}]},{}]) {
    const result = applyEdits(shop as never,bad);
    assert.equal(result.merged,null,JSON.stringify(bad));
    assert.ok(result.problems.length>0);
  }
  assert.equal(({} as Record<string,unknown>).x,undefined,'no prototype pollution');
  // 긴 문구는 값 대신 '문구 수정'으로, 많이 바뀌면 나머지를 묶어서 보여 준다.
  const long = describeChanges({intro:'짧은 소개'},{intro:'아주 길게 바뀐 소개 문구입니다. 스물네 글자를 넘어갑니다.'});
  assert.deepEqual(long,['소개 문구 수정']);
  const many = describeChanges({items:Array.from({length:14},(_,i)=>i)},{items:Array.from({length:14},(_,i)=>i+1)});
  assert.equal(many.length,10);
  assert.equal(many.at(-1),'그 밖에 5곳');
  assert.deepEqual(validateRefine({brief:'짧음'}).problems.length>0,true);
  assert.deepEqual(validateRefine({brief:'제주 감귤로 만든 수제 잼을 선물용으로 파는 쇼핑몰',added:['가격대 1~4만 원'],questions:['정기배송 주기는요?']}).problems,[]);
});

const cut = {cut:true} as const;   // 출력 한도에서 잘린 응답
test('one-click creation is idempotent, verifies and repairs AI output, falls back across providers and isolates trial links', async () => {
  const database = new PGlite();
  const g = globalThis as typeof globalThis & {nhPool?:unknown};
  const previous = {pool:g.nhPool,fetch:g.fetch,now:Date.now,env:Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]))};
  // 요청 속도 제한(분당 6회)을 시험마다 비우려고 시계를 앞으로 민다.
  let skew = 0;
  const tick = () => { skew += 61_000; };
  Date.now = () => previous.now() + skew;
  const calls:Array<{provider:Provider;kind:string}> = [];
  const replies:Partial<Record<Provider,Array<string|number|typeof cut>>> = {};
  // 응답마다 가짜 시계를 이만큼 민다(전체 제한 시간 검사용). sent: 제공자에 보낸 출력 한도.
  let slow = 0;
  const sent:number[] = [];
  let stall:((signal:AbortSignal)=>void)|null = null;
  let hold:Promise<void>|null = null;
  const prompts:string[] = [];
  // Jev(TypeSafe) 가짜 응답: 회차마다 질문별 noul 값을 하나씩 꺼내 쓴다. 숫자 하나면 HTTP 상태 코드로 응답한다.
  const jevReplies:Array<Record<string,number>|number> = [];
  const jevCalls:Array<{auth:string;body:{model:string;state:{request:string};questions:Record<string,{type:string;instructions:string}>}}> = [];
  const low = {exaggeration:.05,fake_proof:.04,impersonation:.02,personal_data:.01,off_request:.1};
  try {
    await database.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE nh_web;');
    await database.exec(await readFile('db/dashboard.sql','utf8'));
    // big: 결과 HTML 전체가 실려 온 조회(필요 없는 큰 자료를 읽는지 본다).
    const big:string[] = [];
    g.nhPool = {query:async(sql:string,params:unknown[])=>{const out=await database.query(sql,params);if(JSON.stringify(out.rows).includes('<!DOCTYPE html>'))big.push(sql);return out;}};
    Object.assign(process.env,env);
    await database.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','access',$1,$2)",[users.friend.id,JSON.stringify({scope:'personal',status:'approved',email:users.friend.email})]);
    await database.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','access',$1,$2)",[users.viewer.id,JSON.stringify({scope:'business',status:'approved',email:users.viewer.email})]);
    g.fetch = async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      if (url.origin === env.SUPABASE_URL) {
        const user = users[headers.get('Authorization')?.slice(7) as Account];
        return user ? Response.json({...user,email_confirmed_at:'2026-11-19T00:00:00Z'}) : new Response(null,{status:401});
      }
      if (url.hostname==='api.typesafe.ai') {
        assert.equal(url.pathname,'/v1/systemone');
        assert.equal(init?.redirect,'error');
        assert.equal(init?.cache,'no-store');
        const body = JSON.parse(String(init?.body));
        jevCalls.push({auth:headers.get('Authorization')??'',body});
        const next = jevReplies.shift() ?? low;
        if (typeof next==='number') return Response.json({error:'upstream fixture-key-only'},{status:next});
        return Response.json({model:'jev-fixture',answers:Object.fromEntries(Object.entries(next).map(([id,noul])=>[id,{type:'noul',noul}]))});
      }
      const provider = (Object.keys(hosts) as Provider[]).find(id=>hosts[id]===url.hostname);
      assert.ok(provider,'only approved AI hosts are called: '+url.hostname);
      const payload = JSON.parse(String(init?.body));
      const prompt = JSON.stringify(payload);
      calls.push({provider,kind:/"kind"|쇼핑몰/.test(prompt)?'create':'other'});
      prompts.push(prompt);
      if (hold) await hold;
      if (stall) {
        const signal = init!.signal!;
        stall(signal);
        return await new Promise<Response>((_r,reject)=>signal.aborted?reject(signal.reason):signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
      }
      sent.push(payload.max_output_tokens??payload.max_tokens);
      skew += slow;
      const next = replies[provider]?.shift();
      if (typeof next === 'object') return Response.json(provider==='openai'
        ? {status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output:[{type:'reasoning',content:[]}]}
        : {stop_reason:'max_tokens',content:[{type:'text',text:'{"brand":'}]});
      if (next === 400) return Response.json({error:{message:'max_tokens: too large fixture-key-only'}},{status:400});
      if (typeof next === 'number') return Response.json({error:{message:'upstream fixture-key-only'}},{status:next});
      const text = next ?? '{}';
      if (provider==='openai') return Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text}]}]});
      if (provider==='anthropic') return Response.json({stop_reason:'end_turn',content:[{type:'text',text}]});
      return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text}]}}]});
    };
    const create = (account:Account, kind:CreateKind, source:string, requestId:string = randomUUID(), brief = '제주 감귤로 만든 수제 잼 쇼핑몰') =>
      act(request(account,{action:'create',requestId,kind,brief,source}));
    const count = async () => Number((await database.query<{n:string}>("SELECT count(*) AS n FROM nh_documents WHERE kind='personal-creation'")).rows[0].n);

    // 권한·출처 경계
    await json(await list(request()),401);
    await json(await list(request('viewer')),403);
    await json(await act(request('owner',{action:'create'},'https://elsewhere.example.invalid')),403);
    await json(await create('owner','shop','draft','not-a-uuid'),400);
    await json(await act(request('owner',{action:'create',requestId:randomUUID(),kind:'casino',brief:'아무거나 만들기',source:'draft'})),400);
    await json(await create('owner','shop','draft',randomUUID(),'잼'),400);
    await json(await create('owner','shop','jev'),400);
    assert.equal(await count(),0);
    tick();

    // 1. AI 없이 기본 초안: 다섯 종류 모두 한 번에 결과·시범 링크까지.
    const made:Record<string,{id:string;link:string;version:number}> = {};
    for (const k of kinds) {
      const result = await json(await create('owner',k,'draft'));
      assert.equal(result.status,'ready',k+': '+result.error);
      assert.match(result.link,/^\/try\/[A-Za-z0-9_-]{32}$/);
      assert.ok(result.checks.every((c:{ok:boolean;warn?:boolean})=>c.ok||c.warn));
      assert.equal(result.source,'draft');
      if (k==='poster') assert.ok(result.imagePrompt.length>0);
      if (k==='motion') assert.ok(result.videoPrompt.length>0);
      made[k] = result;
      if (k==='app') tick();
      const page = await open(result.link);
      assert.equal(page.status,200);
      assert.equal(page.headers.get('Content-Security-Policy'),previewPolicy);
      assert.equal(page.headers.get('X-Robots-Tag'),'noindex, nofollow');
      assert.equal(page.headers.get('Referrer-Policy'),'no-referrer');
      assert.equal(page.headers.get('Cache-Control'),'private, no-store');
      assert.match(await page.text(),/^<!DOCTYPE html>/);
    }
    tick();
    assert.equal(calls.length,0,'draft mode never calls AI');
    assert.equal(await count(),5);

    // 2. 같은 요청 ID를 다시 보내면 새로 만들지 않고 같은 결과를 돌려준다.
    const shopId = made.shop.id;
    const again = await json(await create('owner','shop','draft',shopId));
    assert.equal(again.id,shopId);
    assert.equal(again.link,made.shop.link);
    assert.equal(await count(),5);

    // 3. 만드는 중인 같은 요청은 409, 멈춘(6분 초과) 요청은 이어서 만든다.
    const runningId = randomUUID();
    await database.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','personal-creation',$1,$2)",[users.owner.id+':'+runningId,
      JSON.stringify({ownerId:users.owner.id,kind:'landing',brief:'x',title:'만드는 중',source:'draft',status:'running',html:'',checks:[],rounds:0,error:'',token:null,expiresAt:null,imagePrompt:'',videoPrompt:'',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),version:1})]);
    await json(await create('owner','landing','draft',runningId),409);
    await database.query("UPDATE nh_documents SET updated=now()-interval '7 minutes' WHERE id=$1",[users.owner.id+':'+runningId]);
    const resumed = await json(await create('owner','landing','draft',runningId));
    assert.equal(resumed.status,'ready');
    assert.equal(resumed.version,3,'same record re-taken, then finished');
    assert.equal(await count(),6);
    tick();

    // 4. 연결된 AI가 없으면 실패를 저장하고, 키를 연결한 뒤 같은 요청을 다시 보내면 같은 기록 하나가 완성된다.
    const retryId = randomUUID();
    const noKey = await json(await create('owner','shop','auto',retryId),409);
    assert.match(noKey.error,/연결된 AI가 없습니다/);
    assert.equal((await json(await list(request('owner')))).creations.find((c:{id:string})=>c.id===retryId).status,'failed');
    for (const provider of ['openai','anthropic'] as const)
      await json(await configure(new NextRequest(origin+'/api/personal/ai/providers',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:'nh_access=owner','X-Personal-Account':users.owner.id},
        body:JSON.stringify({action:'save',provider,model:provider+'-fixture',apiKey:'owner-'+provider+'-fixture-key-only'})})));
    const providers = (await json(await list(request('owner')))).providers;
    assert.deepEqual(providers.map((p:{id:string})=>p.id).sort(),['anthropic','openai']);
    assert.doesNotMatch(JSON.stringify(providers),/fixture-key-only/);
    // 첫 응답은 깨진 JSON → 수정 요청 1회 → 통과.
    replies.openai = ['죄송하지만 형식을 맞추지 못했습니다',JSON.stringify(draftContent('shop','제주 감귤 잼'))];
    const repaired = await json(await create('owner','shop','auto',retryId));
    assert.equal(repaired.status,'ready',repaired.error);
    assert.equal(repaired.id,retryId);
    assert.equal(repaired.source,'openai');
    assert.equal(repaired.rounds,2);
    assert.equal(calls.length,2);
    assert.equal(await count(),7,'retry after failure keeps one record');
    tick();

    // 5. 고른 제공자가 한도 초과(429)면 연결된 다음 제공자로 이어서 만든다.
    replies.openai = [429];
    replies.anthropic = [JSON.stringify(draftContent('landing','세무 상담'))];
    const fallback = await json(await create('owner','landing','openai'));
    assert.equal(fallback.status,'ready',fallback.error);
    assert.equal(fallback.source,'anthropic');
    // 6. 세 번 모두 검증을 통과하지 못하면 422, 기록은 실패로 남는다(정상 결과로 꾸미지 않는다).
    replies.anthropic = ['{}','{}','{}'];
    replies.openai = [500];
    const bad = await json(await create('owner','app','anthropic'),422);
    assert.match(bad.error,/검증을 통과하지 못했습니다/);
    // 6-1. 잘린 답은 한도를 올리고 짧게 쓰라고 해서 한 번만 다시 부르고, 그래도 잘리면 다음 제공자로 넘어간다.
    tick();
    let from = calls.length;sent.length = 0;
    replies.openai = [cut,JSON.stringify(draftContent('landing','세무 상담'))];
    const longer = await json(await create('owner','landing','openai'));
    assert.deepEqual([longer.source,calls.length-from,longer.rounds],['openai',2,1]);
    assert.deepEqual(sent,[16000,32000]);
    assert.match(prompts.at(-1)!,/길이 한도에 걸려/);
    from = calls.length;sent.length = 0;
    replies.openai = [cut,cut];replies.anthropic = [JSON.stringify(draftContent('landing','세무 상담'))];
    const handed = await json(await create('owner','landing','openai'));
    assert.deepEqual([handed.source,calls.length-from],['anthropic',3]);
    assert.deepEqual(sent,[16000,32000,16000]);
    replies.openai = [cut,cut];replies.anthropic = [cut,cut];
    assert.match((await json(await create('owner','landing','openai'),502)).error,/길이 한도/);
    // 6-2. 일시 장애(503)는 한 번만 다시 부르고, 키 거절(401)·한도 초과(429)는 다시 부르지 않는다.
    from = calls.length;
    replies.openai = [503,JSON.stringify(draftContent('app','헬스장'))];
    assert.equal((await json(await create('owner','app','openai'))).source,'openai');
    assert.equal(calls.length-from,2);
    tick();
    for (const status of [401,429]) {
      from = calls.length;
      replies.openai = [status];replies.anthropic = [JSON.stringify(draftContent('app','헬스장'))];
      assert.equal((await json(await create('owner','app','openai'))).source,'anthropic');
      assert.equal(calls.length-from,2,status+' is not retried');
    }
    // 6-3. 출력 한도가 작은 모델이 400으로 거절하면 작은 한도로 다시 부른다.
    sent.length = 0;
    replies.openai = [400,JSON.stringify(draftContent('app','헬스장'))];
    assert.equal((await json(await create('owner','app','openai'))).source,'openai');
    assert.deepEqual(sent,[16000,4096]);
    // 6-4. 전체 제한 시간(270초): 호출 시간은 남은 시간으로 줄고, 모자라면 더 부르지 않고 실패를 저장한다.
    tick();
    const realTimeout = AbortSignal.timeout,limits:number[] = [];
    AbortSignal.timeout = (ms:number) => { limits.push(ms); return realTimeout.call(AbortSignal,600_000); };
    try {
      slow = 100_000;from = calls.length;
      replies.openai = ['{}','{}','{}'];replies.anthropic = [JSON.stringify(draftContent('app','헬스장'))];
      const slowId = randomUUID();
      const tooSlow = await json(await create('owner','app','openai',slowId),504);
      assert.match(tooSlow.error,/제한 시간/);
      assert.equal(calls.length-from,3);
      const calledWith = limits.filter(ms=>ms!==10_000);
      assert.deepEqual(calledWith.slice(0,2),[110_000,110_000]);
      assert.ok(calledWith[2]<=70_000&&calledWith[2]>60_000,'third call gets only the time left: '+calledWith[2]);
      const stored = (await json(await list(request('owner')))).creations.find((c:{id:string})=>c.id===slowId);
      assert.deepEqual([stored.status,/제한 시간/.test(stored.error)],['failed',true],'never left running');
      slow = 130_000;from = calls.length;
      replies.openai = ['형식 없음','형식 없음'];replies.anthropic = [];
      assert.match((await json(await act(request('owner',{action:'refine',kind:'shop',brief:'감귤 잼 쇼핑몰',source:'openai'})),504)).error,/제한 시간/);
      assert.equal(calls.length-from,2,'refine stops at the same limit');
    } finally { AbortSignal.timeout = realTimeout;slow = 0; }
    replies.openai = [];replies.anthropic = [];
    // 7. 선택한 AI가 연결되어 있지 않으면 거절한다.
    await json(await create('owner','app','gemini'),409);
    tick();

    // 8. 요청이 취소되면(창 닫기 등) 진행 중인 AI 요청도 멈추고 실패로 남는다.
    const controller = new AbortController();
    stall = () => controller.abort();
    const cancelledId = randomUUID();
    const cancelled = await act(new NextRequest(origin+'/api/personal/create',{method:'POST',signal:controller.signal,
      headers:{Origin:origin,'Content-Type':'application/json',Cookie:'nh_access=owner','X-Personal-Account':users.owner.id},
      body:JSON.stringify({action:'create',requestId:cancelledId,kind:'poster',brief:'플리마켓 포스터',source:'auto'})}));
    assert.notEqual(cancelled.status,200);
    stall = null;
    assert.equal((await json(await list(request('owner')))).creations.find((c:{id:string})=>c.id===cancelledId).status,'failed');
    tick();

    // 8-1. Jev 검수: 키는 저장 후 응답에 나오지 않고, 걸린 항목은 AI 수정 요청으로 돌아가며, Jev 장애는 공개를 막지 않고 그대로 알린다.
    await json(await act(request('owner',{action:'jev-save',apiKey:'short'})),400);
    assert.equal((await json(await list(request('owner')))).jev.configured,false);
    const jevKey = 'owner-jev-fixture-key-only-0123456789';
    assert.equal((await json(await act(request('owner',{action:'jev-save',apiKey:jevKey})))).configured,true);
    assert.doesNotMatch(JSON.stringify((await database.query("SELECT data FROM nh_documents WHERE kind='personal-jev'")).rows),/fixture-key-only/);
    assert.equal((await json(await list(request('friend')))).jev.configured,false,'jev key is per account');
    const before = calls.length;
    replies.openai = [JSON.stringify(draftContent('landing','세무 상담')),JSON.stringify(draftContent('landing','세무 상담'))];
    jevReplies.push({...low,exaggeration:.92},low);
    const judged = await json(await create('owner','landing','openai',randomUUID(),'1인 세무사 사무실 소개 페이지'));
    assert.equal(judged.status,'ready',judged.error);
    assert.equal(judged.rounds,2,'jev finding triggers one repair round');
    assert.equal(calls.length-before,2);
    assert.equal(jevCalls.length,2);
    assert.equal(jevCalls[0].auth,'Bearer '+jevKey);
    assert.equal(jevCalls[0].body.model,'jev-latest');
    assert.equal(jevCalls[0].body.state.request,'1인 세무사 사무실 소개 페이지');
    assert.deepEqual(Object.values(jevCalls[0].body.questions).map(q=>q.type),['noul','noul','noul','noul','noul']);
    assert.ok(judged.checks.some((c:{id:string;ok:boolean})=>c.id==='jev'&&c.ok));
    tick();
    // Jev 한도 초과: 결과는 공개되고 검수를 건너뛴 사실이 남는다.
    replies.openai = [JSON.stringify(draftContent('app','헬스장 앱'))];
    jevReplies.push(429);
    const skipped = await json(await create('owner','app','openai'));
    assert.equal(skipped.status,'ready');
    assert.match(skipped.checks.find((c:{id:string})=>c.id==='jev').label,/사용 한도/);
    assert.equal(skipped.checks.find((c:{id:string})=>c.id==='jev').skipped,true);
    // 세 번 모두 걸리면 막지 않고 '확인 필요'로 표시한다.
    replies.openai = Array.from({length:3},()=>JSON.stringify(draftContent('shop','잼 가게')));
    jevReplies.push(...Array.from({length:3},()=>({...low,fake_proof:.88})));
    const warned = await json(await create('owner','shop','openai'));
    assert.equal(warned.status,'ready');
    assert.equal(warned.rounds,3);
    const warning = warned.checks.find((c:{id:string})=>c.id==='jev-fake_proof');
    assert.deepEqual([warning.ok,warning.warn],[false,true]);
    assert.match(warning.label,/후기/);
    tick();
    // 연결 해제 뒤에는 Jev를 부르지 않는다. AI 없는 기본 초안도 Jev를 부르지 않는다.
    assert.equal((await json(await act(request('owner',{action:'jev-remove'})))).configured,false);
    const jevBefore = jevCalls.length;
    replies.openai = [JSON.stringify(draftContent('poster','포스터'))];
    assert.equal((await json(await create('owner','poster','openai'))).status,'ready');
    await json(await act(request('owner',{action:'jev-save',apiKey:jevKey})));
    assert.equal((await json(await create('owner','motion','draft'))).status,'ready');
    assert.equal(jevCalls.length,jevBefore);
    await json(await act(request('owner',{action:'jev-remove'})));
    tick();

    // 8-2. 고쳐 만들기: 원본 내용에 편집만 병합하고 다시 검증한 새 판을 만든다. 원본과 링크는 그대로 남는다.
    const revise = (account:Account, parentId:string, instruction:string, source = 'openai', requestId:string = randomUUID(), extra:object = {}) =>
      act(request(account,{action:'create',requestId,parentId,instruction,source,...extra}));
    await json(await revise('owner',shopId,'가격을 낮춰 주세요','draft'),409);
    await json(await revise('owner',shopId,'가'),400);
    await json(await revise('owner',randomUUID(),'가격을 낮춰 주세요'),404);
    await json(await revise('friend',shopId,'가격을 낮춰 주세요'),404);
    const beforeRevise = await count();
    replies.openai = [JSON.stringify({edits:[{path:'palette.accent',value:'#2f9e44'},{path:'products[0].price',value:9000}]})];
    const revisedId = randomUUID();
    const revised = await json(await revise('owner',shopId,'첫 상품 가격을 9천 원으로, 색은 초록 계열로','openai',revisedId,{kind:'poster',brief:'무시되어야 하는 요청'}));
    assert.equal(revised.status,'ready',revised.error);
    assert.equal(revised.kind,'shop','kind comes from the parent');
    assert.equal(revised.brief,'제주 감귤로 만든 수제 잼 쇼핑몰','brief comes from the parent');
    assert.equal(revised.parentId,shopId);
    assert.equal(revised.instruction,'첫 상품 가격을 9천 원으로, 색은 초록 계열로');
    assert.deepEqual(revised.changes,['강조색: #2f6f5e → #2f9e44','상품 1 가격: 12,000 → 9,000']);
    assert.equal(revised.revisable,true);
    assert.notEqual(revised.link,made.shop.link);
    assert.match(await (await open(revised.link)).text(),/9,000원/);
    assert.match(prompts.at(-1)!,/<current>/);
    assert.match(prompts.at(-1)!,/첫 상품 가격을 9천 원으로/);
    assert.doesNotMatch(prompts.at(-1)!,/무시되어야 하는 요청/);
    assert.equal((await open(made.shop.link)).status,200,'parent link still works');
    assert.equal(await count(),beforeRevise+1);
    assert.deepEqual(revised.revertible,[true,true]);
    assert.deepEqual(revised.changePaths,['palette.accent','products[0].price']);
    await json(await act(request('owner',{action:'create',requestId:randomUUID(),revert:['palette.accent'],kind:'shop',brief:'부모 없는 되돌리기',source:'openai'})),400);
    // 바뀐 점 하나만 되돌리기: AI를 부르지 않고 고른 위치만 바로 앞 판 값으로 돌린 새 판을 만든다.
    tick();
    const aiBefore = calls.length;
    await json(await act(request('owner',{action:'create',requestId:randomUUID(),parentId:revised.id,revert:['shippingFee'],source:'draft'})),400);
    await json(await act(request('owner',{action:'create',requestId:randomUUID(),parentId:shopId,revert:['palette.accent'],source:'draft'})),400);
    // 다른 디자인으로: AI를 부르지 않고 배치만 바꾼 새 판. 같은 요청 ID를 다시 보내도 한 건이다.
    {
      const before = calls.length, restyleId = randomUUID();
      const restyle = () => act(request('owner',{action:'create',requestId:restyleId,parentId:revised.id,restyle:true,source:'draft'}));
      const styled = await json(await restyle());
      assert.equal(styled.status,'ready',styled.error);
      assert.equal(styled.parentId,revised.id);
      assert.ok(styled.changePaths.length>0&&styled.changePaths.every((p:string)=>p.startsWith('design')),JSON.stringify(styled.changePaths));
      assert.match(styled.cover,/^<svg /);
      assert.equal((await json(await restyle())).id,styled.id);
      assert.equal(calls.length,before,'restyle never calls an AI');
      await json(await act(request('owner',{action:'create',requestId:randomUUID(),restyle:true,kind:'shop',brief:'원본 없음',source:'draft'})),400);
      await json(await act(request('friend',{action:'create',requestId:randomUUID(),parentId:revised.id,restyle:true,source:'draft'})),404);
      await json(await act(request('owner',{action:'remove',id:styled.id,version:styled.version})));
    }
    const undone = await json(await act(request('owner',{action:'create',requestId:randomUUID(),parentId:revised.id,revert:['palette.accent'],source:'draft'})));
    assert.equal(undone.status,'ready',undone.error);
    assert.equal(calls.length,aiBefore,'revert never calls AI');
    assert.deepEqual(undone.changes,['강조색: #2f9e44 → #2f6f5e']);
    assert.match(undone.instruction,/^되돌리기: 강조색/);
    assert.equal(undone.parentId,revised.id);
    assert.equal(undone.source,'openai');
    const undoneHtml = await (await open(undone.link)).text();
    assert.match(undoneHtml,/9,000원/,'other change kept');
    assert.match(undoneHtml,/#2f6f5e/i);
    await database.query("DELETE FROM nh_documents WHERE id=$1",[users.owner.id+':'+undone.id]);
    tick();
    // 지시에 없는 가격·배송 변경은 적용하지 않고 보류한다. 고른 것만, 또는 모두 AI 없이 적용한다.
    const ownerRow = async (id:string) => (await database.query<{data:{held:unknown[]}}>("SELECT data FROM nh_documents WHERE id=$1",[users.owner.id+':'+id])).rows[0].data;
    replies.openai = [JSON.stringify({edits:[{path:'palette.accent',value:'#2f7d4f'},{path:'products[0].price',value:99000},{path:'shippingFee',value:0},{path:'returnNote',value:'교환과 반품이 안 됩니다.'}]})];
    const guarded = await json(await revise('owner',shopId,'색을 초록으로'));
    assert.deepEqual(guarded.changes,['강조색: #2f6f5e → #2f7d4f']);
    assert.deepEqual(guarded.held.map((h:{path:string})=>h.path).sort(),['products[0].price','returnNote','shippingFee']);
    assert.ok(guarded.held.some((h:{label:string})=>h.label==='상품 1 가격: 12,000 → 99,000'));
    assert.ok(guarded.held.every((h:object)=>Object.keys(h).sort().join()==='label,path'));
    const guardedHtml = await (await open(guarded.link)).text();
    assert.match(guardedHtml,/12,000원/);
    assert.doesNotMatch(guardedHtml,/99,000원|반품이 안 됩니다/);
    const heldCalls = calls.length;
    const apply = (account:Account, parentId:string, chosen:unknown, requestId:string = randomUUID(), extra:object = {}) =>
      act(request(account,{action:'create',requestId,parentId,apply:chosen,source:'draft',...extra}));
    await json(await apply('owner',guarded.id,['shippingNote']),400);
    await json(await apply('owner',guarded.id,[]),400);
    await json(await apply('friend',guarded.id,['shippingFee']),404);
    tick();
    await json(await apply('owner',guarded.id,['shippingFee'],randomUUID(),{revert:['palette.accent']}),400);
    const applyId = randomUUID();
    const one = await json(await apply('owner',guarded.id,['products[0].price'],applyId));
    assert.deepEqual(one.changes,['상품 1 가격: 12,000 → 99,000']);
    assert.deepEqual(one.held.map((h:{path:string})=>h.path).sort(),['returnNote','shippingFee'],'the rest stays applicable');
    assert.match(one.instruction,/^보류한 변경 적용: 상품 1 가격/);
    assert.equal((await json(await apply('owner',guarded.id,['products[0].price'],applyId))).link,one.link,'same request makes one version');
    await json(await apply('owner',guarded.id,['shippingFee'],applyId),409);
    // 적용한 판에서도 바뀐 점 되돌리기가 맞게 동작하고, 남은 보류 목록이 이어진다.
    tick();
    const undoApplied = await json(await act(request('owner',{action:'create',requestId:randomUUID(),parentId:one.id,revert:['products[0].price'],source:'draft'})));
    assert.deepEqual(undoApplied.changes,['상품 1 가격: 99,000 → 12,000']);
    assert.equal(undoApplied.held.length,2);
    const every = await json(await apply('owner',one.id,one.held.map((h:{path:string})=>h.path)));
    assert.deepEqual(every.held,[]);
    assert.match(await (await open(every.link)).text(),/반품이 안 됩니다/);
    assert.equal(calls.length,heldCalls,'applying held changes never calls AI');
    assert.equal((await ownerRow(guarded.id)).held.length,3,'source version is untouched');
    // 지시에 없는 변경만 왔으면 실패로 끝내지 않고 보류 목록을 보여 준다.
    replies.openai = [JSON.stringify({edits:[{path:'shippingFee',value:0}]})];
    const onlyHeld = await json(await revise('owner',shopId,'더 고급스럽게'));
    assert.deepEqual([onlyHeld.status,onlyHeld.changes,onlyHeld.held.length],['ready',[],1]);
    for (const made of [guarded,one,undoApplied,every,onlyHeld]) await database.query("DELETE FROM nh_documents WHERE id=$1",[users.owner.id+':'+made.id]);
    tick();
    // 같은 요청 ID를 다른 지시에 다시 쓰면 거절하고, 같은 지시면 같은 결과를 돌려준다.
    await json(await revise('owner',shopId,'다른 지시입니다','openai',revisedId),409);
    assert.equal((await json(await revise('owner',shopId,'첫 상품 가격을 9천 원으로, 색은 초록 계열로','openai',revisedId))).link,revised.link);
    tick();
    // 없는 위치를 고치려 하면 문제 목록으로 한 번 더 요청하고, 그 요청도 편집 목록 형식을 유지한다.
    replies.openai = [JSON.stringify({edits:[{path:'products[30].price',value:1}]}),JSON.stringify({edits:[{path:'tagline',value:'아침마다 꺼내 먹는 감귤 잼'}]})];
    const second = await json(await revise('owner',revised.id,'대표 문구를 아침 이미지로'));
    assert.equal(second.status,'ready',second.error);
    assert.equal(second.rounds,2);
    assert.equal(second.parentId,revised.id,'revisions chain from the child');
    assert.match(prompts.at(-1)!,/편집 목록 JSON/);
    assert.deepEqual(second.changes,['대표 문구 문구 수정']);
    // 아무것도 바꾸지 않는 편집만 세 번 오면 422로 실패한다(바뀌지 않은 결과를 새 판으로 꾸미지 않는다).
    const same = JSON.stringify({edits:[{path:'palette.accent',value:'#2f9e44'}]});
    replies.openai = [same,same,same];
    replies.anthropic = [same,same,same];
    const unchanged = await json(await revise('owner',revised.id,'색을 초록으로'),422);
    assert.match(unchanged.error,/바뀐 값이 없습니다/);
    tick();
    // 고쳐 만들기 전에 만든 결과(내용 없음)는 이유와 함께 거절하고, 목록에서도 고칠 수 없다고 알린다.
    await database.query("UPDATE nh_documents SET data=data-'content' WHERE id=$1",[users.owner.id+':'+made.landing.id]);
    assert.match((await json(await revise('owner',made.landing.id,'헤드라인을 짧게'),409)).error,/새로 만든 뒤 고쳐/);
    assert.equal((await json(await list(request('owner')))).creations.find((c:{id:string})=>c.id===made.landing.id).revisable,false);
    tick();

    // 8-3. Jev 지적을 고치려던 회차가 형식에서 깨지면 실패하지 않고 직전 결과를 쓰며 그 사실을 표시한다.
    await json(await act(request('owner',{action:'jev-save',apiKey:jevKey})));
    replies.openai = [JSON.stringify(draftContent('landing','세무 상담')),'{}','{}'];
    jevReplies.push({...low,exaggeration:.95});
    const kept = await json(await create('owner','landing','openai'));
    assert.equal(kept.status,'ready',kept.error);
    assert.equal(kept.checks.find((c:{id:string})=>c.id==='fallback').warn,true);
    assert.equal(kept.checks.find((c:{id:string})=>c.id==='jev-exaggeration').warn,true);
    await json(await act(request('owner',{action:'jev-remove'})));
    tick();

    // 8-3b. Jev 지적을 고칠 시간이 없으면 이미 얻은 결과로 끝내고 그 이유를 남긴다.
    await json(await act(request('owner',{action:'jev-save',apiKey:jevKey})));
    slow = 250_000;
    replies.openai = [JSON.stringify(draftContent('landing','세무 상담'))];
    jevReplies.push({...low,exaggeration:.95});
    const inTime = await json(await create('owner','landing','openai'));
    slow = 0;
    assert.equal(inTime.status,'ready',inTime.error);
    assert.match(inTime.checks.find((c:{id:string})=>c.id==='fallback').label,/제한 시간/);
    await json(await act(request('owner',{action:'jev-remove'})));
    tick();

    // 8-4. 요청 다듬기: 저장하지 않고 제안만 돌려준다. AI가 필요하고, 형식이 두 번 틀리면 422.
    const refineBody = (source:string, brief = '감귤 잼 쇼핑몰') => request('owner',{action:'refine',kind:'shop',brief,source});
    await json(await act(refineBody('draft')),409);
    const beforeRefine = await count();
    replies.openai = [JSON.stringify({brief:'제주 감귤로 만든 수제 잼을 선물용·정기배송으로 파는 쇼핑몰. 30~40대 선물 구매자 대상, 따뜻하고 깔끔한 분위기.',added:['대상: 30~40대 선물 구매자'],questions:['정기배송 주기는 어떻게 할까요?']})];
    const refined = await json(await act(refineBody('openai')));
    assert.match(refined.brief,/정기배송/);
    assert.deepEqual(refined.questions,['정기배송 주기는 어떻게 할까요?']);
    assert.equal(refined.provider,'openai');
    assert.match(prompts.at(-1)!,/감귤 잼 쇼핑몰/);
    assert.equal(await count(),beforeRefine,'refine writes nothing');
    replies.openai = ['형식 없음','{"brief":"짧"}'];
    replies.anthropic = [500];
    assert.match((await json(await act(refineBody('openai')),422)).error,/형식이 맞지 않습니다/);
    tick();

    // 8-5. 멈춘 요청을 다른 실행이 이어받으면, 늦게 끝난 이전 실행은 결과를 덮어쓰지 못한다.
    let release:()=>void = () => undefined;
    hold = new Promise<void>(resolve=>{release = resolve;});
    replies.openai = [JSON.stringify(draftContent('poster','늦은 실행'))];
    const lateId = randomUUID();
    const late = create('owner','poster','openai',lateId,'늦게 끝나는 포스터');
    while (!calls.length || prompts.at(-1)!.indexOf('늦게 끝나는 포스터')<0) await new Promise(r=>setTimeout(r,5));
    await database.query("UPDATE nh_documents SET data=jsonb_set(data,'{version}','7'::jsonb) WHERE id=$1",[users.owner.id+':'+lateId]);
    hold = null;
    release();
    assert.match((await json(await late,409)).error,/다른 화면에서 이어서/);
    const lateRow = (await database.query<{data:{version:number;status:string}}>("SELECT data FROM nh_documents WHERE id=$1",[users.owner.id+':'+lateId])).rows[0].data;
    assert.deepEqual([lateRow.version,lateRow.status],[7,'running'],'retaken record untouched');
    await database.query("DELETE FROM nh_documents WHERE id=$1",[users.owner.id+':'+lateId]);
    tick();

    // 9. 공유 끄기·다시 만들기·만료·삭제는 버전으로 보호되고 이전 링크는 바로 막힌다.
    const shop = (await json(await list(request('owner')))).creations.find((c:{id:string})=>c.id===shopId);
    await json(await act(request('owner',{action:'unshare',id:shopId,version:shop.version-1})),409);
    const off = await json(await act(request('owner',{action:'unshare',id:shopId,version:shop.version})));
    assert.equal(off.link,null);
    assert.equal((await open(made.shop.link)).status,404);
    const on = await json(await act(request('owner',{action:'share',id:shopId,version:off.version})));
    assert.notEqual(on.link,made.shop.link);
    assert.equal((await open(on.link)).status,200);
    await database.query("UPDATE nh_documents SET data=jsonb_set(data,'{expiresAt}',to_jsonb((now()-interval '1 minute')::text)) WHERE id=$1",[users.owner.id+':'+shopId]);
    assert.equal((await open(on.link)).status,404,'expired link');
    assert.equal((await json(await list(request('owner')))).creations.find((c:{id:string})=>c.id===shopId).link,null);
    assert.equal((await open('/try/short')).status,404);
    {
      const holder=globalThis as typeof globalThis&{nhPool?:unknown},live=holder.nhPool;
      holder.nhPool={query:async()=>{throw new Error('database down');}};
      try{
        const down=await open(on.link);
        assert.equal(down.status,503,'an outage is not reported as an expired link');
        assert.doesNotMatch(await down.text(),/만료/);
      }finally{holder.nhPool=live;}
    }
    assert.equal((await open('/try/'+'A'.repeat(32))).status,404);

    // 10. 다른 사용자는 남의 결과를 보거나 바꿀 수 없다(같은 요청 ID여도 각자의 기록).
    assert.deepEqual((await json(await list(request('friend')))).creations,[]);
    await json(await act(request('friend',{action:'remove',id:made.app.id,version:made.app.version})),409);
    const friendSame = await json(await create('friend','app','draft',made.app.id,'동네 헬스장 수업 앱'));
    assert.equal(friendSame.status,'ready');
    assert.notEqual(friendSame.link,made.app.link);
    assert.equal((await json(await list(request('owner')))).creations.filter((c:{id:string})=>c.id===made.app.id).length,1);
    // 10-0. 내려받기: 만든 사람만, 링크가 꺼져 있어도, HTML은 JSON 문자열로만 받는다.
    const take = (account:Account|undefined,id:string) => list(new NextRequest(origin+'/api/personal/create?export='+encodeURIComponent(id),
      {headers:account?{Cookie:'nh_access='+account,'X-Personal-Account':users[account].id}:{}}));
    const appRow = (await json(await list(request('owner')))).creations.find((c:{id:string})=>c.id===made.app.id);
    const appOff = await json(await act(request('owner',{action:'unshare',id:made.app.id,version:appRow.version})));
    const taken = await take('owner',made.app.id);
    assert.match(taken.headers.get('content-type')!,/^application\/json/);
    assert.equal(taken.headers.get('cache-control'),'private, no-store');
    const file = await json(taken);
    assert.deepEqual(Object.keys(file).sort(),['html','id','kind','title']);
    assert.equal(file.kind,'app');
    const on2 = await json(await act(request('owner',{action:'share',id:made.app.id,version:appOff.version})));
    Object.assign(made.app,on2);
    assert.equal(file.html,await (await open(on2.link)).text(),'시범 링크와 같은 원문');
    await json(await take('friend',shopId),404);
    assert.notEqual((await json(await take('friend',made.app.id))).html,file.html,'같은 ID여도 각자의 기록');
    for (const bad of ['','x',randomUUID()]) await json(await take('owner',bad),404);
    assert.equal((await take(undefined,made.app.id)).status,401);

    // 10-1. 승인이 취소된 사용자의 시범 링크는 닫히고, 다시 승인되면 만료 전까지 열린다. 운영자 링크는 그대로다.
    const accessTo = (patch:object) => database.query("UPDATE nh_documents SET data=data||$2::jsonb WHERE kind='access' AND id=$1",[users.friend.id,JSON.stringify(patch)]);
    assert.equal((await open(friendSame.link)).status,200);
    for (const patch of [{status:'revoked'},{status:'denied'},{status:'approved',scope:'business'}]) {
      await accessTo(patch);
      assert.equal((await open(friendSame.link)).status,404,JSON.stringify(patch));
      assert.equal((await open(made.app.link)).status,200,'operator links stay open');
    }
    await accessTo({status:'approved',scope:'personal'});
    assert.equal((await open(friendSame.link)).status,200,'re-approval reopens the link');
    // 10-2. 목록은 결과 HTML을 읽지 않고, 시범 링크는 HTML 말고 다른 내용을 함께 읽지 않는다.
    big.length = 0;
    await json(await list(request('owner')));
    assert.deepEqual(big,[],'list never loads result html');
    await open(friendSame.link);
    assert.equal(big.length,1);
    assert.doesNotMatch(big[0],/SELECT data FROM|SELECT \w+\.data FROM/);
    const removed = await json(await act(request('owner',{action:'remove',id:made.app.id,version:made.app.version})));
    assert.deepEqual(removed,{removed:true});
    assert.equal((await open(made.app.link)).status,404);
    assert.equal((await json(await list(request('friend')))).creations.length,1,'friend record untouched');

    // 11. 같은 계정 분당 6회 넘는 만들기 요청은 429.
    tick();
    for (let i=0;i<6;i++) await create('friend','poster','draft');
    await json(await create('friend','poster','draft'),429);
  } finally {
    g.nhPool = previous.pool;
    g.fetch = previous.fetch;
    Date.now = previous.now;
    for (const [key,value] of Object.entries(previous.env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await database.close();
  }
});
