'use strict';

// 받은편지함(여러 Gmail 계정)과 메일→캘린더 자동 등록 규칙 화면을 실제 personal.html·public/one 자산으로 클릭해 본다.
// API는 전부 이 파일 안의 가짜 응답이다. 외부 호출·실제 Gmail/Calendar 작업이 없고, 글꼴·배율은 브라우저 기본값(100%)이다.
// NURI_INBOX_SHOTS=<폴더>를 주면 화면을 저장한다.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');

const source='https://mail-inbox.test';
const owner='5d8af025-86e5-4ef0-8fc5-075f6a370001';
const shots=process.env.NURI_INBOX_SHOTS||'';
const page0=fs.readFileSync('src/server/personal.html','utf8');
const types={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.json':'application/json'};
const longSubject='[견적 요청] 봄 시즌 행사 물량과 납기 일정을 이번 주 안에 회신 부탁드립니다 '+'아주긴제목'.repeat(14);
const longFrom='주식회사 아주긴거래처이름 구매팀 담당자 <purchasing.manager.very.long.address.without.breaks@partner-company.example.invalid>';

async function scenario(page,label){
  const problems=[];
  page.on('pageerror',error=>problems.push('pageerror: '+error.message));
  let accounts=[{id:'gaaaaaaaaaaaaaaaaaaaaaaaa',address:'work.long.mailbox.address@company.example.invalid',label:'회사 메일',status:'active'},
    {id:'gbbbbbbbbbbbbbbbbbbbbbbbb',address:'personal@example.invalid',label:'personal@example.invalid',status:'expired'}];
  let rules=[];
  const calls={inbox:[],posts:[]};
  const message=(n,accountId)=>({key:accountId+':m'+n,id:'m'+n,accountId,from:n===1?longFrom:'보낸이 '+n+' <s'+n+'@example.invalid>',
    subject:n===1?longSubject:'메일 제목 '+n,date:new Date(Date.UTC(2026,10,29,9,n)).toISOString(),link:'https://mail.google.com/mail/u/0/#inbox/m'+n,snippet:'미리보기 '+n});
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==source)return route.abort();
    if(url.pathname==='/personal')return route.fulfill({contentType:'text/html; charset=utf-8',body:page0});
    if(url.pathname.startsWith('/one/')||url.pathname.startsWith('/brand/')){
      const file=path.join('public',decodeURIComponent(url.pathname));
      if(!path.resolve(file).startsWith(path.resolve('public'))||!fs.existsSync(file))return route.fulfill({status:404,body:''});
      return route.fulfill({contentType:types[path.extname(file)]||'application/octet-stream',body:fs.readFileSync(file)});
    }
    const json=(value,status=200)=>route.fulfill({status,json:value});
    if(url.pathname==='/api/personal/mail-inbox'){
      assert.equal(req.headers()['x-personal-account'],owner);
      if(req.method()==='POST'){
        const input=req.postDataJSON();
        calls.posts.push(input);
        if(input.action==='disconnect'){accounts=accounts.filter(a=>a.id!==input.accountId);return json({ok:true});}
        if(input.action==='save-rule'){
          const {action,...rule}=input;
          rules=[rule,...rules.filter(r=>r.accountId!==rule.accountId)];
          return json({ok:true});
        }
        return json({error:'지원하지 않는 작업입니다.'},400);
      }
      const view=url.searchParams.get('view');
      if(view==='accounts')return json({accounts,rules,calendarConnected:true,calendars:[{id:'primary',label:'기본 캘린더'}],timezones:['Asia/Seoul','UTC'],configured:true,callback:source+'/api/personal/mail-inbox/oauth',maxAccounts:5,
        reviews:[{accountId:'gaaaaaaaaaaaaaaaaaaaaaaaa',messageId:'r1',subject:'<b>날짜 미정</b> 회의 <script>x</script>',from:'팀 <team@example.com>',reason:'ambiguous',at:new Date().toISOString()},
          {accountId:'gaaaaaaaaaaaaaaaaaaaaaaaa',messageId:'r2',subject:'미팅 시간 변경',from:'team@example.com',reason:'changed',at:new Date().toISOString(),link:'https://mail.google.com/mail/?authuser=a%40example.invalid#all/r2',
            existing:{title:'기존 <b>미팅</b>',start:'2026-12-30T01:00:00.000Z',end:'2026-12-30T02:00:00.000Z',link:null,registered:true}},
          {accountId:'gaaaaaaaaaaaaaaaaaaaaaaaa',messageId:'r3',subject:'나쁜 링크',from:'team@example.com',reason:'constructor',at:new Date().toISOString(),link:'javascript:alert(1)'}]});
      if(view==='inbox'){
        const accountId=url.searchParams.get('accountId')||'',cursor=url.searchParams.get('cursor')||'';
        calls.inbox.push({accountId,cursor});
        await new Promise(resolve=>setTimeout(resolve,120));
        const pool=accountId?[accountId]:accounts.map(a=>a.id);
        let messages=cursor?[message(5,'gaaaaaaaaaaaaaaaaaaaaaaaa'),message(6,'gaaaaaaaaaaaaaaaaaaaaaaaa')]:pool.includes('gaaaaaaaaaaaaaaaaaaaaaaaa')?[message(1,'gaaaaaaaaaaaaaaaaaaaaaaaa'),message(2,'gaaaaaaaaaaaaaaaaaaaaaaaa'),message(5,'gaaaaaaaaaaaaaaaaaaaaaaaa')]:[];
        if(accountId==='gbbbbbbbbbbbbbbbbbbbbbbbb')messages=[];
        const errors=pool.includes('gbbbbbbbbbbbbbbbbbbbbbbbb')?[{accountId:'gbbbbbbbbbbbbbbbbbbbbbbbb',error:'expired'}]:[];
        return json({accounts,messages,nextCursor:cursor||accountId?null:'c2',errors,calendarConnected:true});
      }
      return json({error:'bad view'},400);
    }
    if(url.pathname==='/api/personal')return json({account:{id:owner,email:'fixture@example.invalid',owner:false},items:[],agenda:[],projects:[]});
    if(url.pathname==='/api/personal/mail')return json({configured:true,connection:{connected:true,paused:false},items:[]});
    if(url.pathname==='/api/personal/workbench')return json({social:[],mail:{configured:true,connected:true,paused:false},drive:null,activity:[],pending:0,reviews:0,latest:[],firstRun:false,projects:[],decisions:[],connections:[]});
    return json({error:'not mocked'},404);
  });
  const shot=async name=>{if(shots){fs.mkdirSync(shots,{recursive:true});await page.screenshot({path:path.join(shots,label+'-'+name+'.png'),fullPage:true});}};
  const fits=async step=>{
    const result=await page.evaluate(()=>{
      const width=document.documentElement.clientWidth,bad=[];
      for(const node of document.querySelectorAll('#personal-inbox-root :is(button,a,input,select,strong,small,p,time,span,li)')){
        const box=node.getBoundingClientRect();
        if(!box.width||!box.height)continue;
        if(box.right>width+1||box.left<-1)bad.push(node.tagName+':'+(node.textContent||'').trim().slice(0,30)+':'+Math.round(box.right));
      }
      return {scroll:document.documentElement.scrollWidth,width,bad:bad.slice(0,5)};
    });
    assert.ok(result.scroll<=result.width+1,label+' '+step+': 가로 넘침 '+result.scroll+'>'+result.width);
    assert.deepEqual(result.bad,[],label+' '+step+': 화면 밖 요소');
  };
  const touch=async(locator,step)=>{
    const box=await locator.boundingBox();
    assert.ok(box&&box.height>=40&&box.width>=44,label+' '+step+': 누르는 영역이 작다 '+JSON.stringify(box));
  };

  await page.goto(source+'/personal#mail');
  const root=page.locator('#personal-inbox-root');
  await root.locator('.inbox-row').first().waitFor();
  assert.equal(await root.getByRole('heading',{name:'받은편지함',exact:true}).count(),1);
  const tab=async name=>{const link=page.locator('[data-mail-link='+name+']');await touch(link,name+' 보기');await link.click();await page.locator('#personal-mail[data-mail-tab='+name+']').waitFor();assert.equal(await link.getAttribute('aria-current'),'page');};
  await tab('accounts');
  const add=root.getByRole('link',{name:'Gmail 계정 추가'});
  assert.equal(await add.getAttribute('href'),'/api/personal/mail-inbox/oauth');
  await touch(add,'계정 추가');
  await fits('계정');
  await tab('in');
  // 오류는 계정 이름과 함께 보이고 목록은 그대로 나온다.
  assert.match(await root.locator('.inbox-errors').innerText(),/personal@example\.invalid: 다시 연결이 필요합니다/);
  assert.equal(await root.locator('.inbox-row').count(),3);
  const open=root.getByRole('link',{name:/원본 메일 열기$/}).first();
  assert.equal(await open.getAttribute('target'),'_blank');
  assert.match(await open.getAttribute('rel'),/noopener/);
  await touch(open,'원본 메일');
  await fits('첫 목록');
  await shot('1-inbox');

  // 이전 메일 계속 보기: 덧붙이고 key 기준으로 중복을 없앤다.
  await root.getByRole('button',{name:'이전 메일 계속 보기'}).click();
  await root.locator('.inbox-row').nth(3).waitFor();
  assert.equal(await root.locator('.inbox-row').count(),4,'m5 중복 제거');
  assert.equal(calls.inbox.at(-1).cursor,'c2');
  assert.equal(await root.locator('[data-inbox-more]').isHidden(),true);

  // 계정별 필터 (키보드로 선택)
  const chip=root.getByRole('button',{name:'personal@example.invalid',exact:true}).first();
  await chip.focus();
  await page.keyboard.press('Enter');
  await root.getByText('표시할 받은 메일이 없습니다.').or(root.getByText('불러온 메일이 없습니다. 위의 계정 오류를 확인해 주세요.')).waitFor();
  assert.equal(calls.inbox.at(-1).accountId,'gbbbbbbbbbbbbbbbbbbbbbbbb');
  assert.equal(await chip.getAttribute('aria-pressed'),'true');
  await root.getByRole('button',{name:'전체',exact:true}).click();
  await root.locator('.inbox-row').first().waitFor();
  assert.equal(calls.posts.length,0,'읽기 흐름은 쓰기를 하지 않는다');

  // 캘린더 규칙: 기본 꺼짐, 조건 없이 켜기는 막는다.
  await tab('rules');
  const form=root.locator('[data-inbox-rule-form]');
  assert.match(await form.locator('.inbox-rule-state').innerText(),/꺼짐/);
  assert.match(await root.locator('.inbox-rule').innerText(),/모호하거나 이미 지난 일정, 오래된 메일은 등록하지 않습니다/);
  await form.getByRole('button',{name:'자동 등록 켜기'}).click();
  assert.match(await form.locator('[data-inbox-rule-message]').innerText(),/보낸 사람을 하나 이상/);
  assert.equal(calls.posts.length,0);
  for(const name of ['accountId','sender','labelId','calendarId','timezone','durationMinutes'])await touch(form.locator('[name='+name+']'),name);
  // 서버와 같은 형식 검사: 도메인만(예: example.com)은 거부, @example.com은 허용
  await form.locator('[name=sender]').fill('example.com');
  await form.getByRole('button',{name:'자동 등록 켜기'}).click();
  assert.match(await form.locator('[data-inbox-rule-message]').innerText(),/name@example\.com 또는 @example\.com/);
  assert.equal(calls.posts.length,0);
  // 검토 목록의 제목은 글자로만 보인다(HTML 실행 없음).
  assert.equal(await root.locator('.inbox-reviews script, .inbox-reviews b b').count(),0);
  assert.match(await root.locator('.inbox-reviews').innerText(),/<b>날짜 미정<\/b> 회의/);
  assert.match(await root.locator('.inbox-reviews').innerText(),/날짜나 시각이 분명하지 않습니다/);
  const changed=root.locator('.inbox-reviews li',{hasText:'미팅 시간 변경'});
  assert.match(await changed.innerText(),/바뀐 것 같습니다[\s\S]*기존 일정: 기존 <b>미팅<\/b> · .*10:00/);
  assert.match(await changed.getByRole('link').getAttribute('href'),/#all\/r2$/);
  await touch(changed.getByRole('link'),'검토 원본 메일');
  assert.equal(await root.locator('.inbox-reviews li',{hasText:'나쁜 링크'}).getByRole('link').count(),0);
  await form.locator('[name=sender]').fill('team@example.com');
  await form.locator('[name=durationMinutes]').selectOption('60');
  await fits('규칙 폼');
  await form.getByRole('button',{name:'자동 등록 켜기'}).click();
  await root.getByText('자동 등록 규칙을 저장했습니다.').waitFor();
  assert.deepEqual(calls.posts.at(-1),{action:'save-rule',accountId:'gaaaaaaaaaaaaaaaaaaaaaaaa',enabled:true,sender:'team@example.com',labelId:'',calendarId:'primary',timezone:'Asia/Seoul',durationMinutes:60});
  assert.match(await root.locator('[data-inbox-rule-form] .inbox-rule-state').innerText(),/켜짐/);
  await shot('2-rule-on');
  await root.locator('[data-inbox-rule-form]').getByRole('button',{name:'자동 등록 끄기'}).click();
  await root.getByText('자동 등록을 끈 상태로 저장했습니다.').waitFor();
  assert.equal(calls.posts.at(-1).enabled,false);

  // 연결 해제: 확인 대화상자 → 닫기는 아무것도 안 함 → 해제 후 순차 갱신
  await tab('accounts');
  const before=calls.posts.length;
  await root.locator('.inbox-accounts li',{hasText:'personal@example.invalid'}).getByRole('button',{name:'연결 해제'}).click();
  const dialog=root.locator('dialog');
  await dialog.waitFor();
  await dialog.getByRole('button',{name:'닫기'}).click();
  assert.equal(calls.posts.length,before);
  await root.locator('.inbox-accounts li',{hasText:'personal@example.invalid'}).getByRole('button',{name:'연결 해제'}).click();
  await dialog.getByRole('button',{name:'연결 해제'}).click();
  await root.getByText('연결을 해제했습니다.').waitFor();
  assert.deepEqual(calls.posts.at(-1),{action:'disconnect',accountId:'gbbbbbbbbbbbbbbbbbbbbbbbb'});
  assert.equal(await root.locator('.inbox-accounts li').count(),1);
  await tab('in');
  assert.equal(await root.locator('[data-inbox-filter] button').count(),0,'계정 1개면 필터 숨김');
  await fits('해제 후');
  await shot('3-after-disconnect');
  assert.deepEqual(problems,[]);
}


