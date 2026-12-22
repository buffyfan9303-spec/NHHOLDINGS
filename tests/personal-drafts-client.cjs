'use strict';
// 다른 탭에 다녀와도 쓰던 글이 남는지, 숨김 동안에는 화면이 비워지는지, 다른 계정·로그아웃·세션 만료면 버려지는지 확인한다.
// 저장 응답이 끊긴 뒤 다시 눌러도 같은 ID를 보내는지도 함께 본다.
// 브라우저(@playwright/test)는 personal-page-fixture.cjs가 연다. 이 문구로 tests/run.mjs가 client 묶음에 넣는다.
const assert=require('node:assert/strict');
const {open,ready,visibility,engines,item,project,other}=require('./personal-page-fixture.cjs');
const secret='비밀-초안-문장';

const screens=[
  {name:'Gmail 답장 본문',hash:'#connector-workflow?service=gmail',field:'#cw-gmail-body',async prepare(page){
    await page.getByRole('button',{name:'받은 메일 불러오기'}).click();
    await page.getByRole('button',{name:/답장 초안 쓰기/}).click();
  },async also(page){assert.equal(await page.locator('#cw-gmail-to').inputValue(),'buyer@partner.example.invalid');assert.equal(await page.locator('#cw-gmail-subject').inputValue(),'Re: 견적 요청');}},
  {name:'메일을 할 일로 저장',hash:'#connector-workflow?service=gmail',field:'#cw-mail-title',async prepare(page){
    await page.getByRole('button',{name:'받은 메일 불러오기'}).click();
    await page.locator('[data-mail-open]').click();
    await page.locator('#cw-mail-project').selectOption(project.id);
  },async also(page){assert.equal(await page.locator('#cw-mail-project').inputValue(),project.id);}},
  {name:'업무 원칙',hash:'#workbench',field:'#workbench [data-form=project] textarea[name=rules]',async prepare(page){
    if(!await page.locator('#workbench [data-form=project] textarea[name=rules]').count())await page.locator('#workbench [data-action=project]').first().click();
  }},
  {name:'내 선호',hash:'#workbench?pane=profile',field:'#workbench [data-form=profile] textarea',async prepare(page){
    if(!await page.locator('#workbench [data-form=profile] textarea').count())await page.locator('#workbench').getByRole('button',{name:'내 선호'}).click();
  }},
  {name:'주간 AI 계획 붙여넣기',hash:'#workbench',query:'?workbench=weekly',field:'#workbench [data-form=preview-plan] textarea',async prepare(page){
    await page.locator('[data-weekly-plan]>summary').click();
  }},
  {name:'AI 요청칸',hash:'#home',field:'[data-ai-compose] [name=prompt]',async prepare(page){await page.locator('#personal-ai-open').click();}},
  {name:'수익 기록',hash:'#revenue',field:'#personal-revenue-name',async prepare(page){
    await page.locator('#personal-revenue-add').click();await page.locator('#personal-revenue-income-input').fill('1284500');
    await page.locator('#personal-revenue-category').selectOption('SNS');
  },async also(page){assert.equal(await page.locator('#personal-revenue-income-input').inputValue(),'1284500');assert.equal(await page.locator('#personal-revenue-category').inputValue(),'SNS');}},
  {name:'사이트 편집',hash:'#sites',field:'#personal-site-name',async prepare(page){await page.locator('#personal-site-add').click();await page.locator('#personal-site-url').fill('example.com');},
    async also(page){assert.equal(await page.locator('#personal-site-url').inputValue(),'example.com');}},
  {name:'공유 메모',hash:'#website-guide',field:'#personal-site-note-input',async prepare(page){await page.locator('#personal-site-share-open').click();}},
  {name:'할 일 편집창',hash:'#tasks',field:'#personal-item-title',async prepare(page){await page.locator('#personal-add').click();}},
  {name:'만들기 요청',hash:'#create',field:'[data-create-form] [name=brief]',async prepare(){},caret:false},
  {name:'메일 자동 등록 조건',hash:'#mail?tab=rules',field:'[data-inbox-rule-form] [name=sender]',caret:false,
    on:{'GET /api/personal/mail-inbox':(input,json)=>json({accounts:[{id:'1a8af025-86e5-4ef0-8fc5-000000000040',address:'a@b.example.invalid',label:'',status:'active'}],messages:[],rules:[],nextCursor:null,errors:[],calendarConnected:true,calendars:[{id:'primary',label:'기본'}],timezones:['Asia/Seoul'],configured:true})},
    async prepare(page){await page.locator('[data-inbox-rule-form]').waitFor({state:'attached'});await page.evaluate(()=>{for(const node of document.querySelectorAll('#personal-inbox-root details'))node.open=true;});}},
  {name:'빠른 기록',hash:'#home',field:'#personal-quick-title-input',async prepare(){}},
];
const everywhere=page=>page.evaluate(text=>({
  storage:JSON.stringify({...localStorage})+JSON.stringify({...sessionStorage}),
  url:location.href,
  fields:[...document.querySelectorAll('input,textarea')].filter(node=>node.value.includes(text)).map(node=>node.id||node.name),
  html:document.body.innerHTML.includes(text),
}),secret);
const nothing=async(page,label)=>{const found=await everywhere(page);assert.deepEqual(found.fields,[],label+': 입력칸에 남음');assert.equal(found.html,false,label+': 화면에 남음');};

