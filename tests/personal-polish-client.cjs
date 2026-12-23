'use strict';
// 화면 다듬기 회귀 확인: 화면 제목, 날짜 표기, 일시정지한 반복 업무 안내, 단어 사이 간격, 누르는 영역 44px, 받은 메일 '더 보기' 깜빡임, 만들기 조회 실패 뒤 다시 시도, 로그인 누르는 영역.
// 브라우저(@playwright/test)는 personal-page-fixture.cjs가 연다. 이 문구로 tests/run.mjs가 client 묶음에 넣는다.
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {open,engines,item,day,id,project,source}=require('./personal-page-fixture.cjs');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const go=async(page,hash)=>{await page.evaluate(value=>{location.hash=value;},hash);await pause(150);};
// 화면에 보이는 요소 가운데 가로·세로가 44px에 못 미치는 것.
const small=(page,selector)=>page.locator(selector).evaluateAll(nodes=>nodes.filter(node=>node.checkVisibility()).map(node=>{
  const box=node.getBoundingClientRect();return {text:node.textContent.trim(),width:Math.round(box.width),height:Math.round(box.height)};
}));
async function reachable(page,selector,label){
  await page.locator(selector).first().waitFor();
  const seen=await small(page,selector);
  assert.ok(seen.length,label+' 대상이 없다');
  assert.deepEqual(seen.filter(box=>box.width<44||box.height<44),[],label);
}

