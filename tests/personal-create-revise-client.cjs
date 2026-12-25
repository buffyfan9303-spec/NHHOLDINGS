'use strict';

// 고쳐 만들기·요청 다듬기 화면: AI가 연결된 상태에서
// 요청 다듬기(진행 중 잠금 → 제안 → 바꾸기/되돌리기, 실패 시 입력 유지, 늦은 응답 버림),
// 고쳐 만들기(예전 결과는 버튼 없음, 실패해도 지시 유지 → 같은 요청 ID 재시도, 새 판의 원본·지시·바뀐 점 표시, 다시 그려도 입력 유지),
// Chromium·WebKit 320 다크/1440 라이트 가로 넘침 없음. 가짜 API만 쓰고 외부 요청은 막는다.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');

const source='https://create-revise.test';
const owner='create-revise-a';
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
const parentId='0d8b8f3e-6a4c-4f7e-9a51-1f0e5a2b7c10',legacyId='0d8b8f3e-6a4c-4f7e-9a51-1f0e5a2b7c11';

function item(id,extra={}){
 return {id,kind:'shop',kindLabel:'쇼핑몰',title:'제주 감귤 잼 공방',brief:'제주 감귤로 만든 수제 잼 쇼핑몰',source:'openai',status:'ready',
  checks:[{id:'document',label:'HTML 문서·한국어·모바일 화면 설정',ok:true}],rounds:1,error:'',link:'/try/'+'c'.repeat(32),expiresAt:new Date(Date.now()+7*864e5).toISOString(),
  imagePrompt:'',videoPrompt:'',createdAt:new Date(Date.now()-36e5).toISOString(),updatedAt:new Date().toISOString(),version:3,revisable:true,parentId:null,instruction:'',changes:[],...extra};
}

