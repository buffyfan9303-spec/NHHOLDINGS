'use strict';

// 메일 → 할 일 → 승인한 일정 1회 → 주간 리뷰 동선을 실제 화면(personal.html과 public/one 정적 자산 그대로)에서 확인한다.
// API는 모두 이 파일 안의 가짜 응답이다. 저장·발송·외부 호출이 없고, 화면 배율과 글꼴 설정은 브라우저 기본값(100%)이다.
// NURI_ASSISTANT_SHOTS=<폴더>를 주면 단계별 화면을 저장하고, NURI_ASSISTANT_MATRIX=full이면 기기 크기 에뮬레이션을 더 돈다.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');

const source='https://assistant-flow.test';
const owner='5d8af025-86e5-4ef0-8fc5-075f6a370001';
const shots=process.env.NURI_ASSISTANT_SHOTS||'';
const full=process.env.NURI_ASSISTANT_MATRIX==='full';
const page0=fs.readFileSync('src/server/personal.html','utf8');
const types={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.json':'application/json','.webmanifest':'application/manifest+json'};
const seoulDay=time=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(time);
const tomorrow=seoulDay(Date.now()+86400_000);
const longName='봄 시즌 고객 제안과 견적 회신 프로젝트 '+'아주 긴 프로젝트 이름 '.repeat(6);
const project={id:'7a1e2b3c-4d5e-4f60-8a9b-0c1d2e3f4b01',name:longName.trim(),rules:'확인된 견적만 인용한다. 확정되지 않은 일정은 확인 필요로 적는다.',version:3,
  updatedAt:new Date(Date.now()-3600_000).toISOString(),presets:{weekly:'매출·문의·미완료 순으로 정리하고 다음 주 첫 행동을 한 줄로 적는다',mail:'존댓말, 세 문단 이내'},
  sources:[{id:'s1',label:'2026 봄 시즌 가격표와 할인 조건 정리 문서',ref:'https://docs.example.invalid/price/2026-spring?version=3&tab=discount',addedAt:new Date(Date.now()-86400_000).toISOString()},
    {id:'s2',label:'거래처 회의 메모',ref:'공유 드라이브 3층 서랍 두 번째 칸',addedAt:new Date(Date.now()-2*86400_000).toISOString()}]};
const mail={id:'abcdefabcdef01',title:'[견적 요청] 봄 시즌 행사 물량과 납기 일정을 이번 주 안에 회신 부탁드립니다 '+'긴 제목 '.repeat(8),
  from:'주식회사 아주긴거래처이름 구매팀 담당자 <purchasing.manager.long.address@partner-company.example.invalid>',
  address:'purchasing.manager.long.address@partner-company.example.invalid',snippet:'안녕하세요. 지난번 말씀드린 봄 시즌 행사 물량 견적을 부탁드립니다.'};

async function scenario(page,label,reduced,engine){
  const calls={approve:0,task:0,propose:0,writes:[]};
  let items=[],approvals=[],approveMode='uncertain';
  const sourceOf=()=>({label:'Gmail · 구매팀 담당자 견적 메일(확인함)',contact:'purchasing.manager.long.address@partner-company.example.invalid / 02-0000-0000'});
  const problems=[];
  page.on('pageerror',error=>problems.push('pageerror: '+error.message));
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==source)return route.abort();
    if(url.pathname==='/personal')return route.fulfill({contentType:'text/html; charset=utf-8',body:page0});
    if(url.pathname.startsWith('/one/')||url.pathname.startsWith('/brand/')){
      const file=path.join('public',decodeURIComponent(url.pathname));
      if(!path.resolve(file).startsWith(path.resolve('public'))||!fs.existsSync(file))return route.fulfill({status:404,body:''});
      return route.fulfill({contentType:types[path.extname(file)]||'application/octet-stream',body:fs.readFileSync(file)});
    }
    if(!url.pathname.startsWith('/api/'))return route.fulfill({status:404,body:''});
    const json=(value,status=200)=>route.fulfill({status,json:value});
    const view=url.searchParams.get('view');
    if(url.pathname==='/api/personal'){
      if(req.method()!=='GET')return json({error:'mock is read-only'},400);
      if(url.searchParams.has('week'))return json({agenda:[]});
      return json({account:{id:owner,email:'fixture@example.invalid',owner:false},items,agenda:[],projects:[{id:project.id,name:project.name}]});
    }
    if(url.pathname==='/api/personal/connectors'){
      assert.equal(req.headers()['x-personal-account'],owner);
      if(req.method()==='GET'){
        if(view==='calendar-status')return json({connected:true});
        if(view==='calendar-approvals')return json({approvals});
        return json({projects:[{id:project.id,name:project.name}],callback:source+'/api/personal/connectors/oauth',
          services:['calendar','gmail','analytics','kakao','notion','github'].map(id=>({id,label:id,connected:id==='gmail'||id==='calendar',config:id==='gmail'||id==='calendar'?'fixture.apps.googleusercontent.com':undefined})),
          tasks:items.filter(item=>item.kind==='task').map(({id,title})=>({id,title}))});
      }
      const input=req.postDataJSON();
      calls.writes.push(input.provider+':'+input.action);
      if(input.action==='read'&&input.provider==='gmail')return json({data:[mail]});
      if(input.action==='task'){
        calls.task++;
        assert.equal(input.messageId,mail.id);
        const task={id:'1a8af025-86e5-4ef0-8fc5-075f6a370aa1',kind:'task',title:input.title,detail:'연락: '+input.contact+'\n출처: '+input.source,dueOn:input.dueOn,dueTime:null,done:false,
          projectId:input.projectId,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),version:1};
        const existing=items.some(item=>item.id===task.id);
        if(!existing)items=[task,...items];
        return json({task:items.find(item=>item.id===task.id),existing,source:{label:input.source,contact:input.contact}});
      }
      if(input.action==='propose'){
        calls.propose++;
        const task=items.find(item=>item.id===input.taskId);
        if(!task)return json({error:'미완료 할 일을 선택해 주세요.'},400);
        const start=new Date(input.date+'T10:00:00+09:00').toISOString(),end=new Date(input.date+'T10:30:00+09:00').toISOString();
        const row={id:'2b8af025-86e5-4ef0-8fc5-075f6a370bb'+calls.propose,taskId:task.id,projectId:task.projectId??null,title:task.title,start,end,state:'proposed',
          source:{label:task.detail.split('\n출처: ')[1],contact:task.detail.split('\n')[0].replace('연락: ','')},createdAt:new Date().toISOString(),approvedAt:null,receipt:null,failure:null};
        approvals=[row,...approvals];
        return json({proposal:{id:row.id,title:row.title,start,end,expiresAt:Date.now()+900_000,source:row.source}});
      }
      if(input.action==='approve'){
        calls.approve++;
        // 응답을 조금 늦춰 연타가 한 번만 전송되는지 본다.
        await new Promise(resolve=>setTimeout(resolve,250));
        const row=approvals.find(item=>item.id===input.proposalId);
        if(!row)return json({error:'이 계정의 일정 제안을 확인해 주세요.'},404);
        row.approvedAt??=new Date().toISOString();
        if(approveMode==='uncertain'){
          approveMode='registered';
          Object.assign(row,{state:'uncertain',failure:{code:'unconfirmed',retryable:true,at:new Date().toISOString(),
            message:'Google Calendar 등록 여부를 확인하지 못했습니다. 등록 완료로 처리하지 않았습니다. ‘등록 여부 다시 확인’으로 같은 일정을 다시 조회해 주세요.'}});
          return json({...row,saved:false});
        }
        Object.assign(row,{state:'registered',failure:null,receipt:{confirmedAt:new Date().toISOString(),via:'found',link:'https://www.google.com/calendar/event?eid=fixture'}});
        return json({...row,saved:true});
      }
      return json({error:'지원하는 작업을 선택해 주세요.'},400);
    }
    if(url.pathname==='/api/personal/workbench'){
      if(req.method()!=='GET')return json({error:'mock is read-only'},400);
      if(view==='channels')return json({social:[],mail:{configured:true,connected:false,paused:false,hasSavedConnection:false},drive:null});
      if(view==='activity')return json({activity:[]});
      if(view==='resume')return json({pending:1,reviews:0,latest:[],firstRun:false});
      if(view==='search')return json({results:/가격표/.test(url.searchParams.get('q')||'')?[
        {type:'source',id:'s1',projectId:project.id,project:project.name,title:project.sources[0].label,excerpt:project.sources[0].ref,at:project.sources[0].addedAt},
        {type:'decision',id:'d1',projectId:project.id,project:project.name,title:'봄 시즌 안내문',excerpt:'가격표 기준으로 안내문 초안을 씁니다',at:new Date().toISOString(),status:'pending'}]:[]});
      return json({projects:[project],decisions:[{id:'d1',category:'content',title:'봄 시즌 안내문',text:'가격표 기준으로 안내문 초안을 씁니다',status:'pending',
        projectId:project.id,projectVersion:3,revision:1,source:'Claude',created:new Date().toISOString()}],connections:[{provider:'claude',active:true,expires:Date.now()+86400_000,updatedAt:new Date().toISOString(),socialRead:false}]});
    }
    if(url.pathname==='/api/personal/project-planning'){
      const start=url.searchParams.get('week'),day=offset=>new Date(Date.parse(start+'T00:00:00Z')+offset*86400_000).toISOString().slice(0,10);
      return json({window:{start,end:day(6),nextStart:day(7),nextEnd:day(13)},completed:[],unfinished:items.filter(item=>item.kind==='task').map(({id,title,dueOn,version})=>({id,title,dueOn,version})),
        approvals:[{id:'d1',title:'봄 시즌 안내문'}],rules:[],performance:null,schedules:approvals,
        drafts:[{id:'d1',title:'봄 시즌 안내문',category:'content',status:'pending',source:'Claude',created:new Date().toISOString(),decided:null,cardId:null,format:null}],
        deliveries:[{id:'m1',kind:'mail',status:'draft',title:'봄 시즌 제안 회신',provider:null,accountId:null,link:null,at:new Date().toISOString(),unconfirmed:false,channel:'Gmail',connected:false,paused:false},
          {id:'p1',kind:'social',status:'published',title:'봄 시즌 소식 게시물',provider:'threads',accountId:'gone',link:null,at:new Date().toISOString(),unconfirmed:false,channel:null,connected:false,paused:null}],
        channels:{mail:{connected:false,paused:false},social:[]}});
    }
    if(url.pathname==='/api/personal/calendar-subscription')return json({enabled:false});
    return json({error:'not mocked'},404);
  });
  const shot=async name=>{
    if(!shots)return;
    fs.mkdirSync(shots,{recursive:true});
    await page.screenshot({path:path.join(shots,label+'-'+name+'.png'),fullPage:true});
  };
  // 가로 넘침·겹침 점검: 문서가 화면보다 넓어지지 않고, 보이는 조작 요소가 화면 밖으로 나가지 않는다.
  const fits=async(scope,step)=>{
    const result=await page.evaluate(selector=>{
      const width=document.documentElement.clientWidth,bad=[];
      for(const node of document.querySelectorAll(selector+' :is(button,a,input,select,textarea,strong,small,p,dd,h3,h4,li)')){
        const box=node.getBoundingClientRect();
        if(!box.width||!box.height||getComputedStyle(node).visibility==='hidden')continue;
        if(box.right>width+1||box.left<-1)bad.push(node.tagName+':'+(node.textContent||node.value||'').trim().slice(0,30)+':'+Math.round(box.left)+'-'+Math.round(box.right));
      }
      // 문서가 넓어졌다면 어떤 요소가 밀어냈는지 함께 알려 준다.
      const wide=document.documentElement.scrollWidth>width+1?[...document.querySelectorAll('body *')].filter(node=>node.getBoundingClientRect().right>width+1)
        .slice(0,6).map(node=>node.tagName+'.'+String(node.className).slice(0,40)+':'+Math.round(node.getBoundingClientRect().right)):[];
      return {scroll:document.documentElement.scrollWidth,width,bad:bad.slice(0,5),wide};
    },scope);
    assert.ok(result.scroll<=result.width+1,label+' '+step+': 문서 가로 넘침 '+result.scroll+' > '+result.width+' '+result.wide.join(', '));
    assert.deepEqual(result.bad,[],label+' '+step+': 화면 밖 요소');
  };
  const touch=async(locator,step)=>{
    const box=await locator.boundingBox();
    assert.ok(box&&box.height>=40&&box.width>=44,label+' '+step+': 누르는 영역이 작다 '+JSON.stringify(box));
  };

  await page.goto(source+'/personal#connector-workflow');
  const root=page.locator('#connector-workflow-root');
  await root.locator('.cw-grid').waitFor();
  // 로고와 모바일 메뉴가 그대로 있다.
  assert.ok(await page.locator('.personal-brand .personal-wordmark').count(),label+': 누리원 로고');
  await fits('#connector-workflow-root','연결 목록');

  // 1. 메일을 불러와 연락·기한·출처를 고쳐 저장한다.
  await root.locator('summary',{hasText:'Gmail'}).click();
  await root.getByRole('button',{name:'받은 메일 불러오기'}).click();
  const open=root.getByRole('button',{name:/메일을 할 일로 저장$/});
  await open.waitFor();
  await touch(open,'할 일로 저장 버튼');
  await open.click();
  const editor=root.locator('.cw-task-editor');
  await editor.waitFor();
  assert.equal(await editor.locator('[name=dueOn]').inputValue(),'','기한은 메일에서 자동으로 채우지 않는다');
  await editor.locator('[name=title]').fill('구매팀 견적 회신 보내기');
  await editor.locator('[name=contact]').fill(sourceOf().contact);
  await editor.locator('[name=dueOn]').fill(tomorrow);
  await editor.locator('[name=source]').fill(sourceOf().label);
  await editor.locator('[name=projectId]').selectOption(project.id);
  assert.doesNotMatch(await editor.innerText(),/null|undefined/,'빈 값이 글자로 새지 않는다');
  await fits('#connector-workflow-root','메일 편집 폼');
  // 데스크톱 WebKit은 select를 맥 기본 모양(고정 높이)으로 그린다. 같은 화면의 기존 select와 같은 동작이라 Chromium에서만 높이를 본다.
  for(const name of ['title','contact','dueOn','source',...(engine==='Chromium'?['projectId']:[])])await touch(editor.locator('[name='+name+']'),name+' 입력');
  if(reduced){
    const running=await page.evaluate(()=>document.getAnimations().filter(item=>item.playState==='running'&&document.getElementById('connector-workflow-root').contains(item.effect?.target)).length);
    assert.equal(running,0,label+': 모션 줄이기에서는 연결 작업 화면에 실행 중인 애니메이션이 없다');
  }
  await shot('1-mail-editor');
  await editor.getByRole('button',{name:'저장하고 일정 제안 만들기'}).click();

  // 2. 일정 제안은 Google Calendar 항목에 뜨고, 아직 저장되지 않았다고 알린다.
  const calendar=root.locator('details[data-provider=calendar]');
  await calendar.getByText('저장 전 제안 — 아직 캘린더에 없습니다').waitFor();
  assert.equal(calls.task,1);
  assert.equal(calls.propose,1);
  assert.equal(calls.approve,0,'제안만으로는 승인 요청이 나가지 않는다');
  assert.match(await calendar.locator('.cw-proposal').innerText(),/출처\s+Gmail · 구매팀 담당자 견적 메일\(확인함\)\s+연락\s+purchasing/);
  await fits('#connector-workflow-root','일정 제안');
  await shot('2-proposal');

  // 3. 승인 버튼을 연달아 눌러도 요청은 한 번이고, 확인하지 못한 결과는 완료로 표시하지 않는다.
  const approve=calendar.getByRole('button',{name:'이 일정을 Google Calendar에 저장'});
  await touch(approve,'승인 버튼');
  await approve.dblclick();
  const alert=calendar.locator('.cw-callout[role=alert]');
  await alert.waitFor();
  assert.equal(calls.approve,1,label+': 연타에도 승인 요청은 한 번');
  assert.match(await alert.innerText(),/등록 여부를 확인하지 못했습니다/);
  assert.equal(await root.getByText('등록 완료 — Google Calendar에서 확인했습니다').count(),0,'불명확한 결과를 완료로 보여 주지 않는다');
  assert.equal(await calendar.locator('.cw-history .cw-badge',{hasText:'등록 여부 미확인'}).count(),1);
  await fits('#connector-workflow-root','미확인 알림');
  await shot('3-uncertain');

  // 4. 다시 확인하면 같은 일정으로 조회해 영수증을 보여 준다.
  const recheck=alert.getByRole('button',{name:/등록 여부 다시 확인$/});
  await touch(recheck,'다시 확인 버튼');
  await recheck.click();
  const receipt=calendar.locator('.cw-receipt');
  await receipt.waitFor();
  assert.equal(calls.approve,2);
  assert.match(await receipt.innerText(),/등록 완료 — Google Calendar에서 확인했습니다[\s\S]*확인 시각[\s\S]*출처/);
  assert.equal(await receipt.getByRole('link',{name:'Google Calendar에서 열기'}).getAttribute('href'),'https://www.google.com/calendar/event?eid=fixture');
  assert.equal(await calendar.locator('.cw-history .cw-badge',{hasText:'등록 완료'}).count(),1);
  await fits('#connector-workflow-root','등록 영수증');
  await shot('4-receipt');

  // 5. 주간 리뷰에 제안·승인·등록 수와 출처가 보인다.
  await receipt.getByRole('link',{name:'주간 리뷰에서 보기'}).click();
  const bench=page.locator('#workbench');
  const schedules=bench.locator('.workbench-week-schedules');
  await schedules.waitFor();
  const counts=(await schedules.locator('.workbench-week-counts').innerText()).replace(/\s+/g,' ');
  assert.match(counts,/1 제안 1 승인 1 등록 0 실패 0 미확인/);
  assert.match(await schedules.innerText(),/구매팀 견적 회신 보내기[\s\S]*등록 완료[\s\S]*출처 Gmail · 구매팀 담당자 견적 메일\(확인함\)/);
  const records=bench.locator('.workbench-week-records');
  assert.match(await records.innerText(),/연결한 메일·SNS 채널이 없습니다/);
  assert.match(await records.innerText(),/봄 시즌 소식 게시물[\s\S]*SNS 계정 연결 안 됨/);
  assert.match(await records.innerText(),/봄 시즌 제안 회신[\s\S]*Gmail 연결 안 됨 · 초안/);
  await fits('#workbench','주간 리뷰');
  await shot('5-weekly-review');

  // 6. 프로젝트 기억: 최근 갱신, 프리셋, 자료 출처.
  await page.evaluate(id=>{location.hash='#workbench?pane=projects&project='+id;},project.id);
  await bench.locator('[data-project-updated]').waitFor();
  assert.match(await bench.locator('[data-project-updated]').innerText(),/기억 v3 · 최근 갱신/);
  assert.equal(await bench.locator('[name=presetMail]').inputValue(),'존댓말, 세 문단 이내');
  assert.equal(await bench.locator('.workbench-sources a').getAttribute('href'),project.sources[0].ref);
  assert.equal(await bench.locator('.workbench-sources a').getAttribute('rel'),'noopener noreferrer');
  await fits('#workbench','프로젝트 기억');
  await shot('6-project-memory');

  // 7. 연결 관리: 공식 연결 안내와 연결되지 않은 방식을 사실대로 보여 준다.
  await page.evaluate(()=>{location.hash='#workbench?pane=connect';});
  await bench.getByRole('heading',{name:'아직 연결되지 않은 방식'}).waitFor();
  const connect=await bench.innerText();
  assert.match(connect,/ChatGPT 구독으로 누리원이 직접 답변 만들기\s*연결 안 됨/);
  assert.match(connect,/Google Workspace 공식 MCP\s*연결 안 됨/);
  assert.match(connect,/누리원에서 직접 승인해야 하는 일[\s\S]*메일 발송, SNS 게시, Google Calendar 일정 등록/);
  await fits('#workbench','연결 관리');
  await shot('7-connect');

  // 8. 업무 검색에서 프로젝트 기억과 승인함을 함께 찾는다.
  await page.evaluate(()=>{location.hash='#search';});
  await page.locator('#personal-search').fill('가격표');
  const memory=page.locator('#personal-search-memory');
  await memory.getByRole('heading',{name:'프로젝트 기억·승인함 2건'}).waitFor();
  assert.equal(await memory.getByRole('link',{name:'봄 시즌 안내문'}).getAttribute('href'),'/personal?review=d1#workbench');
  await page.locator('#personal-search-kind').selectOption('memory');
  await memory.getByRole('heading',{name:'프로젝트 기억·승인함 1건'}).waitFor();
  await fits('[data-personal-view=search]','업무 검색');
  await shot('8-search');

  assert.deepEqual(calls.writes,['gmail:read','gmail:task','calendar:propose','calendar:approve','calendar:approve'],label+': 화면이 보낸 쓰기 요청');
  assert.deepEqual(problems,[],label+': 페이지 오류');
}

