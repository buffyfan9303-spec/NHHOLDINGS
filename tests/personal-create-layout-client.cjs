'use strict';

// 원클릭 만들기 배치·진행·판 묶음: 1440은 왼쪽 입력·오른쪽 결과(위에 고정), 768·320은 한 줄,
// 만드는 동안 진행 순서 4단계 + 진행 중 표시 하나 + 화면에서 센 경과 시간(현재 단계를 지어내지 않음),
// 고친 판은 '이전 판 N개' 펼치기(aria-expanded)로 묶고 다시 그려도 펼친 상태 유지, 원본이 지워진 판은 따로,
// 종류 아이콘을 눌러도·방향키로도 라디오 선택이 그대로, 빈 목록 안내, 모션 감소 시 움직임 끔,
// Chromium·WebKit 320 다크/768 라이트/1440 라이트 가로 넘침·페이지 오류 없음. 가짜 API만 쓰고 외부 요청은 막는다.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');

const source='https://create-layout.test';
const owner='create-layout-a';
const shots=process.env.CREATE_SHOTS||'';
const html=fs.readFileSync('src/server/personal.html','utf8');
const head=html.slice(0,html.indexOf('</head>')+7);
const wsOpen=html.indexOf('<div class="personal-workspace">'),mainAt=html.indexOf('<main id="personal-main"');
const rail=html.slice(html.indexOf('>',wsOpen)+1,mainAt);
const shell=head+'<body class="personal-app"><div id="one-personal-view"><div class="personal-workspace">'+rail+'<main id="personal-main" tabindex="-1" class="personal-main">'
 +'<section data-personal-view="create" aria-labelledby="personal-create-title" id="personal-create-root" class="personal-create"></section></main></div></div></body></html>';
const types={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2'};
const settle=page=>page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))));
const id=n=>'0d8b8f3e-6a4c-4f7e-9a51-1f0e5a2b7c'+String(n).padStart(2,'0');
const ROOT=id(1),CHILD=id(2),GRAND=id(3),ORPHAN=id(4),SOLO=id(5);

function item(itemId,minutesAgo,extra={}){
 return {id:itemId,kind:'shop',kindLabel:'쇼핑몰',title:'제주 감귤 잼 공방',brief:'제주 감귤로 만든 수제 잼 쇼핑몰',source:'openai',status:'ready',
  checks:[{id:'document',label:'HTML 문서·한국어·모바일 화면 설정',ok:true}],rounds:1,error:'',link:'/try/'+itemId.slice(-2).repeat(16),expiresAt:new Date(Date.now()+7*864e5).toISOString(),
  imagePrompt:'',videoPrompt:'',createdAt:new Date(Date.now()-minutesAgo*6e4).toISOString(),updatedAt:new Date().toISOString(),version:2,revisable:true,parentId:null,instruction:'',changes:[],...extra};
}

async function boot(page,state,onPost){
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==source)return route.abort();
  if(url.pathname==='/personal')return route.fulfill({contentType:'text/html; charset=utf-8',body:shell});
  if(url.pathname.startsWith('/one/')||url.pathname.startsWith('/brand/')){
   const file=path.join('public',decodeURIComponent(url.pathname));
   if(!path.resolve(file).startsWith(path.resolve('public'))||!fs.existsSync(file))return route.fulfill({status:404,body:''});
   return route.fulfill({contentType:types[path.extname(file)]||'application/octet-stream',body:fs.readFileSync(file)});
  }
  if(url.pathname==='/api/personal/create'){
   assert.equal(req.headers()['x-personal-account'],owner);
   if(req.method()==='GET')return route.fulfill({json:{kinds:{},providers:state.providers,creations:state.creations,jev:{configured:false,version:0}}});
   return onPost(route,req.postDataJSON());
  }
  return route.fulfill({status:404,json:{error:'not mocked'}});
 });
 await page.goto(source+'/personal#create');
 await page.evaluate(owner=>{window.NuriPersonalAccount=owner;},owner);
 await page.addScriptTag({path:'public/one/personal-create.js'});
 await page.evaluate(()=>window.NuriPersonalCreate.mount());
 await page.evaluate(()=>document.fonts.ready);
 return page.locator('#personal-create-root');
}

async function noOverflow(page,where){
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
 assert.ok(overflow<=0,'no horizontal overflow '+where+': '+overflow);
}

