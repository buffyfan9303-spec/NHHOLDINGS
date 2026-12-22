'use strict';

// 원클릭 만들기 화면: 실패해도 입력 유지 → 다시 누르면 같은 요청 ID로 한 건, 진행 중 두 번 눌러도 요청 1건,
// 결과 카드·시범 링크(새 탭)·자체 검사·프롬프트, 링크 끄기/다시 만들기/삭제(버전 포함), 계정 해제 시 화면 비움,
// Chromium·WebKit 320 다크/1440 라이트 가로 넘침 없음. 가짜 API만 쓰고 외부 요청은 막는다.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');

const source='https://create-client.test';
const owner='create-fixture-a';
const shots=process.env.CREATE_SHOTS||'';
const html=fs.readFileSync('src/server/personal.html','utf8');
const head=html.slice(0,html.indexOf('</head>')+7);
const wsOpen=html.indexOf('<div class="personal-workspace">'),mainAt=html.indexOf('<main id="personal-main"');
const rail=html.slice(html.indexOf('>',wsOpen)+1,mainAt);
const shell=head+'<body class="personal-app"><div id="one-personal-view"><div class="personal-workspace">'+rail+'<main id="personal-main" tabindex="-1" class="personal-main">'
 +'<section data-personal-view="create" aria-labelledby="personal-create-title" id="personal-create-root" class="personal-create"></section></main></div></div></body></html>';
const types={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2'};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const settle=page=>page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))));

function ready(id,kind,version=2,extra={}){
 return {id,kind,kindLabel:{shop:'쇼핑몰',landing:'웹페이지',app:'앱',poster:'포스터 이미지',motion:'모션 영상'}[kind],title:'세무 상담 아주 긴 이름의 사무실 소개 페이지 제목도 줄바꿈되어야 합니다',brief:'b',source:'draft',status:'ready',
  checks:[{id:'document',label:'HTML 문서·한국어·모바일 화면 설정',ok:true},{id:'sandbox',label:'저장소·쿠키·네트워크 미사용(시범 링크 격리)',ok:true}],rounds:0,error:'',
  link:'/try/'+'a'.repeat(32),expiresAt:new Date(Date.now()+7*864e5).toISOString(),imagePrompt:'',videoPrompt:'',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),version,...extra};
}

