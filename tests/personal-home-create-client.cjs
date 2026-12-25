'use strict';

// 만들기 진입점과 오늘 화면의 '최근 만든 결과'.
// - 왼쪽 메뉴 1단계 '만들기'가 있고 #create에서 현재 위치로 표시된다. 사이트·수익 → 원클릭 만들기 하위 링크도 그대로 동작한다.
// - 모바일 하단 탭은 그대로 두고, 더보기 안에 '만들기'가 들어간다.
// - 오늘 화면을 열 때만 불러온다(같은 X-Personal-Account 헤더). 완성 결과 1건, 빈 상태, 불러오기 실패(아무것도 안 보임),
//   계정 해제 시 늦게 온 응답 무시. Chromium·WebKit 320 다크/1440 라이트, 가로 넘침 없음, 페이지 오류 없음.
// 가짜 API만 쓰고 외부 요청은 막는다.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');

const source='https://home-create.test';
const owner='home-create-fixture-a';
const shots=process.env.HOME_CREATE_SHOTS||'';
// 다른 화면 모듈은 이 검사와 관계없으므로 빼고, 셸·personal.js·personal-create.js만 싣는다.
const keep=new Set(['/one/theme.js','/one/personal-create.js','/one/personal.js']);
const shell=fs.readFileSync('src/server/personal.html','utf8')
 .replace(/<script src="([^"]+)"[^>]*><\/script>\s*/g,(tag,src)=>keep.has(src)?tag:'');
const types={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2'};
const longTitle='성수동 수제 디저트 가게 온라인 쇼핑몰 아주 긴 이름의 결과도 화면 밖으로 넘치지 않아야 합니다';

function creation(id,status,extra={}){
 const now=Date.now();
 return {id,kind:'shop',kindLabel:'쇼핑몰',title:longTitle,brief:'b',source:'draft',status,checks:[],rounds:0,error:status==='failed'?'만들지 못했습니다.':'',
  link:status==='ready'?'/try/'+'a'.repeat(32):null,expiresAt:status==='ready'?new Date(Date.UTC(2026,11,16,6,0)).toISOString():null,
  cover:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400" width="640" height="400"><rect width="640" height="400" fill="#c2410c"/></svg>',
  imagePrompt:'',videoPrompt:'',createdAt:new Date(now-1000).toISOString(),updatedAt:new Date(now).toISOString(),version:2,...extra};
}

async function open(page,{creations,fail=false,hold=false,hash='#home'}){
 const log={createGets:0,headers:[]};let release=null;
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==source)return route.abort();
  if(url.pathname==='/personal')return route.fulfill({contentType:'text/html; charset=utf-8',body:shell});
  if(url.pathname.startsWith('/one/')||url.pathname.startsWith('/brand/')){
   const file=path.join('public',decodeURIComponent(url.pathname));
   if(!path.resolve(file).startsWith(path.resolve('public'))||!fs.existsSync(file))return route.fulfill({status:404,body:''});
   return route.fulfill({contentType:types[path.extname(file)]||'application/octet-stream',body:fs.readFileSync(file)});
  }
  if(url.pathname==='/api/personal'&&req.method()==='GET')return route.fulfill({json:{
   account:{id:owner,email:'fixture@example.invalid',owner:false},projects:[],agenda:[],
   items:[{id:'t1',kind:'task',title:'오늘 보낼 견적서 확인',detail:'',dueOn:null,done:false,createdAt:'2026-12-09T01:00:00Z',updatedAt:'2026-12-09T01:00:00Z'}],
  }});
  if(url.pathname==='/api/personal/create'&&req.method()==='GET'){
   log.createGets++;log.headers.push(req.headers()['x-personal-account']);
   if(hold)await new Promise(resolve=>{release=resolve;});
   if(fail)return route.fulfill({status:500,json:{error:'잠시 후 다시 시도해 주세요.'}});
   return route.fulfill({json:{kinds:{},providers:[],creations,jev:{configured:false,version:0}}});
  }
  return route.fulfill({status:404,json:{error:'not mocked'}});
 });
 await page.goto(source+'/personal'+hash);
 await page.locator('#personal-main[aria-busy=false]').waitFor({state:'attached'});
 await page.evaluate(()=>document.fonts.ready);
 return {log,release:()=>release?.()};
}
const overflow=page=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
const settle=page=>page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))));

