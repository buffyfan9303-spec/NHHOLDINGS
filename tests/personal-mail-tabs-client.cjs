'use strict';
// 메일 화면의 보기(받은 메일·보낼 메일·자동 등록·계정): 기존 #mail 주소, 바로 열기, 뒤로 가기, 다른 화면에서 넘어온 초안과 연결 복귀.
const assert=require('node:assert/strict');
const {open,engines,id,source}=require('./personal-page-fixture.cjs');
const parts={in:'.inbox-main',send:'#personal-mail-root .auto-work',rules:'.inbox-rule',accounts:'.inbox-side'};
const mailbox={configured:true,connection:{connected:false,redirectUri:source+'/api/personal/mail/oauth'},items:[{id:id(51),to:'a@example.invalid',subject:'견적 회신',body:'본문',status:'draft',version:1}]};
const inbox={accounts:[{id:'ga',address:'a@example.invalid',label:'회사 메일',status:'active'},{id:'gb',address:'b@example.invalid',label:'개인 메일',status:'active'}],messages:[],rules:[],nextCursor:null,errors:[],calendarConnected:true,calendars:[],timezones:['Asia/Seoul'],configured:true,
  reviews:[{accountId:'ga',messageId:'r1',subject:'회의',from:'x@example.invalid',reason:'no-date'},{accountId:'gb',messageId:'r2',subject:'방문',from:'y@example.invalid',reason:'ambiguous'}]};
const state=()=>({mailbox,on:{'GET /api/personal/mail-inbox':(input,json)=>json(inbox)}});

async function only(page,tab,label){
  await page.locator('#personal-mail[data-mail-tab='+tab+']').waitFor();
  for(const [name,selector] of Object.entries(parts))assert.equal(await page.locator(selector).isVisible(),name===tab,label+': '+name);
  assert.deepEqual(await page.locator('[data-mail-link][aria-current=page]').evaluateAll(nodes=>nodes.map(node=>node.dataset.mailLink)),[tab]);
}
engines(async(browser,engine)=>{
  for(const width of [320,390,1280]){
    const {context,page,errors}=await open(browser,state(),{hash:'#mail',width});
    await page.locator('.inbox-main .personal-empty').waitFor();
    await only(page,'in',engine+' #mail');
    assert.equal((await page.locator('[data-mail-reviews]').innerText()).trim(),'확인 2');
    for(const tab of ['send','rules','accounts']){await page.locator('[data-mail-link='+tab+']').click();await only(page,tab,engine+' '+tab);}
    assert.equal(await page.locator('.auto-connections').first().isVisible(),true,'보내는 계정도 계정 보기에 있다');
    await page.goBack();await only(page,'rules',engine+' 뒤로');
    assert.equal(await page.locator('.inbox-reviews li').count(),2,'모든 계정의 확인할 메일');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),0);
    // 보낼 메일에서 연결 안내를 누르면 계정 보기의 연결 버튼으로 간다.
    await page.locator('[data-mail-link=send]').click();
    await page.locator('[data-auto-action=setup-jump]').click();await only(page,'accounts',engine+' 연결 이동');
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.autoAction),'connect');
    // 다른 화면의 초안은 어느 보기에 있었든 보낼 메일의 편집창으로 열린다.
    for(const from of ['#mail','#home']){
      await page.evaluate(hash=>{location.hash=hash;},from);
      await page.waitForTimeout(150);
      await page.evaluate(()=>window.NuriPersonalAutomation.reviewApprovedDraft('mail','넘어온 제목','넘어온 본문'));
      const field=page.locator('#personal-mail-root dialog [name=subject]');
      await field.waitFor({state:'visible'});
      assert.equal(await field.inputValue(),'넘어온 제목');
      await page.locator('#personal-mail-root dialog [data-auto-action=close]').click();
      await only(page,'send',engine+' 초안 '+from);
    }
    await page.evaluate(value=>window.NuriPersonalAutomation.focusActivity('mail',value),id(51));
    await only(page,'send',engine+' 실행 내역');
    assert.deepEqual(errors,[]);
    await context.close();
  }
  for(const [query,hash,tab] of [['','#mail?tab=rules','rules'],['','#mail?tab=nope','in'],['?mail=connected','#mail','accounts'],['?mailInbox=connected','#mail','in'],['?mailInbox=failed','#mail','accounts']]){
    const {context,page}=await open(browser,state(),{hash,query});
    await page.waitForTimeout(300);
    await only(page,tab,engine+' '+query+hash);
    if(query){
      assert.equal(new URL(page.url()).search,'');
      assert.ok(await page.locator(query.startsWith('?mail=')?'[data-auto-message]:visible':'[data-inbox-message]:visible').first().innerText(),'복귀 결과가 보인다');
    }
    await context.close();
  }
  console.log('Mail tabs verified:',engine);
}).catch(error=>{console.error(error);process.exitCode=1;});