// Google 앱 미설정·OAuth 실패 복귀: 안내만 보이고 계정 추가는 이동하지 않으며 주소의 복귀 값은 지운다.
async function setupScenario(page){
  const problems=[];
  page.on('pageerror',error=>problems.push('pageerror: '+error.message));
  let oauthHits=0;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==source)return route.abort();
    if(url.pathname==='/personal')return route.fulfill({contentType:'text/html; charset=utf-8',body:page0});
    if(url.pathname.startsWith('/one/')||url.pathname.startsWith('/brand/')){
      const file=path.join('public',decodeURIComponent(url.pathname));
      if(!fs.existsSync(file))return route.fulfill({status:404,body:''});
      return route.fulfill({contentType:types[path.extname(file)]||'application/octet-stream',body:fs.readFileSync(file)});
    }
    if(url.pathname==='/api/personal/mail-inbox/oauth'){oauthHits++;return route.fulfill({status:204,body:''});}
    if(url.pathname==='/api/personal/mail-inbox'){
      if(req.method()==='POST')return route.fulfill({status:500,json:{error:'unexpected'}});
      const base={accounts:[{id:'gc',address:'c@example.invalid',status:'active'}],rules:[],calendarConnected:false,calendarExpired:true,calendars:[{id:'primary',label:'기본 캘린더'}],timezones:['Asia/Seoul','UTC'],configured:false,reviews:[]};
      return route.fulfill({json:url.searchParams.get('view')==='inbox'?{...base,messages:[],nextCursor:null,errors:[]}:base});
    }
    if(url.pathname==='/api/personal')return route.fulfill({json:{account:{id:owner,email:'fixture@example.invalid',owner:false},items:[],agenda:[],projects:[]}});
    if(url.pathname==='/api/personal/mail')return route.fulfill({json:{configured:true,connection:{connected:false,paused:false},items:[]}});
    if(url.pathname==='/api/personal/workbench')return route.fulfill({json:{social:[],mail:{configured:true,connected:false,paused:false},drive:null,activity:[],pending:0,reviews:0,latest:[],firstRun:false,projects:[],decisions:[],connections:[]}});
    return route.fulfill({status:404,json:{error:'not mocked'}});
  });
  await page.goto(source+'/personal?mailInbox=failed&reason=app#mail');
  const root=page.locator('#personal-inbox-root');
  await root.locator('.inbox-callout').first().waitFor();
  assert.match(await root.locator('[data-inbox-message]').innerText(),/Google 연동 앱을 먼저 저장/);
  assert.equal(new URL(page.url()).searchParams.has('mailInbox'),false,'복귀 값 제거');
  assert.match(await root.locator('[data-inbox-rule-form]').innerText(),/캘린더 연결이 만료되어[\s\S]*다시 연결하세요/);
  await root.getByRole('link',{name:'Gmail 계정 추가'}).click();
  await page.waitForTimeout(150);
  assert.equal(oauthHits,0,'앱 미설정이면 OAuth로 이동하지 않는다');
  assert.equal(new URL(page.url()).pathname,'/personal');
  assert.deepEqual(problems,[]);
}

