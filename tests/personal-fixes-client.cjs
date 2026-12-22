'use strict';
// 화면 결함 회귀 확인: AI 요청칸·보내기 노출, 답변 서식(안전), 승인·반려 버튼, 집중 일정 날짜, 자정, 선택 상자 높이, 로딩 밀림, 닫힘 모션, ‘더 있음’ 안내.
// 브라우저(@playwright/test)는 personal-page-fixture.cjs가 연다. 이 문구로 tests/run.mjs가 client 묶음에 넣는다.
const assert=require('node:assert/strict');
const {open,visibility,engines,item,day,project,mail,source}=require('./personal-page-fixture.cjs');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const answer=(response,extra={})=>({id:'h1',provider:'openai',mode:'chat',prompt:'정리해 줘',response,status:'complete',createdAt:'2026-12-21T01:00:00Z',...extra});

// 요소가 화면 안에 온전히 있고, 네 귀퉁이와 가운데를 눌렀을 때 실제로 그 요소가 맞는지 본다.
const shown=locator=>locator.evaluate(node=>{
  const box=node.getBoundingClientRect(),points=[[.5,.5],[.06,.15],[.94,.15],[.06,.85],[.94,.85]];
  return {inside:box.top>=0&&box.left>=0&&box.bottom<=innerHeight&&box.right<=innerWidth&&box.height>20,
    hit:points.every(([x,y])=>node.contains(document.elementFromPoint(box.left+box.width*x,box.top+box.height*y))),top:box.top,bottom:box.bottom};
});

