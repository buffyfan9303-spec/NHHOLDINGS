'use strict';

// Weekly review → AI next-week plan → editable preview → approve/register. Mocked API only:
// preview and cancel never write; a failed register keeps selection/edits; retry registers once.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');

const source='https://workbench-plan.test';
const owner='workbench-fixture-a';
const shots=process.env.PLAN_SHOTS||'';
// Real personal.html <head> (lang, viewport meta, theme.js, every stylesheet) + the real main/#workbench wrappers.
const html=fs.readFileSync('src/server/personal.html','utf8');
const head=html.slice(0,html.indexOf('</head>')+7);
// Real left-rail sibling(s) between .personal-workspace and <main>, so main takes its real grid column.
const wsOpen=html.indexOf('<div class="personal-workspace">'),mainAt=html.indexOf('<main id="personal-main"');
const rail=html.slice(html.indexOf('>',wsOpen)+1,mainAt);
const shell=head+'<body class="personal-app"><div id="one-personal-view"><div class="personal-workspace">'+rail+'<main id="personal-main" tabindex="-1" class="personal-main">'
 +'<section id="workbench" data-personal-view="workbench" aria-label="업무 작업대"></section></main></div></div></body></html>';
const settle=page=>page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))));
const types={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2'};
const project={id:'7a1e2b3c-4d5e-4f60-8a9b-0c1d2e3f4a01',name:'고객 안내 프로젝트',rules:'',version:2};
const day=offset=>new Date(Date.now()+9*36e5+offset*864e5).toISOString().slice(0,10);
const window_={nextStart:day(3),nextEnd:day(9)};
const answer='할 일\n- '+day(4)+' | 견적서 보내기\n일정\n- '+day(5)+' 10:00 | 고객 미팅';

async function layout(page,width,theme){
 const m=await page.evaluate(()=>{
  const css=[...document.styleSheets].map(sheet=>{try{return [sheet.href,sheet.cssRules.length];}catch{return [sheet.href,-1];}});
  const cs=getComputedStyle(document.body),panel=document.querySelector('[data-weekly-plan]');
  return {lang:document.documentElement.lang,viewport:document.querySelector('meta[name=viewport]')?.content,theme:document.documentElement.dataset.oneTheme,
   inner:innerWidth,scale:visualViewport.scale,rootFont:getComputedStyle(document.documentElement).fontSize,font:cs.fontFamily,bg:cs.backgroundColor,fg:cs.color,
   overflow:document.documentElement.scrollWidth-innerWidth,panelRight:panel.getBoundingClientRect().right,panelWidth:panel.getBoundingClientRect().width,css};
 });
 assert.equal(m.lang,'ko');assert.equal(m.viewport,'width=device-width, initial-scale=1');
 assert.equal(m.theme,theme);assert.equal(m.inner,width);assert.equal(m.scale,1);assert.equal(m.rootFont,'16px','browser default 100% text');
 assert.match(m.font,/Pretendard/);
 for(const name of ['personal.css','workbench.css','pretendard.css'])assert.ok(m.css.some(([href,n])=>href?.endsWith('/'+name)&&n>0),name+' loaded with rules');
 assert.ok(m.overflow<=0,'no horizontal overflow at '+width+': '+m.overflow);assert.ok(m.panelRight<=width,'plan panel inside viewport');
 if(width>=1440)assert.ok(m.panelWidth>=700,'1440 plan panel real width: '+m.panelWidth);
 else assert.ok(m.panelWidth>=width-64&&m.panelWidth<=width,width+' plan panel width: '+m.panelWidth);
 const dark=theme==='dark',lum=c=>c.match(/\d+/g).slice(0,3).reduce((a,b)=>a+ +b,0);
 assert.ok(dark?lum(m.bg)<lum(m.fg):lum(m.bg)>lum(m.fg),theme+' colors: bg '+m.bg+' fg '+m.fg);
 return m;
}

async function scenario(page,tag,width,theme){
 const posts=[];let release;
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
   assert.equal(req.headers()['x-personal-account'],owner);
   if(req.method()==='GET')return route.fulfill({json:{completed:[],unfinished:[],approvals:[],rules:[],window:window_}});
   posts.push(req.postDataJSON());
   if(posts.length===1)return route.fulfill({status:503,json:{error:'등록하지 못했습니다.'}});
   await new Promise(resolve=>{release=resolve;});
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
 const metrics=await layout(page,width,theme);
 await panel.getByLabel('AI 답변').fill(answer);
 await panel.getByRole('button',{name:'할 일과 일정 정리'}).click();
 assert.match(await note.textContent(),/2개 제안을 정리했습니다\. 아직 등록하지 않았습니다\./);
 assert.equal(await page.evaluate(()=>document.activeElement.type),'checkbox','focus moves to first item');
 if(shots)await settle(page),await page.screenshot({path:shots+'/plan-preview-'+tag+'.png',fullPage:true});
 // keyboard: Space selects, Enter in editor never submits
 await page.keyboard.press('Space');
 const first=panel.locator('[data-weekly-plan-item]').first();
 await first.getByRole('button',{name:'항목 수정'}).click();
 await first.getByLabel('제목').fill('견적서 보내기 (수정)');
 await first.getByLabel('제목').press('Enter');
 assert.equal(posts.length,0,'preview, edit and Enter never write');
 const submit=panel.getByRole('button',{name:'선택한 항목 승인·등록'});
 await submit.click();
 await page.waitForFunction(()=>/그대로 두었습니다/.test(document.querySelector('[data-weekly-plan-status]').textContent));
 assert.match(await note.textContent(),/등록하지 못했습니다\. 선택과 수정 내용은 그대로 두었습니다\. 같은 내용 그대로 다시 승인·등록하면 이 프로젝트에 이미 등록된 같은 항목은 건너뜁니다\.$/);
 assert.equal(await first.locator('[name=item]').isChecked(),true,'selection kept after failure');
 assert.equal(await first.getByLabel('제목').inputValue(),'견적서 보내기 (수정)','edit kept after failure');
 assert.equal(await submit.isEnabled(),true,'retry available');
 if(shots)await settle(page),await page.screenshot({path:shots+'/plan-failure-'+tag+'.png',fullPage:true});
 await submit.click();
 await page.waitForFunction(()=>/등록하는 중입니다/.test(document.querySelector('[data-weekly-plan-status]').textContent));
 assert.equal(await note.textContent(),'선택한 1개 항목을 등록하는 중입니다.');
 assert.equal(await submit.isDisabled(),true,'no double submit while pending');
 await submit.click({force:true}).catch(()=>{});
 assert.equal(posts.length,2,'pending register is not re-sent');
 assert.doesNotMatch(await page.locator('#workbench').textContent(),/1개 등록/,'no success before server confirms');
 if(shots)await settle(page),await page.screenshot({path:shots+'/plan-pending-'+tag+'.png',fullPage:true});
 release();
 await page.getByText('1개 등록.').waitFor();
 assert.deepEqual(posts[1].items.map(item=>item.title),['견적서 보내기 (수정)']);
 assert.equal(await page.locator('[data-weekly-plan-item]').count(),1,'unselected item stays for later');
 await layout(page,width,theme);
 if(shots)await settle(page),await page.screenshot({path:shots+'/plan-success-'+tag+'.png',fullPage:true});
 return metrics;
}

(async()=>{
 for(const [name,type] of [['Chromium',chromium],['WebKit',webkit]]){
  if(name==='WebKit'&&!fs.existsSync(type.executablePath())){console.log('WebKit not installed: skipped');continue;}
  const browser=await type.launch({headless:true,...(name==='Chromium'&&!fs.existsSync(type.executablePath())?{channel:'chrome'}:{})});
  try{
   for(const [width,colorScheme,mobile] of [[320,'light',true],[390,'dark',true],[1440,'light',false]]){
    const context=await browser.newContext({viewport:{width,height:870},colorScheme,isMobile:name==='Chromium'?mobile:undefined,hasTouch:mobile,deviceScaleFactor:mobile?2:1,locale:'ko-KR',timezoneId:'Asia/Seoul'});
    await context.addInitScript(theme=>{try{localStorage.setItem('nuri-one-theme',theme);}catch{}},colorScheme);
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const m=await scenario(page,name.toLowerCase()+'-'+width+'-'+colorScheme,width,colorScheme);
    assert.deepEqual(errors,[]);
    console.log(name,width,colorScheme,'passed',JSON.stringify({theme:m.theme,inner:m.inner,scale:m.scale,rootFont:m.rootFont,bg:m.bg,fg:m.fg,overflow:m.overflow}));
    await context.close();
   }
  }finally{await browser.close();}
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
