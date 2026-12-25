'use strict';
// 자동 등록의 '확인이 필요한 메일' 치우기: 목록과 탭 숫자가 함께 줄고, 받은 메일을 다시 읽거나 쓰던 조건을 지우지 않는다.
const assert=require('node:assert/strict');
const {open,engines,source}=require('./personal-page-fixture.cjs');
engines(async(browser,engine)=>{
  for(const width of [320,390,1280]){
    let reads=0,failing=false;
    let reviews=[['ga','r1','회의 일정 문의'],['gb','r1','<b>방문</b> 안내'],['ga','r3','워크숍']].map(([accountId,messageId,subject])=>({accountId,messageId,subject,from:'x@example.invalid',reason:'no-date',link:'https://mail.google.com/mail/#all/'+messageId}));
    const base=()=>({accounts:[{id:'ga',address:'a@example.invalid',label:'회사 메일',status:'active'},{id:'gb',address:'b@example.invalid',label:'개인 메일',status:'active'}],messages:[],rules:[],nextCursor:null,errors:[],calendarConnected:true,calendars:[],timezones:['Asia/Seoul'],configured:true,reviews});
    const state={mailbox:{configured:true,connection:{connected:false,redirectUri:source+'/x'},items:[]},on:{
      'GET /api/personal/mail-inbox':(input,json)=>{reads++;return json(base());},
      'POST /api/personal/mail-inbox':(input,json)=>{
        if(failing)return json({error:'잠시 후 다시 시도해 주세요.'},500);
        reviews=reviews.filter(row=>row.accountId!==input.accountId||row.messageId!==input.messageId);return json({ok:true,...base()});
      }}};
    const {context,page,errors}=await open(browser,state,{hash:'#mail?tab=rules',width});
    const rows=page.locator('.inbox-reviews li'),done=n=>rows.nth(n).getByRole('button',{name:/확인함$/}),count=async()=>(await page.locator('[data-mail-reviews]').textContent()).trim();
    await rows.first().waitFor();
    await page.locator('.inbox-rule-form [name=sender]').fill('team@example.com');
    const before=reads,label=engine+' '+width;
    assert.equal(await count(),'확인 3');
    const box=await done(0).boundingBox();assert.ok(box.height>43.9&&box.width>43.9,label);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),0,label);
    failing=true;await done(0).click();await page.getByText('잠시 후 다시 시도해 주세요.').waitFor();
    assert.deepEqual([await rows.count(),await count()],[3,'확인 3'],label+' 실패하면 그대로');
    failing=false;await done(0).click();
    await page.getByText('확인한 메일을 목록에서 뺐습니다.').waitFor();
    assert.deepEqual([await rows.count(),await count()],[2,'확인 2'],label);
    assert.deepEqual(state.posts.at(-1).input,{action:'resolve-review',accountId:'ga',messageId:'r1'});
    assert.match(await rows.first().innerText(),/<b>방문<\/b> 안내/,'같은 메일 ID라도 다른 계정 것은 남는다');
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.message),'r1',label+' 다음 줄로 초점');
    await done(0).click();await page.waitForFunction(()=>document.querySelectorAll('.inbox-reviews li').length===1);
    await done(0).click();await page.locator('.inbox-review-sheet').waitFor({state:'hidden'});
    assert.equal(await page.locator('[data-mail-reviews]').isVisible(),false,label+' 숫자도 사라진다');
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.mailLink),'rules');
    assert.equal(reads,before,'받은 메일을 다시 읽지 않는다');
    assert.equal(await page.locator('.inbox-rule-form [name=sender]').inputValue(),'team@example.com');
    assert.deepEqual(errors,[]);
    await context.close();
  }
  console.log('Mail reviews verified:',engine);
}).catch(error=>{console.error(error);process.exitCode=1;});