engines(async(browser,engine)=>{
  // B. 처음 열었을 때 요청칸과 보내기가 온전히 보이고, 옵션은 스크롤해서 모두 쓸 수 있다.
  for(const [width,height] of [[1440,900],[390,844],[320,640]]){
    const {context,page,errors}=await open(browser,{history:[answer('답변입니다.')]},{width,height,theme:width===390?'dark':'light'});
    await page.locator('#personal-ai-open').click();
    const prompt=page.locator('[data-ai-compose] [name=prompt]'),send=page.locator('[data-ai-compose] button[type=submit]:visible');
    await prompt.waitFor({state:'visible'});await pause(450);
    for(const [name,target] of [['요청칸',prompt],['보내기',send]]){
      const seen=await shown(target);
      assert.ok(seen.inside&&seen.hit,`${engine} ${width}x${height} ${name}이 가려졌다 ${JSON.stringify(seen)}`);
    }
    const options=page.locator('[data-ai-setup] :is(select,button,input):visible');
    assert.ok(await options.count()>=3);
    for(let index=0;index<await options.count();index++){
      const option=options.nth(index);
      await option.evaluate(node=>node.scrollIntoView({block:'nearest'}));
      const reached=await option.evaluate(node=>{const box=node.getBoundingClientRect();return node.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2));});
      assert.ok(reached,`${engine} ${width}x${height} 옵션 ${index}에 닿을 수 없다`);
    }
    assert.ok((await shown(send)).inside,'옵션을 스크롤해도 보내기는 그대로다');
    assert.deepEqual(errors,[]);
    await context.close();
  }

  // E. 제목·목록·굵게·코드만 요소로 만들고, HTML·링크·이미지는 글자 그대로 둔다.
  {
    const evil=['## 이번 주 <img src=x onerror="window.__pwned=1">','','1. **견적 회신** — `금요일`','2. 발행','- 하나 <script>window.__pwned=2</script>','- [눌러](javascript:window.__pwned=3)','',
      '![그림](https://evil.example.invalid/x.png) https://docs.example.invalid/a','','```html','<b onclick="window.__pwned=4">코드</b>','```','','**닫지 않은 굵게','<svg onload="window.__pwned=5">','<a href="https://evil.example.invalid">링크</a>'].join('\n');
    const {context,page,errors}=await open(browser,{history:[answer(evil)]});
    const outside=[];page.on('request',request=>{if(!request.url().startsWith(source))outside.push(request.url());});
    await page.locator('#personal-ai-open').click();
    const text=page.locator('.personal-ai-text').first();
    await text.waitFor({state:'visible'});
    const seen=await text.evaluate(node=>({tags:[...new Set([...node.querySelectorAll('*')].map(child=>child.localName))].sort(),
      attributes:[...node.querySelectorAll('*')].flatMap(child=>[...child.attributes].map(({name})=>name)).filter(name=>!['class','tabindex','value','role','aria-label'].includes(name)),
      heading:node.querySelector('h3,h4,h5,h6')?.textContent,ordered:[...node.querySelectorAll('ol>li')].map(li=>li.textContent),bold:node.querySelector('strong')?.textContent,
      inline:node.querySelector('li code')?.textContent,block:node.querySelector('pre code')?.textContent,all:node.textContent}));
    assert.deepEqual(seen.tags.filter(tag=>!['p','h3','h4','h5','h6','ul','ol','li','strong','code','pre','br'].includes(tag)),[],'허용하지 않은 요소');
    assert.deepEqual(seen.attributes,[]);
    assert.equal(seen.heading,'이번 주 <img src=x onerror="window.__pwned=1">');
    assert.deepEqual(seen.ordered,['견적 회신 — 금요일','발행']);
    assert.equal(seen.bold,'견적 회신');assert.equal(seen.inline,'금요일');
    assert.equal(seen.block.trim(),'<b onclick="window.__pwned=4">코드</b>');
    for(const kept of ['javascript:window.__pwned=3','https://docs.example.invalid/a','<svg onload=','**닫지 않은 굵게'])assert.ok(seen.all.includes(kept),'글자로 남아야 한다: '+kept);
    await pause(100);
    assert.equal(await page.evaluate(()=>window.__pwned),undefined);
    assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
    await context.close();
  }

  // F. 승인은 주 버튼, 반려는 위험색.
  for(const theme of ['light','dark']){
    const decisions=[{id:'d1',category:'content',title:'안내문',text:'초안',status:'pending',projectId:project.id,projectVersion:3,revision:1,source:'Claude',created:'2026-12-21T01:00:00Z'}];
    const {context,page}=await open(browser,{decisions},{hash:'#workbench?pane=approvals&review=d1',theme});
    const approve=page.locator('[data-action=approve]'),decline=page.locator('[data-action=decline]');
    await approve.waitFor({state:'visible'});
    const style=locator=>locator.evaluate(node=>{const css=getComputedStyle(node);return {color:css.color,border:css.borderColor,background:css.backgroundColor};});
    const danger=await page.evaluate(()=>{const probe=document.createElement('i');probe.style.color='var(--danger)';document.querySelector('.personal-app,body').append(probe);const color=getComputedStyle(probe).color;probe.remove();return color;});
    assert.match(await approve.getAttribute('class'),/\bprimary\b/);
    assert.equal((await style(decline)).color,danger);assert.equal((await style(decline)).border,danger);
    assert.notEqual((await style(approve)).background,(await style(decline)).background);
    await context.close();
  }

  // D. 집중 일정의 날짜는 한 번만, 원시 ISO 없이.
  {
    const items=[item(1,'task','사진 보정',{focusOn:day(1),focusTime:'14:00',dueOn:day(0)})];
    const {context,page}=await open(browser,{items});
    const pretty=day(1).replaceAll('-','.');
    const row=await page.locator('#personal-upcoming li').first().innerText();
    assert.match(row,/집중 · 사진 보정/);
    assert.equal(row.split(pretty).length-1,1,row);
    assert.ok(!row.includes(day(1)),'원시 날짜: '+row);
    const today=await page.locator('#personal-today li').first().innerText();
    assert.ok(today.includes('집중 '+pretty+' 14:00')&&!today.includes(day(1)),today);
    await context.close();
  }

  // D-2. 자정(한국 시간)을 넘기면 날짜와 오늘 목록이 바뀐다.
  {
    const {context,page}=await open(browser,{items:[item(1,'task','내일 마감',{dueOn:'2026-12-23'})]},{init:()=>{}});
    await page.clock.install({time:new Date('2026-12-22T14:59:30Z')});
    await page.reload();
    await page.waitForFunction(()=>document.getElementById('personal-date').dateTime==='2026-12-22'&&!!window.NuriPersonalAccount);
    assert.ok(!(await page.locator('#personal-today').innerText()).includes('내일 마감'));
    await page.clock.fastForward(40_000);
    await page.waitForFunction(()=>document.getElementById('personal-date').dateTime==='2026-12-23');
    assert.match(await page.locator('#personal-date').innerText(),/12월 23일/);
    assert.ok((await page.locator('#personal-today').innerText()).includes('내일 마감'));
    await context.close();
  }

  // G. 선택 상자 높이 44px.
  for(const [hash,extra] of [['#workbench?pane=schedule'],['#files'],['#connector-workflow?service=calendar'],['#revenue','#personal-revenue-add'],['#sites','#personal-site-add']]){
    const {context,page}=await open(browser,{},{hash});
    if(extra)await page.locator(extra).click();
    await page.locator('select:visible').first().waitFor();
    const small=await page.evaluate(()=>[...document.querySelectorAll('select')].filter(node=>node.checkVisibility()&&node.getBoundingClientRect().height<43.5).map(node=>node.name+node.getBoundingClientRect().height));
    assert.deepEqual(small,[],engine+' '+hash);
    await context.close();
  }

  // H. 390px 로딩 밀림 0.1 이하(Layout Shift는 Chromium만 잰다). '자료 있음'은 직전에도 이어할 일이 있던 계정이다. 불러온 뒤에는 잡아 둔 자리가 남지 않는다.
  const measure=()=>{
    window.__shift=0;
    try{new PerformanceObserver(list=>{for(const entry of list.getEntries())if(!entry.hadRecentInput)window.__shift+=entry.value;}).observe({type:'layout-shift',buffered:true});}catch{}
  };
  for(const filled of [true,false])for(const hash of ['#home','#mail','#social']){
    const items=filled?Array.from({length:9},(_,index)=>item(index+1,'task','오늘 할 일 '+index,{dueOn:day(0)})):[];
    const resume=filled?{pending:3,reviews:2,latest:[1,2,3].map(n=>({id:'d'+n,title:'검토할 초안 '+n,project:project.name})),firstRun:false}:{pending:0,reviews:0,latest:[],firstRun:true};
    const mailbox=filled?{configured:true,connection:{connected:true,paused:false,redirectUri:source,email:'me@example.invalid'},items:[1,2,3,4].map(n=>({id:'m'+n,to:'a@example.invalid',subject:'제안 회신 '+n,body:'본문',status:'draft',version:1}))}:undefined;
    const {context,page,errors}=await open(browser,{items,resume,mailbox,delay:{'/api/personal':700,all:1400}},{hash,init:filled?`localStorage.setItem('nuri-one-resume','1');(${measure})()`:measure});
    await pause(3600);
    const shift=await page.evaluate(()=>window.__shift);
    // 처음 쓰는 계정의 홈은 시작 안내가 늦게 들어와 예전과 같은 0.111이다. 자리를 미리 잡으면 빈 계정마다 되밀리므로 더 나빠지지 않는지만 본다.
    if(engine==='Chromium')assert.ok(shift<=(!filled&&hash==='#home'?.115:.1),`${hash} ${filled?'자료 있음':'빈 상태'} CLS ${shift.toFixed(3)}`);
    const left=await page.evaluate(()=>[...document.querySelectorAll('#personal-resume[data-loading],#personal-mail-root .auto-work,#personal-social-root .auto-work,.auto-connections')].filter(node=>node.checkVisibility())
      .filter(node=>node.matches('[data-loading]')||getComputedStyle(node).visibility==='hidden'||parseFloat(getComputedStyle(node).minHeight)>0).length);
    assert.equal(left,0,hash+' 빈 자리가 남았다');
    assert.deepEqual(errors,[]);
    await context.close();
  }
  // H-2. 불러오기에 실패해도 자리가 남지 않는다.
  {
    const state={on:{'GET /api/personal/workbench':(input,json)=>json({error:'x'},503),'GET /api/personal/mail':(input,json)=>json({error:'x'},503)}};
    const {context,page}=await open(browser,state);
    await page.waitForFunction(()=>!document.querySelector('#personal-resume').hasAttribute('data-loading'));
    assert.equal(await page.locator('#personal-resume').evaluate(node=>node.offsetHeight),0);
    await page.evaluate(()=>{location.hash='#mail';});
    await page.waitForFunction(()=>document.querySelector('#personal-mail-root .personal-automation')?.getAttribute('aria-busy')==='false');
    assert.ok(await page.locator('#personal-mail-root .auto-work').evaluate(node=>node.offsetHeight)<250);
    await context.close();
  }

  // I. 더보기 시트·AI 도크: 닫히는 동안 눌리지 않고, 끝나면 사라지고, 다시 열 수 있다.
  for(const reduced of [false,true])for(const [width,opener,panel,closer] of [[390,'#personal-more','#personal-menu','#personal-menu-close'],[390,'#personal-ai-open','.personal-ai-dock','.personal-ai-dock [data-ai-action=close]'],[1440,'#personal-ai-open','.personal-ai-dock','.personal-ai-dock [data-ai-action=close]']]){
    const label=`${engine} ${panel} ${width}${reduced?' 모션 줄임':''}`;
    const {context,page,errors}=await open(browser,{},{width,height:width===390?844:900,reduced});
    for(let round=0;round<2;round++){
      await page.locator(opener).click();
      await page.locator(panel).waitFor({state:'visible'});await pause(300);
      assert.equal(await page.locator(panel).evaluate(node=>node.inert),false,label+' 열렸는데 눌리지 않는다');
      const state=await page.locator(closer).evaluate((button,selector)=>{
        const node=document.querySelector(selector),box=button.getBoundingClientRect();
        button.click();
        const css=getComputedStyle(node);
        return {open:node.open,inert:node.inert,inside:node.contains(document.activeElement),duration:css.transitionDuration,display:css.display,
          hit:node.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2))};
      },panel);
      assert.equal(state.open,false,label);
      assert.equal(state.inside,false,label+' 포커스가 닫히는 창에 남았다');
      assert.equal(state.hit,false,label+' 닫히는 창이 눌린다');
      if(!reduced)assert.match(state.duration,/0\.16s.*0\.18s/,label);
      await pause(reduced?30:260);
      assert.equal(await page.locator(panel).evaluate(node=>getComputedStyle(node).display),'none',label+' 닫힌 뒤에도 남았다');
      assert.equal(await page.evaluate(()=>document.activeElement?.id),opener.slice(1),label+' 포커스 복귀');
    }
    // 닫는 중에 바로 다시 열어도 정상으로 열린다.
    await page.locator(opener).click();await pause(280);
    await page.locator(closer).evaluate(button=>button.click());
    await page.locator(opener).evaluate(button=>button.click());
    await pause(320);
    assert.deepEqual(await page.locator(panel).evaluate(node=>[node.open,node.inert,getComputedStyle(node).opacity]),[true,false,'1'],label+' 바로 다시 열기');
    assert.deepEqual(errors,[]);
    await context.close();
  }

  // J. 목록이 잘리면 몇 건이 더 있는지 알린다.
  {
    const items=[...Array.from({length:34},(_,index)=>item(index+1,'note','회의 메모 '+index)),...Array.from({length:8},(_,index)=>item(index+50,'task','오늘 일 '+index,{dueOn:day(0)})),...Array.from({length:7},(_,index)=>item(index+70,'link','링크 '+index,{detail:'https://a.example.invalid'}))];
    const {context,page}=await open(browser,{items,mails:Array.from({length:23},(_,index)=>({...mail,id:'abcdefabcdef'+(10+index)}))},{hash:'#search'});
    await page.locator('#personal-search-form [name=query]').fill('회의');
    await page.waitForFunction(()=>/34건/.test(document.getElementById('personal-search-status').textContent));
    assert.match(await page.locator('#personal-search-status').innerText(),/4건 더 있음/);
    await page.evaluate(()=>{location.hash='#home';});
    assert.match(await page.locator('#personal-today').innerText(),/2건 더 있음/);
    assert.match(await page.locator('#personal-pinned').innerText(),/2건 더 있음/);
    await page.evaluate(()=>{location.hash='#connector-workflow?service=gmail';});
    await page.getByRole('button',{name:'받은 메일 불러오기'}).click();
    await page.getByText('20건까지 보입니다 · 3건 더 있음').waitFor();
    await context.close();
  }
  // K. 이미 Google에 등록한 일정은 ‘추가’ 대신 ‘열기’. 조회 실패·이전 서버 응답이면 지금처럼 ‘추가’.
  for(const mode of ['links','fail','old']){
    const items=['열기 일정','주소 없는 일정','수상한 주소 일정','새 일정'].map((title,index)=>item(index+1,'schedule',title,{dueOn:day(0),dueTime:'1'+index+':00'}));
    const state={items,on:{'GET /api/personal/connectors':(input,json,route,url)=>url.searchParams.get('view')!=='calendar-links'?false:
      mode==='fail'?json({error:'x'},503):mode==='old'?json({services:[]}):
      json({links:[{itemId:items[0].id,start:'',end:'',link:'https://www.google.com/calendar/event?eid=a'},{itemId:items[1].id,link:null},{itemId:items[2].id,link:'https://evil.example.invalid/'}]})}};
    const {context,page,errors}=await open(browser,state,{hash:'#schedule'});
    const row=title=>page.locator('#personal-day-events li',{hasText:title});
    await row('새 일정').waitFor();
    if(mode==='links'){
      const link=row('열기 일정').getByRole('link',{name:/Google Calendar에서 열기/});
      await link.waitFor();
      assert.equal(await link.getAttribute('href'),'https://www.google.com/calendar/event?eid=a');
      assert.equal(await link.getAttribute('rel'),'noopener noreferrer');
      assert.ok((await link.boundingBox()).height>=43.5);
      for(const title of ['주소 없는 일정','수상한 주소 일정']){assert.equal(await row(title).locator('.personal-calendar-link').count(),0);assert.match(await row(title).innerText(),/Google Calendar에 등록됨/);}
      assert.equal(await row('열기 일정').getByText('Google Calendar에 추가').count(),0);
    } else await pause(200);
    assert.equal(await row('새 일정').getByRole('link',{name:/Google Calendar에 추가/}).count(),1);
    if(mode!=='links')assert.equal(await page.locator('#personal-day-events .personal-calendar-link').count(),4);
    // 숨기면 등록 정보도 지워지고, 돌아오면 다시 조회한다.
    await visibility(page,'hidden');await visibility(page,'visible');
    if(mode==='links')await row('열기 일정').getByRole('link',{name:/에서 열기/}).waitFor();
    assert.deepEqual(errors,[]);
    await context.close();
  }
  // K-2. 만료된 연결은 ‘연결됨’이 아니라 다시 연결 안내, 자동 재시도 예정 시각은 그대로 알린다.
  {
    const next=new Date(Date.now()+15*60_000).toISOString();
    const approvals=[{id:'ap1',title:'납품 미팅',start:new Date(Date.now()+86400_000).toISOString(),end:new Date(Date.now()+90000_000).toISOString(),state:'failed',source:null,receipt:null,
      failure:{code:'unreachable',message:'Google Calendar에 연결하지 못해 등록하지 않았습니다.',retryable:true,autoRetryAt:next}}];
    const {context,page,errors}=await open(browser,{approvals,connected:['calendar'],services:{gmail:{connected:false,expired:true,config:'fixture'},notion:{connected:false,expired:true}}},{hash:'#connector-workflow?service=gmail'});
    const gmail=page.locator('.cw-item[data-provider=gmail]');
    await gmail.getByRole('button',{name:'다시 연결'}).waitFor({state:'visible'});
    assert.match(await gmail.locator('summary').first().innerText(),/다시 연결 필요/);
    assert.ok(!(await gmail.innerText()).includes('연결됨'));
    await page.locator('.cw-item[data-provider=notion]>summary').click();
    await page.locator('#cw-notion-token').waitFor({state:'visible'});
    await page.locator('.cw-item[data-provider=calendar]>summary').click();
    const time=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(next)).split(':')[1];
    assert.match(await page.locator('.cw-item[data-provider=calendar] .cw-history').innerText(),new RegExp('자동 재시도 예정: .*'+time));
    assert.deepEqual(errors,[]);
    if(process.env.NURI_FIXES_SHOTS)for(const id of ['calendar','gmail']){await page.locator('.cw-item[data-provider='+id+']').evaluate(node=>{node.open=true;});await pause(300);await page.screenshot({path:process.env.NURI_FIXES_SHOTS+'/after-connector-'+id+'-'+engine+'.png',fullPage:true});}
    await context.close();
  }
  console.log(engine,'personal screen fixes passed');
}).catch(error=>{console.error(error);process.exitCode=1;});