async function scenario(page,tag,width){
 const posts=[];let refineMode='slow',reviseMode='fail',revertMode='fail',applyMode='fail',gate=null,unshareSlow=false;
 const state={creations:[item(parentId),item(legacyId,{title:'예전에 만든 세무 상담 페이지',kind:'landing',kindLabel:'웹페이지',revisable:false})],jev:{configured:false,version:0}};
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
   if(req.method()==='GET')return route.fulfill({json:{kinds:{},providers:[{id:'openai',name:'OpenAI',model:'gpt-fixture'}],creations:state.creations,jev:state.jev}});
   const body=req.postDataJSON();posts.push(body);
   if(body.action==='refine'){
    if(refineMode==='slow')await new Promise(resolve=>{gate=resolve;});
    if(refineMode==='fail')return route.fulfill({status:409,json:{error:'선택한 AI가 연결되어 있지 않습니다.'}});
    return route.fulfill({json:{brief:'제주 감귤로 만든 수제 잼을 선물용과 정기배송으로 파는 쇼핑몰. 30~40대 선물 구매자 대상, 따뜻하고 깔끔한 분위기, 상품 6~8개와 선물 포장 안내 포함.',
     added:['대상: 30~40대 선물 구매자','분위기: 따뜻하고 깔끔하게'],questions:['정기배송 주기는 어떻게 할까요?'],provider:'openai'}});
   }
   if(body.action==='create'&&body.parentId&&body.apply){
    if(applyMode==='fail'){applyMode='ok';return route.fulfill({status:502,json:{error:'잠시 후 다시 시도해 주세요.'}});}
    const from=state.creations.find(c=>c.id===body.parentId);
    const next=item(body.requestId,{parentId:body.parentId,instruction:'보류한 변경 적용',source:'openai',link:'/try/'+'a'.repeat(32),version:2,createdAt:new Date().toISOString(),
     changes:from.held.filter(h=>body.apply.includes(h.path)).map(h=>h.label),revertible:body.apply.map(()=>true),changePaths:body.apply,held:from.held.filter(h=>!body.apply.includes(h.path))});
    state.creations=[next,...state.creations];
    return route.fulfill({json:next});
   }
   if(body.action==='create'&&body.parentId&&body.revert){
    if(revertMode==='fail'){revertMode='ok';return route.fulfill({status:502,json:{error:'잠시 후 다시 시도해 주세요.'}});}
    if(revertMode==='slow'){revertMode='ok';await new Promise(resolve=>{gate=resolve;});}
    const back=item(body.requestId,{parentId:body.parentId,instruction:'',source:'openai',link:'/try/'+'f'.repeat(32),version:2,createdAt:new Date().toISOString(),
     changes:['강조색: #2f9e44 → #2f6f5e'],revertible:[true],changePaths:['palette.accent']});
    state.creations=[back,...state.creations];
    return route.fulfill({json:back});
   }
   if(body.action==='create'&&body.parentId){
    if(reviseMode==='fail'){reviseMode='slow';return route.fulfill({status:502,json:{error:'AI로 만들지 못했습니다. 잠시 후 다시 시도해 주세요.'}});}
    if(reviseMode==='slow')await new Promise(resolve=>{gate=resolve;});
    const child=item(body.requestId,{parentId:body.parentId,instruction:body.instruction,link:'/try/'+'d'.repeat(32),version:2,createdAt:new Date().toISOString(),
     changes:['강조색: #2f6f5e → #2f9e44','상품 1 가격: 12,000 → 9,000','상품 6개 → 8개','배송 안내 문구 수정'],
     revertible:[true,true,false,false],changePaths:['palette.accent','products.0.price',null,null],
     held:[{label:'무료배송 기준: 50,000 → 0',path:'freeShippingOver'},{label:'상품 3 가격: 8,000 → 12,000',path:'products[2].price'},{label:'교환·반품 안내 문구 수정',path:'returnNote'}]});
    state.creations=[child,...state.creations];
    return route.fulfill({json:child});
   }
   if(body.action==='unshare'&&unshareSlow){unshareSlow=false;await new Promise(resolve=>{gate=resolve;});}
   const found=state.creations.find(c=>c.id===body.id);
   if(!found||found.version!==body.version)return route.fulfill({status:409,json:{error:'다른 화면에서 변경됐습니다. 다시 불러온 후 시도해 주세요.'}});
   const next={...found,version:found.version+1,link:body.action==='share'?'/try/'+'e'.repeat(32):null};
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
 const brief=root.getByLabel('요청 내용');
 const refineOpen=root.getByRole('button',{name:'AI로 요청 다듬기'});
 const panel=root.locator('[data-create-refine]');
 assert.equal(await root.getByLabel('만드는 방법').inputValue(),'auto');
 assert.equal(await refineOpen.isVisible(),true,'refine is offered when an AI is connected');
 assert.equal(await root.locator('[data-create-ai-note]').isVisible(),false);

 // 1. 요청 다듬기: 짧으면 보내지 않는다. 진행 중에는 입력이 잠기고, 제안이 와도 바꾸기 전까지 입력은 그대로다.
 await brief.fill('잼');
 await refineOpen.click();
 assert.equal(posts.length,0);
 assert.match(await status.textContent(),/4자 이상/);
 const original='감귤 잼 쇼핑몰, 선물용';
 await brief.fill(original);
 await refineOpen.click();
 await page.waitForFunction(()=>document.querySelector('[data-create-form]')?.getAttribute('aria-busy')==='true');
 assert.match(await panel.textContent(),/다듬는 중/);
 assert.equal(await brief.isDisabled(),true);
 assert.deepEqual(posts.shift(),{action:'refine',kind:'shop',brief:original,source:'auto'});
 gate();refineMode='ok';
 await panel.getByRole('button',{name:'이 요청으로 바꾸기'}).waitFor();
 assert.equal(await brief.inputValue(),original,'suggestion does not overwrite before accepting');
 assert.match(await panel.locator('.create-refine-brief').textContent(),/정기배송/);
 assert.equal(await panel.locator('.create-refine-list li').count(),3);
 assert.match(await panel.textContent(),/OpenAI/);
 assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'이 요청으로 바꾸기','focus moves to the suggestion');
 const overflowRefine=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
 assert.ok(overflowRefine<=0,'no overflow with refine panel at '+width+': '+overflowRefine);
 if(shots)await settle(page),await page.screenshot({path:shots+'/create-refine-'+tag+'.png',fullPage:true});
 await panel.getByRole('button',{name:'이 요청으로 바꾸기'}).click();
 assert.match(await brief.inputValue(),/30~40대 선물 구매자/);
 await panel.getByRole('button',{name:'원래 요청으로 되돌리기'}).click();
 assert.equal(await brief.inputValue(),original,'undo restores the typed brief');
 assert.equal(await panel.isHidden(),true);
 // 실패해도 입력은 그대로이고, 종류를 바꾸면 이전 제안은 닫힌다.
 refineMode='fail';
 await refineOpen.click();
 await page.getByText('적은 요청은 그대로 두었습니다').waitFor();
 assert.equal(await brief.inputValue(),original);
 assert.equal(await panel.isHidden(),true);
 refineMode='ok';
 await refineOpen.click();
 await panel.getByRole('button',{name:'이 요청으로 바꾸기'}).waitFor();
 await root.locator('label.create-kind',{hasText:'웹페이지'}).click();
 assert.equal(await panel.isHidden(),true,'stale suggestion closes when the kind changes');
 posts.length=0;

 // 2. 고쳐 만들기: 예전 결과에는 버튼이 없고, 열면 지시 칸으로 초점이 간다.
 const parentCard=root.locator('[data-create-id="'+parentId+'"]');
 assert.equal(await root.locator('[data-create-id="'+legacyId+'"] [data-create-revise]').count(),0);
 const toggle=parentCard.getByRole('button',{name:'고쳐 만들기'});
 assert.equal(await toggle.getAttribute('aria-expanded'),'false');
 await toggle.click();
 const instruction=parentCard.getByLabel('무엇을 고칠까요?');
 await instruction.waitFor();
 assert.equal(await page.evaluate(()=>document.activeElement?.name),'instruction');
 assert.equal(await parentCard.getByRole('button',{name:'고쳐 만들기 닫기'}).getAttribute('aria-expanded'),'true');
 await parentCard.getByRole('button',{name:'고쳐서 새 판 만들기'}).click();
 assert.equal(posts.length,0);
 assert.match(await status.textContent(),/2자 이상/);
 // 목록을 다시 그려도(다른 카드의 링크 끄기) 적던 지시는 남는다.
 const order='첫 상품 가격을 9천 원으로, 색은 초록 계열로';
 await instruction.fill(order);
 await root.locator('[data-create-id="'+legacyId+'"]').getByText('링크·파일 관리').click();
 await root.locator('[data-create-id="'+legacyId+'"]').getByRole('button',{name:'링크 끄기'}).click();
 await page.getByText('시범 링크를 껐습니다.').waitFor();
 posts.length=0;
 assert.equal(await parentCard.getByLabel('무엇을 고칠까요?').inputValue(),order,'draft instruction survives a repaint');
 // 실패: 지시가 남고, 다시 누르면 같은 요청 ID로 이어서 만든다. 진행 중에는 두 번째 요청이 나가지 않는다.
 await parentCard.getByRole('button',{name:'고쳐서 새 판 만들기'}).click();
 await page.getByText('적은 지시는 그대로 두었습니다').waitFor();
 assert.equal(posts.length,1);
 assert.match(posts[0].requestId,uuid);
 assert.deepEqual([posts[0].action,posts[0].parentId,posts[0].instruction,posts[0].source],['create',parentId,order,'auto']);
 assert.equal(posts[0].kind,undefined,'kind and brief come from the parent on the server');
 assert.equal(await parentCard.getByLabel('무엇을 고칠까요?').inputValue(),order);
 await parentCard.getByRole('button',{name:'고쳐서 새 판 만들기'}).click();
 await page.waitForFunction(()=>document.querySelector('.create-revise')?.getAttribute('aria-busy')==='true');
 assert.equal(await parentCard.getByLabel('무엇을 고칠까요?').isDisabled(),true);
 await parentCard.getByLabel('무엇을 고칠까요?').press('Meta+Enter').catch(()=>{});
 assert.equal(posts.length,2,'one request while running');
 assert.equal(posts[1].requestId,posts[0].requestId,'retry reuses the request id');
 if(shots)await page.screenshot({path:shots+'/create-revise-pending-'+tag+'.png',fullPage:true});
 gate();
 await page.getByText('지시에 없던 변경 3개는 보류했습니다.').waitFor();
 const featured=root.locator('[data-create-result] .create-card.is-featured');
 assert.match(await featured.locator('.create-lineage').textContent(),/고친 판 · 원본: 제주 감귤 잼 공방 · 지시: 첫 상품 가격을 9천 원으로/);
 assert.equal(await featured.locator('[aria-label="바뀐 점"] li').count(),4);
 assert.match(await featured.locator('[aria-label="바뀐 점"]').textContent(),/상품 1 가격: 12,000 → 9,000/);
 assert.equal(await featured.getByRole('link',{name:'시범 링크 열기'}).getAttribute('href'),'/try/'+'d'.repeat(32));
 assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'시범 링크 열기','focus moves to the new link');
 assert.equal(await root.locator('.create-revise').count(),0,'revise form closes after success');
 assert.equal(await parentCard.getByRole('link',{name:'시범 링크 열기'}).getAttribute('href'),'/try/'+'c'.repeat(32),'parent and its link stay');
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
 assert.ok(overflow<=0,'no horizontal overflow at '+width+': '+overflow);
 if(shots)await settle(page),await page.screenshot({path:shots+'/create-revise-ready-'+tag+'.png',fullPage:true});

 // 2-1. 바뀐 점 하나씩 되돌리기: 되돌릴 수 있는 값에만 버튼이 있고, AI 없이(draft) 그 경로만 보낸다.
 const reverts=featured.locator('[data-create-revert]');
 assert.equal(await reverts.count(),2,'only revertible changes get a button');
 assert.equal(await reverts.first().getAttribute('aria-label'),'‘강조색: #2f6f5e → #2f9e44’ 되돌린 새 판 만들기');
 for(const box of await reverts.evaluateAll(list=>list.map(b=>{const r=b.getBoundingClientRect();return [r.width,r.height];})))
  assert.ok(box[0]>=43.99&&box[1]>=43.99,'revert hit area is at least 44px: '+box);
 const childId=posts[1].requestId;
 posts.length=0;
 await reverts.first().click();
 await page.getByText('다시 누르면 같은 요청으로 이어서 만듭니다.').waitFor();
 assert.equal(posts.length,1);
 assert.match(posts[0].requestId,uuid);
 assert.deepEqual([posts[0].action,posts[0].parentId,posts[0].revert,posts[0].source,posts[0].instruction],['create',childId,['palette.accent'],'draft',undefined]);
 await root.locator('[data-create-result] [data-create-revert="palette.accent"]').click();
 await page.getByText('되돌린 새 판을 만들었습니다.').waitFor();
 assert.equal(posts.length,2);
 assert.equal(posts[1].requestId,posts[0].requestId,'revert retry reuses the request id');
 const revertId=posts[0].requestId;
 const reverted=root.locator('[data-create-result] .create-card.is-featured');
 assert.equal(await reverted.getByRole('link',{name:'시범 링크 열기'}).getAttribute('href'),'/try/'+'f'.repeat(32));
 assert.match(await reverted.locator('.create-changes').textContent(),/강조색: #2f9e44 → #2f6f5e/);
 assert.equal(await root.locator('[data-create-id="'+childId+'"]').count(),1,'the revised version stays');
 const overflowRevert=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
 assert.ok(overflowRevert<=0,'no overflow after revert at '+width+': '+overflowRevert);
 if(shots)await settle(page),await page.screenshot({path:shots+'/create-revert-'+tag+'.png',fullPage:true});

 // 2-1b. 보류한 변경: 목록에 남은 판에서도 하나씩·모두 적용한다. 화면은 위치만 보내고, 실패 뒤 다시 누르면 같은 요청 ID다.
 await root.locator('[data-create-family="'+parentId+'"] [data-create-versions]').click();
 const heldCard=root.locator('[data-create-id="'+childId+'"]');
 const applies=heldCard.locator('[data-create-apply]');
 assert.equal(await applies.count(),3);
 assert.equal(await applies.first().getAttribute('aria-label'),'‘무료배송 기준: 50,000 → 0’ 적용한 새 판 만들기');
 for(const box of await applies.evaluateAll(list=>list.map(b=>{const r=b.getBoundingClientRect();return [r.width,r.height];})))
  assert.ok(box[0]>=43.99&&box[1]>=43.99,'apply hit area is at least 44px: '+box);
 posts.length=0;
 await applies.first().click();
 await page.getByText('다시 누르면 같은 요청으로 이어서 만듭니다.').waitFor();
 await root.locator('[data-create-id="'+childId+'"] [data-create-apply="freeShippingOver"]').click();
 await page.getByText('적용한 새 판을 만들었습니다.').waitFor();
 assert.equal(posts.length,2);
 assert.equal(posts[1].requestId,posts[0].requestId,'apply retry reuses the request id');
 assert.deepEqual([posts[1].action,posts[1].parentId,posts[1].apply,posts[1].source,posts[1].revert],['create',childId,['freeShippingOver'],'draft',undefined]);
 const applied=root.locator('[data-create-result] .create-card.is-featured');
 assert.equal(await applied.locator('[data-create-apply]').count(),2,'the rest stays held on the new version');
 if(shots)await settle(page),await page.screenshot({path:shots+'/create-held-'+tag+'.png',fullPage:true});
 await applied.getByRole('button',{name:'모두 적용'}).click();
 await page.waitForFunction(()=>!document.querySelector('[data-create-result] [data-create-apply]'));
 assert.deepEqual(posts[2].apply,['products[2].price','returnNote']);
 const overflowHeld=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
 assert.ok(overflowHeld<=0,'no overflow with held changes at '+width+': '+overflowHeld);
 // 뒤 검사가 기대하는 판 구성으로 되돌린다.
 state.creations=state.creations.filter(c=>!posts.some(p=>p.requestId===c.id));

 // 2-2. 화면을 다시 열어도(새로고침과 같음) 목록에 있는 이전 판에서 바로 되돌릴 수 있다.
 await page.evaluate(()=>{window.NuriPersonalCreate.suspend();});
 await page.evaluate(()=>window.NuriPersonalCreate.mount());
 await root.locator('[data-create-family="'+parentId+'"] [data-create-versions]').click();
 const listedChild=root.locator('[data-create-list] [data-create-id="'+childId+'"]');
 assert.equal(await listedChild.locator('[data-create-revert]').count(),2,'list cards keep revert buttons after a reload');
 assert.equal(await listedChild.locator('[aria-label="바뀐 점"] li').count(),4,'revertible list cards show every change');
 // 2-3. 키보드로 고쳐 만들기를 닫으면 같은 카드의 버튼으로 초점이 돌아온다(취소도 같다).
 const headCard=root.locator('[data-create-list] [data-create-id="'+revertId+'"]');
 await headCard.getByRole('button',{name:'고쳐 만들기'}).focus();
 await page.keyboard.press('Enter');
 await headCard.getByLabel('무엇을 고칠까요?').waitFor();
 await headCard.getByRole('button',{name:'고쳐 만들기 닫기'}).focus();
 await page.keyboard.press('Enter');
 assert.equal(await page.evaluate(id=>document.activeElement?.closest('[data-create-id]')?.dataset.createId===id&&document.activeElement.hasAttribute('data-create-revise'),revertId),true,'focus returns to the toggle after closing');
 await headCard.getByRole('button',{name:'고쳐 만들기'}).click();
 await headCard.getByRole('button',{name:'취소'}).click();
 assert.equal(await page.evaluate(id=>document.activeElement?.closest('[data-create-id]')?.dataset.createId===id&&document.activeElement.hasAttribute('data-create-revise'),revertId),true,'focus returns to the toggle after cancel');
 // 2-4. 되돌리기 진행 중에 다른 카드의 고쳐 만들기를 열어도 새 입력·버튼은 잠겨 있다.
 revertMode='slow';
 await listedChild.locator('[data-create-revert="palette.accent"]').click();
 await page.waitForFunction(()=>document.querySelector('[data-create-form]')?.getAttribute('aria-busy')==='true');
 await headCard.getByRole('button',{name:'고쳐 만들기'}).click();
 assert.equal(await headCard.getByLabel('무엇을 고칠까요?').isDisabled(),true,'revise form opened while busy is disabled');
 assert.equal(await headCard.getByRole('button',{name:'고쳐서 새 판 만들기'}).isDisabled(),true);
 gate();
 await page.getByText('되돌린 새 판을 만들었습니다.').waitFor();
 assert.equal(await root.getByRole('button',{name:'한 번에 만들기'}).isDisabled(),false,'controls unlock after the revert');
 // 2-4b. 고칠 내용을 적다가 다른 탭에 다녀와도 같은 계정이면 그대로 남는다.
 await headCard.getByLabel('무엇을 고칠까요?').fill('첫 상품 이름을 바꿔 주세요');
 await page.evaluate(()=>{window.NuriPersonalCreate.suspend();});
 await page.evaluate(()=>window.NuriPersonalCreate.mount());
 assert.equal(await headCard.getByLabel('무엇을 고칠까요?').inputValue(),'첫 상품 이름을 바꿔 주세요');
 await headCard.getByRole('button',{name:'취소'}).click();
 await root.locator('[data-create-family="'+parentId+'"] [data-create-versions]').click();
 // 2-5. 링크 끄기 중에 화면을 떠나도 예외 없이 끝난다(페이지 오류는 시나리오 끝에서 확인).
 unshareSlow=true;
 await root.locator('[data-create-id="'+parentId+'"]').getByText('링크·파일 관리').click();
 await root.locator('[data-create-id="'+parentId+'"]').getByRole('button',{name:'링크 끄기'}).click();
 await page.waitForFunction(()=>document.querySelector('[data-create-form]')?.getAttribute('aria-busy')==='true');
 await page.evaluate(()=>{window.NuriPersonalCreate.suspend();});
 gate();
 await page.waitForTimeout(150);
 assert.equal(await root.locator('*').count(),0);
 await page.evaluate(()=>window.NuriPersonalCreate.mount());
 await brief.waitFor();

 // 3. 계정 해제 중 늦게 도착한 다듬기 응답은 화면에 그리지 않는다.
 refineMode='slow';
 await brief.fill('동네 헬스장 소개 페이지');
 await refineOpen.click();
 await page.waitForFunction(()=>document.querySelector('[data-create-form]')?.getAttribute('aria-busy')==='true');
 await page.evaluate(()=>{window.NuriPersonalCreate.suspend();});
 gate();
 await page.waitForTimeout(100);
 assert.equal(await root.locator('*').count(),0);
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
    await scenario(page,name.toLowerCase()+'-'+width+'-'+colorScheme,width);
    assert.deepEqual(errors,[]);
    console.log(name,width,colorScheme,'create revise/refine UI passed');
    await context.close();
   }
  }finally{await browser.close();}
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
