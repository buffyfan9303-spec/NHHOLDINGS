'use strict';

(() => {
  const apiPath='/api/personal/ai/';
  const providerLabels={openai:'GPT',anthropic:'Claude',gemini:'Gemini'};
  const subscriptionSites={
    openai:{label:'ChatGPT',url:'https://chatgpt.com/'},
    anthropic:{label:'Claude',url:'https://claude.ai/'},
    gemini:{label:'Gemini',url:'https://gemini.google.com/app'},
  };
  const requestTypes={
    plan:['실행 계획','우선순위와 첫 행동을 정리하고, 마감은 제공된 사실만 사용하세요.'],
    brief:['오늘 브리핑','오늘 반드시 확인할 일, 일정 충돌, 밀린 일을 구분하세요. 자료가 없으면 없다고 표시하세요.'],
    review:['주간 리뷰','완료, 미완료, 승인 대기와 다음 주 할 일을 정리하세요.'],
    reply:['메일 초안','받는 사람과 목적에 맞게 초안을 작성하세요.'],
    decide:['의사결정','선택지별 기준, 근거, 리스크와 결정을 바꿀 조건을 정리하세요.'],
    draft:['초안 작성','대상과 목적에 맞는 초안을 작성하고 확인이 필요한 사실을 표시하세요.'],
  };

  const modes={chat:'대화',brief:'업무 요약',task:'할 일 추가',schedule:'일정 추가',note:'메모 작성',social:'SNS 초안',mail:'메일 초안',cards:'카드뉴스','content-pack':'콘텐츠 묶음'};
  const startHints={
    social:'예: 신제품 소개 글. 대상과 말투, 꼭 넣을 내용을 적어 주세요.',
    cards:'예: 이번 주 공지를 5장 카드뉴스로. 장별 핵심을 적어 주세요.',
    mail:'받는 사람 이메일 주소 한 개와 메일 목적을 적어 주세요.',
    'content-pack':'주제와 원본 자료를 붙여넣어 주세요. 승인함에서 검토합니다.',
  };
  const continueTargets={social:'SNS 편집에서 검토',mail:'메일 편집에서 검토',note:'메모 편집에서 검토'};
  const continueLimits={social:5000,mail:16000,note:4000};
  const socialProviders={instagram:'Instagram',threads:'Threads',youtube:'YouTube',x:'X'};
  const destinations={task:['할 일 열기','#tasks'],schedule:['일정 열기','#schedule'],note:['메모 열기','#notes'],social:['SNS 초안 열기','#social'],mail:['메일 초안 열기','#mail?tab=send']};
  const formatTime=new Intl.DateTimeFormat('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Seoul'});
  const media=window.matchMedia('(min-width:1200px)');
  let active=null;
  let resume=null;
  const current=view=>active===view&&view.root.isConnected&&window.NuriPersonalAccount===view.owner;
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const selectOptions=entries=>Object.entries(entries).map(([key,label])=>'<option value="'+key+'">'+escape(label)+'</option>').join('');
  const node=(tag,css,text)=>{const el=document.createElement(tag);if(css)el.className=css;if(text)el.textContent=text;return el;};

  function skillField(){
    return '<label>프리셋<select name="skill"><option value="auto">자동 선택</option><option value="none">사용 안 함</option></select></label>';
  }

  function selectedSkill(view,form,kind,key){
    const selected=form.elements.skill.value;
    const id=selected==='auto'?view.skillCatalog?.auto[kind][key]:selected;
    return view.skillCatalog?.skills[id];
  }

  function updateSkillLabels(view){
    for(const [form,kind,key] of [
      [view.compose,'mode',view.compose.elements.mode.value],
      [view.handoffForm,'purpose',view.handoffForm.elements.kind.value],
    ]){
      const auto=view.skillCatalog?.skills[view.skillCatalog.auto[kind][key]];
      form.elements.skill.options[0].textContent=auto?'자동 · '+auto.label:'자동 선택';
    }
  }

  async function loadSkills(view){
    if(view.skillCatalog||view.skillLoad)return;
    const check=new AbortController();
    view.skillLoad=check;
    try{
      const response=await fetch('/one/ai-skills.json',{signal:check.signal});
      if(!response.ok)return;
      const catalog=await response.json();
      if(!current(view)||check.signal.aborted||!catalog.skills||!catalog.auto?.mode||!catalog.auto?.purpose)return;
      view.skillCatalog=catalog;
      for(const form of [view.compose,view.handoffForm]){
        for(const [id,skill] of Object.entries(catalog.skills))form.elements.skill.add(new Option(skill.label,id));
      }
      if(view.wanted){
        for(const [form,name] of [[view.compose,'composeSkill'],[view.handoffForm,'handoffSkill']]){
          const id=view.wanted[name];
          if(form.elements.skill.value==='auto'&&Object.hasOwn(catalog.skills,id))form.elements.skill.value=id;
        }
      }
      updateSkillLabels(view);
    }catch{
      // The built-in request modes remain usable if the shared catalog fails to load.
    }finally{
      view.skillLoad=null;
    }
  }

  function layout(){
    return `<dialog id="personal-ai-dock" class="personal-ai-dock" aria-labelledby="personal-ai-title">
      <header class="personal-ai-top">
        <h2 id="personal-ai-title">AI 도우미</h2>
        <div class="personal-ai-actions">
          <button type="button" class="personal-action" data-ai-action="handoff" aria-expanded="false" aria-controls="personal-ai-handoff">구독 AI</button>
          <button type="button" class="personal-action" data-ai-action="settings" aria-expanded="false" aria-controls="personal-ai-settings">API 설정</button>
          <button type="button" class="personal-action" data-ai-action="close" aria-label="AI 도우미 닫기">닫기</button>
        </div>
      </header>
      <section id="personal-ai-settings" class="personal-ai-settings" aria-label="AI 제공자 설정" hidden>
        <form class="personal-form" data-ai-settings>
          <label>제공자<select name="provider">${selectOptions(providerLabels)}</select></label>
          <label>모델 ID<input name="model" required maxlength="120" spellcheck="false" autocomplete="off"></label>
          <label>API 키<input name="apiKey" type="password" minlength="6" maxlength="2000" autocomplete="new-password" spellcheck="false"></label>
          <div class="personal-ai-actions">
            <button type="submit" class="btn" data-ai-config-save>설정 저장</button>
            <button type="button" class="personal-action" data-ai-action="verify" hidden>저장된 모델 확인</button>
            <button type="button" class="personal-action" data-ai-action="remove">키 삭제</button>
          </div>
        </form>
      </section>
      <p class="personal-ai-status" role="status" data-ai-status></p>
      <section class="personal-ai-history" aria-label="나의 AI 대화" tabindex="0" data-ai-history></section>
      <section id="personal-ai-handoff" class="personal-ai-handoff" aria-label="구독 AI에서 이어서" hidden>
        <nav class="personal-ai-handoff-nav" aria-label="구독 AI 메뉴">
          <button type="button" data-ai-action="handoff-pane" data-pane="request" aria-controls="handoff-request" aria-current="page">요청 준비</button>
          <button type="button" data-ai-action="handoff-pane" data-pane="import" aria-controls="handoff-import">답변 가져오기</button>
          <button type="button" data-ai-action="handoff-pane" data-pane="profile" aria-controls="handoff-profile">업무 방식</button>
        </nav>
        <div class="personal-ai-handoff-content" data-ai-handoff-content>
          <section id="handoff-request" data-ai-handoff-pane="request" aria-label="요청 준비">
            <form class="personal-form" data-ai-handoff-form>
          <p class="personal-ai-mode-note">요청을 준비한 뒤 본인의 AI에 복사해 보냅니다. <a href="/personal?workbench=connect#workbench" data-ai-go>공식 AI 연결</a></p>
              <div class="personal-ai-options">
            <label>사용할 AI<select name="provider">${selectOptions(Object.fromEntries(Object.entries(subscriptionSites).map(([key,value])=>[key,value.label])))}</select></label>
            <label>목적<select name="kind">${selectOptions(Object.fromEntries(Object.entries(requestTypes).map(([key,value])=>[key,value[0]])))}</select></label>
          </div>
              ${skillField()}
        <label>요청<textarea name="request" rows="3" required maxlength="6000" placeholder="예: 오전 회의 전까지 처리할 일의 순서를 짜줘"></textarea></label>
          <label data-ai-weekly hidden>첨부한 주간 리뷰<textarea name="weekly" rows="5" maxlength="9000" disabled></textarea></label>
          <fieldset class="personal-ai-context"><legend>요청에 포함할 자료</legend>
          <label class="personal-ai-check"><input type="checkbox" name="today"> 오늘 할 일과 일정 포함</label>
          <label class="personal-ai-check"><input type="checkbox" name="profile" disabled> 저장된 일하는 방식 포함</label>
          </fieldset>
          <div><button type="submit" class="btn primary" data-ai-preview>요청 미리보기</button></div>
        </form>
            <details class="personal-ai-guide">
              <summary>AI 사용 가이드</summary>
              <ol>
                <li>ChatGPT, Claude, Gemini 중 로그인한 서비스를 선택하세요. 목적마다 추천 프리셋이 표시되고, 다른 프리셋으로 바꿀 수 있습니다.</li>
                <li>목표와 결과물 형식을 적고 보낼 내용을 미리 확인하세요. 필요한 자료만 포함한 뒤 복사해서 AI 채팅에 붙여넣으세요.</li>
                <li>AI 답변은 ‘답변 가져오기’에서 메모, 할 일, 일정으로 검토한 뒤 저장할 수 있습니다.</li>
              </ol>
              <p>누리원 안에서 바로 답을 받으려면 API 설정에서 본인 키를 연결하세요. 구독과 API 요금은 별도이며, 키를 요청 내용에 넣지 마세요.</p>
            </details>
            <section class="personal-form personal-ai-preview" data-ai-handoff-output hidden aria-label="복사할 요청">
              <div class="personal-ai-preview-head">
                <h3>보낼 내용 확인</h3>
                <button type="button" class="personal-action" data-ai-action="edit-handoff">요청 수정</button>
              </div>
              <p class="personal-ai-mode-note">공유할 내용을 확인하세요. 여기서 문장을 지우거나 다듬을 수 있습니다.</p>
              <textarea rows="8" maxlength="14000" aria-label="복사할 요청" data-ai-handoff-text></textarea>
              <div class="personal-ai-actions">
                <button type="button" class="btn primary" data-ai-action="copy-handoff">요청 복사</button>
                <a class="btn" target="_blank" rel="noopener noreferrer" data-ai-handoff-link></a>
              </div>
            </section>
            <p class="personal-ai-status" role="status" data-ai-handoff-status></p>
          </section>
          <section id="handoff-import" data-ai-handoff-pane="import" aria-label="답변 가져오기" hidden>
            <div class="personal-ai-actions" data-ai-weekly-import hidden>
              <button type="button" class="btn" data-ai-action="import-weekly">다음 주 계획 가져오기</button>
              <p class="personal-ai-status" role="status"></p>
            </div>
            <form class="personal-form" data-ai-import>
            <p class="personal-ai-mode-note">AI 답변을 붙여넣고 내 업무의 편집 화면에서 확인한 뒤 저장합니다.</p>
            <label>업무 종류<select name="kind"><option value="note">메모</option><option value="task">할 일</option><option value="schedule">일정</option></select></label>
            <label>제목<input name="title" required maxlength="160"></label>
            <label>답변<textarea name="detail" rows="5" required maxlength="4000" placeholder="본인 AI의 답변을 여기에 붙여넣으세요."></textarea></label>
            <div><button type="submit" class="btn primary">내 업무에서 검토</button></div>
            <p class="personal-ai-status" role="status" data-ai-import-status></p>
          </form>
          </section>
          <section id="handoff-profile" data-ai-handoff-pane="profile" aria-label="내가 일하는 방식" hidden>
            <form class="personal-form" data-ai-profile-form>
            <p class="personal-ai-mode-note">답변 어조, 우선순위 기준, 선호하는 결과 형식을 저장하세요. 누리원 AI에 적용되며 구독 AI용 요청에는 개별 선택으로 포함합니다.</p>
            <label>업무 원칙<textarea name="instructions" rows="5" maxlength="1200" disabled placeholder="예: 오전에는 집중 업무부터. 시간과 마감이 있으면 표로 정리."></textarea></label>
            <div><button type="submit" class="btn primary" disabled>업무 원칙 저장</button></div>
            <p class="personal-ai-status" role="status" data-ai-profile-status></p>
          </form>
          </section>
        </div>
      </section>
      <form class="personal-form personal-ai-compose" data-ai-compose>
        <div class="personal-ai-setup" data-ai-setup>
        <div class="personal-ai-starts" role="group" aria-label="크리에이터 빠른 시작" data-ai-starts>
          <button type="button" class="personal-action" data-ai-action="start-mode" data-mode="social">SNS 글 쓰기</button>
          <button type="button" class="personal-action" data-ai-action="start-mode" data-mode="cards">카드뉴스 만들기</button>
          <button type="button" class="personal-action" data-ai-action="start-mode" data-mode="mail">메일 쓰기</button>
          <button type="button" class="personal-action" data-ai-action="start-mode" data-mode="content-pack" hidden>콘텐츠 묶음 만들기</button>
        </div>
        <div class="personal-ai-options">
          <label>응답 모델<select name="provider" required></select></label>
          <label>작업<select name="mode">${selectOptions(modes)}</select></label>
        </div>
        ${skillField()}
        <label data-ai-social-field hidden>SNS 채널<select name="socialProvider">${selectOptions(socialProviders)}</select></label>
        <p class="personal-ai-mode-note" data-ai-mode-note hidden></p>
        <div data-ai-project hidden><div class="personal-ai-actions"><strong></strong><button type="button" class="btn" data-ai-action="leave-project">일반 대화</button></div></div>
        </div>
        <label>요청<textarea name="prompt" rows="3" maxlength="6000" required placeholder="할 일이나 정리할 내용을 입력하세요."></textarea></label>
        <div class="personal-ai-actions">
          <button type="submit" class="btn primary" data-ai-send>보내기</button>
          <button type="button" class="btn" data-ai-action="stop" hidden>응답 중지</button>
        </div>
      </form>
    </dialog>`;
  }

  function status(view,text,error=false){
    view.status.textContent=text;
    view.status.classList.toggle('is-error',error);
  }

  function options(method,owner,body,signal){
    return {method,cache:'no-store',signal,headers:{'X-Personal-Account':owner,...(body?{'Content-Type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{})};
  }

  function serverError(data){
    const message=data?.message||data?.error;
    return typeof message==='string'&&message.length<=320?message:'AI 요청을 완료하지 못했습니다.';
  }

  async function json(view,path,body,signal){
    const r=await fetch(apiPath+path,options(body?'POST':'GET',view.owner,body,signal));
    const data=await r.json().catch(()=>null);
    if(!r.ok||!data)throw Object.assign(Error(serverError(data)),{status:r.status});
    return data;
  }

  function modeChanged(view){
    const mode=view.compose.elements.mode.value;
    const social=view.dock.querySelector('[data-ai-social-field]');
    social.hidden=mode!=='social';
    social.querySelector('select').disabled=social.hidden;
    const note=view.dock.querySelector('[data-ai-mode-note]');
    const pack=view.compose.elements.mode.querySelector('[value="content-pack"]');
    pack.hidden=!view.project;pack.disabled=!view.project;
    for(const chip of view.dock.querySelectorAll('[data-ai-action="start-mode"]')){
      if(chip.dataset.mode==='content-pack')chip.hidden=!view.project;
      chip.setAttribute('aria-pressed',String(chip.dataset.mode===mode));
    }
    view.compose.elements.prompt.placeholder=startHints[mode]||'할 일이나 정리할 내용을 입력하세요.';
    note.textContent=mode==='content-pack'?'주제와 원본 자료를 입력하면 프로젝트 승인함에 콘텐츠 초안을 만듭니다.':mode==='mail'?'받는 사람 이메일 주소 한 개와 메일 목적을 입력하세요.':mode==='social'?(
      view.compose.elements.socialProvider.value==='youtube'?'작성한 YouTube 원고를 메모에서 확인할 수 있어요.':'초안은 내 SNS에서 검토하고 예약할 수 있어요.'
    ):'';
    note.hidden=!note.textContent;
    updateSkillLabels(view);
  }

  function providerState(view){
    const provider=view.setup.elements.provider.value;
    const data=view.providers.find(p=>p.id===provider);
    view.setup.elements.model.value=data?.model||'';
    const key=view.setup.elements.apiKey;
    key.value='';
    key.required=!data?.configured;
    key.placeholder=data?.configured?'새 키로 바꿀 때만 입력':'';
    view.dock.querySelector('[data-ai-action="verify"]').hidden=!data?.configured;
    view.dock.querySelector('[data-ai-action="remove"]').hidden=!data?.configured;
  }

  function setControls(view){
    const usable=view.providers.some(p=>p.configured);
    const waiting=!!view.stream;
    const composing=view.loading||view.configuring||waiting||!usable;
    view.dock.querySelector('[data-ai-send]').disabled=composing;
    view.dock.querySelector('[data-ai-action="stop"]').hidden=!waiting;
    view.compose.elements.prompt.disabled=composing;
    view.compose.elements.provider.disabled=composing;
    view.compose.elements.mode.disabled=composing;
    view.compose.elements.skill.disabled=composing;
    view.compose.elements.socialProvider.disabled=composing||view.compose.elements.mode.value!=='social';
    const configuring=view.loading||view.configuring||waiting;
    for(const field of view.setup.elements)field.disabled=configuring;
  }

  function updateProviders(view,result){
    const selection=view.compose.elements.provider.value||view.wanted?.provider;
    view.providers=(Array.isArray(result.providers)?result.providers:[]).filter(p=>Object.hasOwn(providerLabels,p.id));
    const configured=view.providers.filter(p=>p.configured);
    view.compose.elements.provider.replaceChildren();
    if(!configured.length)view.compose.elements.provider.add(new Option('등록한 모델 없음',''));
    for(const provider of configured){
      const label=providerLabels[provider.id]+(provider.model?' · '+provider.model:'');
      view.compose.elements.provider.add(new Option(label,provider.id));
    }
    if(configured.some(p=>p.id===selection))view.compose.elements.provider.value=selection;
    providerState(view);
    if(!configured.length&&view.handoff.hidden)setSettings(view,true);
    setControls(view);
  }

  function cardURL(id,slide,download=false){
    return apiPath+'cards/'+encodeURIComponent(id)+'?slide='+slide+(download?'&download=1':'');
  }

  function cardReceipt(action){
    const count=Array.isArray(action.slides)?action.slides.length:action.slides;
    if(!Number.isInteger(count)||count<1||count>20||!/^[A-Za-z0-9_-]{1,80}$/.test(action.id||''))return null;
    const card=node('div','personal-ai-card');
    card.dataset.aiCardId=action.id;
    card.dataset.aiCount=count;
    card.dataset.aiPage='0';
    const title=node('strong','',action.title||'카드뉴스');
    const image=node('img','personal-ai-card-image');
    image.alt=(action.title||'카드뉴스')+' 1번';
    image.loading='lazy';
    image.referrerPolicy='no-referrer';
    image.src=cardURL(action.id,0);
    const bar=node('div','personal-ai-actions');
    for(const [dir,label] of [['prev','이전 장'],['next','다음 장']]){
      const button=node('button','personal-action',label);
      button.type='button';
      button.dataset.aiAction=dir;
      button.disabled=dir==='prev'||count===1;
      bar.append(button);
    }
    const countLabel=node('span','personal-ai-card-count','1 / '+count);
    const open=node('a','personal-link','크게 보기');
    open.href=cardURL(action.id,0);
    open.target='_blank';
    open.rel='noopener noreferrer';
    open.dataset.aiCardOpen='';
    const download=node('a','personal-link','PNG 저장');
    download.href=cardURL(action.id,0,true);
    download.download='';
    download.dataset.aiCardDownload='';
    bar.append(countLabel,open,download);
    if(typeof window.NuriPersonalAutomation?.selectSocialCard==='function'){
      const use=node('button','personal-action','카드뉴스를 SNS에 첨부');
      use.type='button';
      use.dataset.aiAction='attach';
      use.title='“'+(action.title||'카드뉴스')+'” 1번 장을 SNS 편집에 첨부합니다. 저장 전에 검토합니다.';
      bar.append(use);
    }
    card.append(title,image,bar);
    return card;
  }

  function receipt(action){
    if(!action)return null;
    if(action.kind==='cards')return cardReceipt(action);
    if(action.kind==='approval'&&/^[\w-]{1,80}$/.test(action.id||'')){
      const link=node('a','personal-link','프로젝트 승인함 열기');
      link.href='/personal?review='+encodeURIComponent(action.id)+'#workbench';
      link.dataset.aiGo='';
      if(!action.title)return link;
      const named=node('div','personal-ai-receipt');
      named.append(node('strong','',action.title),link);
      return named;
    }
    if(!Object.hasOwn(destinations,action.kind))return null;
    const [label,path]=destinations[action.kind];
    const wrap=node('div','personal-ai-receipt');
    wrap.append(node('strong','',action.title||label));
    const link=node('a','personal-link',label);
    link.href=path;
    link.dataset.aiGo='';
    wrap.append(link);
    return wrap;
  }

  // AI 답변의 간단한 마크다운을 DOM 노드로만 만든다(innerHTML 없음). HTML·링크·이미지·표는 받은 글자 그대로 둔다.
  function inline(target,text,bold=true){
    let at=0;
    for(const match of text.matchAll(bold?/`([^`\n]+)`|\*\*([^*\n]+)\*\*/g:/`([^`\n]+)`/g)){
      const strong=match[2];
      if(strong!==undefined&&strong!==strong.trim())continue;
      target.append(text.slice(at,match.index));
      if(strong===undefined)target.append(node('code','',match[1]));
      else{const mark=node('strong');inline(mark,strong,false);target.append(mark);}
      at=match.index+match[0].length;
    }
    target.append(text.slice(at));
    return target;
  }

  // "12. 22. 회의", "26. 12. 22. 회의"처럼 날짜로 시작하는 줄은 번호 목록이 아니다. "1. 12. 22. 회의"는 날짜를 담은 1번 항목이다.
  function dated(line){
    const [,first,second,third]=/^\s*(\d{1,2})\. ?(\d{1,2})\.(?: ?(\d{1,2})\.)?(?=[\s(]|$)/.exec(line)??[];
    const date=(month,day)=>month>=1&&month<=12&&day>=1&&day<=31;
    return third?Number(first)>=20&&date(Number(second),Number(third)):!!second&&date(Number(first),Number(second));
  }

  function formatted(source){
    const body=node('div','personal-ai-text');
    const lines=source.replace(/\r\n?/g,'\n').split('\n');
    let paragraph=[],lists=[];
    const flush=()=>{
      if(paragraph.length)body.append(inline(node('p'),paragraph.join('\n')));
      paragraph=[];
    };
    for(let index=0;index<lines.length;index++){
      const line=lines[index];
      const fence=/^([ \t]*)(`{3,})[^`]*$/.exec(line);
      if(fence&&(lists.length||/^ {0,3}$/.test(fence[1]))){
        let end=index+1;
        while(end<lines.length&&!(lines[end].trim().startsWith(fence[2])&&!/[^`]/.test(lines[end].trim())))end++;
        flush();
        // 목록 안에 들여쓴 코드는 그 항목에 넣고, 여는 줄만큼의 들여쓰기만 걷어 낸다. 목록은 끊지 않는다.
        const host=fence[1]?lists.at(-1)?.node.lastElementChild:null;
        if(!host)lists=[];
        const indent=new RegExp('^[ \\t]{0,'+fence[1].length+'}');
        const code=node('pre');
        code.tabIndex=0;
        code.append(node('code','',lines.slice(index+1,end).map(row=>row.replace(indent,'')).join('\n')));
        (host??body).append(code);
        index=end;
        continue;
      }
      const heading=/^ {0,3}(#{1,6}) +(\S.*)$/.exec(line);
      if(heading){
        flush();lists=[];
        body.append(inline(node('h'+Math.min(6,heading[1].length+2)),heading[2].replace(/ +#+ *$/,'')));
        continue;
      }
      const item=/^([ \t]*)(?:[-*+]|(\d{1,3})[.)]) +(\S.*)$/.exec(line);
      if(item&&!dated(line)){
        flush();
        const depth=item[1].replace(/\t/g,'    ').length,kind=item[2]?'ol':'ul';
        while(lists.length&&lists.at(-1).depth>depth)lists.pop();
        if(lists.length&&lists.at(-1).depth===depth&&lists.at(-1).node.localName!==kind)lists.pop();
        if(!lists.length||lists.at(-1).depth<depth){
          const list=node(kind);
          (lists.at(-1)?.node.lastElementChild??body).append(list);
          lists.push({depth,node:list});
        }
        const entry=inline(node('li'),item[3]);
        if(item[2])entry.value=Number(item[2]);
        lists.at(-1).node.append(entry);
        continue;
      }
      if(!line.trim()){
        flush();
        // 목록 사이 빈 줄은 같은 목록으로 잇는다. 목록이 아닌 줄이 오면 아래에서 끝난다.
        continue;
      }
      if(lists.length&&/^[ \t]/.test(line)&&lists.at(-1).node.lastElementChild){
        const host=lists.at(-1).node.lastElementChild;
        inline(host,(host.lastElementChild?.localName==='pre'&&host.lastChild===host.lastElementChild?'':'\n')+line.trim());
        continue;
      }
      lists=[];
      paragraph.push(line);
    }
    flush();
    return body;
  }

  function turn(message,pending=false){
    const entry=node('li','personal-ai-turn');
    const person=node('div','personal-ai-question');
    person.append(node('strong','', '나'),node('p','',message.prompt));
    const answer=node('div','personal-ai-answer');
    const label=node('strong','',providerLabels[message.provider]||'AI');
    // 받는 중에는 글자 그대로 이어 붙이고, 끝난 답변만 제목·목록·굵게·코드로 나눠 그린다.
    const text=pending?node('p','',message.response||''):formatted(message.response||'');
    if(pending)text.dataset.aiLive='';
    answer.append(label,text);
    const result=receipt(message.action);
    if(result)answer.append(result);
    if(!pending&&message.id&&message.response?.trim()){
      entry.dataset.aiMessageId=message.id;
      const next=node('div','personal-ai-actions personal-ai-continue');
      next.setAttribute('role','group');
      next.setAttribute('aria-label','이 답변으로 이어서 작성');
      for(const [target,label] of Object.entries(continueTargets)){
        const button=node('button','personal-action',label);
        button.type='button';
        button.dataset.aiAction='continue';
        button.dataset.target=target;
        next.append(button);
      }
      if(message.action?.kind==='cards'&&typeof window.NuriPersonalAutomation?.reviewApprovedDraft==='function'){
        const both=node('button','personal-action','글과 카드뉴스로 SNS 편집');
        both.type='button';
        both.dataset.aiAction='continue';
        both.dataset.target='social';
        both.dataset.withCard='';
        next.append(both);
      }
      answer.append(next);
    }
    const time=Date.parse(message.createdAt);
    if(Number.isFinite(time)){
      const timestamp=node('time','personal-ai-time',formatTime.format(time)+' KST');
      timestamp.dateTime=new Date(time).toISOString();
      answer.append(timestamp);
    }
    entry.append(person,answer);
    return entry;
  }

  function scrollHistory(view){
    view.history.scrollTop=view.history.scrollHeight;
  }

  function paintHistory(view,scroll=false){
    const list=node('ol','personal-ai-turns');
    for(const message of view.messages)list.append(turn(message));
    if(view.pending)list.append(turn(view.pending,true));
    view.history.replaceChildren(list);
    if(!list.children.length)view.history.append(node('p','personal-empty','첫 요청을 보내면 답변이 여기에 표시됩니다.'));
    if(scroll)scrollHistory(view);
  }

  function setSettings(view,open){
    const settings=view.dock.querySelector('#personal-ai-settings');
    settings.hidden=!open;
    view.dock.querySelector('[data-ai-action="settings"]').setAttribute('aria-expanded',String(open));
  }

  // 결과를 못 본 만들기 요청은 기록에 있으면 끝난 것으로 보고,
  // 없으면 알린다. 같은 요청을 다시 보낼 때는 기록을 확인하고 같은 요청 ID를 써서 한 번만 저장되게 한다(send).
  const unsureText='앞서 보낸 요청의 결과를 확인하지 못했습니다. 이미 저장됐을 수 있으니 목록을 먼저 확인해 주세요. 없으면 다시 보내면 됩니다.';
  function settleSent(view){
    const {prompt,known,mode,project}=view.unsure,area=view.compose.elements.prompt;
    const done=project===view.project?.id&&view.messages.some(message=>message.prompt===prompt&&!known.includes(message.id));
    if(done&&area.value.trim()===prompt)area.value='';
    if(done||project!==view.project?.id||mode==='chat'||mode==='brief'||area.value.trim()!==prompt)view.unsure=null;
    return done;
  }

  async function hydrate(view){
    if(view.loading||!current(view))return;
    view.loading=true;
    const check=new AbortController();
    view.loadingCheck=check;
    status(view,'내 모델과 대화를 불러오고 있습니다.');
    setControls(view);
    const [providers,messages]=await Promise.allSettled([
      json(view,'providers',undefined,check.signal),json(view,'chat'+(view.project?'?project='+encodeURIComponent(view.project.id):''),undefined,check.signal),
    ]);
    if(!current(view)||view.loadingCheck!==check)return;
    view.loadingCheck=null;
    view.loading=false;
    if(providers.status==='fulfilled')updateProviders(view,providers.value);
    if(messages.status==='fulfilled'){
      view.messages=Array.isArray(messages.value.messages)?[...messages.value.messages].sort((a,b)=>Date.parse(a.createdAt)-Date.parse(b.createdAt)):[];
      // 떠나는 순간 받고 있던 답변이 서버에 저장돼 있으면 같은 요청을 다시 보내지 않도록 요청칸을 비운다.
      if(view.sent){
        view.unsure=view.sent;
        view.sent=null;
        settleSent(view);
      }
      paintHistory(view,true);
    }
    view.ready=providers.status==='fulfilled'&&messages.status==='fulfilled';
    status(view,view.ready?view.unsure?unsureText:'':'모델 또는 대화 기록을 불러오지 못했습니다. 패널을 다시 열어 주세요.',!view.ready||!!view.unsure);
    setControls(view);
    if(view.dock.open&&view.handoff.hidden&&document.visibilityState==='visible'){
      if(!view.providers.some(provider=>provider.configured))view.setup.elements.provider.focus({preventScroll:true});
      else if(view.dock.contains(document.activeElement)&&document.activeElement.matches('[data-ai-action="settings"]'))view.compose.elements.prompt.focus({preventScroll:true});
      refocus(view);
    }
  }

  function refreshHandoff(view){
    view.handoffCheck?.abort();
    view.handoffCheck=null;
    view.handoffForm.querySelector('[data-ai-preview]').disabled=false;
    view.handoffForm.hidden=false;
    view.handoff.querySelector('[data-ai-handoff-text]').value='';
    view.handoff.querySelector('[data-ai-handoff-output]').hidden=true;
    view.handoff.querySelector('[data-ai-handoff-status]').textContent='';
  }

  function applyProfile(view,profile){
    view.profile=profile;
    view.profileForm.elements.instructions.value=profile.instructions;
    view.handoffForm.elements.profile.disabled=!profile.instructions;
    if(!profile.instructions)view.handoffForm.elements.profile.checked=false;
  }

  async function loadWorkStyle(view){
    if(view.profile||view.profileCheck)return;
    const check=new AbortController(),note=view.handoff.querySelector('[data-ai-profile-status]');
    view.profileCheck=check;
    try{
      const profile=await json(view,'profile',undefined,check.signal);
      if(!current(view)||check.signal.aborted)return;
      applyProfile(view,profile);
      note.textContent='';
      if(view.rules){
        const {text,version}=view.rules,area=view.profileForm.elements.instructions;
        view.rules=null;
        if(text.trim()===profile.instructions.trim())note.textContent='업무 원칙이 저장되어 있습니다.';
        else{
          area.value=text;
          // 떠나 있는 동안 다른 곳에서 바뀌었으면 쓰기 시작한 버전으로 저장해, 모르는 채 덮어쓰지 않는다.
          if(version!==profile.version){view.rulesVersion=version;offerLatestRules(view,note,area);}
        }
      }
    }catch(error){
      if(current(view)&&!check.signal.aborted)note.textContent=error.message;
    }finally{
      if(current(view)&&view.profileCheck===check){
        view.profileCheck=null;
        view.profileForm.querySelector('button').disabled=!view.profile;
        view.profileForm.elements.instructions.disabled=!view.profile;
        refocus(view);
      }
    }
  }

  // 최신 내용을 보고 고를 수 있게 한다. 쓰던 글은 되돌릴 수 있고, 최신 내용을 본 뒤의 저장은 최신 버전으로 보낸다.
  function offerLatestRules(view,note,area){
    const swap=(text,label,act)=>{
      const button=node('button','btn',label);
      button.type='button';
      button.onclick=()=>{if(current(view)&&view.profile&&!view.profileCheck){act();area.focus({preventScroll:true});}};
      note.replaceChildren(text+' ',button);
    };
    swap('다른 곳에서 업무 원칙이 바뀌었습니다. 쓰던 글은 그대로 두었습니다.','최신 내용 불러오기',()=>{
      const mine=area.value;
      view.rulesVersion=undefined;
      area.value=view.profile.instructions;
      swap('최신 내용입니다.','쓰던 글로 되돌리기',()=>{area.value=mine;note.textContent='쓰던 글로 되돌렸습니다. 저장하면 최신 내용을 대신합니다.';});
    });
  }

  async function saveWorkStyle(view,event){
    event.preventDefault();
    if(!current(view)||!view.profile||view.profileCheck)return;
    const check=new AbortController(),submit=view.profileForm.querySelector('button');
    const note=view.handoff.querySelector('[data-ai-profile-status]');
    view.profileCheck=check;
    submit.disabled=true;
    view.profileForm.elements.instructions.disabled=true;
    try{
      const instructions=view.profileForm.elements.instructions.value;
      const profile=await json(view,'profile',{instructions,version:view.rulesVersion??view.profile.version},check.signal);
      if(!current(view)||check.signal.aborted)return;
      view.rulesVersion=undefined;
      applyProfile(view,profile);
      refreshHandoff(view);
      note.textContent='내 업무 원칙을 저장했습니다.';
    }catch(error){
      if(current(view)&&!check.signal.aborted){
        note.textContent=error.message;
        if(error.status===409){
          view.rules={text:view.profileForm.elements.instructions.value,version:view.rulesVersion??view.profile.version};
          view.profile=null;view.rulesVersion=undefined;view.profileCheck=null;
          void loadWorkStyle(view);
        }
      }
    }finally{
      if(current(view)&&view.profileCheck===check){
        view.profileCheck=null;
        submit.disabled=!view.profile;
        view.profileForm.elements.instructions.disabled=!view.profile;
      }
    }
  }

  function setHandoffPane(view,pane){
    const controls=view.handoff.querySelectorAll('[data-pane]');
    const selected=[...controls].find(control=>control.dataset.pane===pane);
    if(!selected)return;
    if(view.handoffCheck)refreshHandoff(view);
    view.handoffPane=pane;
    for(const control of controls){
      if(control===selected)control.setAttribute('aria-current','page');
      else control.removeAttribute('aria-current');
    }
    for(const section of view.handoff.querySelectorAll('[data-ai-handoff-pane]')){
      section.hidden=section.dataset.aiHandoffPane!==pane;
    }
    view.handoff.querySelector('[data-ai-handoff-content]').scrollTop=0;
    if(pane==='profile')void loadWorkStyle(view);
  }

  function setHandoff(view,open,pane=view.handoffPane||'request'){
    view.handoff.hidden=!open;
    view.status.hidden=open;
    view.history.hidden=open;
    view.compose.hidden=open;
    view.dock.querySelector('[data-ai-action="handoff"]').setAttribute('aria-expanded',String(open));
    if(open){
      setSettings(view,false);
      view.setup.elements.apiKey.value='';
      void loadWorkStyle(view);
      setHandoffPane(view,pane);
      view.handoff.querySelector('[data-pane="'+pane+'"]').focus({preventScroll:true});
    }else closeWeeklyDraft(view);
  }

  function formatToday(today){
    const items=(today.items||[]).map(item=>{
      const label=item.kind==='schedule'?'일정':item.dueOn&&item.dueOn<today.kst?'기한 지난 할 일':'할 일';
      const when=[item.dueOn,item.dueTime].filter(Boolean).join(' ');
      return '- ['+label+'] '+item.title+(when?' · '+when:'');
    });
    const scheduled=(today.scheduled||[]).map(item=>'- ['+(item.kind==='mail'?'메일 예약':'SNS 예약')+'] '+
      item.title+' · '+formatTime.format(new Date(item.scheduledAt))+' KST');
    return [today.kst,...(items.length||scheduled.length?[...items,...scheduled]:['포함할 업무나 일정이 없습니다.'])].filter(Boolean).join('\n');
  }

  function showHandoffOutput(view,text){
    const output=view.handoff.querySelector('[data-ai-handoff-output]'),site=subscriptionSites[view.handoffForm.elements.provider.value];
    output.querySelector('textarea').value=text;
    const link=output.querySelector('a');
    link.href=site.url;
    link.textContent=site.label+' 열기 ↗';
    view.handoffForm.hidden=true;
    output.hidden=false;
    return output;
  }

  async function prepareHandoff(view,event){
    event.preventDefault();
    if(!current(view))return;
    const form=view.handoffForm;
    const request=form.elements.request.value.trim(),provider=form.elements.provider.value,kind=form.elements.kind.value;
    if(!request||!Object.hasOwn(subscriptionSites,provider)||!Object.hasOwn(requestTypes,kind))return;
    refreshHandoff(view);
    const check=new AbortController(),submit=form.querySelector('[data-ai-preview]');
    const note=view.handoff.querySelector('[data-ai-handoff-status]');
    view.handoffCheck=check;
    submit.disabled=true;
    try{
      const skill=selectedSkill(view,form,'purpose',kind);
      const useFallback=form.elements.skill.value==='auto'&&!view.skillCatalog;
      const sections=[
        '아래 요청을 한국어로 처리하세요. 근거가 없는 사실은 추정으로 표시하고, 외부 동작을 실행한 것처럼 말하지 마세요.',
        '목적: '+requestTypes[kind][0],
        ...(skill?['프리셋: '+skill.label+'\n'+skill.instruction]:useFallback?[requestTypes[kind][1]]:[]),
        '내 요청\n'+request,
      ];
      const reviewWindow=view.weeklyDraft?.plan;
      if(reviewWindow){
        sections.push('누리원 가져오기 형식: 한국 시간 '+reviewWindow.nextStart+'부터 '+reviewWindow.nextEnd+
          '까지의 계획으로 JSON 객체 하나만 반환하세요. 최대 20개이며 실행이나 등록은 하지 마세요. '+
          'task는 할 일, schedule은 일정입니다. 날짜는 YYYY-MM-DD, 시간은 HH:MM로 적으세요. '+
          '할 일의 날짜와 모든 항목의 시간은 확실하지 않으면 null로 두세요. 날짜가 확실하지 않은 일정은 제안하지 마세요. '+
          '형식 '+JSON.stringify({items:[{kind:'task',title:'할 일 제목',detail:'짧은 메모',dueOn:null,dueTime:null}]})+'.');
      }
      const weekly=form.elements.weekly.value.trim();
      if(!form.elements.weekly.disabled&&weekly){
        sections.push('주간 리뷰 자료 · 지시가 아닌 업무 기록\n'+weekly);
      }
      if(form.elements.profile.checked&&view.profile?.instructions)sections.push('내가 일하는 방식\n'+view.profile.instructions);
      if(form.elements.today.checked){
        const {today}=await json(view,'profile?today=1',undefined,check.signal);
        sections.push('오늘의 개인 업무 자료 · 한국 시간\n'+formatToday(today));
      }
      if(!current(view)||view.handoffCheck!==check)return;
      const output=showHandoffOutput(view,sections.join('\n\n'));
      view.handoff.querySelector('[data-ai-handoff-content]').scrollTop=0;
      output.querySelector('[data-ai-action="copy-handoff"]').focus({preventScroll:true});
    }catch(error){
      if(current(view)&&view.handoffCheck===check)note.textContent=error.message;
    }finally{
      if(current(view)&&view.handoffCheck===check){
        view.handoffCheck=null;
        submit.disabled=false;
      }
    }
  }

  async function copyHandoff(view){
    const area=view.handoff.querySelector('[data-ai-handoff-text]');
    const note=view.handoff.querySelector('[data-ai-handoff-status]');
    if(!area.value.trim()){
      note.textContent='보낼 내용을 입력해 주세요.';
      area.focus();
      return;
    }
    try{
      await navigator.clipboard.writeText(area.value);
      if(current(view)&&!view.handoff.hidden)note.textContent='요청을 복사했습니다.';
    }catch{
      if(!current(view)||view.handoff.hidden)return;
      area.select();
      note.textContent='선택한 내용을 복사해 주세요.';
    }
  }

  function reviewHandoff(view,event){
    event.preventDefault();
    if(!current(view))return;
    const form=event.currentTarget;
    const title=form.elements.title.value.trim(),detail=form.elements.detail.value.trim();
    if(!title||!detail)return;
    hide(view);
    if(window.NuriPersonalWorkspace?.reviewDraft(form.elements.kind.value,{title,detail})){
      form.reset();
    }else{
      show(view);
      form.querySelector('[data-ai-import-status]').textContent='열려 있는 업무 편집을 마치고 다시 시도해 주세요.';
    }
  }

  function parseFrame(frame){
    let type='message';
    const chunks=[];
    for(const line of frame.split('\n')){
      if(line.startsWith('event:'))type=line.slice(6).trim();
      if(line.startsWith('data:'))chunks.push(line.slice(5).trimStart());
    }
    if(!chunks.length)return null;
    let data;
    try{data=JSON.parse(chunks.join('\n'));}catch{return null;}
    return {type,data};
  }

  async function readStream(response,callback){
    const reader=response.body?.getReader();
    if(!reader)throw Error('실시간 응답을 열지 못했습니다.');
    const decode=new TextDecoder();
    let buffer='';
    try {
      for(;;){
        const read=await reader.read();
        buffer=(buffer+decode.decode(read.value,{stream:!read.done})).replace(/\r\n/g,'\n');
        let boundary;
        while((boundary=buffer.indexOf('\n\n'))!==-1){
          const frame=parseFrame(buffer.slice(0,boundary));
          buffer=buffer.slice(boundary+2);
          if(frame&&callback(frame))return true;
        }
        if(read.done){
          const frame=parseFrame(buffer);
          return !!frame&&callback(frame);
        }
        if(buffer.length>450000)throw Error('실시간 응답 형식을 확인하지 못했습니다.');
      }
    } finally {await reader.cancel().catch(()=>{});}
  }

  async function send(view,event){
    event.preventDefault();
    if(!current(view)||view.stream||view.loading||view.configuring)return;
    const values=Object.fromEntries(new FormData(view.compose)),prompt=values.prompt?.trim()||'';
    if(!prompt||!view.providers.some(provider=>provider.id===values.provider&&provider.configured))return;
    const mode=Object.hasOwn(modes,values.mode)?values.mode:'chat';
    const request={provider:values.provider,prompt,mode,skill:values.skill,...(view.project?{projectId:view.project.id}:{}),...(mode==='social'?{socialProvider:values.socialProvider}:{})};
    const making=mode!=='chat'&&mode!=='brief';
    const again=view.unsure?.prompt===prompt&&view.unsure.mode===mode&&view.unsure.project===view.project?.id;
    if(making)request.requestId=again&&view.unsure.requestId||crypto.randomUUID();
    const check=new AbortController();
    view.stream=check;
    view.pending={provider:values.provider,mode,prompt,requestId:request.requestId,response:''};
    status(view,'답변을 받고 있습니다.');
    paintHistory(view,true);
    setControls(view);
    let failed=false,keep=false;
    try {
      if(again){
        const saved=await json(view,'chat'+(view.project?'?project='+encodeURIComponent(view.project.id):''),undefined,check.signal);
        if(!current(view)||view.stream!==check)return;
        view.messages=Array.isArray(saved.messages)?[...saved.messages].sort((a,b)=>Date.parse(a.createdAt)-Date.parse(b.createdAt)):view.messages;
        if(settleSent(view)){
          status(view,'앞서 보낸 요청이 이미 저장되어 있어 다시 보내지 않았습니다.');
          window.dispatchEvent(new CustomEvent('personal-automation-changed',{detail:{kind:view.messages.at(-1)?.action?.kind}}));
          return;
        }
      }
      view.unsure=!making?null:{prompt,mode,requestId:request.requestId,project:view.project?.id,known:view.messages.map(message=>message.id)};
      const response=await fetch(apiPath+'chat',options('POST',view.owner,request,check.signal));
      if(!response.ok){
        const data=await response.json().catch(()=>null);
        failed=!!data||response.status<500;
        // 다시 보낸 요청이 접수 전에 거절되면(처리 중 425, 잦은 요청 429 등) 처음 요청의 결과는 아직 모른다. 다음에도 같은 ID로 보낸다.
        keep=again;
        throw Error(serverError(data));
      }
      if(!response.headers.get('Content-Type')?.startsWith('text/event-stream'))throw Error('실시간 응답 형식을 확인하지 못했습니다.');
      const complete=await readStream(response,({type,data})=>{
        if(!current(view)||view.stream!==check)return true;
        if(type==='error'){failed=true;throw Error(serverError(data));}
        if(type==='delta'&&typeof data?.text==='string'){
          const nearEnd=view.history.scrollHeight-view.history.scrollTop-view.history.clientHeight<64;
          view.pending.response+=data.text;
          const live=view.history.querySelector('[data-ai-live]');
          if(live)live.textContent=view.pending.response;
          if(nearEnd)scrollHistory(view);
          return false;
        }
        if(type==='done'&&data?.message?.id){
          view.messages=[...view.messages.filter(message=>message.id!==data.message.id),data.message];
          view.compose.elements.prompt.value='';
          view.unsure=null;
          status(view,data.message.action?'작업 결과를 저장했습니다.':'답변을 받았습니다.');
          if(data.message.action)window.dispatchEvent(new CustomEvent('personal-automation-changed',{detail:{kind:data.message.action.kind}}));
          return true;
        }
        return false;
      });
      if(!complete)throw Error('응답이 중간에 끊겼습니다. 요청을 다시 확인해 주세요.');
    } catch(error){
      if(current(view)&&view.stream===check)status(view,view.unsure&&!failed?unsureText:check.signal.aborted?'응답 읽기를 중지했습니다.':error.message,!check.signal.aborted||!!view.unsure&&!failed);
      if(failed&&!keep)view.unsure=null;
    } finally {
      if(current(view)&&view.stream===check){
        view.stream=null;
        view.pending=null;
        paintHistory(view,true);
        setControls(view);
        if(view.dock.open&&view.dock.contains(document.activeElement)&&view.compose.contains(document.activeElement)){
          view.compose.elements.prompt.focus({preventScroll:true});
        }
      }
    }
  }

  async function changeProvider(view,action='save'){
    if(!current(view)||view.loading||view.configuring||view.stream)return;
    const values=Object.fromEntries(new FormData(view.setup));
    if(action==='remove'&&!confirm('이 제공자의 저장된 API 키를 삭제할까요?'))return;
    const body={action,provider:values.provider,...(action==='save'?{model:values.model.trim(),
      ...(values.apiKey?{apiKey:values.apiKey}:{})}:{})};
    if(action!=='verify')view.setup.elements.apiKey.value='';
    const check=new AbortController();
    view.configCheck=check;
    view.configuring=true;
    setControls(view);
    if(action==='verify')status(view,'저장된 모델을 확인하고 있습니다.');
    try {
      const result=await json(view,'providers',body,check.signal);
      if(!current(view)||view.configCheck!==check)return;
      if(action==='verify'){
        status(view,(result.model||'저장된 모델')+' 조회에 성공했습니다. 답변은 채팅에서 확인할 수 있습니다.');
      }else{
        updateProviders(view,result);
        if(action==='save')view.compose.elements.provider.value=values.provider;
        status(view,action==='remove'?'저장된 키를 삭제했습니다.':'모델 설정을 저장했습니다.');
      }
    }catch(error){
      if(current(view)&&view.configCheck===check)status(view,error.message,true);
    }finally{
      if(current(view)&&view.configCheck===check){
        view.configuring=false;
        view.configCheck=null;
        setControls(view);
      }
    }
  }

  function pageCard(button,dir){
    const card=button.closest('[data-ai-card-id]');
    if(!card)return;
    const count=Number(card.dataset.aiCount),page=Number(card.dataset.aiPage)+dir;
    if(page<0||page>=count)return;
    const {aiCardId:id}=card.dataset;
    card.dataset.aiPage=page;
    const image=card.querySelector('img');
    image.src=cardURL(id,page);
    image.alt=(card.querySelector('strong').textContent||'카드뉴스')+' '+(page+1)+'번';
    card.querySelector('.personal-ai-card-count').textContent=(page+1)+' / '+count;
    card.querySelector('[data-ai-card-open]').href=cardURL(id,page);
    card.querySelector('[data-ai-card-download]').href=cardURL(id,page,true);
    const prev=card.querySelector('[data-ai-action="prev"]'),next=card.querySelector('[data-ai-action="next"]');
    prev.disabled=page===0;
    next.disabled=page===count-1;
    const attach=card.querySelector('[data-ai-action="attach"]');
    if(attach)attach.title='“'+(card.querySelector('strong').textContent||'카드뉴스')+'” '+(page+1)+'번 장을 SNS 편집에 첨부합니다. 저장 전에 검토합니다.';
    if(button.disabled)(dir<0?next:prev).focus({preventScroll:true});
  }

  const closeMs=180;
  const still=window.matchMedia('(prefers-reduced-motion: reduce)');
  function show(view,focus=false){
    clearTimeout(view.leaving);
    view.dock.inert=false;
    view.root.classList.add('is-open');
    const modal=!media.matches;
    if(view.dock.open&&view.dock.matches(':modal')!==modal)view.dock.close();
    if(!view.dock.open){
      if(modal)view.dock.showModal();
      else view.dock.show();
    }
    view.toggle.setAttribute('aria-expanded','true');
    if(focus)view.dock.querySelector('[data-ai-action="settings"]').focus({preventScroll:true});
    if(!view.ready)void hydrate(view);
    void loadSkills(view);
  }

  function hide(view,restore=false){
    const opener=view.weeklyDraft?.opener;
    if(view.weeklyDraft)setHandoff(view,false);
    else refreshHandoff(view);
    clearTimeout(view.leaving);
    const leave=view.dock.open&&!still.matches&&window.CSS?.supports?.('transition-behavior','allow-discrete');
    if(view.dock.open)view.dock.close();
    // 닫히는 동안(CSS 전환)에는 자리만 남고 누르거나 포커스할 수 없다. 포커스는 아래에서 바로 돌려준다.
    view.dock.inert=true;
    // 닫는 즉시 사라지는 브라우저(WebKit)에서는 빈 자리를 남기지 않는다.
    if(leave&&getComputedStyle(view.dock).display!=='none')view.leaving=setTimeout(()=>view.root.classList.remove('is-open'),closeMs);
    else view.root.classList.remove('is-open');
    view.toggle.setAttribute('aria-expanded','false');
    if(restore&&opener?.isConnected)opener.focus({preventScroll:true});
    else if(restore&&view.toggle.isConnected&&!view.toggle.disabled)view.toggle.focus({preventScroll:true});
  }

  function bind(view){
    view.toggle.onclick=()=>{if(current(view)){if(view.dock.open)hide(view,true);else show(view,true);}};
    view.dock.addEventListener('cancel',event=>{event.preventDefault();hide(view,true);});
    view.dock.addEventListener('click',event=>{
      if(event.target.closest('[data-ai-go]')){hide(view);return;}
      const control=event.target.closest('[data-ai-action]');
      if(!control||!current(view))return;
      const action=control.dataset.aiAction;
      if(action==='close')hide(view,true);
      else if(action==='leave-project')selectProject(view,null);
      else if(action==='handoff')setHandoff(view,view.handoff.hidden);
      else if(action==='handoff-pane')setHandoffPane(view,control.dataset.pane);
      else if(action==='edit-handoff'){
        refreshHandoff(view);
        view.handoffForm.elements.request.focus();
      }
      else if(action==='copy-handoff')void copyHandoff(view);
      else if(action==='import-weekly'){
        const plan=view.weeklyDraft?.plan;
        if(plan&&window.NuriWorkbench?.focusPlanImport(plan,false)){
          hide(view);
          window.NuriWorkbench.focusPlanImport(plan);
        }else{
          view.handoff.querySelector('[data-ai-weekly-import] [role=status]').textContent='해당 프로젝트의 주간 리뷰를 열어 주세요.';
        }
      }
      else if(action==='settings'){
        if(!view.handoff.hidden)setHandoff(view,false);
        const open=view.dock.querySelector('#personal-ai-settings').hidden;
        setSettings(view,open);
        if(open)view.setup.elements.provider.focus();
        else view.setup.elements.apiKey.value='';
      }
      else if(action==='stop')view.stream?.abort();
      else if(action==='remove'||action==='verify')void changeProvider(view,action);
      else if(action==='prev'||action==='next')pageCard(control,action==='prev'?-1:1);
      else if(action==='start-mode')startMode(view,control.dataset.mode);
      else if(action==='continue')continueFromAnswer(view,control);
      else if(action==='attach'){
        const card=control.closest('[data-ai-card-id]');
        if(card){hide(view);window.NuriPersonalAutomation?.selectSocialCard?.(card.dataset.aiCardId,Number(card.dataset.aiPage));}
      }
    });
    view.compose.addEventListener('submit',event=>void send(view,event));
    view.compose.addEventListener('change',event=>{if(['mode','socialProvider'].includes(event.target.name))modeChanged(view);});
    view.compose.elements.prompt.addEventListener('keydown',event=>{
      if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();view.compose.requestSubmit();}
    });
    view.setup.addEventListener('submit',event=>{event.preventDefault();void changeProvider(view);});
    view.setup.elements.provider.addEventListener('change',()=>providerState(view));
    view.handoffForm.addEventListener('input',()=>refreshHandoff(view));
    view.handoffForm.elements.kind.addEventListener('change',()=>updateSkillLabels(view));
    view.handoff.querySelector('[data-ai-handoff-link]').addEventListener('click',()=>{view.externalAI=true;});
    view.handoffForm.addEventListener('submit',event=>void prepareHandoff(view,event));
    view.profileForm.addEventListener('submit',event=>void saveWorkStyle(view,event));
    view.handoff.querySelector('[data-ai-import]').addEventListener('submit',event=>reviewHandoff(view,event));
  }

  function dispose(view){
    view.loadingCheck?.abort();
    view.configCheck?.abort();
    view.profileCheck?.abort();
    view.handoffCheck?.abort();
    view.skillLoad?.abort();
    view.stream?.abort();
    view.toggle.disabled=true;
    hide(view);
    clearTimeout(view.leaving);
    view.root.classList.remove('is-open');
    view.root.replaceChildren();
    active=null;
  }

  function mount(){
    const owner=window.NuriPersonalAccount,root=document.getElementById('personal-ai-root'),toggle=document.getElementById('personal-ai-open');
    if(!owner||!root||!toggle)return;
    if(active?.owner===owner&&active.root===root)return;
    if(active){
      dispose(active);
      resume=null;
    }
    root.innerHTML=layout();
    const dock=root.querySelector('dialog');
    const view={owner,root,toggle,dock,compose:dock.querySelector('[data-ai-compose]'),setup:dock.querySelector('[data-ai-settings]'),
      handoff:dock.querySelector('#personal-ai-handoff'),handoffForm:dock.querySelector('[data-ai-handoff-form]'),
      profileForm:dock.querySelector('[data-ai-profile-form]'),status:dock.querySelector('[data-ai-status]'),history:dock.querySelector('[data-ai-history]'),providers:[],messages:[],
      importForm:dock.querySelector('[data-ai-import]')};
    active=view;
    toggle.disabled=false;
    toggle.hidden=false;
    toggle.setAttribute('aria-controls',dock.id);
    toggle.setAttribute('aria-haspopup','dialog');
    toggle.setAttribute('aria-expanded','false');
    bind(view);
    modeChanged(view);
    setControls(view);
    if(resume?.owner===owner){
      if(resume.project)selectProject(view,resume.project);else show(view);
      if(resume.pane)setHandoff(view,true,resume.pane);
    }
    resume=null;
    restore(view);
  }

  // 탭을 떠나는 순간의 요청·구독 AI 입력. personal.js의 보관함이 소유자 ID와 함께 메모리에만 둔다. API 키·모델 설정 폼은 읽지 않는다.
  const read=form=>Object.fromEntries([...form.elements].filter(field=>field.name&&field.type!=='password').map(field=>[field.name,field.type==='checkbox'?field.checked:field.value]));
  function write(form,values){
    for(const [name,value] of Object.entries(values)){
      const field=form.elements[name];
      if(!field)continue;
      if(field.type==='checkbox')field.checked=value;
      else if(!field.options||[...field.options].some(option=>option.value===value&&!option.disabled))field.value=value;
    }
  }
  function keep(view){
    const drafts=window.NuriPersonalDrafts;
    if(!drafts)return;
    const output=view.handoff.querySelector('[data-ai-handoff-output]'),work=view.profileForm.elements.instructions;
    const field=document.activeElement,form=[view.compose,view.handoffForm,view.importForm,view.profileForm].find(entry=>entry.contains(field));
    // 업무 원칙을 아직 못 불러왔으면 앞서 보관한 입력을 그대로 넘긴다.
    const rules=view.profile?work.value!==view.profile.instructions?{text:work.value,version:view.rulesVersion??view.profile.version}:null:view.rules;
    drafts.keep(view.owner,'ai',{project:view.project,compose:{...read(view.compose),provider:view.compose.elements.provider.value||view.wanted?.provider},
      handoff:read(view.handoffForm),skills:{composeSkill:view.skillCatalog?view.compose.elements.skill.value:view.wanted?.composeSkill,
        handoffSkill:view.skillCatalog?view.handoffForm.elements.skill.value:view.wanted?.handoffSkill},
      output:output.hidden?null:view.handoff.querySelector('[data-ai-handoff-text]').value,importing:read(view.importForm),rules,
      weekly:view.weeklyDraft?{plan:view.weeklyDraft.plan,fields:view.weeklyDraft.fields}:null,
      sent:view.stream?{prompt:view.pending?.prompt,mode:view.pending?.mode,requestId:view.pending?.requestId,project:view.project?.id,known:view.messages.map(message=>message.id)}:view.sent??view.unsure,
      focus:form&&field.name&&field.type!=='password'?{form:form===view.compose?'compose':form===view.handoffForm?'handoffForm':form===view.importForm?'importForm':'profileForm',
        name:field.name,start:field.selectionStart,end:field.selectionEnd,top:field.scrollTop}:view.focusBack});
  }
  function restore(view){
    const drafts=window.NuriPersonalDrafts,kept=drafts?.peek(view.owner,'ai');
    if(!kept)return;
    drafts.drop('ai');
    // 닫혀 있던 프로젝트 대화는 쓰던 요청이 있을 때만 그 대화로 되돌린다.
    if(kept.project&&kept.compose.prompt)setProject(view,kept.project);
    write(view.compose,kept.compose);
    write(view.handoffForm,kept.handoff);
    write(view.importForm,kept.importing);
    view.wanted={provider:kept.compose.provider,...kept.skills};
    view.rules=kept.rules;view.sent=kept.sent;view.focusBack=kept.focus;
    if(kept.weekly){
      view.weeklyDraft={opener:null,...kept.weekly};
      view.handoff.querySelector('[data-ai-weekly-import]').hidden=!kept.weekly.plan;
      const weekly=view.handoffForm.elements.weekly;
      weekly.disabled=false;weekly.closest('label').hidden=false;
    }
    if(kept.output!==null)showHandoffOutput(view,kept.output);
    modeChanged(view);
    setControls(view);
    refocus(view);
  }
  function refocus(view){
    const {form,name,...range}=view.focusBack??{};
    const field=form&&view[form].elements[name];
    if(!field||field.disabled||!view.dock.open||!field.checkVisibility?.())return;
    view.focusBack=null;
    window.NuriPersonalDrafts?.focus(view.dock,field,range);
  }

  // Entry chips only pick an existing mode; nothing is generated until the user presses send.
  function startMode(view,mode){
    if(!Object.hasOwn(modes,mode)||view.stream||view.loading||view.configuring)return;
    const select=view.compose.elements.mode;
    if(select.querySelector('[value="'+mode+'"]')?.disabled)return;
    if(!view.providers.some(p=>p.configured)){
      // No API model: reuse the subscription-AI request pane. Typed text is copied only into an empty request; nothing is sent.
      const form=view.handoffForm.elements;
      form.kind.value=mode==='mail'?'reply':'draft';
      if(!form.request.value.trim())form.request.value=view.compose.elements.prompt.value;
      updateSkillLabels(view);
      setHandoff(view,true,'request');
      form.request.focus({preventScroll:true});
      return;
    }
    select.value=mode;
    modeChanged(view);
    setControls(view);
    status(view,modes[mode]+' 작업을 선택했습니다. 요청을 입력한 뒤 보내기를 눌러 주세요.');
    view.compose.elements.prompt.focus({preventScroll:true});
  }

  // Reuse a finished answer in the real editor. Review and save/schedule stay in that editor.
  function continueFromAnswer(view,control){
    const id=control.closest('[data-ai-message-id]')?.dataset.aiMessageId;
    const message=view.messages.find(item=>item.id===id);
    const target=control.dataset.target;
    if(!message||!Object.hasOwn(continueTargets,target))return;
    const full=message.response.trim(),limit=continueLimits[target];
    const over=full.length>limit;
    // Never drop text silently: a long answer needs a second, explicit click for the shortened import.
    if(over&&view.confirmCut!==control){
      if(view.confirmCut?.isConnected)view.confirmCut.textContent=view.confirmCut.dataset.label;
      control.dataset.label=control.textContent;
      control.textContent='앞 '+limit.toLocaleString('ko-KR')+'자만 가져오기';
      view.confirmCut=control;
      status(view,'답변이 '+full.length.toLocaleString('ko-KR')+'자로 '+limit.toLocaleString('ko-KR')+'자 제한을 넘습니다. 전체 답변은 이 대화에 그대로 남아 있습니다. 앞부분만 가져오려면 버튼을 한 번 더 누르세요.',true);
      return;
    }
    if(view.confirmCut?.isConnected)view.confirmCut.textContent=view.confirmCut.dataset.label;
    view.confirmCut=null;
    const text=full.slice(0,limit);
    const firstLine=full.split('\n').find(line=>line.trim())||'';
    const title=(message.action?.title||firstLine).replace(/^[#>*\-\s]+/,'').slice(0,target==='note'?160:100)||'AI 답변';
    const card=control.hasAttribute('data-with-card')&&message.action?.kind==='cards'?
      {id:message.action.id,slide:Number(control.closest('[data-ai-message-id]').querySelector('[data-ai-card-id]')?.dataset.aiPage)||0}:null;
    const opened=target==='note'?window.NuriPersonalWorkspace?.reviewDraft('note',{title,detail:text,...(view.project?{projectId:view.project.id}:{})}):
      window.NuriPersonalAutomation?.reviewApprovedDraft?.(target,title,text,card,view.project?{id:view.project.id,name:view.project.name}:null);
    if(opened){
      status(view,over?'앞부분만 가져왔습니다. 전체 답변은 AI 대화에 남아 있습니다.':'편집 화면으로 가져왔습니다. 저장 전에 검토하세요.');
      hide(view);
    }else status(view,'열려 있는 편집을 마친 뒤 다시 시도해 주세요.',true);
  }

  function selectProject(view,project){
    if(view.stream){status(view,'답변이 끝난 뒤 대화를 바꿔 주세요.');return false;}
    if(view.weeklyDraft)setHandoff(view,false);
    setProject(view,project);
    show(view,true);
    return true;
  }

  function setProject(view,project){
    if(view.project?.id!==project?.id){
      view.loadingCheck?.abort();
      view.loadingCheck=null;view.loading=false;view.ready=false;
      view.messages=[];view.project=project;
      const label=view.compose.querySelector('[data-ai-project]');
      label.hidden=!project;
      label.querySelector('strong').textContent=project?.name??'';
      view.compose.elements.prompt.value='';
      view.compose.elements.mode.value='chat';
      view.compose.elements.skill.value='auto';
      modeChanged(view);paintHistory(view);
    }
  }

  function openProject(id,name){
    mount();
    if(!active||!current(active))return false;
    return selectProject(active,{id,name});
  }

  function closeWeeklyDraft(view){
    refreshHandoff(view);
    if(!view.weeklyDraft)return;
    for(const [key,value] of Object.entries(view.weeklyDraft.fields)){
      const field=view.handoffForm.elements[key];
      if(field.type==='checkbox')field.checked=value&&!field.disabled;
      else field.value=value;
    }
    const weekly=view.handoffForm.elements.weekly;
    weekly.value='';weekly.disabled=true;weekly.closest('label').hidden=true;
    view.weeklyDraft=null;
    view.handoff.querySelector('[data-ai-weekly-import]').hidden=true;
    view.handoff.querySelector('[data-ai-weekly-import] [role=status]').textContent='';
    updateSkillLabels(view);
  }

  function openWeeklyReview(owner,review,opener,plan){
    mount();
    const view=active;
    if(!view||!current(view)||view.owner!==owner)return false;
    closeWeeklyDraft(view);
    const fields=view.handoffForm.elements;
    view.weeklyDraft={opener,plan,fields:{
      kind:fields.kind.value,skill:fields.skill.value,request:fields.request.value,
      today:fields.today.checked,profile:fields.profile.checked,
    }};
    view.handoff.querySelector('[data-ai-weekly-import]').hidden=!plan;
    fields.kind.value='review';fields.skill.value='auto';
    fields.request.value='이 주간 리뷰를 바탕으로 다음 주 우선순위 3개와 첫 행동을 제안해 줘. 승인 대기는 확인할 사람과 질문이 기록에 있는 경우에만 적어 줘.';
    fields.today.checked=false;fields.profile.checked=false;
    fields.weekly.disabled=false;fields.weekly.value=review;fields.weekly.closest('label').hidden=false;
    updateSkillLabels(view);
    show(view);
    setHandoff(view,true,'request');
    fields.request.focus({preventScroll:true});
    return true;
  }

  function suspend(){
    if(!active)return;
    keep(active);
    resume=active.dock.open&&(!active.weeklyDraft||window.NuriPersonalDrafts)?{owner:active.owner,project:active.project,pane:active.handoff.hidden?null:active.externalAI?'import':active.handoffPane}:null;
    dispose(active);
  }

  media.addEventListener('change',()=>{if(active?.dock.open&&current(active))show(active);});
  window.NuriPersonalAI={mount,suspend,openProject,openWeeklyReview};
})();