// 두 번째 사용자, 계정이 바뀐 뒤 ‘등록 안 됨으로 정리’, 새로고침, 실제 테마 전환 클릭, 모바일 더보기 메뉴, SNS·AI 설정 화면.
// 서버 상태는 이 함수의 메모리에만 있고(새로고침해도 유지), 외부 origin은 모두 막는다.
const second='5d8af025-86e5-4ef0-8fc5-075f6a370002';
async function extras(page,label,engine,width){
  const at=new Date().toISOString(),start=new Date(tomorrow+'T11:00:00+09:00').toISOString(),end=new Date(tomorrow+'T11:30:00+09:00').toISOString();
  const row=(id,title,state,failure,receipt)=>({id,taskId:'t-'+id,projectId:project.id,title,start,end,state,source:{label:'Gmail · 견적 메일',contact:'담당자'},
    createdAt:at,approvedAt:state==='proposed'?null:at,receipt:receipt||null,failure:failure||null});
  const changedText='Google 연결이 바뀌어 처음 등록을 요청한 캘린더인지 확인하지 못했습니다. 지금 연결된 캘린더에는 이 일정이 없습니다. 처음 쓰던 Google 계정으로 다시 연결해 확인하거나, 그 캘린더에 일정이 없음을 직접 확인한 뒤 ‘등록 안 됨으로 정리’를 눌러 주세요.';
  const state={[owner]:[
    row('3c000000-0000-4000-8000-000000000001','재연결 전에 요청한 견적 회신 일정','uncertain',{code:'account-changed',retryable:true,at,message:changedText}),
    row('3c000000-0000-4000-8000-000000000002','응답이 끊긴 거래처 미팅 일정','uncertain',{code:'unconfirmed',retryable:true,at,message:'Google Calendar 등록 여부를 확인하지 못했습니다. 등록 완료로 처리하지 않았습니다.'}),
    row('3c000000-0000-4000-8000-000000000003','등록을 확인한 납기 점검 일정','registered',null,{confirmedAt:at,via:'created',link:'https://www.google.com/calendar/event?eid=fixture2'}),
  ],[second]:[]};
  let who=owner;
  const writes=[],problems=[],headers=new Set();
  page.on('pageerror',error=>problems.push('pageerror: '+error.message));
  page.on('console',message=>{if(message.type()==='error')problems.push('console: '+message.text());});
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==source)return route.abort();
    if(url.pathname==='/personal')return route.fulfill({contentType:'text/html; charset=utf-8',body:page0});
    if(url.pathname.startsWith('/one/')||url.pathname.startsWith('/brand/')){
      const file=path.join('public',decodeURIComponent(url.pathname));
      if(!path.resolve(file).startsWith(path.resolve('public'))||!fs.existsSync(file))return route.fulfill({status:404,body:''});
      return route.fulfill({contentType:types[path.extname(file)]||'application/octet-stream',body:fs.readFileSync(file)});
    }
    if(!url.pathname.startsWith('/api/'))return route.fulfill({status:404,body:''});
    const json=(value,status=200)=>route.fulfill({status,json:value});
    const view=url.searchParams.get('view'),header=req.headers()['x-personal-account'];
    if(header)headers.add(header);
    if(req.method()!=='GET'&&url.pathname!=='/api/personal/connectors')return json({error:'mock is read-only'},400);
    if(url.pathname==='/api/personal/mail-inbox')return json({accounts:[],rules:[],reviews:[],configured:false});
    if(url.pathname==='/api/personal'){
      if(url.searchParams.has('week'))return json({agenda:[]});
      return json({account:{id:who,email:who===owner?'first@example.invalid':'second@example.invalid',owner:false},items:[],agenda:[],projects:who===owner?[{id:project.id,name:project.name}]:[]});
    }
    if(url.pathname==='/api/personal/connectors'){
      assert.equal(header,who,label+': 연결 작업 요청은 로그인한 계정 헤더만 쓴다');
      if(req.method()==='GET'){
        if(view==='calendar-status')return json({connected:true});
        if(view==='calendar-approvals')return json({approvals:state[who]});
        return json({projects:[],callback:source+'/api/personal/connectors/oauth',
          services:['calendar','gmail'].map(id=>({id,label:id,connected:true,config:{configured:true,source:'personal',clientId:'fixture.apps.googleusercontent.com'}}))});
      }
      const input=req.postDataJSON();
      writes.push(input.action+':'+(input.resolve||'')+':'+input.proposalId);
      const target=state[who].find(item=>item.id===input.proposalId);
      if(!target)return json({error:'이 계정의 일정 제안을 확인해 주세요.'},404);
      if(input.action==='approve'&&input.resolve==='not-created'){
        if(target.state!=='uncertain')return json({...target,saved:target.state==='registered'});
        Object.assign(target,{state:'failed',failure:{code:'dismissed',retryable:false,at:new Date().toISOString(),message:'사용자가 Google Calendar에 등록되지 않은 것을 확인해 정리했습니다. 새 일정을 제안할 수 있습니다.'}});
        return json({...target,saved:false});
      }
      return json({error:'지원하는 작업을 선택해 주세요.'},400);
    }
    if(url.pathname==='/api/personal/workbench'){
      if(view==='channels')return json({social:[],mail:{configured:true,connected:false,paused:false,hasSavedConnection:false},drive:null});
      if(view==='activity')return json({activity:[]});
      if(view==='resume')return json({pending:0,reviews:0,latest:[],firstRun:false});
      if(view==='search')return json({results:[]});
      return json({projects:who===owner?[project]:[],decisions:[],connections:[]});
    }
    if(url.pathname==='/api/personal/social')return json({providers:[{id:'instagram',name:'Instagram',configured:true,appSource:'default',redirectUri:source+'/api/personal/social/instagram'},
      {id:'threads',name:'Threads',configured:false,appSource:null,redirectUri:source+'/api/personal/social/threads'}],accounts:[],posts:[]});
    if(url.pathname==='/api/personal/mail')return json({configured:true,connection:{connected:false,paused:false,configured:true,redirectUri:source+'/api/personal/mail/oauth'},items:[]});
    if(url.pathname==='/api/personal/ai/providers')return json({providers:[{id:'openai',configured:false,model:null},{id:'anthropic',configured:false,model:null},{id:'gemini',configured:false,model:null}]});
    if(url.pathname==='/api/personal/ai/profile')return json(url.searchParams.has('today')?{today:{items:[]}}:{instructions:'',version:0});
    if(url.pathname.startsWith('/api/personal/ai/'))return json({messages:[],cards:[],nextPage:null});
    if(url.pathname==='/api/personal/calendar-subscription')return json({enabled:false});
    if(url.pathname==='/api/personal/project-planning')return json({window:null,completed:[],unfinished:[],approvals:[],rules:[],performance:null,schedules:[],drafts:[],deliveries:[],channels:{mail:{connected:false,paused:false},social:[]}});
    return json({error:'not mocked'},404);
  });
  const shot=async name=>{if(shots){fs.mkdirSync(shots,{recursive:true});await page.screenshot({path:path.join(shots,label+'-extra-'+name+'.png'),fullPage:true});}};
  const wide=async step=>{
    const r=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,width:document.documentElement.clientWidth}));
    assert.ok(r.scroll<=r.width+1,label+' '+step+': 가로 넘침 '+r.scroll+' > '+r.width);
  };
  const touch=async(locator,step)=>{
    const box=await locator.boundingBox();
    assert.ok(box&&box.height>=40&&box.width>=44,label+' '+step+': 누르는 영역이 작다 '+JSON.stringify(box));
  };
  const openCalendar=async()=>{
    await page.goto(source+'/personal#connector-workflow');
    const root=page.locator('#connector-workflow-root');
    await root.locator('.cw-grid').waitFor();
    const calendar=root.locator('details[data-provider=calendar]');
    if(!await calendar.evaluate(node=>node.open))await calendar.locator(':scope > summary').click();
    return calendar;
  };

  // 1. 계정이 바뀐 결과 불명 건에만 ‘등록 안 됨으로 정리’가 보인다. 응답만 끊긴 건과 등록 완료 건에는 없다.
  let calendar=await openCalendar();
  const history=calendar.locator('.cw-history');
  const item=title=>history.locator('li',{hasText:title});
  await item('재연결 전에 요청한').waitFor();
  assert.equal(await item('재연결 전에 요청한').getByRole('button',{name:/등록 안 됨으로 정리$/}).count(),1);
  assert.equal(await item('재연결 전에 요청한').getByRole('button',{name:/등록 여부 다시 확인$/}).count(),1,'처음 계정으로 다시 연결해 조회하는 길도 남긴다');
  assert.equal(await item('응답이 끊긴').getByRole('button',{name:/등록 안 됨으로 정리$/}).count(),0,'지금 캘린더로 다시 조회할 수 있는 건에는 정리 버튼을 숨긴다');
  assert.equal(await item('등록을 확인한').getByRole('button').count(),0);
  await touch(item('재연결 전에 요청한').getByRole('button',{name:/등록 안 됨으로 정리$/}),'정리 버튼');
  await wide('정리 전 내역');
  await shot('1-account-changed');
  await item('재연결 전에 요청한').getByRole('button',{name:/등록 안 됨으로 정리$/}).click();
  await calendar.getByText('정리됨 — 캘린더에 등록되지 않은 것으로 기록했습니다').waitFor();
  await item('재연결 전에 요청한').locator('.cw-badge',{hasText:'정리됨 · 등록 안 됨'}).waitFor();
  assert.equal(await item('재연결 전에 요청한').getByRole('button').count(),0,'정리한 건에는 다시 시도·정리 버튼이 없다');
  assert.deepEqual(writes,['approve:not-created:3c000000-0000-4000-8000-000000000001']);
  await wide('정리 후');
  await shot('2-dismissed');

  // 2. 새로고침해도 서버가 준 상태가 그대로이고, 새로고침만으로 쓰기 요청은 나가지 않는다.
  await page.reload();
  calendar=await openCalendar();
  await item('재연결 전에 요청한').locator('.cw-badge',{hasText:'정리됨 · 등록 안 됨'}).waitFor();
  assert.equal(await item('등록을 확인한').locator('.cw-badge',{hasText:'등록 완료'}).count(),1);
  assert.equal(await item('응답이 끊긴').locator('.cw-badge',{hasText:'등록 여부 미확인'}).count(),1);
  assert.equal(writes.length,1,'새로고침은 쓰기 요청을 보내지 않는다');

  // 3. 테마 버튼을 실제로 눌러 바꾸고, 새로고침 뒤에도 유지되는지 본다.
  const themeButton=page.locator('button[data-one-theme]').first();
  const before=await page.evaluate(()=>document.documentElement.dataset.oneTheme);
  await touch(themeButton,'테마 버튼');
  await themeButton.click();
  const after=await page.evaluate(()=>document.documentElement.dataset.oneTheme);
  assert.notEqual(after,before,label+': 테마 버튼으로 실제 전환');
  assert.equal(await page.evaluate(()=>localStorage.getItem('nuri-one-theme')),after);
  await page.reload();
  calendar=await openCalendar();
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.oneTheme),after,'새로고침 뒤에도 고른 테마 유지');
  await wide('테마 전환 후');
  await shot('3-theme-'+after);
  await page.locator('button[data-one-theme]').first().click();
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.oneTheme),before);

  // 4. 모바일: 더보기 메뉴를 터치로 열고 닫는다.
  if(width<900){
    const more=page.locator('#personal-more');
    await touch(more,'더보기 버튼');
    await more.click();
    const menu=page.locator('#personal-menu');
    await menu.waitFor({state:'visible'});
    assert.ok(await page.locator('#personal-menu-links a').count()>=3,label+': 더보기 메뉴 항목');
    await touch(page.locator('#personal-menu-links a[href="#social"]'),'더보기 SNS 항목');
    await wide('더보기 메뉴');
    await shot('4-mobile-menu');
    await page.locator('#personal-menu-close').click();
    await menu.waitFor({state:'hidden'});
  }

  // 5. SNS 화면과 AI 설정: 연결한 계정이 없으면 연결됨으로 보이지 않고, Gemini는 개인 API 키로 쓰는 정식 선택지로 보인다.
  await page.evaluate(()=>{location.hash='#social';});
  const social=page.locator('#personal-social-root');
  await page.locator('[data-personal-view=social]').waitFor({state:'visible'});
  await page.waitForFunction(()=>/Instagram/.test(document.getElementById('personal-social-root')?.textContent||''));
  assert.doesNotMatch(await social.innerText(),/null|undefined/);
  assert.doesNotMatch(await social.innerText(),/연결됨/,'연결한 SNS 계정이 없으면 연결됨으로 보이지 않는다');
  await wide('SNS');
  await shot('5-social');
  await page.locator('#personal-ai-open').click();
  const dock=page.locator('#personal-ai-dock');
  await page.waitForFunction(()=>document.getElementById('personal-ai-dock')?.open===true);
  // 등록한 API가 하나도 없으면 설정이 자동으로 열린다(키를 넣기 전에는 대화 버튼이 잠긴다).
  await page.waitForFunction(()=>document.querySelector('#personal-ai-dock [data-ai-action=settings]')?.getAttribute('aria-expanded')==='true');
  assert.equal(await dock.locator('[data-ai-send]').isDisabled(),true,'API 키를 넣기 전에는 보내기가 잠긴다');
  const settings=page.locator('#personal-ai-settings');
  await settings.waitFor({state:'visible'});
  const options=await settings.locator('select[name=provider] option').allInnerTexts();
  assert.ok(options.includes('Gemini'),label+': AI 설정에 Gemini 개인 API 선택지 '+options.join(','));
  await wide('AI 설정');
  await shot('6-ai-settings');
  await page.keyboard.press('Escape');
  await page.goto(source+'/personal#workbench?pane=connect');
  const bench=page.locator('#workbench');
  await bench.getByRole('heading',{name:'아직 연결되지 않은 방식'}).waitFor();
  const connect=await bench.innerText();
  assert.match(connect,/Gemini\s*연결 안 됨/,'Gemini 앱 연결은 연결 안 됨');
  assert.match(connect,/본인 Gemini API 키[\s\S]*정식으로 사용할 수 있/);
  assert.match(connect,/ChatGPT 구독으로 누리원이 직접 답변 만들기\s*연결 안 됨[\s\S]*별도 승인이 필요/);
  await wide('연결 관리');

  // 6. 두 번째 사용자: 같은 브라우저에서 계정이 바뀌면 그 계정 헤더만 쓰고, 첫 사용자의 일정 기록은 보이지 않는다.
  // 로그아웃 후 다른 계정으로 다시 들어온 것처럼 문서를 새로 연다(해시만 바뀌면 같은 문서가 남는다).
  who=second;await page.goto('about:blank');headers.clear();
  calendar=await openCalendar();
  await calendar.locator('.cw-history').getByText('아직 일정 제안이 없습니다.').waitFor();
  assert.equal(await page.getByText('등록을 확인한 납기 점검 일정').count(),0,label+': 다른 계정의 일정 기록이 보이지 않는다');
  assert.deepEqual([...headers],[second],label+': 두 번째 계정 요청에는 두 번째 계정 헤더만');
  await wide('두 번째 계정');
  await shot('7-second-account');
  assert.equal(writes.length,1);
  // about:blank로 나갈 때 끊긴 요청을 WebKit만 이 문구의 pageerror로 알린다(간헐적). 그 밖의 오류는 그대로 실패다.
  assert.deepEqual(problems.filter(problem=>!/^pageerror: .* due to access control checks\.$/.test(problem)),[],label+': 페이지 오류');
}