async function layoutCheck(page,root,width){
 const box=await root.evaluate(node=>{
  const form=node.querySelector('[data-create-form]').getBoundingClientRect(),out=node.querySelector('[data-create-output]');
  const o=out.getBoundingClientRect();
  return {formRight:form.right,formTop:form.top,formBottom:form.bottom,outLeft:o.left,outTop:o.top,position:getComputedStyle(out).position};
 });
 if(width>=1100){
  assert.ok(box.outLeft>=box.formRight,'two columns at '+width+': output starts right of the form');
  assert.ok(Math.abs(box.outTop-box.formTop)<40,'columns share the top row');
  assert.equal(box.position,'sticky','result column stays near the top');
 }else{
  assert.ok(box.outTop>=box.formBottom,'single column at '+width+': output below the form');
  assert.equal(box.position,'static');
 }
}

async function emptyScenario(page,tag,width){
 const root=await boot(page,{providers:[],creations:[]},route=>route.fulfill({status:500,json:{error:'unexpected'}}));
 const empty=root.locator('[data-create-list] .create-empty');
 assert.equal(await empty.isVisible(),true);
 assert.match(await empty.textContent(),/아직 만든 결과가 없습니다/);
 assert.equal(await empty.locator('svg').count(),1);
 await layoutCheck(page,root,width);
 await noOverflow(page,'empty '+tag);
 if(shots)await settle(page),await page.screenshot({path:shots+'/create-layout-empty-'+tag+'.png',fullPage:true});
}