async function scenario(browser,name,width,colorScheme){
 const tag=name.toLowerCase()+'-'+width+'-'+colorScheme;
 const mobile=width<=680;
 const fresh=async()=>{
  const context=await browser.newContext({viewport:{width,height:900},colorScheme,locale:'ko-KR',timezoneId:'Asia/Seoul'});
  await context.addInitScript(theme=>{try{localStorage.setItem('nuri-one-theme',theme);}catch{}},colorScheme);
  const page=await context.newPage();const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  return {context,page,errors};
 };

 // 1. 완성 결과 1건: 다른 화면에서는 불러오지 않고, 오늘 화면에서만 같은 계정 헤더로 불러온다.
 {
  const {context,page,errors}=await fresh();
  const {log}=await open(page,{hash:'#tasks',creations:[creation('c-new','failed'),creation('c-ready','ready'),creation('c-old','ready',{title:'예전 결과',createdAt:'2026-12-01T00:00:00Z'})]});
  assert.equal(log.createGets,0,'not loaded outside the home view');
  if(mobile)await page.locator('.personal-mobile-nav a[href="#home"]').click();
  else await page.locator('.personal-nav a[data-personal-section=home]').click();
  const box=page.locator('#personal-home-create');
  await box.waitFor({state:'visible'});
  assert.equal(log.createGets,1);
  assert.deepEqual(log.headers,[owner]);
  assert.equal(await box.locator('h2').textContent(),'최근 만든 결과');
  assert.equal(await box.locator('.personal-home-create-title').textContent(),longTitle,'latest ready result, not the failed one');
  const meta=await box.locator('.personal-row-meta').textContent();
  assert.match(meta,/^쇼핑몰 · 링크 만료 12월 16일/);
  const cover=box.locator('img.personal-home-create-cover');
  assert.match(await cover.getAttribute('src'),/^data:image\/svg\+xml/);
  assert.ok(await cover.evaluate(async i=>{await i.decode();return i.naturalWidth>0;}),'cover image renders');
  const trial=box.getByRole('link',{name:'시범 링크 열기'});
  assert.equal(await trial.getAttribute('href'),'/try/'+'a'.repeat(32));
  assert.equal(await trial.getAttribute('target'),'_blank');
  assert.equal(await trial.getAttribute('rel'),'noopener noreferrer');
  assert.equal(await box.getByRole('link',{name:'만들기 열기'}).getAttribute('href'),'#create');
  assert.match(await page.locator('#personal-today').textContent(),/오늘 보낼 견적서 확인/,'existing home render intact');
  for(const target of [trial,box.getByRole('link',{name:'만들기 열기'})]){
   const size=await target.boundingBox();
   assert.ok(size.height>=43.5,'touch target height '+size.height); // min-height:44px, WebKit 소수점 반올림 허용
  }
  assert.ok(await overflow(page)<=0,'no horizontal overflow (home, '+tag+')');
  if(shots){await settle(page);await page.screenshot({path:shots+'/home-create-ready-'+tag+'.png',fullPage:true});}

  // 2. 메뉴: 데스크톱은 왼쪽 1단계 '만들기', 모바일은 하단 탭을 그대로 두고 더보기 안에 '만들기'.
  if(mobile){
   assert.deepEqual(await page.locator('.personal-mobile-nav > :is(a,button)').allTextContents(),['오늘','할 일·일정','프로젝트','연결','더보기'],'bottom bar unchanged');
   await page.locator('#personal-more').click();
   const entry=page.locator('#personal-menu-links a[data-personal-section=create]');
   assert.equal(await entry.textContent(),'만들기');
   const size=await entry.boundingBox();
   assert.ok(size.height>=43.5);
   if(shots)await settle(page),await page.screenshot({path:shots+'/nav-more-menu-'+tag+'.png'});
   await entry.click();
   await page.waitForFunction(()=>location.hash==='#create'&&document.getElementById('personal-title').textContent==='원클릭 만들기');
   assert.equal(await page.locator('#personal-menu').evaluate(d=>d.open),false);
   assert.equal(await page.locator('#personal-more').getAttribute('aria-current'),'true','more marks the current section');
  } else {
   const entry=page.locator('.personal-nav a[data-personal-section=create]');
   assert.equal(await entry.textContent(),'만들기');
   assert.ok(await entry.isVisible());
   await entry.click();
   await page.waitForFunction(()=>location.hash==='#create'&&document.getElementById('personal-title').textContent==='원클릭 만들기');
   assert.equal(await entry.getAttribute('aria-current'),'page');
   assert.equal(await page.locator('.personal-nav a[data-personal-section=sites]').getAttribute('aria-current'),'false');
   assert.equal(await page.locator('[data-personal-context=sites]').isHidden(),true);
   // 사이트·수익 → 원클릭 만들기 하위 링크는 그대로 동작한다.
   await page.locator('.personal-nav a[data-personal-section=sites]').click();
   await page.waitForFunction(()=>location.hash==='#sites'&&document.getElementById('personal-title').textContent==='내 웹사이트');
   await page.locator('[data-personal-context=sites] a[data-personal-link=create]').click();
   await page.waitForFunction(()=>location.hash==='#create'&&document.getElementById('personal-title').textContent==='원클릭 만들기');
   assert.equal(await entry.getAttribute('aria-current'),'page');
  }
  assert.equal(await page.locator('#personal-title').textContent(),'원클릭 만들기');
  await page.locator('#personal-create-root [data-create-form]').waitFor();
  assert.ok(await page.locator('#personal-create-root').isVisible(),'create view shown');
  if(shots&&!mobile)await settle(page),await page.screenshot({path:shots+'/nav-create-current-'+tag+'.png'});
  assert.ok(await overflow(page)<=0,'no horizontal overflow (create, '+tag+')');
  assert.deepEqual(errors,[]);
  await context.close();
 }

 // 3. 빈 상태: 한 줄 안내와 만들기 링크.
 {
  const {context,page,errors}=await fresh();
  await open(page,{creations:[]});
  const box=page.locator('#personal-home-create');
  await box.waitFor({state:'visible'});
  const empty=box.locator('.personal-home-create-empty');
  assert.match(await empty.textContent(),/^아직 만든 결과가 없습니다\./);
  assert.equal(await empty.getByRole('link').getAttribute('href'),'#create');
  assert.equal(await box.getByRole('link',{name:'시범 링크 열기'}).count(),0);
  assert.ok(await overflow(page)<=0,'no horizontal overflow (empty, '+tag+')');
  if(shots){await settle(page);await page.screenshot({path:shots+'/home-create-empty-'+tag+'.png',fullPage:true});}
  assert.deepEqual(errors,[]);
  await context.close();
 }

 // 4. 불러오기 실패: 블록은 숨기고 기존 오늘 화면은 그대로.
 {
  const {context,page,errors}=await fresh();
  const {log}=await open(page,{creations:[],fail:true});
  for(let i=0;i<50&&log.createGets<1;i++)await page.waitForTimeout(100);
  await page.waitForTimeout(100);
  assert.equal(log.createGets,1);
  assert.equal(await page.locator('#personal-home-create').isHidden(),true,'nothing shown on failure');
  assert.equal(await page.locator('#personal-home-create').innerHTML(),'');
  assert.match(await page.locator('#personal-today').textContent(),/오늘 보낼 견적서 확인/);
  assert.ok(await page.locator('#personal-quick').isVisible());
  assert.ok(await overflow(page)<=0);
  assert.deepEqual(errors,[]);
  await context.close();
 }

 // 5. 계정 해제(화면 비움) 뒤 늦게 온 응답은 그리지 않는다.
 {
  const {context,page,errors}=await fresh();
  const fixture=await open(page,{creations:[creation('c-ready','ready')],hold:true});
  for(let i=0;i<50&&!fixture.log.createGets;i++)await page.waitForTimeout(20);
  assert.equal(fixture.log.createGets,1);
  await page.evaluate(()=>window.NuriPersonalWorkspace.deactivate());
  fixture.release();
  await page.waitForTimeout(150);
  assert.equal(await page.locator('#personal-home-create').isHidden(),true,'late response after account reset ignored');
  assert.equal(await page.locator('#personal-home-create').innerHTML(),'');
  assert.deepEqual(errors,[]);
  await context.close();
 }

 // 6. 홈을 떠난 뒤 늦게 온 응답도 숨은 홈 카드를 고치지 않는다(조회를 끊는다).
 {
  const {context,page,errors}=await fresh();
  const fixture=await open(page,{creations:[creation('c-ready','ready')],hold:true});
  for(let i=0;i<50&&!fixture.log.createGets;i++)await page.waitForTimeout(20);
  assert.equal(fixture.log.createGets,1);
  await page.evaluate(()=>{location.hash='#tasks';});
  await page.waitForFunction(()=>document.getElementById('personal-title').textContent==='할 일');
  fixture.release();
  await page.waitForTimeout(150);
  assert.equal(await page.locator('#personal-home-create').innerHTML(),'','late response after leaving home ignored');
  assert.deepEqual(errors,[]);
  await context.close();
 }
}

(async()=>{
 if(shots)fs.mkdirSync(shots,{recursive:true});
 for(const [name,type] of [['Chromium',chromium],['WebKit',webkit]]){
  if(name==='WebKit'&&!fs.existsSync(type.executablePath())){console.log('WebKit not installed: skipped');continue;}
  const browser=await type.launch({headless:true,...(name==='Chromium'&&!fs.existsSync(type.executablePath())?{channel:'chrome'}:{})});
  try{
   for(const [width,colorScheme] of [[320,'dark'],[1440,'light']]){
    await scenario(browser,name,width,colorScheme);
    console.log(name,width,colorScheme,'home create entry passed');
   }
  }finally{await browser.close();}
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
