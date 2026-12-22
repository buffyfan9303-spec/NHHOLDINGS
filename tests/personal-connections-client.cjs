'use strict';
// 연결 화면 한 곳에서 메일·SNS·파일·업무 도구의 상태를 모두 보고, 각 연결 자리로 바로 간다.
const assert=require('node:assert/strict');
const {open,engines}=require('./personal-page-fixture.cjs');
const channels={social:[{id:'instagram',configured:true,connected:2,paused:1,stale:0},{id:'threads',configured:true,connected:0,paused:0,stale:1},{id:'youtube',configured:true,connected:0,paused:0,stale:0},{id:'x',configured:false,connected:0,paused:0,stale:0}],
  mail:{configured:true,connected:true,paused:true,hasSavedConnection:true},drive:{configured:true,connected:false,hasSavedConnection:true}};
const inbox={configured:true,accounts:[{id:'a',status:'active'},{id:'b',status:'reconnect'}],rules:[],reviews:[]};
const state=(overview,accounts)=>({connected:['gmail'],on:{
  'GET /api/personal/workbench':(input,json,route,url)=>url.searchParams.get('view')==='channels'?overview(json):false,
  'GET /api/personal/mail-inbox':(input,json)=>accounts(json)}});
const rows=page=>page.locator('[data-cw-channels] .cw-link').evaluateAll(nodes=>nodes.map(node=>[node.querySelector('h3').textContent,node.querySelector('.cw-badge').textContent]));

engines(async(browser,engine)=>{
  for(const width of [320,390,1280]){
    const {context,page,errors}=await open(browser,state(json=>json(channels),json=>json(inbox)),{hash:'#connector-workflow',width});
    await page.locator('[data-cw-channels] .cw-badge',{hasText:'발송 일시정지'}).waitFor();
    await page.locator('[data-cw-channels] .cw-badge',{hasText:'1개 연결 · 1개 다시 연결'}).waitFor();
    assert.deepEqual(await rows(page),[['보내는 Gmail','발송 일시정지'],['받은편지함 Gmail','1개 연결 · 1개 다시 연결'],['Instagram','2개 연결 · 1개 일시정지'],['Threads','다시 연결 필요'],['YouTube','계정 연결 필요'],['X','설정 필요'],['Google Drive','다시 연결 필요']]);
    assert.equal(await page.locator('.cw-grid > li').count(),6);
    assert.match(await page.locator('.cw-count').innerText(),/연결됨 3\/13/);
    assert.doesNotMatch(await page.locator('#connector-workflow-root').innerText(),/nuri@one|\$/);
    for(const box of await page.locator('.cw-link').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().height)))assert.ok(box>=44);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),0);
    await page.locator('.cw-link',{hasText:'받은편지함'}).click();
    await page.locator('#personal-mail[data-mail-tab=accounts] .inbox-side').waitFor();
    await page.goBack();
    await page.locator('.cw-link',{hasText:'Threads'}).click();
    await page.waitForFunction(()=>location.hash==='#social');
    await page.goBack();
    await page.locator('.cw-link',{hasText:'Google Drive'}).click();
    await page.waitForFunction(()=>location.hash==='#files');
    assert.deepEqual(errors,[]);
    await context.close();
  }
  // 상태 조회가 늦거나 실패해도 업무 도구는 바로 쓸 수 있고, 바로 열기 주소와 초점이 유지된다.
  let release;const gate=new Promise(resolve=>{release=resolve;});
  const {context,page}=await open(browser,state(async json=>{await gate;return json({error:'x'},500);},json=>json({error:'x'},500)),{hash:'#connector-workflow?service=notion'});
  await page.locator('.cw-item[data-provider=notion][open]').waitFor();
  assert.equal((await rows(page))[0][1],'확인 중');
  await page.locator('.cw-link').nth(2).focus();
  release();
  await page.waitForFunction(()=>[...document.querySelectorAll('.cw-link .cw-badge')].every(node=>node.textContent==='확인 불가'));
  assert.equal(await page.evaluate(()=>document.activeElement.querySelector('h3')?.textContent),'Instagram');
  assert.equal(await page.locator('.cw-item[data-provider=notion]').evaluate(node=>node.open),true);
  await context.close();
  console.log('Connections verified:',engine);
}).catch(error=>{console.error(error);process.exitCode=1;});