async function scenario(page,tag,width,reduced){
 const posts=[];let gate=null;
 const state={providers:[{id:'openai',name:'OpenAI',model:'gpt-fixture'}],creations:[
  item(GRAND,10,{parentId:CHILD,instruction:'가격을 9천 원으로',title:'제주 감귤 잼 공방 3판',changes:['상품 1 가격: 12,000 → 9,000']}),
  item(ORPHAN,20,{parentId:id(99),instruction:'색을 초록으로',title:'원본을 지운 고친 판',kind:'landing',kindLabel:'웹페이지'}),
  item(CHILD,30,{parentId:ROOT,instruction:'헤드라인을 짧게',title:'제주 감귤 잼 공방 2판'}),
  item(SOLO,40,{title:'동네 헬스장 예약 앱',kind:'app',kindLabel:'앱'}),
  item(ROOT,50),
 ]};
 const root=await boot(page,state,async(route,body)=>{
  posts.push(body);
  if(body.action==='create'){
   await new Promise(resolve=>{gate=resolve;});
   const created=item(body.requestId,0,body.parentId?{parentId:body.parentId,instruction:body.instruction,title:'제주 감귤 잼 공방 4판',changes:['강조색: #2f6f5e → #2f9e44']}:{kind:body.kind,title:'새로 만든 결과'});
   state.creations=[created,...state.creations];
   return route.fulfill({json:created});
  }
  const found=state.creations.find(c=>c.id===body.id);
  if(!found||found.version!==body.version)return route.fulfill({status:409,json:{error:'다른 화면에서 변경됐습니다.'}});
  const next={...found,version:found.version+1,link:body.action==='share'?'/try/'+'e'.repeat(32):null};
  state.creations=state.creations.map(c=>c.id===body.id?next:c);
  return route.fulfill({json:next});
 });
 const list=root.locator('[data-create-list]');
 await layoutCheck(page,root,width);

 // 1. 종류 아이콘: 장식(aria-hidden)이고, 아이콘을 눌러도 방향키로도 라디오 선택이 바뀐다.
 assert.equal(await root.locator('label.create-kind .create-kind-icon[aria-hidden=true] svg').count(),5);
 assert.equal(await root.locator('input[type=radio][name=kind]').count(),5);
 await root.locator('label.create-kind[data-kind=poster] .create-kind-icon').click();
 assert.equal(await root.locator('input[name=kind]:checked').getAttribute('value'),'poster');
 assert.match(await root.getByLabel('요청 내용').getAttribute('placeholder'),/포스터/);
 await root.locator('input[name=kind][value=poster]').focus();
 await page.keyboard.press('ArrowRight');
 assert.equal(await root.locator('input[name=kind]:checked').getAttribute('value'),'motion','arrow keys still move the radio selection');
 assert.equal(await page.evaluate(()=>document.activeElement?.value),'motion');
 await root.locator('label.create-kind[data-kind=landing]').click();
 assert.equal(await root.locator('input[name=kind]:checked').getAttribute('value'),'landing');

 // 2. 판 묶음: 원본·2판·3판은 한 묶음(맨 위는 최근 판), 원본이 지워진 판과 단독 결과는 따로 보인다.
 const families=list.locator('[data-create-family]');
 assert.equal(await families.count(),1);
 const fam=families.first();
 assert.equal(await fam.getAttribute('data-create-family'),ROOT);
 const headCard=fam.locator(':scope > .create-card');
 assert.equal(await headCard.getAttribute('data-create-id'),GRAND,'newest version leads the family');
 assert.match(await headCard.locator('.create-badge').textContent(),/판 3개/);
 const toggle=fam.getByRole('button',{name:'이전 판 2개'});
 assert.equal(await toggle.getAttribute('aria-expanded'),'false');
 const region=page.locator('#'+await toggle.getAttribute('aria-controls'));
 assert.equal(await region.isHidden(),true);
 assert.equal(await list.locator(':scope > .create-card').count(),2,'orphan and single result render on their own');
 const orphan=list.locator(':scope > [data-create-id="'+ORPHAN+'"]');
 assert.match(await orphan.locator('.create-lineage').textContent(),/^고친 판 · 지시: 색을 초록으로/);
 assert.equal(await orphan.locator('.create-badge').count(),0);
 const toggleNode=await toggle.elementHandle();
 await toggle.click();
 assert.equal(await toggle.getAttribute('aria-expanded'),'true');
 assert.equal(await region.isVisible(),true);
 assert.deepEqual(await region.locator(':scope > .create-card').evaluateAll(n=>n.map(c=>c.dataset.createId)),[CHILD,ROOT]);
 // 펼치기는 목록을 다시 그리지 않는다(같은 버튼 노드가 남아 초점이 사라지지 않는다).
 assert.equal(await toggleNode.evaluate(n=>n.isConnected),true);
 // 다시 그려도(다른 카드의 링크 끄기) 펼친 상태가 남는다.
 const solo=list.locator('[data-create-id="'+SOLO+'"]');
 assert.equal(await solo.getByRole('button',{name:'링크 끄기'}).isVisible(),false,'link and file actions start folded in the list');
 await solo.getByText('링크·파일 관리').click();
 await solo.getByRole('button',{name:'링크 끄기'}).click();
 await page.getByText('시범 링크를 껐습니다.').waitFor();
 assert.equal(await list.getByRole('button',{name:'이전 판 2개'}).getAttribute('aria-expanded'),'true','expanded family survives repaint');
 assert.equal(await solo.locator('.create-more').evaluate(d=>d.open),true,'the fold stays open after repaint');
 assert.equal(await region.isVisible(),true);
 await noOverflow(page,'family open '+tag);
 if(shots)await settle(page),await page.screenshot({path:shots+'/create-layout-family-'+tag+'.png',fullPage:true});
 // 키보드로 접기.
 await list.getByRole('button',{name:'이전 판 2개'}).focus();
 await page.keyboard.press('Enter');
 assert.equal(await list.getByRole('button',{name:'이전 판 2개'}).getAttribute('aria-expanded'),'false');

 // 3. 진행 표시: 4단계를 모두 보여 주고 진행 중 표시는 하나, 경과 시간은 화면에서 센다. 상태 문장은 role=status.
 const progress=root.locator('[data-create-progress]');
 assert.equal(await progress.isHidden(),true);
 await root.getByLabel('요청 내용').fill('1인 세무사 사무실 소개 페이지, 첫 상담 무료');
 await root.getByRole('button',{name:'한 번에 만들기'}).click();
 await page.waitForFunction(()=>document.querySelector('[data-create-form]')?.getAttribute('aria-busy')==='true');
 assert.equal(await progress.isVisible(),true);
 assert.deepEqual(await progress.locator('.create-steps li').allTextContents(),['요청 정리','내용 만들기','검사·수정','화면·링크']);
 assert.equal(await progress.locator('.create-progress-dot').count(),1,'single in-progress indicator');
 assert.equal(await progress.locator('[aria-current]').count(),0,'no faked current step');
 assert.match(await progress.textContent(),/진행 중/);
 assert.match(await progress.textContent(),/서버가 알려 주지 않아/);
 const status=root.locator('[data-create-status]');
 assert.equal(await status.getAttribute('role'),'status');
 assert.match(await status.textContent(),/^웹페이지를 만드는 중입니다/);
 assert.equal(await progress.locator('[data-create-elapsed]').textContent(),'경과 시간 0초');
 await page.waitForFunction(()=>/^경과 시간 [1-9]\d*초$/.test(document.querySelector('[data-create-elapsed]')?.textContent||''),null,{timeout:4000});
 const dotAnimation=await progress.locator('.create-progress-dot').evaluate(n=>getComputedStyle(n).animationName);
 if(reduced)assert.equal(dotAnimation,'none','reduced motion stops the indicator');
 else assert.equal(dotAnimation,'create-pulse');
 if(width>=1100){
  const inView=await progress.evaluate(n=>{const r=n.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight;});
  assert.ok(inView,'progress is visible without scrolling on desktop');
 }
 await noOverflow(page,'pending '+tag);
 if(shots)await page.screenshot({path:shots+'/create-layout-pending-'+tag+'.png',fullPage:true});
 assert.equal(posts.filter(p=>p.action==='create').length,1);
 gate();
 await page.getByText('완성했습니다.').waitFor();
 assert.equal(await progress.isHidden(),true,'progress hides after completion');
 assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'시범 링크 열기');

 // 4. 고쳐 만들기 결과: 방금 만든 카드는 계보 줄을 유지하고, 같은 묶음의 이전 판은 목록에 묶여 남는다.
 await fam.locator(':scope > .create-card').getByRole('button',{name:'고쳐 만들기'}).click();
 await page.getByLabel('무엇을 고칠까요?').fill('색을 초록 계열로');
 await page.getByRole('button',{name:'고쳐서 새 판 만들기'}).click();
 await page.waitForFunction(()=>document.querySelector('.create-revise')?.getAttribute('aria-busy')==='true');
 assert.equal(await progress.isVisible(),true,'revise also shows progress');
 gate();
 await page.getByText('새 판을 만들었습니다.').waitFor();
 const featured=root.locator('[data-create-result] .create-card.is-featured');
 assert.match(await featured.locator('.create-lineage').textContent(),/^고친 판 · 원본: 제주 감귤 잼 공방 3판 · 지시: 색을 초록 계열로/);
 // 위계: 제목 → 링크 동작 → 바뀐 점 → 자체 검사.
 const order=await featured.evaluate(card=>[...card.children].map(n=>n.matches('.create-card-head')?'head':n.matches('.create-actions')?'actions':n.querySelector('.create-changes')?'changes':n.querySelector('.create-checks')?'checks':null).filter(Boolean));
 assert.deepEqual(order,['head','actions','changes','checks']);
 assert.equal(await list.locator('[data-create-family="'+ROOT+'"] .create-badge').textContent(),'판 3개','featured version is not repeated in the list');
 // 카드가 미끄러져 들어오는 동안 WebKit은 44px를 43.99998px로 잰다. 소수점 오차만 허용한다.
 const small=await featured.getByRole('button').evaluateAll(buttons=>buttons.map(b=>b.getBoundingClientRect()).map(r=>r.height).filter(h=>h<43.99));
 assert.deepEqual(small,[],'44px touch targets on the featured card');
 await noOverflow(page,'revised '+tag);
 if(shots)await settle(page),await page.screenshot({path:shots+'/create-layout-ready-'+tag+'.png',fullPage:true});

 await page.evaluate(()=>{window.NuriPersonalCreate.suspend();});
 assert.equal(await root.locator('*').count(),0);
}

