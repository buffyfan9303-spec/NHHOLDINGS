'use strict';
// 받은 메일 → 할 일 · 일정 · 답장 초안. 누르는 것만으로는 아무것도 저장·발송되지 않고, 확인하고 저장한 내용만 한 번 나간다.
const assert=require('node:assert/strict');
const {open,engines,day,id,other,source,visibility}=require('./personal-page-fixture.cjs');
const row=(n,extra)=>({key:'ga:m'+n,id:'m'+n,accountId:'ga',from:'김하늘 <buyer@partner.example.invalid>',address:'buyer@partner.example.invalid',subject:'봄 행사 견적 요청',
  date:'2026-12-20T01:30:00.000Z',link:'https://mail.google.com/mail/?authuser=a%40example.invalid#all/m'+n,snippet:'금요일까지 견적을 부탁드립니다. <img src=x onerror=alert(1)>',...extra});
const messages=[row(1),row(2,{subject:'RE: 일정 조율',from:'누구 <a@example.invalid>, b@example.invalid',address:null}),row(3,{subject:'',from:'',address:null,snippet:'',link:''})];
const inbox={accounts:[{id:'ga',address:'a@example.invalid',label:'회사 메일',status:'active'}],messages,rules:[],nextCursor:null,errors:[],calendarConnected:false,calendars:[],timezones:['Asia/Seoul'],configured:true,reviews:[]};
const mailbox={configured:true,connection:{connected:false,redirectUri:source+'/api/personal/mail/oauth'},items:[]};
const state=()=>({mailbox,on:{'GET /api/personal/mail-inbox':(input,json)=>json(inbox)}});
const writes=s=>s.posts.filter(post=>['/api/personal','/api/personal/mail','/api/personal/mail-inbox'].includes(post.path));