engines(async(browser,engine)=>{
  // 화면 제목은 화면 이름을 따라간다.
  {
    const {context,page,errors}=await open(browser,{},{hash:'#home'});
    for(const [hash,name] of [['#home','오늘의 업무'],['#tasks','할 일'],['#mail?tab=rules','메일'],['#connector-workflow','서비스 연결 작업'],['#create','원클릭 만들기']]){
      await go(page,hash);
      assert.equal(await page.title(),name+' | NURI ONE',engine+' '+hash);
    }
    assert.deepEqual(errors,[]);
    await context.close();
  }

  // 오늘 요약줄은 본문 글꼴(고정폭 글꼴은 단어 사이가 벌어진다). 자주 여는 곳 링크는 누를 만한 크기이고 줄 높이는 그대로다.
  for(const width of [390,1280]){
    const items=[item(1,'task','지난 일',{dueOn:day(-1)}),item(2,'link','포털',{detail:'https://a.example.invalid'}),item(3,'link','둘째',{detail:'https://b.example.invalid'})];
    const {context,page}=await open(browser,{items},{width});
    const fonts=await page.evaluate(()=>[document.getElementById('personal-today-summary'),document.body].map(node=>getComputedStyle(node).fontFamily));
    assert.equal(fonts[0],fonts[1],engine+' 요약줄 글꼴');
    await reachable(page,'#personal-pinned strong a',engine+' '+width+' 자주 여는 곳');
    await context.close();
  }

  // 그 밖의 누르는 영역.
  {
    const decisions=[{id:'d1',category:'content',title:'안내',text:'초안',status:'pending',projectId:project.id,projectVersion:3,revision:1,source:'Claude',created:'2026-12-21T01:00:00Z'}];
    const items=[item(1,'task','끝',{done:true}),item(2,'note','메')];
    for(const width of [390,1280]){
      const {context,page,errors}=await open(browser,{decisions,items},{hash:'#getting-started',width});
      await reachable(page,'[data-guide-panel=getting-started] .personal-site-guide-links a',engine+' '+width+' 가이드 링크');
      await go(page,'#workbench?pane=approvals');
      await reachable(page,'.workbench-nav button',engine+' '+width+' 작업대 탭');
      await reachable(page,'[data-workbench-pane] .btn',engine+' '+width+' 승인 목록');
      await go(page,'#files');
      await reachable(page,'.personal-file-setup summary',engine+' '+width+' Drive 설정');
      await reachable(page,'#personal-file-input',engine+' '+width+' 파일 선택');
      await go(page,'#tasks');
      await reachable(page,'#personal-list .personal-action',engine+' '+width+' 편집·삭제');
      assert.deepEqual(errors,[]);
      await context.close();
    }
  }

  // 날짜는 점 표기로 맞춘다(주간 리뷰, 웹사이트 갱신일).
  {
    const at=(start,offset)=>new Date(Date.parse(start+'T00:00:00Z')+offset*86400_000).toISOString().slice(0,10);
    const state={on:{
      'GET /api/personal/project-planning':(input,json,route,url)=>{const start=url.searchParams.get('week');return json({
        window:{start,end:at(start,6),nextStart:at(start,7),nextEnd:at(start,13)},completed:[],unfinished:[{id:id(1),title:'남은 일',dueOn:at(start,2)}],approvals:[],
        rules:[{id:'r1',title:'정산',frequency:'monthly',active:true,nextOn:at(start,9),version:1}],performance:{period:{start,end:at(start,6)},channel:[],site:[]},
        schedules:[],drafts:[],deliveries:[],channels:{mail:{connected:false,paused:false},social:[]}});},
      'GET /api/personal/sites':(input,json)=>json({sites:[{id:id(90),name:'가게',url:'',registrar:'',host:'',renewOn:'2027-01-03',note:'',version:1}],guide:{note:'',version:0},canShare:true}),
    }};
    const {context,page,errors}=await open(browser,state,{hash:'#workbench?pane=weekly'});
    await page.locator('.workbench-repeat').waitFor();
    const weekly=await page.locator('#workbench').innerText();
    assert.doesNotMatch(weekly,/\d{4}-\d{2}-\d{2}/,engine+' 주간 리뷰');
    assert.match(weekly,/\d{4}\.\d{2}\.\d{2} – \d{4}\.\d{2}\.\d{2} · 한국 시간/);
    await go(page,'#sites');
    await page.getByText('갱신 2027.01.03').waitFor();
    assert.deepEqual(errors,[]);
    await context.close();
  }

  // 일시정지한 반복 업무를 같은 내용으로 다시 추가하면 '다시 시작'을 알려 준다. 켜져 있으면 지금 문구 그대로다.
  for(const active of [false,true]){
    const state={on:{
      'GET /api/personal/project-planning':(input,json,route,url)=>{const start=url.searchParams.get('week');return json({
        window:{start,end:day(6),nextStart:day(7),nextEnd:day(13)},completed:[],unfinished:[],approvals:[],
        rules:[{id:'r1',title:'정산',frequency:'monthly',active,nextOn:day(9),version:1}],performance:{period:{start,end:day(6)},channel:[],site:[]},
        schedules:[],drafts:[],deliveries:[],channels:{mail:{connected:false,paused:false},social:[]}});},
      'POST /api/personal/project-planning':(input,json)=>json({id:'r1',created:false}),
    }};
    const {context,page,errors}=await open(browser,state,{hash:'#workbench?pane=weekly'});
    await page.getByText('반복 업무 추가').click();
    const form=page.locator('[data-form="repeat-create"]');
    await form.locator('[name=title]').fill('정산');
    await form.locator('button[type=submit],button:not([type])').click();
    const note=page.locator('[data-workbench-status]');
    await note.filter({hasText:'같은 반복 설정'}).waitFor();
    assert.equal(await note.innerText(),active?'같은 반복 설정이 이미 있습니다.':'같은 반복 설정이 일시정지되어 있습니다. 아래 반복 업무에서 ‘다시 시작’을 눌러 주세요.',engine);
    assert.deepEqual(errors,[]);
    await context.close();
  }

  // 받은 메일 '이전 메일 계속 보기'는 이미 보이는 목록을 다시 흐리게 하지 않는다. 처음 들어올 때의 진입 모션은 남는다.
  {
    const mail=n=>({key:'ga:m'+n,accountId:'ga',messageId:'m'+n,subject:'메일 '+n,from:'x',date:'2026-12-20T01:00:00Z',snippet:'',link:''});
    let calls=0;
    const state={on:{'GET /api/personal/mail-inbox':(input,json)=>json({accounts:[{id:'ga',address:'a@example.invalid',label:'회사',status:'active'}],messages:[mail(++calls)],rules:[],nextCursor:'n'+calls,errors:[],calendarConnected:true,calendars:[],timezones:['Asia/Seoul'],configured:true})}};
    const {context,page,errors}=await open(browser,state,{hash:'#mail'});
    await page.locator('.inbox-list li').first().waitFor();
    const animation=()=>page.locator('.inbox-list').evaluate(node=>getComputedStyle(node).animationName);
    assert.equal(await animation(),'inbox-in');
    await pause(300);
    const before=await page.locator('.inbox-list li').count();
    await page.locator('[data-inbox-more]').click();
    await page.waitForFunction(count=>document.querySelectorAll('.inbox-list li').length>count,before);
    assert.equal(await animation(),'none',engine+' 더 보기에서 목록 전체가 다시 나타난다');
    assert.deepEqual(errors,[]);
    await context.close();
  }

  // 만들기: 조회가 실패하면 '불러오는 중'에 멈추지 않고, 확인 전에는 AI 키가 없다고 말하지 않으며, 다시 누르면 조회한다.
  {
    let broken=true,posts=0;
    const state={on:{'GET /api/personal/create':(input,json)=>broken?json({error:'서버에 잠시 문제가 있습니다.'},503):
      json({kinds:{},providers:[{id:'openai',name:'GPT',model:'m'}],creations:[],jev:{configured:false,version:0}}),
      'POST /api/personal/create':(input,json)=>{posts++;return json({error:'x'},500);}}};
    const {context,page,errors}=await open(browser,state,{hash:'#create'});
    const root=page.locator('#personal-create-root'),select=root.locator('[name=source]');
    await root.getByText('서버에 잠시 문제가 있습니다.').waitFor();
    assert.equal(await select.locator('option:checked').innerText(),'불러오지 못했습니다',engine);
    assert.equal(await root.locator('[data-create-ai-note]').isVisible(),false,'확인하지 못한 AI 연결 상태를 없다고 안내했다');
    broken=false;
    await root.getByLabel('요청 내용').fill('동네 빵집 소개 페이지');
    await root.getByRole('button',{name:'한 번에 만들기'}).click();
    await page.waitForFunction(()=>document.querySelector('#personal-create-root [name=source]').value==='auto');
    assert.equal(posts,0);
    assert.equal(await root.getByLabel('요청 내용').inputValue(),'동네 빵집 소개 페이지');
    assert.deepEqual(errors,[]);
    await context.close();
  }

  // 로그인: 비밀번호 표시·화면 전환·브랜드 링크의 누르는 영역.
  {
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await page.setContent('<main class="nh-login"><div class="nh-login-card"><a class="nh-wordmark" href="#"><img alt="ONE" src="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%22160%22 height=%2230%22/>"></a>'+
      '<div class="nh-login-password"><input id="p" type="password"><button type="button" class="nh-login-reveal" aria-label="비밀번호 표시"></button></div>'+
      '<div class="nh-login-footer"><button type="button" class="nh-login-toggle">로그인</button></div></div></main>');
    await page.addStyleTag({content:'body{margin:0}button{border:0}'+readFileSync('src/app/globals.css','utf8').replace(/^@import[^;]*;/gm,'')});
    await pause(900);
    await reachable(page,'.nh-wordmark,.nh-login-reveal,.nh-login-toggle',engine+' 로그인');
    await page.close();
  }
  console.log(engine,'personal polish checks passed');
}).catch(error=>{console.error(error);process.exitCode=1;});