async function start(browser,screen,state={}){
  if(screen.on)state.on={...screen.on};
  const opened=await open(browser,state,{hash:screen.hash,query:screen.query||''});
  await screen.prepare(opened.page);
  const field=opened.page.locator(screen.field);
  await field.waitFor({state:'visible'});
  await field.fill(secret+' 이어서 씁니다');
  await field.evaluate(node=>{node.focus();node.setSelectionRange(3,3);});
  return {...opened,field,state};
}

engines(async(browser,engine)=>{
  for(const screen of screens){
    // 1. 떠나면 비워지고, 같은 계정으로 돌아오면 입력·커서가 되살아난다.
    {
      const {context,page,errors,field}=await start(browser,screen);
      await visibility(page,'hidden');
      if(!['할 일 편집창','빠른 기록'].includes(screen.name))await nothing(page,engine+' '+screen.name+' 숨김');
      assert.equal(await page.evaluate(()=>window.NuriPersonalAccount??null),null,'숨기면 계정 확인도 풀린다');
      const stored=await everywhere(page);
      assert.ok(!stored.storage.includes(secret)&&!decodeURIComponent(stored.url).includes(secret),'저장소·주소에 쓰지 않는다');
      await visibility(page,'visible');
      await ready(page);
      await field.waitFor({state:'visible'});
      await page.waitForFunction(([selector,text])=>document.querySelector(selector)?.value.startsWith(text),[screen.field,secret],{timeout:5000})
        .catch(()=>{throw Error(engine+' '+screen.name+': 돌아온 뒤 입력이 사라졌다');});
      if(screen.also)await screen.also(page);
      if(screen.caret!==false&&screen.name!=='빠른 기록'&&screen.name!=='할 일 편집창')assert.deepEqual(await field.evaluate(node=>[node===document.activeElement,node.selectionStart]),[true,3],engine+' '+screen.name+': 포커스·커서');
      // 두 번째 왕복도 같다.
      await visibility(page,'hidden');await visibility(page,'visible');await ready(page);
      await page.waitForFunction(([selector,text])=>document.querySelector(selector)?.value.startsWith(text),[screen.field,secret],{timeout:5000});
      assert.deepEqual(errors,[]);
      await context.close();
    }
    // 2. 돌아왔을 때 다른 계정이면 어디에도 남지 않는다.
    {
      const {context,page,state}=await start(browser,screen);
      await visibility(page,'hidden');
      state.account=other;
      await visibility(page,'visible');
      await page.waitForFunction(id=>window.NuriPersonalAccount===id,other);
      await page.waitForTimeout(300);
      await nothing(page,engine+' '+screen.name+' 계정 전환');
      assert.equal(await page.evaluate(id=>['connectors','workbench','ai','revenue','sites','sites-share','create'].some(name=>window.NuriPersonalDrafts.peek(id,name)),other),false);
      await context.close();
    }
  }
  // 3. 세션 만료·로그아웃: 로그인 화면으로 넘어가기 전, 이 문서가 살아 있는 동안에도 이미 비어 있다.
  for(const way of ['세션 만료','로그아웃']){
    const {context,page,state}=await start(browser,screens[0]);
    await page.locator('#cw-gmail-body').evaluate(()=>{window.__owner=window.NuriPersonalAccount;});
    let left=false;
    await page.route('**/login',()=>{left=true;});
    if(way==='세션 만료'){
      await visibility(page,'hidden');
      state.session=401;
      await visibility(page,'visible');
    } else {
      state.on['DELETE /api/auth']=(input,json)=>json({ok:true});
      // 204는 이동하지 않으므로 이 문서가 그대로 남아, 비워졌는지 직접 볼 수 있다.
      await page.unroute('**/login');
      await page.route('**/login',route=>{left=true;return route.fulfill({status:204,body:''});});
      await page.evaluate(()=>{setTimeout(()=>document.getElementById('personal-logout').click());});
    }
    for(let i=0;i<150&&!left;i++)await new Promise(resolve=>setTimeout(resolve,20));
    assert.ok(left,engine+' '+way+': 로그인으로 이동하지 않았다');
    if(way==='로그아웃'){
      await nothing(page,engine+' 로그아웃');
      assert.equal(await page.evaluate(()=>{window.NuriPersonalAccount=window.__owner;return window.NuriPersonalDrafts.peek(window.__owner,'connectors');}),null,engine+': 로그아웃 뒤 보관함이 남았다');
    }
    await context.close();
  }
  // 4. 보관함 자체: 다른 계정·확인 전에는 주지 않고, 비밀번호·키·토큰·파일 칸은 읽지 않는다.
  {
    const {context,page}=await open(browser,{});
    const result=await page.evaluate(id=>{
      const drafts=window.NuriPersonalDrafts,mine=window.NuriPersonalAccount;
      const box=document.createElement('form');
      box.innerHTML='<input name="title"><input name="password" type="password"><input name="apiKey"><input name="token"><input name="clientSecret"><input id="cw-x-secret"><input name="code" autocomplete="one-time-code"><input type="hidden" name="h"><input name="r" readonly>';
      document.body.append(box);
      for(const field of box.elements)field.value='v-'+(field.name||field.id);
      const keys=drafts.capture(box).values.map(row=>row.value);
      drafts.keep(mine,'x',{a:1});
      const before=!!drafts.peek(mine,'x'),stranger=drafts.peek(id,'x');
      window.NuriPersonalAccount=null;const unchecked=drafts.peek(mine,'x');
      window.NuriPersonalAccount=id;const switched=drafts.peek(id,'x');
      drafts.confirm(id);window.NuriPersonalAccount=mine;const after=drafts.peek(mine,'x');
      window.__mine=mine;drafts.keep(mine,'y',{a:1});
      box.remove();
      return {keys,before,stranger,unchecked,switched,after};
    },other);
    assert.deepEqual(result,{keys:['v-title'],before:true,stranger:null,unchecked:null,switched:null,after:null});
    // 실제 화면에서 401을 받으면 보관함이 비워진다(이동은 막아 두고 확인).
    await page.route('**/login',route=>route.fulfill({status:204,body:''}));
    await page.evaluate(()=>window.NuriPersonalDrafts.keep(window.__mine,'y',{a:1}));
    await page.unroute('**/api/personal').catch(()=>{});
    await page.route('**/api/personal',route=>route.fulfill({status:401,json:{error:'expired'}}));
    await visibility(page,'hidden');await visibility(page,'visible');
    await page.waitForFunction(()=>document.getElementById('personal-message').textContent.includes('로그인'));
    assert.equal(await page.evaluate(()=>{window.NuriPersonalAccount=window.__mine;return window.NuriPersonalDrafts.peek(window.__mine,'y');}),null,engine+': 401 뒤 보관함이 남았다');
    await context.close();
  }
  // 5. 연결 화면의 토큰·비밀번호 칸은 돌아오면 비어 있다.
  {
    const {context,page}=await open(browser,{connected:[]},{hash:'#connector-workflow?service=notion'});
    await page.locator('#cw-notion-resource').fill('0123456789abcdef0123456789abcdef');
    await page.locator('#cw-notion-token').fill(secret);
    await visibility(page,'hidden');await visibility(page,'visible');await ready(page);
    await page.locator('#cw-notion-token').waitFor({state:'visible'});
    assert.equal(await page.locator('#cw-notion-token').inputValue(),'');
    assert.equal(await page.locator('#cw-notion-resource').inputValue(),'0123456789abcdef0123456789abcdef');
    await context.close();
  }
  // 6. 스크롤 위치도 되돌리되, 사용자가 먼저 움직이면 그대로 둔다.
  {
    const {context,page}=await open(browser,{items:Array.from({length:40},(_,index)=>item(index+1,'task','할 일 '+index))},{hash:'#tasks'});
    await page.evaluate(()=>window.scrollTo(0,900));
    await visibility(page,'hidden');await visibility(page,'visible');await ready(page);
    await page.waitForFunction(()=>Math.abs(window.scrollY-900)<3);
    await context.close();
  }
  // 7. 응답이 끊긴 뒤 같은 내용으로 다시 누르면 같은 ID, 내용이 다르거나 성공한 뒤면 새 ID.
  {
    const saved=new Map();let cut=true;
    const state={on:{'POST /api/personal':(input,json,route)=>{
      if(!saved.has(input.id))saved.set(input.id,{...item(1,input.kind,input.title),id:input.id});
      if(cut){cut=false;return route.abort();}
      return json({item:saved.get(input.id)});
    }}};
    const {context,page}=await open(browser,state);
    const box=page.locator('#personal-quick-title-input'),add=page.locator('#personal-quick button[value=task]');
    await box.fill('견적 보내기');await add.click();
    await page.waitForFunction(()=>document.getElementById('personal-message').textContent.trim());
    assert.equal(await box.inputValue(),'견적 보내기');
    await add.click();
    await page.waitForFunction(()=>!document.getElementById('personal-quick-title-input').value);
    assert.equal(saved.size,1,engine+': 재시도가 중복을 만들었다');
    await box.fill('견적 보내기');await add.click();
    await page.waitForFunction(()=>!document.getElementById('personal-quick-title-input').value);
    assert.equal(saved.size,2,'성공한 뒤 같은 글은 새 기록이다');
    await context.close();
  }
  // 8. 저장 중 탭을 옮겼다가 실패하면 편집창과 입력이 돌아오고, 다시 저장하면 같은 ID다.
  for(const [name,hash,openButton,field,dialog,path] of [
    ['할 일','#tasks','#personal-add','#personal-item-title','#personal-editor','/api/personal'],
    ['사이트','#sites','#personal-site-add','#personal-site-name','#personal-site-editor','/api/personal/sites'],
    ['수익','#revenue','#personal-revenue-add','#personal-revenue-name','#personal-revenue-editor','/api/personal/revenue']]){
    let release;const gate=new Promise(resolve=>{release=resolve;}),ids=[];
    const state={on:{['POST '+path]:async(input,json,route)=>{ids.push(input.id);if(ids.length===1){await gate;return route.abort().catch(()=>{});}return json({error:'아직 저장하지 못했습니다.'},500);}}};
    const {context,page,errors}=await open(browser,state,{hash});
    await page.locator(openButton).click();
    await page.locator(field).fill('저장 중 이동');
    await page.locator(dialog+' button[type=submit]').click();
    while(!ids.length)await page.waitForTimeout(20);
    await visibility(page,'hidden');
    assert.equal(await page.locator(dialog).evaluate(node=>node.open),false,name+': 숨김 때 닫힌다');
    release();
    await page.waitForTimeout(100);
    await visibility(page,'visible');await ready(page);
    await page.locator(field).waitFor({state:'visible'}).catch(()=>{throw Error(engine+' '+name+': 저장 실패 뒤 편집창이 돌아오지 않았다');});
    assert.equal(await page.locator(field).inputValue(),'저장 중 이동');
    await page.locator(dialog+' button[type=submit]:not([disabled])').click();
    for(let i=0;ids.length<2;i++){assert.ok(i<200,engine+' '+name+': 다시 저장이 전송되지 않았다: '+await page.locator(dialog+' [role=status]').textContent().catch(()=>'-'));await page.waitForTimeout(20);}
    assert.equal(ids[1],ids[0],engine+' '+name+': 재시도 ID가 다르다');
    assert.deepEqual(errors,[]);
    await context.close();
  }
  console.log(engine,'drafts, account isolation, retry id passed');
}).catch(error=>{console.error(error);process.exitCode=1;});