(async()=>{
 for(const [name,type] of [['Chromium',chromium],['WebKit',webkit]]){
  if(name==='WebKit'&&!fs.existsSync(type.executablePath())){console.log('WebKit not installed: skipped');continue;}
  const browser=await type.launch({headless:true,...(name==='Chromium'&&!fs.existsSync(type.executablePath())?{channel:'chrome'}:{})});
  try{
   for(const [width,colorScheme,reduced] of [[320,'dark',false],[768,'light',true],[1440,'light',false]]){
    for(const run of [emptyScenario,scenario]){
     const context=await browser.newContext({viewport:{width,height:900},colorScheme,reducedMotion:reduced?'reduce':'no-preference',locale:'ko-KR',timezoneId:'Asia/Seoul'});
     await context.addInitScript(theme=>{try{localStorage.setItem('nuri-one-theme',theme);}catch{}},colorScheme);
     const page=await context.newPage();
     const errors=[];
     page.on('pageerror',error=>errors.push(error.message));
     await run(page,name.toLowerCase()+'-'+width+'-'+colorScheme,width,reduced);
     assert.deepEqual(errors,[]);
     await context.close();
    }
    console.log(name,width,colorScheme+(reduced?' reduced-motion':''),'create layout UI passed');
   }
  }finally{await browser.close();}
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
