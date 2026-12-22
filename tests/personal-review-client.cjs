'use strict';
// 독립 검토에서 재현된 화면 결함의 회귀 테스트. 가짜 서버만 쓰며 외부 호출이 없다(@playwright/test는 personal-page-fixture.cjs가 불러온다).
// NURI_CASE=이름 일부로 한 항목만 돌릴 수 있다. NURI_SHOTS가 있으면 새로 생긴 안내 화면을 그 폴더에 찍는다.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {open,ready,visibility,engines,item,day,id,project,mail,other}=require('./personal-page-fixture.cjs');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const go=(page,hash)=>page.evaluate(value=>{location.hash=value;},hash);
const until=(page,fn,arg)=>page.waitForFunction(fn,arg,{timeout:5000});
const trip=async(page,between)=>{await visibility(page,'hidden');await between?.();await visibility(page,'visible');await ready(page);};
const text=(page,selector)=>page.locator(selector).textContent();
// 계정이 바뀌면 진행 중이던 요청을 끊는데, WebKit은 끊긴 요청을 이 문구의 pageerror로도 알린다.
const real=errors=>errors.filter(message=>!/due to access control checks/.test(message));
const only=process.env.NURI_CASE,shots=process.env.NURI_SHOTS;

const cases={
  // 1. 목록 응답이 늦는 동안 다른 메뉴로 가면 편집창이 그 위에 뜨지 않고, 원래 메뉴로 돌아오면 되살아난다.
  async '편집창은 그 메뉴에서만'(browser,engine){
    for(const [hash,add,field,api] of [['#sites','#personal-site-add','#personal-site-name','/api/personal/sites'],['#revenue','#personal-revenue-add','#personal-revenue-name','/api/personal/revenue'],['#notes','#personal-add','#personal-item-title','/api/personal']]){
      const state={},{context,page,errors}=await open(browser,state,{hash});
      await page.locator(add).click();await page.locator(field).fill('쓰던 초안');
      const elsewhere=async()=>{
        await visibility(page,'hidden');state.delay[api]=500;await visibility(page,'visible');
        if(api!=='/api/personal')await ready(page);
        await go(page,'#tasks');await ready(page);await pause(800);
        assert.equal(await page.evaluate(()=>document.querySelectorAll('dialog:modal').length),0,`${engine} ${hash}: 다른 메뉴 위에 편집창이 떴다`);
        await page.locator('#personal-add').click({trial:true});
      };
      await elsewhere();
      // 되살리기 전에 한 번 더 떠나도 남는다.
      await elsewhere();
      if(hash==='#notes'){
        // 그사이 다른 메뉴에서 새 편집창을 열고 닫아도 섞이지 않는다.
        await page.locator('#personal-add').click();assert.equal(await page.locator(field).inputValue(),'');
        await page.locator(field).fill('할 일 쪽 입력');await page.keyboard.press('Escape');
      }
      await go(page,hash);
      await page.locator(field).waitFor({state:'visible'});
      assert.equal(await page.locator(field).inputValue(),'쓰던 초안',`${engine} ${hash}: 원래 메뉴에서 되살아나지 않았다`);
      assert.deepEqual(errors,[]);
      await context.close();
    }
    // 보관 중에 계정이 바뀌면 버린다.
    const state={},{context,page}=await open(browser,state,{hash:'#sites'});
    await page.locator('#personal-site-add').click();await page.locator('#personal-site-name').fill('쓰던 초안');
    await visibility(page,'hidden');state.delay['/api/personal/sites']=400;await visibility(page,'visible');await ready(page);await go(page,'#tasks');await pause(600);
    await trip(page,()=>{state.account=other;});
    await go(page,'#sites');await pause(700);
    assert.equal(await page.locator('#personal-site-name').isVisible(),false);
    await context.close();
  },

  // 2. AI 창이 닫히는 동안 실제로 옅어지고(Chromium), 닫힌 뒤 빈 칸이 남지 않는다. 여는 모션은 그대로다.
  async 'AI 창 모션'(browser,engine){
    for(const width of [390,1440])for(const theme of ['light','dark']){
      const {context,page}=await open(browser,{},{width,height:width===390?844:900,theme});
      const frames=action=>page.evaluate(([selector,ms])=>new Promise(resolve=>{
        const dock=document.querySelector('.personal-ai-dock'),main=document.getElementById('personal-main'),out=[],start=performance.now();
        document.querySelector(selector).click();
        const tick=()=>{
          const css=getComputedStyle(dock);
          out.push({at:performance.now()-start,shown:css.display!=='none',opacity:Number(css.opacity),width:main.getBoundingClientRect().width});
          if(performance.now()-start<ms)requestAnimationFrame(tick);else resolve(out);
        };
        tick();
      }),action);
      const closed=await page.locator('#personal-main').evaluate(node=>node.getBoundingClientRect().width);
      const opening=await frames(['#personal-ai-open',400]);
// 휴대폰은 0.86, PC는 0.82에서 시작해 1까지 오른다(첫 값은 엔진에 따라 모션 시작 전일 수 있어 최솟값으로 본다).
      const from=width===390?.86:.82,low=Math.min(...opening.map(frame=>frame.opacity)),rising=opening.slice(1).every((frame,index,all)=>!index||frame.opacity>=all[index-1].opacity-.001);
      assert.ok(opening[0].shown&&low>from-.01&&low<.93&&rising&&opening.filter(frame=>frame.opacity<.99).length>=3&&opening.at(-1).opacity===1,`${engine} ${width}: 여는 모션 ${JSON.stringify(opening.slice(0,8))}`);
      const closing=await frames(['.personal-ai-dock [data-ai-action=close]',400]);
      if(engine==='Chromium')assert.ok(closing.filter(frame=>frame.shown&&frame.opacity>.02&&frame.opacity<.98).length>=2,`${width} ${theme}: 닫는 모션이 보이지 않는다 ${JSON.stringify(closing.slice(0,6))}`);
      const hole=closing.filter(frame=>!frame.shown&&Math.abs(frame.width-closed)>1);
      assert.ok(hole.length<=1,`${engine} ${width}: 창이 사라진 뒤 빈 칸이 ${hole.length}프레임 남았다`);
      await context.close();
    }
  },

  // 3·7. 날짜 줄은 번호 목록으로 바뀌지 않고, 번호는 원래대로이며, 목록 안 코드 블록이 유지된다.
  async 'AI 답변 서식'(browser){
    const response=['2026. 12. 22. 회의','2026. 12. 25. 휴무','','12. 22. 회의','12. 25. 휴무','','26. 12. 28. 납품','',
      '3. 셋째','5. 다섯째','','1. 12. 22. 회의 준비','2. 견적 발송','','1. 설치','   ```sh','   npm ci','     npm test','   ```','   이어지는 설명','2. 확인','','```','  그대로','```'].join('\n');
    const state={history:[{id:id(700),provider:'openai',mode:'chat',prompt:'정리',response,createdAt:'2026-12-22T00:00:00Z'}]};
    const {context,page,errors}=await open(browser,state);
    await page.locator('#personal-ai-open').click();
    await page.locator('[data-ai-history] .personal-ai-text').waitFor();
    const found=await page.evaluate(()=>{
      const body=document.querySelector('[data-ai-history] .personal-ai-text');
      return {paragraphs:[...body.querySelectorAll(':scope>p')].map(node=>node.innerText),
        lists:[...body.querySelectorAll('ol')].map(list=>[...list.children].map(node=>[node.value,node.firstChild.textContent])),
        code:[...body.querySelectorAll('pre')].map(node=>[node.parentElement.localName,node.textContent]),after:body.querySelector('li pre')?.nextSibling?.textContent};
    });
    const paragraphs=found.paragraphs.join('\n');
    for(const line of ['2026. 12. 22. 회의','2026. 12. 25. 휴무','12. 22. 회의','12. 25. 휴무','26. 12. 28. 납품'])assert.ok(paragraphs.split('\n').includes(line),'날짜 줄이 바뀌었다: '+line+'\n'+paragraphs);
    const rows=found.lists.flat();
    assert.deepEqual(rows,[[3,'셋째'],[5,'다섯째'],[1,'12. 22. 회의 준비'],[2,'견적 발송'],[1,'설치'],[2,'확인']]);
    assert.deepEqual(found.code,[['li','npm ci\n  npm test'],['div','  그대로']]);
    assert.equal(found.after,'이어지는 설명');
    assert.deepEqual(errors,[]);
    await context.close();
  },

  // 4. 다른 메뉴·탭에 다녀온 뒤에도 ?service= 링크가 카드를 연다. 직접 닫은 카드는 왕복 뒤에도 닫혀 있다.
  async '서비스 바로가기'(browser){
    const {context,page}=await open(browser,{},{hash:'#connector-workflow'});
    const opened=()=>page.evaluate(()=>[...document.querySelectorAll('.cw-item[open]')].map(node=>node.dataset.provider));
    await page.locator('.cw-item').first().waitFor();
    await go(page,'#schedule');await trip(page);
    await go(page,'#connector-workflow?service=calendar');
    await until(page,()=>document.querySelector('.cw-item[data-provider=calendar]')?.open);
    // 숨어 있는 동안 주소가 바뀌어도 새 주소를 따른다.
    await trip(page,()=>go(page,'#connector-workflow?service=gmail'));
    await until(page,()=>document.querySelector('.cw-item[data-provider=gmail]')?.open);
    await page.locator('.cw-item[data-provider=gmail]>summary').click();await pause(100);
    assert.deepEqual(await opened(),[]);
    await trip(page);await pause(300);
    assert.deepEqual(await opened(),[],'직접 닫은 카드가 다시 열렸다');
    await context.close();
  },

  // 5. 저장이 끝난 원칙·선호는 저장됨으로 끝나고, 다른 곳에서 바뀐 것은 덮지 않되 최신 내용을 불러올 수 있다.
  async '원칙 저장 버전'(browser,engine){
    for(const name of ['project','profile']){
      const key=name==='project'?'rules':'instructions',first=name==='project'?project.rules:'오전 집중';
      let saved={[key]:first,version:3},hold=0;
      const handler=async(input,json)=>{
        if(input.version!==saved.version)return json({error:'다른 곳에서 바뀌었습니다.'},409);
        saved={[key]:input[key],version:saved.version+1};await pause(hold);
        return name==='project'?json({projects:[{...project,...saved}],decisions:[],connections:[]}):json(saved);
      };
      const state={on:name==='project'?{'POST /api/personal/workbench':handler,'GET /api/personal/workbench':(input,json,route,url)=>url.searchParams.has('view')?false:json({projects:[{...project,...saved}],decisions:[],connections:[]})}
        :{'POST /api/personal/ai/profile':handler,'GET /api/personal/ai/profile':(input,json,route,url)=>url.searchParams.has('today')?false:json(saved)}};
      const {context,page,errors}=await open(browser,state,{hash:name==='project'?'#workbench':'#workbench?pane=profile'});
      const form=page.locator('#workbench [data-form='+name+']'),area=form.locator('textarea[name='+key+']'),submit=form.locator('button[type=submit]'),status=()=>text(page,'[data-workbench-status]');
      await pause(300);
      if(name==='project')await page.locator('#workbench [data-id="'+project.id+'"]').first().click();
      else if(!await area.count())await page.locator('#workbench').getByRole('button',{name:'내 선호'}).click();
      await area.waitFor();
      // 저장은 끝났는데 응답을 못 본 경우
      hold=300;await area.fill('새 원칙');await submit.click();await pause(80);
      await trip(page,()=>pause(400));
      await until(page,()=>/저장되어 있습니다/.test(document.querySelector('[data-workbench-status]')?.textContent));
      assert.equal(await area.inputValue(),'새 원칙');
      hold=0;await area.fill('둘째 원칙');await submit.click();
      await until(page,()=>/저장했습니다/.test(document.querySelector('[data-workbench-status]')?.textContent));
      assert.equal(saved.version,5,engine+' '+name+': 이어서 저장되지 않았다');
      // 다른 곳에서 바뀐 경우: 숨은 동안, 그리고 화면에 머문 동안(409)
      for(const away of [true,false]){
        await area.fill('내가 쓰던 글');
        const outside={[key]:'다른 기기의 글 '+away,version:saved.version+1};
        if(away)await trip(page,()=>{saved=outside;});else{saved=outside;await submit.click();}
        const load=form.getByRole('button',{name:'최신 내용 불러오기'});
        await load.waitFor();
        assert.equal(await area.inputValue(),'내가 쓰던 글');
        if(away){
          await submit.click();await pause(300);
          assert.equal(saved,outside,'확인 없이 덮어썼다');
          await load.waitFor();assert.equal(await area.inputValue(),'내가 쓰던 글');
          if(shots)for(const [width,theme] of [[390,'light'],[1440,'dark']]){
            await page.setViewportSize({width,height:900});await page.emulateMedia({colorScheme:theme});await page.evaluate(value=>{document.documentElement.dataset.oneTheme=value;},theme);
            await load.scrollIntoViewIfNeeded();await pause(400);await page.screenshot({path:path.join(shots,`${engine}-latest-${name}-${width}-${theme}.png`)});
          }
        }
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'가로 넘침');
        await load.click();
        assert.equal(await area.inputValue(),outside[key]);
        await form.getByRole('button',{name:'쓰던 글로 되돌리기'}).click();
        assert.equal(await area.inputValue(),'내가 쓰던 글');
        await submit.click();
        await until(page,()=>/저장했습니다/.test(document.querySelector('[data-workbench-status]')?.textContent));
        assert.equal(saved[key],'내가 쓰던 글',await status());
        saved={[key]:'처음으로 '+away,version:saved.version+1};
        await trip(page);await pause(300);
      }
      assert.deepEqual(errors,[]);
      await context.close();
    }
  },
  async '수정안 저장 버전'(browser){
    const decision={id:id(50),projectId:project.id,projectName:project.name,category:'content',source:'직접 추가',title:'제안서 초안',text:'처음 본문',status:'pending',revision:1,createdAt:'2026-12-01T00:00:00Z',updatedAt:'2026-12-01T00:00:00Z'};
    let saved=decision;
    const state={on:{'GET /api/personal/workbench':(input,json,route,url)=>url.searchParams.has('view')?false:json({projects:[project],decisions:[saved],connections:[]})}};
    const {context,page,errors}=await open(browser,state,{hash:'#workbench?pane=approvals'});
    await pause(300);
    const form=page.locator('#workbench [data-form=revise]');
    if(!await form.count()){
      if(!await page.locator('#workbench [data-id="'+decision.id+'"]').count())await page.locator('#workbench [data-pane=approvals]').click();
      await page.locator('#workbench [data-id="'+decision.id+'"]').first().click();
    }
    await form.waitFor({state:'attached'});
    await form.evaluate(node=>{node.closest('details').open=true;});
    const area=form.locator('textarea').first();
    await area.fill('고친 본문');
    await trip(page,()=>{saved={...decision,text:'다른 기기 본문',revision:2};});
    await form.getByRole('button',{name:'최신 내용 불러오기'}).waitFor();
    assert.equal(await area.inputValue(),'고친 본문');
    await trip(page,()=>{saved={...decision,text:'고친 본문',revision:3};});
    await until(page,()=>/저장되어 있습니다/.test(document.querySelector('[data-workbench-status]')?.textContent));
    await area.fill('승인 뒤에 남을 글');
    await trip(page,()=>{saved={...decision,status:'applied',revision:3};});
    await page.getByText('승인 뒤에 남을 글').waitFor();
    assert.deepEqual(errors,[]);
    await context.close();
  },
  async 'AI 창 업무 원칙'(browser,engine){
    let saved={instructions:'처음',version:1};
    const state={on:{'GET /api/personal/ai/profile':(input,json,route,url)=>url.searchParams.has('today')?false:json(saved),
      'POST /api/personal/ai/profile':(input,json)=>input.version===saved.version?json(saved={instructions:input.instructions,version:saved.version+1}):json({error:'다른 화면에서 개인 설정이 바뀌었습니다.'},409)}};
    const {context,page,errors}=await open(browser,state);
    await page.locator('#personal-ai-open').click();
    const area=page.locator('.personal-ai-dock [name=instructions]'),note=page.locator('[data-ai-profile-status]');
    await page.locator('[data-ai-action=handoff]').click();await page.locator('.personal-ai-dock [data-pane=profile]').click();
    await until(page,()=>document.querySelector('.personal-ai-dock [name=instructions]').value==='처음');
    await area.fill('내 원칙');
    await trip(page,()=>{saved={instructions:'내 원칙',version:2};});
    await until(page,()=>/저장되어 있습니다/.test(document.querySelector('[data-ai-profile-status]').textContent));
    await area.fill('더 고친 원칙');
    saved={instructions:'다른 기기 원칙',version:3};
    await page.locator('.personal-ai-dock form:has([name=instructions]) button[type=submit], .personal-ai-dock form:has([name=instructions]) button:not([type])').first().click();
    await note.getByRole('button',{name:'최신 내용 불러오기'}).click();
    assert.equal(await area.inputValue(),'다른 기기 원칙');
    await note.getByRole('button',{name:'쓰던 글로 되돌리기'}).click();
    assert.equal(await area.inputValue(),'더 고친 원칙');
    assert.equal(saved.instructions,'다른 기기 원칙',engine+': 확인 없이 덮어썼다');
    await page.locator('.personal-ai-dock form:has([name=instructions]) button[type=submit], .personal-ai-dock form:has([name=instructions]) button:not([type])').first().click();
    await pause(300);
    assert.equal(saved.instructions,'더 고친 원칙');
    assert.deepEqual(errors,[]);
    await context.close();
  },

  // 6. 응답을 잃은 추가가 목록에 보이면 끝난 일이다. 입력을 비우고, 같은 제목을 일부러 다시 추가하면 새 항목이 된다.
  async '응답을 잃은 추가'(browser,engine){
    for(const way of ['빠른 기록','편집창']){
      const db=new Map();let cut=true;
      const state={on:{'POST /api/personal':(input,json,route)=>{
        const same=db.get(input.id);
        if(same)return json(same.title===input.title&&same.version===1?{item:same}:{error:'이미 변경된 항목입니다.'},same.title===input.title&&same.version===1?200:409);
        const row={...item(1,input.kind,input.title,{dueOn:input.dueOn??null}),id:input.id};db.set(row.id,row);state.items=[...db.values()];
        if(cut){cut=false;return route.abort();}
        return json({item:row});
      }}};
      const quick=way==='빠른 기록',{context,page,errors}=await open(browser,state,{hash:quick?'#home':'#tasks'});
      const field=page.locator(quick?'#personal-quick-title-input':'#personal-item-title');
      const add=async()=>{
        if(!quick&&!await field.isVisible())await page.locator('#personal-add').click();
        await field.fill('우유 사기');
        await page.locator(quick?'#personal-quick button[value=task]':'#personal-editor form button[type=submit], dialog:has(#personal-item-title) button[type=submit]').first().click();
      };
      await add();await until(page,()=>document.getElementById('personal-main').getAttribute('aria-busy')==='false');await pause(200);
      assert.equal(db.size,1);assert.equal(await field.inputValue(),'우유 사기','응답을 못 받았을 때 입력이 사라졌다');
      await trip(page);await pause(200);
      if(quick)assert.equal(await field.inputValue(),'');else assert.equal(await field.isVisible(),false,'이미 저장된 편집창이 다시 떴다');
      assert.match(await text(page,'#personal-message'),/저장되어 있습니다/);
      await add();await pause(400);
      assert.equal(db.size,2,engine+' '+way+': 일부러 다시 추가한 항목이 합쳐졌다');
      assert.deepEqual(errors,[]);
      await context.close();
    }
  },

  // 8. 이어할 일이 없는 계정의 휴대폰 홈은 밀리지 않고, 있던 계정은 다음부터 자리를 잡아 둔다. 로그아웃하면 표시를 지운다.
  async '이어할 일 자리'(browser,engine){
    const top=page=>page.evaluate(()=>document.getElementById('personal-upcoming').getBoundingClientRect().top);
    const empty=await open(browser,{items:[item(1,'task','오늘',{dueOn:day(0)})],delay:{'/api/personal/workbench':500}});
    const before=await top(empty.page);await pause(900);
    assert.ok(Math.abs(await top(empty.page)-before)<8,engine+': 이어할 일이 없는데 홈이 밀렸다');
    await empty.context.close();
    const state={items:[item(1,'task','오늘',{dueOn:day(0)})],resume:{pending:1,reviews:0,latest:[{id:'d1',title:'검토할 초안',project:project.name}],firstRun:false}};
    const {context,page}=await open(browser,state);
    await until(page,()=>!document.getElementById('personal-resume').hidden);
    assert.equal(await page.evaluate(()=>localStorage.getItem('nuri-one-resume')),'1');
    state.delay['/api/personal/workbench']=500;
    await page.reload();await ready(page);
    assert.equal(await page.locator('#personal-resume').evaluate(node=>node.hasAttribute('data-loading')),true,'있던 계정인데 자리를 잡지 않았다');
    await trip(page,()=>{state.account=other;state.resume=undefined;});
    await pause(800);
    assert.equal(await page.evaluate(()=>localStorage.getItem('nuri-one-resume')),null,'다른 계정에 표시가 남았다');
    await context.close();
  },

  // 9. 읽기 중에 떠난 것은 경고하지 않고, 쓰기 중이었을 때만 경고한다.
  async '처리 확인 경고'(browser){
    for(const action of ['read','draft']){
      const state={on:{'POST /api/personal/connectors':async(input,json)=>{if(input.action===action)await pause(500);return json(input.action==='read'?{data:[mail]}:{draft:{id:id(9)}});}}};
      const {context,page}=await open(browser,state,{hash:'#connector-workflow?service=gmail'});
      await page.getByRole('button',{name:'받은 메일 불러오기'}).click();
      if(action==='draft'){
        await page.getByRole('button',{name:/답장 초안 쓰기/}).click();await page.locator('#cw-gmail-body').fill('답장');
        await page.getByRole('button',{name:'메일 예약 초안으로 보내기'}).click();
      }
      await pause(100);await trip(page);await pause(300);
      assert.equal(await page.getByText('이미 처리됐는지 확인한 뒤').count(),action==='draft'?1:0,action);
      await context.close();
    }
  },
  async '만들기 뒤로 가기 복귀'(browser){
    const state={},{context,page}=await open(browser,state,{hash:'#create'});
    const brief=page.locator('[data-create-form] [name=brief]');
    const back=async()=>{
      await page.evaluate(()=>{window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));});
      const left=await page.evaluate(()=>document.body.innerHTML.includes('꽃집 쇼핑몰')||[...document.querySelectorAll('textarea')].some(node=>node.value.includes('꽃집 쇼핑몰')));
      assert.equal(left,false,'떠난 화면에 남았다');
      await page.evaluate(()=>{window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));});
      await ready(page);await pause(300);
    };
    await brief.fill('꽃집 쇼핑몰');await back();
    assert.equal(await brief.inputValue(),'꽃집 쇼핑몰','같은 계정인데 입력이 사라졌다');
    state.account=other;await back();
    assert.equal(await brief.inputValue(),'','다른 계정에 입력이 보였다');
    await context.close();
  },

  // (a) 결과를 못 본 AI 만들기 요청은 알리고, 다시 보낼 때 이미 저장된 기록이 있으면 보내지 않는다.
  async 'AI 만들기 재전송'(browser){
    let sent=0;const keys=[];
    const state={history:[],on:{'POST /api/personal/ai/chat':async(input,json)=>{sent++;keys.push(input.requestId);await pause(400);return json({error:'x'},500);}}};
    const {context,page,errors}=await open(browser,state);
    await page.locator('#personal-ai-open').click();
    const prompt=page.locator('[data-ai-compose] [name=prompt]'),send=page.locator('[data-ai-send]'),status=page.locator('[data-ai-status]');
    await page.locator('[data-ai-compose] [name=mode]').evaluate(node=>{node.value='task';node.dispatchEvent(new Event('change',{bubbles:true}));});
    await prompt.fill('내일 회의 할 일 추가');await send.click();await pause(100);
    await trip(page);
    await until(page,()=>/이미 저장됐을 수/.test(document.querySelector('[data-ai-status]').textContent));
    assert.equal(await prompt.inputValue(),'내일 회의 할 일 추가');
    // 한 번 더 다녀와도 경고가 남는다.
    await trip(page);await until(page,()=>/이미 저장됐을 수/.test(document.querySelector('[data-ai-status]').textContent));
    state.history=[{id:id(700),provider:'openai',mode:'task',prompt:'내일 회의 할 일 추가',response:'저장',createdAt:new Date().toISOString(),action:{kind:'task',title:'회의'}}];
    await send.click();
    await until(page,()=>/다시 보내지 않았습니다/.test(document.querySelector('[data-ai-status]').textContent));
    assert.equal(sent,1,'같은 요청이 두 번 갔다');assert.equal(await prompt.inputValue(),'');
    // 기록에 없으면 다시 보낼 수 있고, 같은 문장을 새로 쓰면 막지 않는다.
    await prompt.fill('내일 회의 할 일 추가');await send.click();await pause(600);
    assert.equal(sent,2);assert.doesNotMatch(await status.textContent(),/이미 저장됐을 수/);
    // 결과를 모르는 요청은 다시 보내도, 그 재전송이 거절돼도 같은 요청 ID를 쓴다. 글이 바뀌면 새 ID다.
    await prompt.fill('견적 보내기 할 일');await send.click();await pause(100);await trip(page);
    await until(page,()=>/이미 저장됐을 수/.test(document.querySelector('[data-ai-status]').textContent));
    await send.click();await pause(700);await send.click();await pause(700);
    await prompt.fill('다른 할 일');await send.click();await pause(700);
    assert.equal(keys.length,6);assert.equal(new Set(keys.slice(2,5)).size,1);assert.equal(new Set(keys).size,4);assert(keys.every(Boolean));
    assert.deepEqual(errors,[]);
    await context.close();
  },
  // (b) 자동 등록 규칙 입력은 왕복·다시 조회 뒤에도 남고, 저장하거나 계정을 바꾸면 남지 않는다.
  async '자동 등록 규칙'(browser){
    const box=n=>({id:id(n),address:n+'@b.c',label:'',status:'active'});let rules=[];
    const answer=()=>({accounts:[box(40),box(41)],messages:[],rules,nextCursor:null,errors:[],calendarConnected:true,calendars:[{id:'primary',label:'기본'}],timezones:['Asia/Seoul'],configured:true});
    const state={on:{'GET /api/personal/mail-inbox':(input,json)=>json(answer()),'POST /api/personal/mail-inbox':(input,json)=>{rules=[{accountId:id(40),sender:'saved@x.com',enabled:false,calendarId:'primary',timezone:'Asia/Seoul',durationMinutes:60}];return json({...answer(),rule:rules[0]});}}};
    const {context,page,errors}=await open(browser,state,{hash:'#mail?tab=rules'});
    const sender=page.locator('[data-inbox-rule-form] [name=sender]');
    await sender.waitFor({state:'attached'});
    await page.evaluate(()=>{for(const node of document.querySelectorAll('#personal-inbox-root details'))node.open=true;});
    await sender.fill('team@x.com');await page.locator('[data-inbox-rule-form] [name=durationMinutes]').selectOption({index:2});
    const length=await page.locator('[data-inbox-rule-form] [name=durationMinutes]').inputValue();
    await trip(page);await pause(300);
    assert.equal(await sender.inputValue(),'team@x.com');assert.equal(await page.locator('[data-inbox-rule-form] [name=durationMinutes]').inputValue(),length);
    await page.locator('[data-mail-link=in]').click();
    await page.locator('#personal-inbox-root').getByRole('button',{name:'다시 조회'}).click();await pause(300);
    await page.locator('[data-mail-link=rules]').click();
    assert.equal(await sender.inputValue(),'team@x.com');
    await page.locator('[data-inbox-rule-form] [name=accountId]').selectOption(id(41));await pause(200);
    assert.equal(await sender.inputValue(),'','다른 받은편지함 계정에 조건이 옮겨 갔다');
    await page.locator('[data-inbox-rule-form] [name=accountId]').selectOption(id(40));
    await sender.fill('team2@x.com');await page.locator('[data-inbox-rule-form] button[value=off]').click();await pause(400);
    assert.equal(await sender.inputValue(),'saved@x.com','저장 뒤에는 서버 값을 보여 준다');
    await sender.fill('team3@x.com');await trip(page,()=>{state.account=other;});await pause(300);
    assert.notEqual(await sender.inputValue(),'team3@x.com','다른 계정에 조건이 보였다');
    assert.deepEqual(real(errors),[]);
    await context.close();
  },
  // (c) Gmail 연결이 끊긴 채 돌아와도 쓰던 답장을 볼 수 있고, 다시 연결되면 칸에 들어간다.
  async 'Gmail 만료 뒤 답장'(browser,engine){
    const state={services:{}},{context,page,errors}=await open(browser,state,{hash:'#connector-workflow?service=gmail'});
    await page.getByRole('button',{name:'받은 메일 불러오기'}).click();
    await page.getByRole('button',{name:/답장 초안 쓰기/}).click();
    await page.locator('#cw-gmail-body').fill('정성껏 쓴 답장');
    await trip(page,()=>{state.connected=['calendar'];state.services.gmail={connected:false,expired:true};});
    const kept=page.locator('#cw-gmail-kept');
    await kept.waitFor({state:'visible'});
    assert.match(await kept.inputValue(),/정성껏 쓴 답장/);assert.match(await kept.inputValue(),/buyer@partner/);
    if(shots)for(const [width,theme] of [[390,'light'],[390,'dark'],[1440,'light'],[1440,'dark']]){
      await page.setViewportSize({width,height:900});await page.evaluate(value=>{document.documentElement.dataset.oneTheme=value;},theme);
      await kept.scrollIntoViewIfNeeded();await pause(400);await page.screenshot({path:path.join(shots,`${engine}-gmail-kept-${width}-${theme}.png`)});
    }
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'가로 넘침');
    await trip(page);await kept.waitFor({state:'visible'});
    assert.equal(await page.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}).includes('정성껏')),false);
    await trip(page,()=>{state.connected=['calendar','gmail'];state.services.gmail={};});
    await page.locator('#cw-gmail-body').waitFor({state:'visible'});
    assert.equal(await page.locator('#cw-gmail-body').inputValue(),'정성껏 쓴 답장');
    assert.equal(await page.locator('#cw-gmail-to').inputValue(),'buyer@partner.example.invalid');
    await trip(page,()=>{state.account=other;});await pause(300);
    assert.equal(await page.evaluate(()=>[...document.querySelectorAll('textarea')].some(node=>node.value.includes('정성껏'))),false);
    assert.deepEqual(real(errors),[]);
    await context.close();
  },
};

let failed=0;
if(shots)fs.mkdirSync(shots,{recursive:true});
engines(async(browser,engine)=>{
  for(const [name,run] of Object.entries(cases)){
    if(only&&!name.includes(only))continue;
    try{await run(browser,engine);console.log(engine,name,'passed');}
    catch(error){failed++;console.error(engine,name,'FAILED',error);}
  }
}).then(()=>{if(failed)process.exit(1);}).catch(error=>{console.error(error);process.exit(1);});