(async()=>{
  const engines=[['Chromium',chromium,fs.existsSync(chromium.executablePath())?{}:{channel:'chrome'}],['WebKit',webkit,{}]];
  // 기본 회귀: 모바일 어두운 테마와 PC 밝은 테마. full은 기기 크기(뷰포트만 흉내 낸 에뮬레이션)와 테마 조합을 더 돈다.
  const base=[['390x844',390,844,'dark',false],['1440x900',1440,900,'light',false]];
  const matrix=full?[...base,['390x844',390,844,'light',false],['1440x900',1440,900,'dark',false],
    ['galaxy-s-360x780',360,780,'dark',false],['galaxy-s-360x780',360,780,'light',false],
    ['iphone-pro-402x874',402,874,'dark',false],['iphone-pro-402x874',402,874,'light',true],
    ['fold-cover-344x882',344,882,'dark',true],['fold-open-884x1104',884,1104,'light',false]]:base;
  for(const [name,engine,options] of engines){
    if(full&&name!=='Chromium')continue;
    const browser=await engine.launch({headless:true,...options});
    try{
      for(const [size,width,height,theme,reduced] of matrix){
        const context=await browser.newContext({viewport:{width,height},colorScheme:theme,reducedMotion:reduced?'reduce':'no-preference',locale:'ko-KR',timezoneId:'Asia/Seoul',
          hasTouch:width<900,isMobile:name==='Chromium'&&width<900});
        await context.addInitScript(value=>{try{localStorage.setItem('nuri-one-theme',value);}catch{}},theme);
        const page=await context.newPage();
        page.setDefaultTimeout(15000);
        try{
          await scenario(page,name.toLowerCase()+'-'+size+'-'+theme+(reduced?'-reduced':''),reduced,name);
          assert.equal(await page.evaluate(()=>document.documentElement.dataset.oneTheme),theme);
        }finally{await context.close();}
        console.log(name+' '+size+' '+theme+(reduced?' reduced-motion':'')+' passed');
      }
      // 기본 두 크기에서 두 계정·정리·새로고침·테마 클릭·메뉴·SNS·AI 설정을 확인한다.
      for(const [size,width,height,theme] of base){
        const context=await browser.newContext({viewport:{width,height},colorScheme:theme,locale:'ko-KR',timezoneId:'Asia/Seoul',
          hasTouch:width<900,isMobile:name==='Chromium'&&width<900});
        await context.addInitScript(value=>{try{if(!localStorage.getItem('nuri-one-theme'))localStorage.setItem('nuri-one-theme',value);}catch{}},theme);
        const page=await context.newPage();
        page.setDefaultTimeout(15000);
        try{await extras(page,name.toLowerCase()+'-'+size+'-'+theme,name,width);}finally{await context.close();}
        console.log(name+' '+size+' '+theme+' accounts/dismiss/reload/theme/menu/social/ai passed');
      }
    }finally{await browser.close();}
  }
})().catch(error=>{console.error(error);process.exit(1);});