engines(async(browser,engine)=>{
  for(const width of [320,390,1280]){
    const s=state(),{context,page,errors}=await open(browser,s,{hash:'#mail',width});
    const rows=page.locator('.inbox-row'),toggle=n=>rows.nth(n).locator('[data-inbox-action=work]'),make=(n,kind)=>rows.nth(n).locator('[data-kind='+kind+']');
    await rows.first().waitFor();
    assert.equal(await page.locator('.inbox-work:visible').count(),0,'처음에는 접혀 있다');
    await toggle(0).click();await toggle(1).click();
    assert.equal(await page.locator('.inbox-work:visible').count(),1,'한 번에 한 메일만 펼친다');
    assert.deepEqual(await page.locator('[data-inbox-action=work]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-expanded'))),['false','true','false']);
    await toggle(1).click();assert.equal(await page.locator('.inbox-work:visible').count(),0);
    await toggle(0).click();
    for(const node of await rows.first().locator('.btn').all()){const box=await node.boundingBox();assert.ok(box.height>43.9&&box.width>43.9,'누르는 영역 '+JSON.stringify(box));}
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),0,engine+' '+width+' 가로 넘침');

    // 할 일: 내용이 채워진 기존 편집창이 열리고 저장해야 한 번 나간다.
    await make(0,'task').click();
    const form=page.locator('#personal-form');
    await form.waitFor({state:'visible'});
    assert.equal(await form.locator('[name=title]').inputValue(),'봄 행사 견적 요청');
    assert.match(await form.locator('[name=detail]').inputValue(),/^보낸 사람: 김하늘 <buyer@partner\.example\.invalid>\n받은 시각: .+\n금요일까지 견적을/);
    assert.equal(await form.locator('[name=dueOn]').inputValue(),'','기한은 추측하지 않는다');
    assert.equal(writes(s).length,0,'열기만 해서는 저장하지 않는다');
    s.on['POST /api/personal']=(input,json)=>json({item:{id:input.id??id(1),kind:input.kind,title:input.title,detail:input.detail,dueOn:input.dueOn||null,dueTime:null,done:false,createdAt:'2026-12-23T00:00:00Z',updatedAt:'2026-12-23T00:00:00Z',version:1}});
    await form.locator('[type=submit]').click();
    await form.waitFor({state:'hidden'});
    assert.deepEqual(writes(s).map(post=>[post.input.action,post.input.kind,post.input.title]),[['create','task','봄 행사 견적 요청']]);

    // 일정: 날짜가 비어 있으면 저장되지 않는다. 오늘로 몰래 채우지 않는다.
    await page.goBack();await rows.first().waitFor();
    if(!await make(0,'schedule').isVisible())await toggle(0).click();
    await make(0,'schedule').click();
    await form.waitFor({state:'visible'});
    assert.equal(await form.locator('[name=dueOn]').inputValue(),'');
    await form.locator('[type=submit]').click();
    await page.waitForTimeout(80);
    assert.equal(await form.isVisible(),true);assert.equal(writes(s).length,1,'날짜 없는 일정은 나가지 않는다');
    await form.locator('[name=dueOn]').fill(day(2));
    await form.locator('[type=submit]').click();
    await form.waitFor({state:'hidden'});
    assert.deepEqual([writes(s)[1].input.kind,writes(s)[1].input.dueOn],['schedule',day(2)]);

    // 답장: 받는 사람·제목만 채우고 본문은 비운다. 저장 전에는 나가지 않는다.
    await page.evaluate(()=>{location.hash='#mail';});await rows.first().waitFor();
    const reply=async n=>{if(!await make(n,'reply').isVisible())await toggle(n).click();await make(n,'reply').click();};
    const mail=page.locator('#personal-mail-root dialog');
    await reply(0);await mail.locator('[name=to]').waitFor({state:'visible'});
    const values=async()=>Promise.all(['to','subject','body'].map(name=>mail.locator('[name='+name+']').inputValue()));
    assert.deepEqual(await values(),['buyer@partner.example.invalid','Re: 봄 행사 견적 요청','']);
    assert.equal(await page.evaluate(()=>document.activeElement.name),'body');
    assert.match(await mail.innerText(),/원래 대화에 이어지지 않는 새 메일/);
    assert.equal(await mail.locator('img').count(),0,'메일 내용은 글자로만 보인다');
    assert.equal(writes(s).length,2);
    await mail.locator('[name=body]').fill('확인했습니다.');
    s.on['POST /api/personal/mail']=(input,json)=>json({item:{id:id(60),to:input.to,subject:input.subject,body:input.body,status:'draft',version:1}});
    await mail.locator('[type=submit]').click();
    await page.waitForTimeout(150);
    const saved=writes(s)[2];
    assert.equal(saved.path,'/api/personal/mail');
    assert.deepEqual([saved.input.to,saved.input.subject,saved.input.body],['buyer@partner.example.invalid','Re: 봄 행사 견적 요청','확인했습니다.']);
    assert.equal(writes(s).length,3,'발송 요청은 없다');
    await mail.waitFor({state:'hidden'});

    // 주소가 하나로 분명하지 않으면 비워 두고, Re:는 겹치지 않는다. 제목 없는 메일도 열린다.
    await page.evaluate(()=>{location.hash='#mail';});await rows.first().waitFor();
    await reply(1);await mail.locator('[name=to]').waitFor({state:'visible'});
    assert.deepEqual(await values(),['','RE: 일정 조율','']);
    await mail.locator('[data-auto-action=close]').click();
    await page.evaluate(()=>{location.hash='#mail';});await rows.first().waitFor();
    await toggle(2).click();await make(2,'task').click();await form.waitFor({state:'visible'});
    assert.equal(await form.locator('[name=title]').inputValue(),'(제목 없음)');
    assert.deepEqual(errors,[]);
    await context.close();
  }
  // 답장 창이 열린 채 계정이 바뀌면 앞 계정의 메일 내용이 새 계정 화면에 남지 않는다.
  const s=state(),{context,page}=await open(browser,s,{hash:'#mail'});
  await page.locator('.inbox-row [data-inbox-action=work]').first().click();
  await page.locator('.inbox-row [data-kind=reply]').first().click();
  await page.locator('#personal-mail-root dialog [name=to]').waitFor({state:'visible'});
  s.account=other;s.on['GET /api/personal/mail-inbox']=(input,json)=>json({...inbox,accounts:[],messages:[]});
  await visibility(page,'hidden');await visibility(page,'visible');
  await page.waitForFunction(value=>window.NuriPersonalAccount===value,other);
  await page.waitForTimeout(300);
  const left=await page.evaluate(()=>document.body.innerHTML+[...document.querySelectorAll('input,textarea')].map(node=>node.value).join('\n'));
  assert.equal(/김하늘|buyer@partner|봄 행사 견적/.test(left),false,'다른 계정에 앞 계정 메일이 남지 않는다');
  assert.equal(writes(s).length,0);
  await context.close();
  console.log('Mail to work verified:',engine);
}).catch(error=>{console.error(error);process.exitCode=1;});
