'use strict';

// 받은편지함(여러 Gmail 계정 통합 조회)과 메일→캘린더 자동 등록 규칙 화면.
// 읽기 흐름은 아무것도 쓰지 않는다. 쓰기는 연결 해제, 규칙 저장, 확인할 메일의 ‘확인함’ 표시뿐이고, 메일로 만드는 할 일·일정·답장은 기존 편집창을 채워 열기만 하며, 실제 자동 등록은 서버 작업이 맡는다.
(() => {
  const endpoint='/api/personal/mail-inbox';
  const formatter=new Intl.DateTimeFormat('ko-KR',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Seoul'});
  const zones=['Asia/Seoul','UTC'];
  const durations=[15,30,45,60,90,120];
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const safeLink=value=>{
    try {
      const url=new URL(value);
      return url.protocol==='https:'&&!url.username&&!url.password&&!url.port?url.href:'';
    } catch {return '';}
  };
  const option=(value,title,chosen)=>'<option value="'+escape(value)+'"'+(String(chosen??'')===String(value)?' selected':'')+'>'+escape(title)+'</option>';
  // 서버 계정 상태: active(연결됨) · expired(토큰 만료·갱신 실패) · revoked(권한 철회). 그 밖의 값은 '상태 미확인'.
  const statusText={active:'연결됨',expired:'다시 연결 필요',revoked:'권한이 철회됨'};
  const errorText={expired:'다시 연결이 필요합니다.',permission:'메일 읽기 권한이 없습니다. 다시 연결해 주세요.',unreachable:'Gmail에 연결하지 못했습니다. 잠시 뒤 다시 조회해 주세요.'};
  // 자동 등록하지 않은 이유(서버 reason). 모르는 값이면 이유 줄을 비운다.
  const reviewText={ambiguous:'날짜나 시각이 분명하지 않습니다.','no-date':'날짜와 시각을 찾지 못했습니다.','invalid-rule':'자동 등록 조건을 확인해 주세요.',excluded:'취소되거나 미뤄진 일정입니다.',
    'cancel-policy':'취소·환불 안내가 있어 확인이 필요합니다.','sender-unclear':'보낸 사람 주소가 분명하지 않습니다.','sender-unverified':'보낸 사람을 확인하지 못했습니다. 사칭 메일일 수 있습니다.',changed:'이미 등록한 일정이 바뀐 것 같습니다. 캘린더에서 직접 고쳐 주세요.',
    cancelled:'이미 등록한 일정이 취소된 것 같습니다. 캘린더에서 직접 지워 주세요.',unreadable:'메일을 읽지 못했습니다. 원본을 확인해 주세요.'};
  let view=null;

  const current=v=>v&&view===v&&v.root.isConnected&&window.NuriPersonalAccount===v.owner;

  async function request(v,query,body,signal) {
    const response=await fetch(endpoint+(query?'?'+new URLSearchParams(query):''),{
      cache:'no-store',signal,
      headers:{'X-Personal-Account':v.owner,...(body?{'Content-Type':'application/json'}:{})},
      ...(body?{method:'POST',body:JSON.stringify(body)}:{}),
    });
    const result=await response.json().catch(()=>null);
    if(!response.ok||!result){
      const message=typeof result?.error==='string'&&result.error.length<=300?result.error:'요청을 처리하지 못했습니다. 다시 시도해 주세요.';
      throw Object.assign(Error(message),{status:response.status});
    }
    return result;
  }

  function layout() {
    return `<section class="personal-inbox" aria-label="받은편지함과 캘린더 자동 등록">
      <p class="auto-message inbox-message" data-inbox-message role="status">받은편지함을 불러오고 있습니다.</p>
      <div class="personal-sheet inbox-main">
        <header class="personal-section-head">
          <h2 id="inbox-title">받은편지함</h2>
          <div class="auto-actions">
            <button type="button" class="btn" data-inbox-action="refresh">다시 조회</button>
          </div>
        </header>
        <p class="inbox-caption">여러 Gmail 계정의 받은 메일을 한곳에서 읽기만 합니다.</p>
        <div class="inbox-filter" data-inbox-filter role="group" aria-label="계정 필터"></div>
        <ul class="inbox-errors" data-inbox-errors></ul>
        <div data-inbox-list aria-labelledby="inbox-title" aria-live="polite"></div>
        <div class="inbox-more" data-inbox-more hidden><button type="button" class="btn" data-inbox-action="more">이전 메일 계속 보기</button></div>
      </div>
      <section class="personal-sheet inbox-side" aria-labelledby="inbox-accounts-title">
        <header class="personal-section-head">
          <h2 id="inbox-accounts-title">받는 계정</h2>
          <a class="btn primary" href="${endpoint}/oauth" data-inbox-add>Gmail 계정 추가</a>
        </header>
        <p class="inbox-caption">받은 메일을 읽는 계정입니다. 보내는 계정과 따로 연결합니다.</p>
        <div data-inbox-accounts></div>
      </section>
      <section class="personal-sheet inbox-review-sheet" data-inbox-reviews aria-label="확인이 필요한 메일" hidden></section>
      <section class="personal-sheet inbox-rule" aria-labelledby="inbox-rule-title">
          <h2 id="inbox-rule-title">메일로 캘린더 자동 등록</h2>
          <p class="inbox-caption">기본은 꺼짐입니다. 켜 두면 서버가 정해진 시간마다 조건에 맞는 메일에서 날짜·시각이 분명한 일정만 등록합니다. 날짜가 모호하거나 이미 지난 일정, 오래된 메일은 등록하지 않습니다.</p>
          <div data-inbox-rule></div>
      </section>
      <dialog class="auto-dialog" aria-labelledby="inbox-dialog-title">
        <form class="personal-form" data-inbox-confirm>
          <h2 id="inbox-dialog-title" tabindex="-1">연결 해제</h2>
          <p data-inbox-confirm-text></p>
          <p class="auto-message" data-inbox-dialog-message role="status"></p>
          <div class="personal-form-actions">
            <button type="button" class="btn" data-inbox-action="close">닫기</button><button type="submit" class="btn primary">연결 해제</button>
          </div>
        </form>
      </dialog>
    </section>`;
  }

  const $=(v,selector)=>v.root.querySelector(selector);
  function note(v,text,error=false,dialog=false) {
    const target=$(v,dialog?'[data-inbox-dialog-message]':'[data-inbox-message]');
    target.textContent=text;
    target.classList.toggle('is-error',error);
  }
  const accountOf=(v,id)=>v.accounts.find(account=>account.id===id);
  const accountName=account=>account?(account.label||account.address):'삭제된 계정';

  function paintFilter(v) {
    const pane=$(v,'[data-inbox-filter]');
    if(v.accounts.length<2){pane.innerHTML='';return;}
    const chip=(id,label)=>`<button type="button" class="inbox-chip" data-inbox-filter-id="${escape(id)}" aria-pressed="${v.filter===id}">${escape(label)}</button>`;
    pane.innerHTML=chip('','전체')+v.accounts.map(account=>chip(account.id,accountName(account))).join('');
  }

  function paintList(v) {
    const pane=$(v,'[data-inbox-list]');
    const errors=$(v,'[data-inbox-errors]');
    errors.innerHTML=v.errors.map(row=>`<li>${escape(accountName(accountOf(v,row.accountId)))}: ${escape(errorText[row.error]||'메일을 불러오지 못했습니다.')} <a class="personal-link" href="#mail?tab=accounts">계정 보기</a></li>`).join('');
    $(v,'[data-inbox-more]').hidden=!v.nextCursor;
    if(!v.loaded){pane.innerHTML='';return;}
    if(!v.accounts.length){
      pane.innerHTML='<p class="personal-empty">연결한 받은편지함 계정이 없습니다. <a class="personal-link" href="#mail?tab=accounts">계정</a>에서 읽을 Gmail 계정을 추가하세요.</p>';
      return;
    }
    if(!v.messages.length){
      pane.innerHTML='<p class="personal-empty">'+(v.errors.length?'불러온 메일이 없습니다. 위의 계정 오류를 확인해 주세요.':'표시할 받은 메일이 없습니다.')+'</p>';
      return;
    }
    // 진입 모션은 목록이 새로 나타날 때만. '더 보기'처럼 이어 그릴 때는 목록 전체를 다시 흐리게 하지 않는다.
    const shown=pane.querySelector('.inbox-list');
    pane.innerHTML='<ul class="personal-list inbox-list'+(shown?'':' is-entering')+'">'+v.messages.map((item,index)=>{
      const open=v.work===item.key;
      const stamp=Date.parse(item.date);
      const link=safeLink(item.link);
      const account=accountOf(v,item.accountId);
      return `<li class="personal-row inbox-row"><div class="personal-row-text">
        <strong class="inbox-subject">${escape(item.subject||'(제목 없음)')}</strong>
        <div class="personal-row-meta inbox-meta"><span class="inbox-from">${escape(item.from||'보낸 사람 미확인')}</span>${v.accounts.length>1?'<span class="inbox-account">'+escape(accountName(account))+'</span>':''}${Number.isFinite(stamp)?'<time datetime="'+escape(new Date(stamp).toISOString())+'">'+escape(formatter.format(stamp))+'</time>':''}</div>
        ${item.snippet?'<p class="inbox-snippet">'+escape(item.snippet)+'</p>':''}
        </div><div class="personal-row-actions"><button type="button" class="btn inbox-open" data-inbox-action="work" data-key="${escape(item.key)}" aria-expanded="${open}" aria-controls="inbox-work-${index}" aria-label="${escape((item.subject||'메일')+' 업무로 만들기')}">업무로 만들기</button>${link?`<a class="btn inbox-open" href="${escape(link)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" aria-label="${escape((item.subject||'메일')+' 원본 메일 열기')}">원본 메일</a>`:''}</div>
        <div class="inbox-work" id="inbox-work-${index}" role="group" aria-label="이 메일로 만들기"${open?'':' hidden'}>${[['task','할 일'],['schedule','일정'],['reply','답장 초안']].map(([kind,text])=>
          `<button type="button" class="btn" data-inbox-action="make" data-kind="${kind}" data-key="${escape(item.key)}">${text}</button>`).join('')}</div></li>`;
    }).join('')+'</ul>';
  }

  // 받은 메일로 할 일·일정·답장 초안을 연다. 여기서는 아무것도 저장하거나 보내지 않는다. 기존 편집창에 채워 보여 주고,
  // 저장은 사용자가 누른다. 메일에 적힌 날짜는 추측해서 넣지 않는다.
  const clip=(value,max)=>String(value).slice(0,max).replace(/[\uD800-\uDBFF]$/,'');
  function toggleWork(v,button) {
    v.work=button.getAttribute('aria-expanded')==='true'?'':button.dataset.key;
    for(const control of v.root.querySelectorAll('[data-inbox-action="work"]')){
      const open=control.dataset.key===v.work,panel=document.getElementById(control.getAttribute('aria-controls'));
      control.setAttribute('aria-expanded',String(open));
      panel.hidden=!open;
      if(open)window.NuriMotion?.arrive(panel);
    }
  }
  function makeDraft(v,key,kind) {
    const item=v.messages.find(row=>row.key===key);
    if(!item)return;
    const subject=item.subject||'(제목 없음)',from=item.from||'보낸 사람 미확인',stamp=Date.parse(item.date);
    const opened=kind==='reply'?
      window.NuriPersonalAutomation?.reviewApprovedDraft('mail',clip(/^re\s*:/i.test(subject)?subject:'Re: '+subject,160),'',null,null,{to:item.address||'',from,snippet:item.snippet||''}):
      window.NuriPersonalWorkspace?.reviewDraft(kind,{title:clip(subject,160),dueOn:'',
        detail:['보낸 사람: '+from,Number.isFinite(stamp)?'받은 시각: '+formatter.format(stamp):'',item.snippet||''].filter(Boolean).join('\n')});
    if(!opened)note(v,'편집창을 열지 못했습니다. 잠시 뒤 다시 눌러 주세요.',true);
  }

  function paintAccounts(v) {
    const pane=$(v,'[data-inbox-accounts]');
    if(!v.loaded){pane.innerHTML='';return;}
    const setup=v.configured===false?'<p class="inbox-callout">Google 연동 앱이 아직 없습니다. <a class="personal-link" href="#connector-workflow">서비스 연결 작업</a>에서 Gmail 또는 Google 캘린더 앱을 먼저 저장하세요.</p>':'';
    if(!v.accounts.length){pane.innerHTML=setup+'<p class="personal-empty">연결된 계정이 없습니다.</p>';return;}
    pane.innerHTML=setup+'<ul class="auto-account-list inbox-accounts">'+v.accounts.map(account=>{
      const ok=account.status==='active';
      return `<li><div><b>${escape(accountName(account))}</b><small>${account.label&&account.label!==account.address?escape(account.address)+' · ':''}<span class="inbox-status" data-ok="${ok}">${escape(statusText[account.status]||'상태 미확인')}</span></small></div>
        <div class="auto-actions">${ok?'':`<a class="btn" href="${endpoint}/oauth">다시 연결</a>`}<button type="button" class="btn" data-inbox-action="disconnect" data-id="${escape(account.id)}">연결 해제</button></div></li>`;
    }).join('')+'</ul>';
  }

  function ruleFor(v,id) {
    return v.rules.find(rule=>rule.accountId===id)||{accountId:id,enabled:false,sender:'',labelId:'',calendarId:'primary',timezone:'Asia/Seoul',durationMinutes:60};
  }

  // 자동 등록하지 않고 남겨 둔 메일(날짜가 모호함·이미 지남·취소 안내 등). 제목·보낸 사람만 글자로 보여 주고 본문은 다루지 않는다.
  // 탭에 건수를 보여 주므로 모든 받은편지함 계정의 것을 한 번에 보여 준다.
  function paintReviews(v) {
    const rows=v.loaded&&Array.isArray(v.reviews)?v.reviews.filter(row=>row&&accountOf(v,row.accountId)):[];
    const pane=$(v,'[data-inbox-reviews]'),count=document.querySelector('[data-mail-reviews]');
    pane.hidden=!rows.length;
    pane.innerHTML=rows.length?reviews(v,rows):'';
    if(count){count.hidden=!rows.length;count.textContent=rows.length?' 확인 '+rows.length:'';}
  }
  function reviews(v,rows) {
    return '<div class="inbox-reviews"><h2>확인이 필요해 등록하지 않은 메일</h2><ul>'+rows.map(row=>{
      const reason=Object.hasOwn(reviewText,row.reason)?reviewText[row.reason]:'',link=safeLink(row.link),start=Date.parse(row.existing?.start);
      const existing=row.existing?.title?'기존 일정: '+row.existing.title+(Number.isFinite(start)?' · '+formatter.format(start):''):'';
      return '<li><b>'+escape(row.subject||'(제목 없음)')+'</b><small>'+escape(row.from||'')+(v.accounts.length>1?' · '+escape(accountName(accountOf(v,row.accountId))):'')+'</small>'+
        (reason?'<small>'+escape(reason)+'</small>':'')+(existing?'<small>'+escape(existing)+'</small>':'')+
        '<div class="inbox-review-actions"><button type="button" class="btn inbox-open" data-inbox-action="resolve" data-account="'+escape(row.accountId)+'" data-message="'+escape(row.messageId)+'" aria-label="'+escape((row.subject||'메일')+' 확인함')+'">확인함</button>'+
        (link?'<a class="personal-link" href="'+escape(link)+'" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" aria-label="'+escape((row.subject||'메일')+' 원본 메일 확인')+'">원본 메일</a>':'')+'</div></li>';
    }).join('')+'</ul></div>';
  }

  // 확인한 메일을 목록과 탭 숫자에서 뺀다. 서버는 기록을 남겨 두므로 같은 메일이 나중에 자동 등록되지 않는다.
  async function resolveReview(v,button) {
    const {account:accountId,message:messageId}=button.dataset;
    const at=[...v.root.querySelectorAll('[data-inbox-action="resolve"]')].indexOf(button);
    v.busy=true;setControls(v);
    try {
      const result=await request(v,null,{action:'resolve-review',accountId,messageId});
      if(!current(v))return;
      v.reviews=Array.isArray(result.reviews)?result.reviews:v.reviews.filter(row=>row.accountId!==accountId||row.messageId!==messageId);
      paintReviews(v);
      note(v,'확인한 메일을 목록에서 뺐습니다.');
    } catch(error) {
      if(current(v))note(v,error.status?error.message:'처리 결과를 확인하지 못했습니다. 다시 조회해 주세요.',true);
    } finally {
      v.busy=false;
      if(current(v)){
        setControls(v);
        const left=v.root.querySelectorAll('[data-inbox-action="resolve"]');
        (left[Math.min(at,left.length-1)]||document.querySelector('[data-mail-link="rules"]'))?.focus({preventScroll:true});
      }
    }
  }

  function paintRule(v) {
    const pane=$(v,'[data-inbox-rule]');
    if(!v.loaded){pane.innerHTML='';return;}
    if(!v.accounts.length){pane.innerHTML='<p class="personal-empty">받은편지함 계정을 먼저 추가하세요.</p>';return;}
    if(!accountOf(v,v.ruleAccount))v.ruleAccount=v.accounts[0].id;
    const rule=ruleFor(v,v.ruleAccount);
    const calendars=Array.isArray(v.calendars)&&v.calendars.length?v.calendars:[{id:'primary',label:'기본 캘린더'}];
    const blocked=!v.calendarConnected;
    pane.innerHTML=`<form class="personal-form inbox-rule-form" data-inbox-rule-form>
      <p class="inbox-rule-state" data-on="${rule.enabled===true}">${rule.enabled?'켜짐 — 조건에 맞는 메일을 서버가 확인합니다.':'꺼짐 — 자동 등록하지 않습니다.'}</p>
      ${blocked?'<p class="inbox-callout">'+(v.calendarExpired?'Google 캘린더 연결이 만료되어 자동 등록을 멈췄습니다. ':'Google 캘린더가 연결되어 있지 않아 켤 수 없습니다. ')+'<a class="personal-link" href="#connector-workflow">서비스 연결 작업</a>에서 Google 캘린더를 '+(v.calendarExpired?'다시':'먼저')+' 연결하세요.</p>':''}
      <label>계정<select name="accountId">${v.accounts.map(account=>option(account.id,accountName(account),v.ruleAccount)).join('')}</select></label>
      <label>허용할 보낸 사람<input name="sender" type="text" inputmode="email" autocomplete="off" maxlength="320" placeholder="예: team@example.com, @example.com" value="${escape(rule.sender||'')}"></label>
      <label>Gmail 라벨 ID (선택)<input name="labelId" type="text" autocomplete="off" maxlength="200" placeholder="예: Label_123" value="${escape(rule.labelId||'')}"></label>
      <div class="inbox-rule-grid">
        <label>캘린더<select name="calendarId">${calendars.map(cal=>option(cal.id,cal.label||cal.id,rule.calendarId||'primary')).join('')}</select></label>
        <label>시간대<select name="timezone">${(Array.isArray(v.timezones)&&v.timezones.length?v.timezones:zones).map(zone=>option(zone,zone,rule.timezone||'Asia/Seoul')).join('')}</select></label>
        <label>일정 길이<select name="durationMinutes">${durations.map(min=>option(min,min+'분',rule.durationMinutes||60)).join('')}</select></label>
      </div>
      <p class="inbox-caption">켜려면 보낸 사람(메일 주소 또는 @도메인, 쉼표로 10개까지)을 하나 이상 입력하세요. 라벨은 선택이며, 켠 시각 이후 받은 메일만 확인합니다.</p>
      <div class="auto-actions">
        ${rule.enabled?'<button type="submit" class="btn" name="intent" value="off">자동 등록 끄기</button><button type="submit" class="btn primary" name="intent" value="on">조건 저장</button>':
          `<button type="submit" class="btn" name="intent" value="off">꺼진 상태로 저장</button><button type="submit" class="btn primary" name="intent" value="on"${blocked?' disabled':''}>자동 등록 켜기</button>`}
      </div>
      <p class="auto-message" data-inbox-rule-message role="status"></p>
    </form>`;
  }

  function setControls(v) {
    const working=v.loading||v.busy;
    $(v,'.personal-inbox').setAttribute('aria-busy',String(working));
    for(const control of v.root.querySelectorAll('[data-inbox-action],[data-inbox-filter-id],[data-inbox-rule-form] :is(button,select,input)')){
      if(control.dataset.inboxAction==='close')continue;
      control.disabled=working||(control.value==='on'&&control.type==='submit'&&!v.calendarConnected);
    }
    const more=$(v,'[data-inbox-action="more"]');
    more.textContent=v.loading&&v.appending?'불러오는 중…':'이전 메일 계속 보기';
  }

  // 다시 그려도 저장하지 않은 자동 등록 조건은 남긴다(다시 조회·계정 필터). 받은편지함 계정을 바꾸거나 저장하면 버린다.
  // 다른 탭으로 떠나는 순간에는 칸을 비우고 personal.js의 보관함(메모리)에 두었다가 같은 계정이 확인된 뒤 되살린다.
  function typedRule(v) {
    const form=$(v,'[data-inbox-rule-form]'),fields=form&&window.NuriPersonalDrafts?.capture(form);
    return fields?.values.length?{account:v.ruleAccount,fields}:null;
  }
  function paint(v) {
    const drafts=window.NuriPersonalDrafts;
    const typed=v.saved?null:drafts?.peek(v.owner,'inbox')??typedRule(v);
    if(v.saved)drafts?.drop('inbox');
    v.saved=false;
    paintFilter(v);paintList(v);paintAccounts(v);paintReviews(v);paintRule(v);
    const form=$(v,'[data-inbox-rule-form]');
    if(form&&typed){
      if(typed.account===v.ruleAccount)drafts.apply(form,typed.fields);
      drafts.drop('inbox');
    }
    setControls(v);
  }

  function absorbAccounts(v,result) {
    if(Array.isArray(result.accounts))v.accounts=result.accounts.filter(a=>a&&typeof a.id==='string');
    if(Array.isArray(result.rules))v.rules=result.rules;
    if(Array.isArray(result.calendars))v.calendars=result.calendars;
    if(Array.isArray(result.timezones))v.timezones=result.timezones.filter(zone=>typeof zone==='string');
    if(typeof result.configured==='boolean')v.configured=result.configured;
    if(Array.isArray(result.reviews))v.reviews=result.reviews;
    if(typeof result.calendarConnected==='boolean')v.calendarConnected=result.calendarConnected;
    if(typeof result.calendarExpired==='boolean')v.calendarExpired=result.calendarExpired;
    if(v.filter&&!accountOf(v,v.filter))v.filter='';
  }

  async function loadAccounts(v,signal) {
    const result=await request(v,{view:'accounts'},null,signal);
    if(!current(v))return false;
    absorbAccounts(v,result);
    return true;
  }

  async function loadInbox(v,{append=false,retained=''}={}) {
    if(!current(v))return;
    v.read?.abort();
    const ticket=new AbortController();
    v.read=ticket;v.loading=true;v.appending=append;
    if(!append)note(v,'받은편지함을 불러오고 있습니다.');
    setControls(v);
    try {
      if(!append&&!(await loadAccounts(v,ticket.signal)))return;
      if(v.read!==ticket)return;
      const query={view:'inbox'};
      if(v.filter)query.accountId=v.filter;
      if(append&&v.nextCursor)query.cursor=v.nextCursor;
      const result=await request(v,query,null,ticket.signal);
      if(!current(v)||v.read!==ticket)return;
      absorbAccounts(v,result);
      const incoming=Array.isArray(result.messages)?result.messages.filter(m=>m&&typeof m.key==='string'):[];
      const base=append?v.messages:[];
      const seen=new Set(base.map(m=>m.key));
      v.messages=[...base,...incoming.filter(m=>!seen.has(m.key)&&seen.add(m.key))];
      v.nextCursor=typeof result.nextCursor==='string'&&result.nextCursor?result.nextCursor:null;
      v.errors=Array.isArray(result.errors)?result.errors:[];
      v.loaded=true;
      note(v,retained);
    } catch(error) {
      if(!current(v)||v.read!==ticket||ticket.signal.aborted)return;
      if(error.status===401||error.status===403){v.loaded=false;v.accounts=[];v.messages=[];}
      note(v,append?'이전 메일을 불러오지 못했습니다. 다시 눌러 주세요.':error.message,true);
    } finally {
      if(v.read===ticket){
        v.read=null;v.loading=false;v.appending=false;
        if(current(v))paint(v);
      }
    }
  }

  async function mutate(v,body,done,dialog=false) {
    if(!current(v)||v.busy||v.loading)return;
    v.busy=true;setControls(v);
    try {
      await request(v,null,body);
      if(!current(v))return;
      if(dialog&&v.dialog.open)v.dialog.close();
      if(body.action==='save-rule')v.saved=true;
      v.busy=false;
      await loadInbox(v,{retained:done});
      return true;
    } catch(error) {
      if(!current(v))return;
      const message=error.status?error.message:'처리 결과를 확인하지 못했습니다. 다시 조회해 주세요.';
      if(dialog)note(v,message,true,true);
      else {const target=$(v,'[data-inbox-rule-message]');if(target){target.textContent=message;target.classList.add('is-error');}}
    } finally {
      v.busy=false;
      if(current(v))setControls(v);
    }
  }

  function saveRule(v,form,intent) {
    const fields=Object.fromEntries(new FormData(form));
    const message=$(v,'[data-inbox-rule-message]');
    const enabled=intent==='on';
    const sender=String(fields.sender||'').trim(),labelId=String(fields.labelId||'').trim();
    const fail=text=>{message.textContent=text;message.classList.add('is-error');};
    if(enabled&&!v.calendarConnected)return fail('Google 캘린더를 먼저 연결해 주세요.');
    const senders=sender.split(/[,;\s]+/).filter(Boolean);
    if(enabled&&!senders.length)return fail('자동 등록을 켜려면 보낸 사람을 하나 이상 입력해 주세요.');
    if(senders.length>10||senders.some(item=>!/^(?:@[a-z0-9-]+(?:\.[a-z0-9-]+)+|[a-z0-9._%+'-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i.test(item)))return fail('보낸 사람은 name@example.com 또는 @example.com 형식으로 10개까지 입력해 주세요.');
    if(labelId&&!/^[\w-]{1,100}$/.test(labelId))return fail('Gmail 라벨 ID를 확인해 주세요.');
    void mutate(v,{action:'save-rule',accountId:fields.accountId,enabled,sender,labelId,calendarId:fields.calendarId,timezone:fields.timezone,durationMinutes:Number(fields.durationMinutes)},
      enabled?'자동 등록 규칙을 저장했습니다.':'자동 등록을 끈 상태로 저장했습니다.').then(ok=>{
      if(ok&&current(v))$(v,'[data-inbox-rule-form] [name="accountId"]')?.focus({preventScroll:true});
    });
  }

  function bind(v) {
    v.root.addEventListener('click',event=>{
      const filter=event.target.closest('[data-inbox-filter-id]');
      if(filter){
        if(v.busy)return;
        v.filter=filter.dataset.inboxFilterId;
        v.nextCursor=null;
        paintFilter(v);
        v.root.querySelector(`[data-inbox-filter-id="${CSS.escape(v.filter)}"]`)?.focus({preventScroll:true});
        return void loadInbox(v);
      }
      const add=event.target.closest('[data-inbox-add],.inbox-accounts a.btn');
      if(add&&v.configured===false&&add.matches('[data-inbox-add]')){event.preventDefault();note(v,'Google 연동 앱을 먼저 저장해 주세요. 서비스 연결 작업에서 Gmail 또는 Google 캘린더 앱을 설정할 수 있습니다.',true);return;}
      if(add&&(v.busy||v.loading)){event.preventDefault();return;}
      const button=event.target.closest('[data-inbox-action]');
      if(!button||!current(v))return;
      const action=button.dataset.inboxAction;
      if(action==='close')return v.dialog.close();
      if(v.busy||v.loading)return;
      if(action==='refresh')return void loadInbox(v);
      if(action==='work')return toggleWork(v,button);
      if(action==='make')return makeDraft(v,button.dataset.key,button.dataset.kind);
      if(action==='more')return void loadInbox(v,{append:true});
      if(action==='resolve')return void resolveReview(v,button);
      if(action==='disconnect'){
        const account=accountOf(v,button.dataset.id);
        if(!account)return;
        v.target=account.id;v.invoker=button.dataset.id;
        $(v,'[data-inbox-confirm-text]').textContent=accountName(account)+' 받은편지함 연결을 해제할까요? 이 계정의 자동 등록 규칙도 더 이상 실행되지 않습니다.';
        note(v,'',false,true);
        v.dialog.showModal();
        $(v,'#inbox-dialog-title').focus();
      }
    });
    v.root.addEventListener('change',event=>{
      if(event.target.matches('[data-inbox-rule-form] [name="accountId"]')){
        v.ruleAccount=event.target.value;paintRule(v);setControls(v);
        $(v,'[data-inbox-rule-form] [name="accountId"]')?.focus({preventScroll:true});
      }
    });
    v.root.addEventListener('submit',event=>{
      if(event.target.matches('[data-inbox-confirm]')){
        event.preventDefault();
        if(v.target)void mutate(v,{action:'disconnect',accountId:v.target},'연결을 해제했습니다.',true).then(ok=>{
          if(ok&&current(v))$(v,'[data-inbox-action="refresh"]')?.focus({preventScroll:true});
        });
        return;
      }
      if(event.target.matches('[data-inbox-rule-form]')){
        event.preventDefault();
        if(v.busy||v.loading)return;
        saveRule(v,event.target,event.submitter?.value||'off');
      }
    });
    v.dialog.addEventListener('cancel',event=>{if(v.busy)event.preventDefault();});
  }

  function oauthNotice() {
    const url=new URL(location.href),value=url.searchParams.get('mailInbox'),reason=url.searchParams.get('reason');
    if(!['connected','failed','cancelled','login'].includes(value))return '';
    url.searchParams.delete('mailInbox');url.searchParams.delete('reason');
    history.replaceState(history.state,'',url.href);
    if(value!=='connected')window.NuriPersonalMail?.show('accounts');
    if(value==='connected')return '받은편지함 계정을 연결했습니다. 같은 계정을 다시 연결하면 기존 연결이 갱신됩니다.';
    if(value==='cancelled')return '받은편지함 연결을 취소했습니다.';
    return reason==='app'?'Google 연동 앱을 먼저 저장해야 계정을 추가할 수 있습니다. 서비스 연결 작업에서 Gmail 또는 Google 캘린더 앱을 설정해 주세요.':'받은편지함 연결을 완료하지 못했습니다. 다시 시도해 주세요.';
  }

  function mount() {
    const root=document.getElementById('personal-inbox-root'),owner=window.NuriPersonalAccount;
    if(!root||!owner)return;
    if(view&&view.root===root&&view.owner===owner){
      if(view.stale&&!view.busy){view.stale=false;void loadInbox(view);}
      return;
    }
    if(view){view.read?.abort();view=null;}
    const v={root,owner,accounts:[],rules:[],calendars:null,timezones:null,configured:true,reviews:[],messages:[],errors:[],nextCursor:null,filter:'',work:'',ruleAccount:'',calendarConnected:false,loaded:false,loading:false,busy:false,read:null};
    view=v;
    root.innerHTML=layout();
    v.dialog=root.querySelector('dialog');
    bind(v);
    void loadInbox(v,{retained:oauthNotice()});
  }

  function suspend() {
    if(!view)return;
    const typed=typedRule(view);
    if(typed){
      window.NuriPersonalDrafts.keep(view.owner,'inbox',typed);
      $(view,'[data-inbox-rule-form]').reset();
    }
    view.read?.abort();view.read=null;view.loading=false;view.stale=true;
  }
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')suspend();});
  window.NuriPersonalInbox={mount,suspend};
})();