(async()=>{
  // 저장소 관례: 캐시의 기본 Chromium이 없으면 설치된 Chrome 채널을 쓴다. 새 브라우저는 내려받지 않는다.
  const chromiumOptions=process.env.NURI_INBOX_CHROME?{executablePath:process.env.NURI_INBOX_CHROME}:(fs.existsSync(chromium.executablePath())?{}:{channel:'chrome'});
  const engines=[['Chromium',chromium,chromiumOptions]];
  if(fs.existsSync(webkit.executablePath()))engines.push(['WebKit',webkit,{}]);
  else console.log('skip WebKit: 캐시에 없음');
  const sizes=[['pc',{width:1280,height:900}],['m390',{width:390,height:844}],['m344',{width:344,height:740}]];
  for(const [label,engine,options] of engines){
    const browser=await engine.launch({headless:true,...options});
    try {
      for(const scheme of ['light','dark'])for(const [name,viewport] of sizes){
        if(label==='WebKit'&&name==='m344')continue;
        const context=await browser.newContext({viewport,colorScheme:scheme,isMobile:label==='Chromium'&&name!=='pc',hasTouch:name!=='pc'});
        const page=await context.newPage();
        await scenario(page,label==='Chromium'?name+'-'+scheme:'webkit-'+name+'-'+scheme);
        await context.close();
        console.log('ok',label,name,scheme);
      }
      const context=await browser.newContext({viewport:{width:1280,height:900}});
      await setupScenario(await context.newPage());
      await context.close();
      console.log('ok',label,'setup/oauth-return');
    } finally {await browser.close();}
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