async function scenario(page,name,tag,width){
 const posts=[];const state={creations:[],jev:{configured:false,version:0}};let mode='fail';let release=null;let account=owner;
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
   assert.equal(req.headers()['x-personal-account'],account);
   if(req.method()==='GET')return route.fulfill({json:{kinds:{},providers:[],creations:state.creations,jev:state.jev}});
   const body=req.postDataJSON();posts.push(body);
   if(body.action==='jev-save'||body.action==='jev-remove'){state.jev={configured:body.action==='jev-save',version:state.jev.version+1};return route.fulfill({json:state.jev});}
   if(body.action==='create'){
    if(mode==='fail'){mode='slow';return route.fulfill({status:502,json:{error:'AI로 만들지 못했습니다. 잠시 후 다시 시도해 주세요.'}});}
    if(mode==='slow')await new Promise(resolve=>{release=resolve;});
    const item=ready(body.requestId,body.kind,2,body.kind==='poster'?{imagePrompt:'Editorial poster concept, warm accent on deep navy, no text.',checks:[{id:'jev-fake_proof',label:'Jev 확인 필요 · 실제처럼 보이는 후기·실적이 있을 수 있음',ok:false,warn:true},{id:'x',label:'Jev 사용 한도로 검수를 건너뛰었습니다.',ok:true,skipped:true}]}:{});
    state.creations=[item,...state.creations.filter(c=>c.id!==item.id)];
    return route.fulfill({json:item});
   }
   const item=state.creations.find(c=>c.id===body.id);
   if(!item||item.version!==body.version)return route.fulfill({status:409,json:{error:'다른 화면에서 변경됐습니다. 다시 불러온 후 시도해 주세요.'}});
   if(body.action==='remove'){state.creations=state.creations.filter(c=>c.id!==body.id);return route.fulfill({json:{removed:true}});}
   const next={...item,version:item.version+1,link:body.action==='share'?'/try/'+'b'.repeat(32):null,expiresAt:body.action==='share'?item.expiresAt:null};
   state.creations=state.creations.map(c=>c.id===body.id?next:c);
   return route.fulfill({json:next});
  }
  return route.fulfill({status:404,json:{error:'not mocked'}});
 });
 await page.goto(source+'/personal#create');
 await page.evaluate(owner=>{window.NuriPersonalAccount=owner;},owner);
 await page.addScriptTag({path:'public/one/personal-create.js'});
 await page.evaluate(()=>window.NuriPersonalCreate.mount());
 await page.evaluate(()=>document.fonts.ready);
 const root=page.locator('#personal-create-root');
 const status=root.locator('[data-create-status]');
 const go=root.getByRole('button',{name:'한 번에 만들기'});
 const brief=root.getByLabel('요청 내용');

 // 연결된 AI가 없으면 기본 초안이 선택되고 자동 선택은 고를 수 없다.
 const select=root.getByLabel('만드는 방법');
 assert.equal(await select.inputValue(),'draft');
 assert.equal(await select.locator('option[value=auto]').evaluate(o=>o.disabled),true);
 assert.ok(await root.locator('[data-create-ai-note]').isVisible());
 assert.equal(await root.locator('input[name=kind]:checked').getAttribute('value'),'shop');
 assert.match(await root.locator('[data-create-list]').textContent(),/아직 만든 결과가 없습니다/);

 // Jev 검수 연결: 키는 보내고 비우며, 화면에는 연결 여부만 남는다.
 const jev=root.locator('[data-create-jev]');
 await jev.locator('summary').click();
 assert.equal(await jev.locator('[data-jev-state]').textContent(),'연결 안 됨');
 await jev.getByRole('button',{name:'저장'}).click();
 assert.equal(posts.length,0);
 assert.match(await status.textContent(),/Jev API 키를 입력/);
 await jev.getByLabel('Jev API 키').fill('jev-fixture-key-0123456789');
 await jev.getByLabel('Jev API 키').press('Enter');
 await page.getByText('Jev 검수를 연결했습니다.').waitFor();
 assert.deepEqual(posts.shift(),{action:'jev-save',apiKey:'jev-fixture-key-0123456789'});
 assert.equal(await jev.getByLabel('Jev API 키').inputValue(),'');
 assert.match(await jev.locator('[data-jev-state]').textContent(),/^연결됨/);
 assert.equal(await jev.getByRole('button',{name:'연결 해제'}).isVisible(),true);
 await jev.getByRole('button',{name:'연결 해제'}).click();
 await page.getByText('Jev 검수 연결을 해제했습니다.').waitFor();
 assert.deepEqual(posts.shift(),{action:'jev-remove'});
 assert.equal(await jev.getByRole('button',{name:'연결 해제'}).isVisible(),false);
 await jev.locator('summary').click();

 // 짧은 요청은 보내지 않는다.
 await brief.fill('잼');
 await go.click();
 assert.equal(posts.length,0);
 assert.match(await status.textContent(),/4자 이상/);

 // 1. 실패: 적은 내용·선택이 남고 다시 누를 수 있다.
 await root.locator('label.create-kind',{hasText:'웹페이지'}).click();
 assert.match(await brief.getAttribute('placeholder'),/세무사/);
 const text='1인 세무사 사무실 소개 페이지. 프리랜서와 소상공인 대상, 첫 상담 무료.';
 await brief.fill(text);
 await go.click();
 await page.getByText('적은 내용과 선택은 그대로 두었습니다').waitFor();
 assert.equal(await status.getAttribute('data-state'),'error');
 assert.equal(posts.length,1);
 assert.match(posts[0].requestId,uuid);
 assert.deepEqual([posts[0].kind,posts[0].brief,posts[0].source],['landing',text,'draft']);
 assert.equal(await brief.inputValue(),text,'input kept after failure');
 assert.equal(await root.locator('input[name=kind]:checked').getAttribute('value'),'landing');
 assert.equal(await go.isEnabled(),true);

 // 2. 다시 누르면 같은 요청 ID. 진행 중에는 모든 입력이 잠겨 두 번째 요청이 나가지 않는다.
 await go.click();
 await page.waitForFunction(()=>document.querySelector('[data-create-form]')?.getAttribute('aria-busy')==='true');
 assert.equal(await status.getAttribute('data-state'),'pending');
 assert.match(await status.textContent(),/^웹페이지를 만드는 중입니다/);
 assert.equal(await go.isDisabled(),true);
 await go.click({force:true}).catch(()=>{});
 await page.keyboard.press('Enter');
 assert.equal(posts.length,2,'one request while running');
 assert.equal(posts[1].requestId,posts[0].requestId,'retry reuses the request id');
 if(shots)await page.screenshot({path:shots+'/create-ui-pending-'+tag+'.png',fullPage:true});
 release();
 await page.getByText('완성했습니다.').waitFor();
 assert.equal(await status.getAttribute('data-state'),'done');
 const card=root.locator('[data-create-result] .create-card.is-featured');
 const link=card.getByRole('link',{name:'시범 링크 열기'});
 assert.equal(await link.getAttribute('href'),'/try/'+'a'.repeat(32));
 assert.equal(await link.getAttribute('target'),'_blank');
 assert.equal(await link.getAttribute('rel'),'noopener noreferrer');
 assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'시범 링크 열기','focus moves to the result link');
 assert.equal(await card.locator('.create-checks li[data-ok=true]').count(),2);
 assert.equal(await go.isEnabled(),true);
 assert.equal(await brief.inputValue(),text,'brief stays for the next variation');
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
 assert.ok(overflow<=0,'no horizontal overflow at '+width+': '+overflow);
 if(shots)await settle(page),await page.screenshot({path:shots+'/create-ui-ready-'+tag+'.png',fullPage:true});

 // 3. 같은 내용으로 또 누르면 새 요청(새 ID): 성공 뒤에는 요청 ID를 버린다.
 mode='ok';
 await root.locator('label.create-kind',{hasText:'포스터 이미지'}).click();
 await go.click();
 await page.getByText('완성했습니다.').waitFor();
 assert.equal(posts.length,3);
 assert.notEqual(posts[2].requestId,posts[1].requestId);
 const poster=root.locator('[data-create-result] .create-card.is-featured');
 assert.match(await poster.locator('.create-prompt pre').textContent(),/Editorial poster/);
 assert.equal(await poster.locator('.create-checks li[data-warn]').count(),1,'jev warning shown, not blocking');
 assert.equal(await poster.locator('.create-checks li[data-skipped]').count(),1);
 assert.equal(await root.locator('[data-create-list] .create-card').count(),1,'earlier result moves to the list');

 // 4. 링크 끄기 → 다시 만들기 → 삭제(확인 창), 매번 버전을 보낸다.
 await poster.getByRole('button',{name:'링크 끄기'}).click();
 await page.getByText('시범 링크를 껐습니다.').waitFor();
 assert.deepEqual([posts.at(-1).action,posts.at(-1).version],['unshare',2]);
 await root.locator('[data-create-result]').getByRole('button',{name:'시범 링크 만들기'}).click();
 await page.getByText('새 시범 링크를 만들었습니다.').waitFor();
 assert.deepEqual([posts.at(-1).action,posts.at(-1).version],['share',3]);
 assert.equal(await root.locator('[data-create-result] [data-create-link]').getAttribute('href'),'/try/'+'b'.repeat(32));
 page.once('dialog',dialog=>dialog.dismiss());
 await root.locator('[data-create-result]').getByRole('button',{name:'삭제'}).click();
 assert.equal(posts.at(-1).action,'share','dismissed confirm sends nothing');
 page.once('dialog',dialog=>dialog.accept());
 await root.locator('[data-create-result]').getByRole('button',{name:'삭제'}).click();
 await page.getByText('삭제했습니다.').waitFor();
 assert.deepEqual([posts.at(-1).action,posts.at(-1).version],['remove',4]);
 assert.equal(await root.locator('[data-create-result] .create-card').count(),0);
 assert.equal(await root.locator('[data-create-list] .create-card').count(),1);

 // 5. 계정 해제 시 화면과 진행 상태를 비운다.
 const leave=()=>page.evaluate(()=>{window.NuriPersonalAccount=null;window.NuriPersonalCreate.suspend();});
 const enter=async who=>{account=who;await page.evaluate(async id=>{window.NuriPersonalAccount=id;await window.NuriPersonalCreate.mount();},who);};
 const typed='다른 탭에 다녀와도 남아야 하는 요청입니다';
 await root.locator('.create-kind').filter({hasText:'포스터 이미지'}).click();
 await brief.fill(typed);
 await root.locator('.create-jev summary').click();
 await root.getByLabel('Jev API 키').fill('jev-fixture-never-kept');
 mode='fail';
 await go.click();
 await page.getByText('다시 누르면 같은 요청으로').waitFor();
 const pending=posts.at(-1).requestId;
 await leave();
 assert.equal(await root.locator('*').count(),0);
 // 계정을 다시 확인하기 전에는 되살리지 않는다.
 await page.evaluate(()=>window.NuriPersonalCreate.mount());
 assert.equal(await root.locator('*').count(),0,'nothing is restored before the account is confirmed');
 // 6. 같은 계정이면 종류·요청·만드는 방법을 되살리고, 다시 누르면 같은 요청 ID로 이어 간다. 비밀 키는 되살리지 않는다.
 await leave();await enter(owner);
 assert.equal(await brief.inputValue(),typed);
 assert.equal(await root.locator('[name=kind]:checked').getAttribute('value'),'poster');
 assert.match(await brief.getAttribute('placeholder'),/플리마켓/);
 assert.equal(await root.locator('[name=jevKey]').inputValue(),'');
 assert.equal(await go.isDisabled(),false);
 mode='fail';
 await go.click();
 await page.getByText('다시 누르면 같은 요청으로').waitFor();
 assert.equal(posts.at(-1).requestId,pending,'the same request continues after coming back');
 if(shots)await page.screenshot({path:path.join(shots,'create-restored-'+tag+'.png')});
 // 7. 다른 계정에는 보이지 않고, 그 뒤 원래 계정으로 돌아와도 버려져 있다.
 await leave();await enter('create-fixture-b');
 assert.equal(await brief.inputValue(),'');
 assert.equal(await root.locator('[name=kind]:checked').getAttribute('value'),'shop');
 assert.doesNotMatch(await page.content(),/남아야 하는 요청/);
 await leave();await enter(owner);
 assert.equal(await brief.inputValue(),'','a visit by another account discards the kept input');
 // 8. 브라우저가 보관했다가 되살린 화면(뒤로 가기)에서도 같은 계정이면 남고, 다른 계정이면 버린다. 로그아웃은 personal.js가 보관함째 비운다(personal-review-client).
 await brief.fill(typed);
 await leave();
 await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
 await enter(owner);
 assert.equal(await brief.inputValue(),typed);
 await leave();
 await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
 await enter('create-fixture-b');
 assert.equal(await brief.inputValue(),'');
 assert.equal(await page.evaluate(text=>[localStorage,sessionStorage].some(s=>JSON.stringify(s).includes(text)),typed),false,'never written to browser storage');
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
    console.log(name,width,colorScheme,'one-click create UI passed');
    await context.close();
   }
  }finally{await browser.close();}
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
