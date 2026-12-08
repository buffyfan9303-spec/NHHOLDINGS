'use strict';

// Weekly plan import: impossible or out-of-range dates are held per item (not the whole answer),
// a held item can't be registered until a valid date is set, Enter in editors never submits
// (including during Korean IME composition in Chromium via CDP), and keyboard order to the
// approve button is recorded per engine. Mocked API only; no external request is allowed.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');

const source='https://workbench-plan.test';
const owner='workbench-fixture-a';
const shots=process.env.PLAN_SHOTS||'';
const report=process.env.PLAN_REPORT||'';
const html=fs.readFileSync('src/server/personal.html','utf8');
const head=html.slice(0,html.indexOf('</head>')+7);
const wsOpen=html.indexOf('<div class="personal-workspace">'),mainAt=html.indexOf('<main id="personal-main"');
const rail=html.slice(html.indexOf('>',wsOpen)+1,mainAt);
const shell=head+'<body class="personal-app"><div id="one-personal-view"><div class="personal-workspace">'+rail+'<main id="personal-main" tabindex="-1" class="personal-main">'
 +'<section id="workbench" data-personal-view="workbench" aria-label="업무 작업대"></section></main></div></div></body></html>';
const settle=page=>page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))));
const types={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2'};
const project={id:'7a1e2b3c-4d5e-4f60-8a9b-0c1d2e3f4a01',name:'고객 안내 프로젝트',rules:'',version:2};
const day=offset=>new Date(Date.now()+9*36e5+offset*864e5).toISOString().slice(0,10);
const window_={nextStart:day(3),nextEnd:day(9)};
const year=day(4).slice(0,4);
const impossible=year+'-02-30';
const outside=day(30);
const answer='할 일\n- '+day(4)+' | 견적서 보내기\n- '+impossible+' | 세금계산서 확인\n일정\n- '+outside+' 10:00 | 분기 회의';
const results=[];

async function scenario(page,browserName,tag,width){
 const posts=[];
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==source)return route.abort();
  if(url.pathname==='/personal')return route.fulfill({contentType:'text/html; charset=utf-8',body:shell});
  if(url.pathname.startsWith('/one/')||url.pathname.startsWith('/brand/')){
   const file=path.join('public',decodeURIComponent(url.pathname));
   if(!path.resolve(file).startsWith(path.resolve('public'))||!fs.existsSync(file))return route.fulfill({status:404,body:''});
   return route.fulfill({contentType:types[path.extname(file)]||'application/octet-stream',body:fs.readFileSync(file)});
  }
  if(url.pathname==='/api/personal/workbench'){
   if(req.method()!=='GET')return route.fulfill({status:400,json:{error:'mock is read-only'}});
   if(url.search)return route.fulfill({json:{activity:[],channels:[]}});
   return route.fulfill({json:{projects:[project],decisions:[]}});
  }
  if(url.pathname==='/api/personal/project-planning'){
   if(req.method()==='GET')return route.fulfill({json:{completed:[],unfinished:[],approvals:[],rules:[],window:window_}});
   posts.push(req.postDataJSON());
   return route.fulfill({json:{created:posts.at(-1).items.length,skipped:0}});
  }
  return route.fulfill({status:404,json:{error:'not mocked'}});
 });
 await page.goto(source+'/personal#workbench?pane=weekly');
 await page.evaluate(owner=>{window.NuriPersonalAccount=owner;},owner);
 await page.addScriptTag({path:'public/one/workbench.js'});
 await page.evaluate(()=>window.NuriWorkbench.mount());
 await page.evaluate(()=>document.fonts.ready);
 const panel=page.locator('[data-weekly-plan]');
 const note=panel.locator('[data-weekly-plan-status]');
 await panel.locator('summary').click();
 await panel.getByLabel('AI 답변').fill(answer);
 await panel.getByRole('button',{name:'할 일과 일정 정리'}).click();

 // 1. One bad date no longer blocks the whole answer: 3 items shown, 2 held, nothing written.
 assert.match(await note.textContent(),/3개 제안을 정리했습니다\. 아직 등록하지 않았습니다\. 날짜 확인이 필요한 2개는 보류했습니다\./);
 const rows=panel.locator('[data-weekly-plan-item]');
 assert.equal(await rows.count(),3);
 const held=panel.locator('[data-weekly-plan-item][data-plan-held]');
 assert.equal(await held.count(),2);
 const taxRow=rows.filter({hasText:'세금계산서 확인'});
 assert.match(await taxRow.locator('[data-plan-held-note]').textContent(),new RegExp(impossible+'는 없는 날짜입니다'));
 assert.equal(await taxRow.locator('[data-plan-when]').textContent(),'날짜 보류');
 const meetRow=rows.filter({hasText:'분기 회의'});
 assert.match(await meetRow.locator('[data-plan-held-note]').textContent(),/가져올 수 있는 기간/);
 for(const row of await rows.all())assert.equal(await row.locator('[name=item]').isChecked(),false,'nothing preselected');
 assert.equal(posts.length,0,'preview never writes');
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
 assert.ok(overflow<=0,'no horizontal overflow at '+width+': '+overflow);
 if(shots)await settle(page),await page.screenshot({path:shots+'/hold-preview-'+tag+'.png',fullPage:true});

 // 2. A selected held item blocks registration and opens its date field.
 const submit=panel.getByRole('button',{name:'선택한 항목 승인·등록'});
 await taxRow.locator('[data-plan-title]').click();
 assert.equal(await taxRow.locator('[name=item]').isChecked(),true);
 await submit.click();
 assert.equal(posts.length,0,'held item is not registered');
 assert.match(await note.textContent(),/선택한 항목의 제목과 날짜를 확인해 주세요/);
 assert.equal(await taxRow.locator('[data-action=plan-edit]').getAttribute('aria-expanded'),'true');
 assert.equal(await page.evaluate(()=>document.activeElement.name),'dueOn','focus moves to the held date');

 // 3. Enter inside editors never submits, including during IME composition.
 const title=taxRow.getByLabel('제목');
 await title.click();
 await title.press('End');
 const ime={engine:browserName,width,method:'',composingSeen:null,postsAfter:0};
 await page.evaluate(()=>{window.__enter=[];document.addEventListener('keydown',e=>{if(e.key==='Enter'||e.keyCode===229)window.__enter.push({composing:e.isComposing,code:e.keyCode,prevented:e.defaultPrevented});},true);});
 if(browserName==='Chromium'){
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition',{text:' 검토',selectionStart:3,selectionEnd:3});
  // Enter while the composition is open commits it (as a Korean IME does) and must not submit.
  await page.keyboard.press('Enter');
  ime.method='CDP Input.imeSetComposition, Enter commits, then a second Enter';
 }else{
  // WebKit in Playwright has no IME composition API: only the handler's composing branch is exercised.
  await title.evaluate(el=>{
   el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:''}));
   el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',keyCode:229,isComposing:true,bubbles:true,cancelable:true}));
   el.value+=' 검토';
   el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:' 검토'}));
   el.dispatchEvent(new Event('input',{bubbles:true}));
  });
  ime.method='synthetic composition events (not a real IME)';
 }
 await page.keyboard.press('Enter');
 ime.composingSeen=await page.evaluate(()=>window.__enter);
 ime.postsAfter=posts.length;
 assert.equal(posts.length,0,'Enter during or after composition does not submit');
 assert.equal(await title.inputValue(),'세금계산서 확인 검토','composed text kept once');
 results.push({kind:'ime',...ime});

 // 4. Fixing the date clears the hold; the approve button submits once by keyboard.
 const due=taxRow.locator('[name=dueOn]');
 await due.fill(day(5));
 assert.equal(await taxRow.getAttribute('data-plan-held'),null,'valid date clears hold');
 assert.equal(await taxRow.locator('[data-plan-held-note]').count(),0);
 assert.equal(await taxRow.locator('[data-plan-when]').textContent(),day(5));
 await submit.focus();
 await page.keyboard.press('Enter');
 await page.getByText('1개 등록.').waitFor();
 assert.equal(posts.length,1,'one registration');
 assert.deepEqual(posts[0].items.map(item=>[item.title,item.dueOn]),[['세금계산서 확인 검토',day(5)]]);
 assert.equal(await panel.locator('[data-weekly-plan-item]').count(),2,'others stay for later');
 assert.equal(await panel.locator('[data-weekly-plan-item][data-plan-held]').count(),1,'the other hold remains');
 if(shots)await settle(page),await page.screenshot({path:shots+'/hold-after-'+tag+'.png',fullPage:true});

 // 5. Keyboard order from the first checkbox to the approve button (recorded, engine behaviour differs).
 const order=async key=>{
  await panel.locator('[name=item]').first().focus();
  const seen=[];
  for(let i=0;i<14;i++){
   await page.keyboard.press(key);
   const where=await page.evaluate(()=>{const a=document.activeElement;return a===document.body?'BODY':(a.tagName+(a.name?'['+a.name+']':'')+(a.textContent?.trim().slice(0,12)?':'+a.textContent.trim().slice(0,12):''));});
   seen.push(where);
   if(where.includes('선택한 항목 승인')||where==='BODY')break;
  }
  return seen;
 };
 const tab=await order('Tab');
 const alt=browserName==='WebKit'?await order('Alt+Tab'):null;
 results.push({kind:'tab',engine:browserName,width,tab,altTab:alt,reached:tab.some(x=>x.includes('선택한 항목 승인')),altReached:alt?alt.some(x=>x.includes('선택한 항목 승인')):null});
 if(browserName==='Chromium')assert.ok(tab.some(x=>x.includes('선택한 항목 승인')),'Chromium Tab reaches approve button');
}

(async()=>{
 for(const [name,type] of [['Chromium',chromium],['WebKit',webkit]]){
  if(name==='WebKit'&&!fs.existsSync(type.executablePath())){console.log('WebKit not installed: skipped');continue;}
  const browser=await type.launch({headless:true,...(name==='Chromium'&&!fs.existsSync(type.executablePath())?{channel:'chrome'}:{})});
  try{
   for(const [width,colorScheme] of [[320,'dark'],[1440,'light']]){
    const context=await browser.newContext({viewport:{width,height:900},colorScheme,locale:'ko-KR',timezoneId:'Asia/Seoul'});
    await context.addInitScript(theme=>{try{localStorage.setItem('nuri-one-theme',theme);}catch{}},colorScheme);
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await scenario(page,name,name.toLowerCase()+'-'+width+'-'+colorScheme,width);
    assert.deepEqual(errors,[]);
    console.log(name,width,colorScheme,'hold/IME/keyboard passed');
    await context.close();
   }
  }finally{await browser.close();}
 }
 for(const row of results)console.log(JSON.stringify(row));
 if(report)fs.writeFileSync(report,JSON.stringify(results,null,1));
})().catch(error=>{console.error(error);process.exitCode=1;});
