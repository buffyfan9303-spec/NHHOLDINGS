'use strict';

(() => {
  const el = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
  // 실제 화면·창·날짜 선택이 바뀐 순간에만 쓰는 부드러운 진입(opacity+작은 translate). 재검증·재렌더에서는 호출하지 않는다.
  const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const arriveRuns = new WeakMap();
  const arrive = (target) => {
    if(motionQuery?.matches)return;
    for(const node of [target].flat()){
      if(!node||node.hidden)continue;
      arriveRuns.get(node)?.cancel?.();
      arriveRuns.delete(node);
      node.classList?.remove('motion-arrive');
      if(typeof node.animate==='function'){
        const run=node.animate([{opacity:.82,transform:'translateY(5px)'},{opacity:1,transform:'none'}],
          {duration:200,easing:'cubic-bezier(.23,1,.32,1)'});
        arriveRuns.set(node,run);
        run.onfinish=run.oncancel=()=>{if(arriveRuns.get(node)===run)arriveRuns.delete(node);};
      } else {
        requestAnimationFrame(()=>{if(!node.hidden)node.classList?.add('motion-arrive');});
        node.addEventListener?.('animationend',()=>node.classList?.remove('motion-arrive'),{once:true});
      }
    }
  };
  window.NuriMotion = {arrive};
  // 탭을 떠났다 돌아올 때 쓰던 글을 되살리는 공용 보관함. 화면은 떠나는 즉시 가려지고 비워지며, 입력값만 이 문서의
  // 메모리(변수)에 소유자 ID와 함께 남는다. 저장소·디스크·주소에는 쓰지 않는다.
  // peek은 지금 확인된 계정(NuriPersonalAccount)이 보관한 소유자와 같을 때만 값을 준다. 다른 계정으로 확인되거나
  // 로그아웃·세션 만료(401/403)면 clear로 즉시 버린다. 비밀번호·키·토큰·파일·읽기 전용 칸은 capture가 읽지 않는다.
  //   suspend: keep(owner,'모듈이름',{...,fields:capture(root)})   복원: peek(owner,'모듈이름') → apply(root,fields) → drop('모듈이름')
  const drafts = (() => {
    const secretName = /pass(word|code|phrase)?|secret|token|api.?key|credential/i;
    const skipTypes = new Set(['password','hidden','file','submit','button','reset','image']);
    let holder = null, place = null;
    const kept = new Map();
    const safe = field => !skipTypes.has(field.type) && !field.readOnly &&
      !secretName.test((field.name||'')+' '+(field.id||'')) && !/password|one-time-code|cc-/.test(field.autocomplete||'');
    const toggles = field => field.type==='checkbox'||field.type==='radio';
    const changed = field => toggles(field) ? field.checked!==field.defaultChecked
      : field.options ? [...field.options].some(option=>option.selected!==option.defaultSelected)&&
        field.selectedIndex!==Math.max(0,[...field.options].findIndex(option=>option.defaultSelected))
      : field.value!==field.defaultValue;
    // 다시 그린 화면에서도 같은 칸을 찾도록 id, 없으면 폼 표시(data-*)·이름·순서로 이름표를 만든다.
    function labelled(root) {
      const seen = new Map(), result = new Map();
      for(const field of root.querySelectorAll('input,textarea,select')){
        if(!safe(field))continue;
        const form = field.closest('form');
        const scope = form ? form.id||[...form.attributes].filter(({name})=>name.startsWith('data-')&&name!=='data-draft-version').map(({name,value})=>name+'='+value).join(' ') : '';
        let key = field.id&&!form?.dataset.form ? '#'+field.id : scope+'|'+field.name+'|'+(toggles(field)?field.value:'');
        const count = seen.get(key)||0;
        seen.set(key,count+1);
        if(count)key += '|'+count;
        result.set(key,field);
      }
      return result;
    }
    function folds(root) {
      const seen = new Map();
      return [...root.querySelectorAll('details')].map(node=>{
        const label = node.querySelector(':scope>summary')?.textContent.replace(/[\d\s()]+/g,'')||'', count = seen.get(label)||0;
        seen.set(label,count+1);
        return [label+'|'+count,node];
      });
    }
    function capture(root) {
      const values = [];
      let focus = null;
      for(const [key,field] of labelled(root)){
        if(changed(field))values.push(toggles(field)?{key,checked:field.checked}:{key,value:field.value});
        if(field===document.activeElement){
          focus = {key};
          try{focus.start=field.selectionStart;focus.end=field.selectionEnd;}catch{}
          focus.top = field.scrollTop;
        }
      }
      return {values,focus,open:folds(root).filter(([,node])=>node.open).map(([label])=>label)};
    }
    function apply(root,snapshot) {
      if(!snapshot)return 0;
      const fields = labelled(root);
      let count = 0;
      for(const {key,value,checked} of snapshot.values){
        const field = fields.get(key);
        if(!field)continue;
        if(checked!==undefined)field.checked = checked;
        else if(!field.options||[...field.options].some(option=>option.value===value))field.value = value;
        else continue;
        count++;
      }
      for(const [label,node] of folds(root))if(snapshot.open.includes(label))node.open = true;
      focusField(root,fields.get(snapshot.focus?.key),snapshot.focus);
      return count;
    }
    // 돌아온 뒤 사용자가 이미 누르거나 입력했으면(place 없음) 포커스를 뺏지 않는다.
    function focusField(root,field,cursor) {
      const {start,end,top} = cursor||{}, active = document.activeElement;
      if(!field||!place||active&&active!==document.body&&!root.contains(active))return;
      field.focus({preventScroll:true});
      try{if(typeof start==='number')field.setSelectionRange(start,end);}catch{}
      if(top)field.scrollTop = top;
    }
    function clear() {holder=null;place=null;kept.clear();}
    return {
      capture, apply, clear, focus:focusField,
      keep(owner,name,value) {
        if(!owner||window.NuriPersonalAccount&&window.NuriPersonalAccount!==owner)return;
        if(holder!==owner)clear();
        holder = owner;
        kept.set(name,value);
      },
      peek(owner,name) {
        return owner&&owner===holder&&owner===window.NuriPersonalAccount?kept.get(name)??null:null;
      },
      drop(name) {kept.delete(name);},
      // 편집창처럼 화면 위에 뜨는 입력은 그 메뉴가 보일 때만 되살린다. 아니면 보관한 채 다음 진입을 기다린다.
      here(name) {return location.pathname==='/personal'&&location.hash.slice(1).split('?')[0]===name;},
      // 계정이 확인된 직후 부른다. 보관한 소유자와 다르면 남김없이 버린다.
      confirm(owner) {if(holder&&holder!==owner)clear();},
      mark(owner) {
        if(!owner||typeof window.scrollY!=='number')return;
        if(holder&&holder!==owner)clear();
        holder = owner;
        place = {hash:location.hash,top:window.scrollY};
      },
      // 비동기 화면이 다 그려진 뒤 떠나기 전 위치로 맞춘다. 사용자가 먼저 움직이면(아래 이벤트) 그만둔다.
      settle() {
        if(!place||holder!==window.NuriPersonalAccount)return;
        if(place.hash!==location.hash){place=null;return;}
        if(Math.abs(window.scrollY-place.top)>1)window.scrollTo({top:place.top,behavior:'instant'});
      },
      release() {if(window.NuriPersonalAccount)place=null;},
    };
  })();
  window.NuriPersonalDrafts = drafts;
  for(const type of ['wheel','touchstart','pointerdown','keydown'])window.addEventListener(type,drafts.release,{passive:true,capture:true});
  const names = {home:'오늘의 업무', tasks:'할 일', schedule:'일정', workbench:'업무 작업대', notes:'메모', links:'바로가기', search:'업무 검색', sites:'내 웹사이트', create:'원클릭 만들기', 'website-guide':'구매·연결 가이드', social:'내 SNS', mail:'메일', files:'비공개 저장소', revenue:'수익 대시보드', 'getting-started':'가이드', 'guide-connections':'가이드', 'guide-help':'가이드', 'stock-program':'자동 주식 프로그램', 'connector-workflow':'서비스 연결 작업'};
  const guideViews = new Set(['getting-started','guide-connections','guide-help']);
  const guideTabs = [...document.querySelectorAll('[data-guide-link]')];
  const guidePanels = [...document.querySelectorAll('[data-guide-panel]')];
  // 메일 화면의 보기 네 가지. #mail은 받은 메일이고 나머지는 #mail?tab=…로 바로 열 수 있다. 모르는 값은 받은 메일로 연다.
  const mailScreen = el('personal-mail'), mailLinks = [...document.querySelectorAll('[data-mail-link]')];
  function paintMailTab() {
    const asked = new URLSearchParams(location.hash.split('?')[1]).get('tab');
    const tab = ['send','rules','accounts'].includes(asked)?asked:'in';
    mailScreen.dataset.mailTab = tab;
    for(const link of mailLinks)link.setAttribute('aria-current',link.dataset.mailLink===tab?'page':'false');
  }
  window.NuriPersonalMail = {show(tab) {
    const url = new URL(location.href);
    if(url.hash.split('?')[0]!=='#mail')return;
    url.hash = '#mail'+(tab==='in'?'':'?tab='+tab);
    history.replaceState(history.state,'',url.href);
    paintMailTab();
  }};
  const kinds = {tasks:'task', schedule:'schedule', notes:'note', links:'link'};
  const dayFormatter = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'});
  const dateFormatter = new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'long',day:'numeric',weekday:'long'});
  const day = () => dayFormatter.format(new Date());
  const timeFormatter=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  let projects = [], items = [], agenda = [], view = '', currentItem = null, editorKind = null, accountId = null, ready = false, saving = false;
  let checkNumber = 0, activeCheck = null, suspendedEditor = null, editRevision = 0, openAssistant = new URLSearchParams(location.search).has('ai');
  const editor = el('personal-editor');
  const form = el('personal-form');
  const tabs = [...document.querySelectorAll('[data-personal-link]')];
  const sectionLinks = [...document.querySelectorAll('[data-personal-section]')];
  const contextMenus = [...document.querySelectorAll('[data-personal-context]')];
  const sectionByView = new Map(contextMenus.flatMap(menu =>
    [...menu.querySelectorAll('[data-personal-link]')].map(link => [link.dataset.personalLink, menu.dataset.personalContext])));
  const screens = [...document.querySelectorAll('[data-personal-view]')];
  const more = el('personal-more'), menu = el('personal-menu'), menuLinks = el('personal-menu-links');
  const taskFilters = el('personal-task-filters'), week = el('personal-week'), searchForm = el('personal-search-form');
  const scheduleModes = el('personal-schedule-modes');
  let taskState = 'all', scheduleMode = 'week', selectedDay = null, weekRead = null, weekAgenda = null;
  const quickSections = new Set(['home','tasks','workbench','connector-workflow']);

  more.addEventListener('click', () => {
    const groups = [...document.querySelectorAll('.personal-nav [data-menu-group]')].map(group => {
      const copy = group.cloneNode(true);
      for (const link of copy.querySelectorAll('[data-personal-section]')) {
        if (quickSections.has(link.dataset.personalSection)) link.remove();
      }
      return copy;
    });
    menuLinks.replaceChildren(...groups);
    menu.inert = false;
    menu.showModal();
    more.setAttribute('aria-expanded','true');
  });
  function dismissMenu() {
    menu.close();
    more.focus({preventScroll:true});
  }
  el('personal-menu-close').addEventListener('click',dismissMenu);
  menu.addEventListener('cancel',event=>{event.preventDefault();dismissMenu();});
  menu.addEventListener('close', () => {
    // 닫히는 전환이 끝나기 전에는 화면에 남아 있어도 누르거나 포커스할 수 없다.
    menu.inert = !menu.open;
    more.setAttribute('aria-expanded',String(menu.open));
  });
  menuLinks.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    menu.close();
    if (link.hash === location.hash) el('personal-title').focus({preventScroll:true});
  });
  window.matchMedia?.('(max-width:680px)').addEventListener('change', event => {
    if (!event.matches && menu.open) menu.close();
  });

  const dateOrder = (a,b) => (a.dueOn||'9999').localeCompare(b.dueOn||'9999') ||
    (a.dueTime||'').localeCompare(b.dueTime||'') || a.createdAt.localeCompare(b.createdAt);
  const recent = (a,b) => b.updatedAt.localeCompare(a.updatedAt);
  const safeLink = value => {
    try {
      const url = new URL(value);
      return url.protocol==='https:'&&!url.username&&!url.password?url.href:'';
    } catch {return '';}
  };

  async function api(body,signal) {
    const response = await fetch('/api/personal', body===undefined?{cache:'no-store',signal}:{
      method:'POST',headers:{'Content-Type':'application/json','X-Personal-Account':accountId},body:JSON.stringify(body),
    });
    signal?.throwIfAborted();
    if(response.status===401||response.status===403) {
      forget();
      location.assign(response.status===401?'/login':'/access-pending');
      throw Error('로그인을 확인해 주세요.');
    }
    const result = await response.json();
    if(!response.ok) throw Error(result.error||'내 업무를 처리하지 못했습니다.');
    return result;
  }

  const projectName = id => projects.find(project=>project.id===id)?.name ?? '';
  function projectChoices(field,selected,empty,label) {
    const unknown=selected&&!projectName(selected);
    field.innerHTML='<option value="">'+empty+'</option>'+projects.map(project=>
      '<option value="'+esc(project.id)+'">'+esc(project.name)+'</option>').join('')+
      (unknown?'<option value="'+esc(selected)+'">삭제된 프로젝트</option>':'');
    field.value=selected||'';
    field.hidden=el(label).hidden=!projects.length&&!unknown;
  }
  function syncProjects(value) {
    if (!ready||!Array.isArray(value))return;
    projects=value;
    const filter=searchForm.elements?.projectId;
    if(filter)projectChoices(filter,projectName(filter.value)?filter.value:'','모든 프로젝트','personal-search-project-label');
    if(editor.open){
      const field=form.elements.projectId;
      projectChoices(field,field.value,'연결 안 함','personal-item-project-label');
    }
    if(view==='search')paintSearch();
  }

  const description = item => item.dueOn?
    '<time datetime="'+esc(item.dueOn)+'">'+esc(item.dueOn.replaceAll('-','.'))+'</time>'+
    (item.dueTime?' <span class="personal-time">'+esc(item.dueTime)+'</span>':'')
    :'';
  const button = (label,action,item) => '<button type="button" class="personal-action" data-personal-action="'+
    action+'" data-item="'+item.id+'">'+label+'</button>';

  function list(rows, blank, compact=false) {
    if(!rows.length) return '<p class="personal-empty">'+blank+'</p>';
    return '<ul class="personal-list">'+rows.map(item => {
      if(item===removed?.item)return '<li class="personal-row is-removed" data-removed><div class="personal-row-text"><span>‘'+esc(item.title)+'’ 삭제함</span>'+
        (removed.error?'<p class="personal-late">'+esc(removed.error)+'</p>':'')+'</div><div class="personal-row-actions"><button type="button" class="personal-action" data-personal-undo aria-label="'+esc('‘'+item.title+'’ 삭제 되돌리기')+'">되돌리기</button></div></li>';
      const isTask = item.kind==='task';
      const link = item.kind==='link'?safeLink(item.detail):'';
      const automation=item.kind==='mail'||item.kind==='social';
      const primary = automation?'<a href="#'+item.kind+'">'+esc(item.title)+'</a>':
        link?'<a href="'+esc(link)+'" target="_blank" rel="noopener noreferrer">'+esc(item.title)+'</a>':esc(item.title);
      const details = !compact&&item.kind!=='link'&&item.detail?'<p>'+esc(item.detail)+'</p>':'';
      const controls = compact?'':button('편집','edit',item)+button('삭제','remove',item);
      const toggle = isTask?
        '<button type="button" class="personal-checkbox" aria-pressed="'+item.done+'" aria-label="'+esc(item.title+' 완료')+
        '" data-personal-action="toggle" data-item="'+item.id+'"><span aria-hidden="true">'+(item.done?'✓':'')+'</span></button>':'';
      const late = !item.done&&item.dueOn&&item.dueOn<day()&&isTask?' <span class="personal-late">기한 지남</span>':'';
      return '<li class="personal-row'+(item.done?' is-done':'')+'">'+toggle+'<div class="personal-row-text"><strong>'+
        primary+'</strong>'+details+'<div class="personal-row-meta">'+description(item)+late+(projectName(item.projectId)?' <span>'+esc(projectName(item.projectId))+'</span>':'')+(item.focusOn&&item.kind!=='focus'?' <span>집중 '+esc(item.focusOn.replaceAll('-','.'))+(item.focusTime?' '+esc(item.focusTime):'')+'</span>':'')+'</div></div>'+
        (controls?'<div class="personal-row-actions">'+controls+'</div>':'')+'</li>';
    }).join('')+'</ul>';
  }
  // 일부만 보일 때 나머지가 몇 건인지와 볼 곳을 알린다.
  const moreRows = (count,where) => count>0?'<p class="personal-more-rows">'+count+'건 더 있음 · '+where+'에서 볼 수 있습니다.</p>':'';

  const labelDay = new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'short',day:'numeric'});
  const weekDays = ['월','화','수','목','금','토','일'];
  const dateAt = date => new Date(date+'T00:00:00+09:00');
  const addDays = (date,offset) => dayFormatter.format(+dateAt(date)+offset*86400000);
  const monday = date => addDays(date,-((new Date(date+'T00:00:00Z').getUTCDay()+6)%7));
  const planLabel = {task:'마감',schedule:'일정',focus:'집중',social:'SNS 예약',mail:'메일 예약'};
  const itemLabel = {task:'할 일',schedule:'일정',note:'메모',link:'바로가기'};
  const weekParts = current => Array.from({length:7},(_,index)=>addDays(monday(current),index));

  function automatedEvents(events) {
    return events.filter(event=>['social','mail'].includes(event.kind)&&Number.isFinite(Date.parse(event.scheduledAt))).map(event=>({
      ...event,dueOn:dayFormatter.format(new Date(event.scheduledAt)),
      dueTime:timeFormatter.format(new Date(event.scheduledAt)),createdAt:event.scheduledAt,done:false,
    }));
  }

  function plannedItems(events) {
    const scheduled=items.filter(item=>item.kind==='schedule'||item.kind==='task'&&!item.done&&item.dueOn);
    const focus=items.filter(item=>item.kind==='task'&&!item.done&&item.focusOn).map(item=>({
      ...item,kind:'focus',dueOn:item.focusOn,dueTime:item.focusTime,
    }));
    return [...scheduled,...focus,...automatedEvents(events)].sort(dateOrder);
  }

  function recordTitle(item) {
    const title=esc(item.title);
    if(item.id&&['task','schedule','note','link','focus'].includes(item.kind))
      return '<button class="personal-action personal-record-open" type="button" data-open-record="'+esc(item.id)+'">'+title+'</button>';
    if(item.kind==='social'||item.kind==='mail')
      return '<a class="personal-link" href="#'+item.kind+'">'+title+'</a>';
    return title;
  }

  function paintWeek() {
    if(!ready||view!=='schedule'||scheduleMode!=='week')return;
    selectedDay??=day();
    const dates=weekParts(selectedDay), start=dates[0];
    const planned=plannedItems(weekAgenda?.start===start?weekAgenda.events:agenda);
    el('personal-week-title').textContent=labelDay.format(dateAt(start))+' – '+labelDay.format(dateAt(dates[6]));
    el('personal-day-heading').textContent=dateFormatter.format(dateAt(selectedDay));
    const days=el('personal-week-days');
    const focused=days.contains(document.activeElement)?document.activeElement.dataset.planDay:null;
    days.innerHTML=dates.map((date,index)=>{
      const count=planned.filter(row=>row.dueOn===date).length;
      return '<button class="btn" type="button" data-plan-day="'+date+'" aria-pressed="'+(selectedDay===date)+'"'+
        (date===day()?' aria-current="date"':'')+' aria-label="'+esc(dateFormatter.format(dateAt(date))+', '+count+'건')+'"><small>'+
        weekDays[index]+'</small><strong>'+Number(date.slice(-2))+'</strong><span>'+(count||'')+'</span></button>';
    }).join('');
    if(focused)Array.from(days.children).find(button=>button.dataset.planDay===focused)?.focus({preventScroll:true});
    const rows=planned.filter(row=>row.dueOn===selectedDay);
    el('personal-day-events').innerHTML=rows.length?'<ul class="personal-plan-results">'+rows.map(row=>
      '<li><span>'+esc(row.dueTime||planLabel[row.kind])+'</span><div>'+recordTitle(row)+(row.dueTime?
        '<small>'+esc(planLabel[row.kind])+'</small>':'')+
      (projectName(row.projectId)?'<small>'+esc(projectName(row.projectId))+'</small>':'')+
      (row.kind==='schedule'?calendarAction(row):'')+'</div></li>').join('')+'</ul>':
      '<p class="personal-empty">이날 예정된 업무가 없습니다.</p>';
    week.querySelector('[data-week-action="export"]').disabled=!items.some(item=>item.kind==='schedule'&&dates.includes(item.dueOn));
  }

  async function loadWeek() {
    if(!ready||view!=='schedule'||scheduleMode!=='week')return;
    const start=monday(selectedDay??day()), owner=accountId;
    if(weekRead?.start===start)return;
    weekRead?.controller.abort();
    weekRead=null;
    if(weekAgenda?.start===start)return;
    const request={start,controller:new AbortController()};
    weekRead=request;
    const note=el('personal-week-status');
    note.textContent='예약을 불러오는 중입니다.';
    try {
      const response=await fetch('/api/personal?week='+encodeURIComponent(start),{
        cache:'no-store',signal:request.controller.signal,headers:{'X-Personal-Account':owner},
      });
      if(!response.ok)throw Error();
      const result=await response.json();
      if(weekRead!==request||!ready||owner!==accountId)return;
      if(!Array.isArray(result.agenda))throw Error();
      weekAgenda={start,events:result.agenda};
      note.textContent='';
      paintWeek();
    } catch {
      if(weekRead===request)note.textContent='SNS·메일 예약을 조회하지 못했습니다. 이번 주 또는 다른 주를 선택해 다시 조회하세요.';
    } finally {
      if(weekRead===request)weekRead=null;
    }
  }

  const searchText = value => String(value??'').normalize('NFKC').toLocaleLowerCase('ko');
  // 프로젝트 기억·승인함 검색. 서버가 로그인한 계정의 작업대 문서에서만 찾고, 임베딩이나 외부 AI 호출은 쓰지 않는다.
  // 입력이 바뀌거나 계정·화면이 달라진 뒤 도착한 응답은 버린다.
  const memoryLabels={memory:'프로젝트 기억',preset:'프리셋',source:'자료 출처',decision:'승인함'};
  let memoryTicket=0,memoryTimer=0;
  function clearMemorySearch(){
    memoryTicket++;
    if(memoryTimer){clearTimeout(memoryTimer);memoryTimer=0;}
    el('personal-search-memory')?.replaceChildren();
  }
  function paintMemorySearch(terms,kind,project){
    const target=el('personal-search-memory');
    if(!target)return;
    clearMemorySearch();
    if(!terms.length||!['all','memory','approval'].includes(kind))return;
    const ticket=memoryTicket,account=accountId;
    const note=text=>{target.innerHTML='<p class="personal-message" role="status">'+esc(text)+'</p>';};
    memoryTimer=setTimeout(async()=>{
      let rows=null;
      try{
        const query=new URLSearchParams({view:'search',q:terms.join(' ')});
        if(project)query.set('project',project);
        const response=await fetch('/api/personal/workbench?'+query,{cache:'no-store',credentials:'same-origin',headers:{'X-Personal-Account':account}});
        const result=await response.json().catch(()=>null);
        if(response.ok&&Array.isArray(result?.results))rows=result.results;
      }catch{}
      if(ticket!==memoryTicket||account!==accountId||view!=='search')return;
      if(!rows){note('프로젝트 기억과 승인함은 검색하지 못했습니다. 잠시 후 다시 검색해 주세요.');return;}
      const shown=rows.filter(row=>row&&typeof row.id==='string'&&(kind==='all'||(kind==='approval')===(row.type==='decision')));
      if(!shown.length){
        if(kind==='all')target.replaceChildren();
        else note(kind==='approval'?'일치하는 승인함 초안이 없습니다.':'일치하는 프로젝트 기억이 없습니다.');
        return;
      }
      target.innerHTML='<h3 class="personal-search-heading">프로젝트 기억·승인함 '+shown.length+'건</h3><ul class="personal-plan-results">'+shown.map(row=>{
        const href=row.type==='decision'?'/personal?review='+encodeURIComponent(row.id)+'#workbench'
          :'/personal#workbench?'+new URLSearchParams({pane:'projects',project:row.projectId||''});
        return '<li><span>'+esc(memoryLabels[row.type]||'기록')+'</span><div><a class="personal-link" href="'+esc(href)+'">'+esc(row.title)+'</a>'+
          '<small>'+esc([row.type==='memory'?'':row.project,row.excerpt].filter(Boolean).join(' · '))+'</small></div></li>';
      }).join('')+'</ul>';
    },250);
  }

  function paintSearch() {
    if(!ready||view!=='search')return;
    const terms=searchText(searchForm.elements.query.value).trim().split(/\s+/).filter(Boolean);
    const kind=searchForm.elements.kind.value;
    const project=searchForm.elements.projectId.value;
    paintMemorySearch(terms,kind,project);
    if(kind==='memory'||kind==='approval'){
      el('personal-search-status').textContent=terms.length?'':'찾을 낱말을 입력하면 '+(kind==='memory'?'프로젝트 기억·프리셋·자료 출처':'승인함 초안')+'에서 찾습니다.';
      el('personal-search-results').replaceChildren();
      return;
    }
    const available=items.filter(item=>(kind==='all'||item.kind===kind)&&(!project||item.projectId===project));
    const matches=available.filter(item=>{
      if(!terms.length)return true;
      const source=searchText(item.title+' '+item.detail+' '+projectName(item.projectId));
      return terms.every(term=>source.includes(term));
    }).sort(recent);
    el('personal-search-status').textContent=matches.length?
      (terms.length?'검색 결과 ':'저장한 항목 ')+matches.length+'건'+(matches.length>30?' · 최근 수정한 30건만 보입니다. '+(matches.length-30)+'건 더 있음 — 낱말이나 종류로 좁혀 보세요.':''):
      terms.length?'일치하는 업무가 없습니다.':'저장한 항목이 없습니다.';
    el('personal-search-results').innerHTML=matches.length?'<ul class="personal-plan-results">'+
      matches.slice(0,30).map(item=>'<li><span>'+esc(itemLabel[item.kind])+'</span><div>'+recordTitle(item)+
        (item.dueOn||projectName(item.projectId)?'<small>'+description(item)+' '+esc(projectName(item.projectId))+'</small>':'')+'</div></li>').join('')+'</ul>':'';
  }

  const calendarText = value => String(value).replaceAll('\\','\\\\').replace(/\r\n|\r|\n/g,'\\n')
    .replaceAll(';','\\;').replaceAll(',','\\,');
  const calendarStamp = value => new Date(value).toISOString().replace(/[-:]|\.\d{3}/g,'');
  function calendarFold(line) {
    const bytes=new TextEncoder();
    let result='',size=0;
    for(const char of line){
      const count=bytes.encode(char).length;
      if(size+count>75){result+='\r\n ';size=1;}
      result+=char;size+=count;
    }
    return result;
  }
  // 승인해서 Google에 이미 등록한 일정(itemId → 링크). 못 읽으면 비워 두고 지금처럼 ‘추가’ 링크를 보인다.
  let calendarLinks = new Map(), calendarLinksRead = null;
  async function loadCalendarLinks() {
    if(!ready||!accountId||view!=='schedule')return;
    calendarLinksRead?.abort();
    const owner = accountId, read = calendarLinksRead = new AbortController();
    try {
      const response = await fetch('/api/personal/connectors?view=calendar-links',{cache:'no-store',signal:read.signal,headers:{'X-Personal-Account':owner}});
      const result = response.ok ? await response.json() : null;
      if(calendarLinksRead!==read||read.signal.aborted||owner!==accountId||!ready)return;
      const had = calendarLinks.size;
      calendarLinks = new Map((Array.isArray(result?.links)?result.links:[]).filter(row=>typeof row?.itemId==='string').map(row=>[row.itemId,row.link]));
      if(had||calendarLinks.size)paintWeek();
    } catch {} finally {if(calendarLinksRead===read)calendarLinksRead=null;}
  }
  function clearCalendarLinks() {calendarLinksRead?.abort();calendarLinksRead=null;calendarLinks=new Map();}
  function calendarAction(item) {
    if(calendarLinks.has(item.id)){
      const link = safeLink(calendarLinks.get(item.id));
      return link&&/^(www|calendar)\.google\.com$/.test(new URL(link).hostname)?'<a class="personal-calendar-link" href="'+esc(link)+
        '" target="_blank" rel="noopener noreferrer" aria-label="'+esc(item.title+' Google Calendar에서 열기')+'">Google Calendar에서 열기</a>':
        '<small>Google Calendar에 등록됨</small>';
    }
    const base = 'https://calendar.google.com/calendar/render';
    const start = item.dueTime ? calendarStamp(item.dueOn+'T'+item.dueTime+':00+09:00') : item.dueOn.replaceAll('-','');
    // The workspace stores a start time. Calendar drafts use a 30-minute default.
    const end = item.dueTime ? calendarStamp(Date.parse(item.dueOn+'T'+item.dueTime+':00+09:00')+30*60000) :
      addDays(item.dueOn,1).replaceAll('-','');
    const query = new URLSearchParams({action:'TEMPLATE',text:item.title,dates:start+'/'+end,ctz:'Asia/Seoul'});
    return '<a class="personal-calendar-link" href="'+esc(base+'?'+query)+
      '" target="_blank" rel="noopener noreferrer" aria-label="'+esc(item.title+' Google Calendar에 추가')+'">Google Calendar에 추가</a>';
  }
  // 캘린더 연동(Google 상태 · iPhone 읽기 전용 구독). 비밀번호는 생성 응답에서만 받아 입력란에 두고,
  // 화면을 떠나거나 닫거나 계정·가시성이 바뀌면 지운다. 주소(URL)에는 비밀이 없다.
  const feedPanel = el('personal-calendar-connect'), feedFields = ['personal-feed-url','personal-feed-user','personal-feed-password'];
  const feedState = {phase:'idle',active:null,busy:false};
  // 구독 상태(feedRevision/feedAbort)와 Google 연결 확인(googleRevision/googleAbort)은 소유권이 따로라
  // 한쪽이 느려도 다른 쪽이 기다리거나 취소되지 않는다. 닫기·로그아웃·계정 변경은 둘 다 취소한다.
  let feedRevision = 0, feedAbort = null, googleRevision = 0, googleAbort = null;
  const feedButton = name => document.querySelector('[data-feed-action='+name+']');
  function feedPaint(message) {
    const known = feedState.phase==='ready';
    el('personal-feed-state').textContent = message ?? (feedState.phase==='loading'?'구독 상태를 확인하는 중입니다.':
      feedState.phase==='error'?'구독 상태를 확인하지 못했습니다.':known?(feedState.active?'구독이 켜져 있습니다. 비밀번호는 다시 볼 수 없고, 새로 만들면 교체됩니다.':'구독이 꺼져 있습니다.'):'상태를 확인하기 전입니다.');
    const create = feedButton('create'), off = feedButton('disable'), again = feedButton('refresh');
    create.disabled = !known || feedState.busy;
    create.textContent = known && feedState.active ? '구독 정보 다시 만들기(기존 중지)' : '구독 정보 만들기';
    off.hidden = !(known && feedState.active); off.disabled = feedState.busy;
    again.hidden = feedState.phase!=='error'; again.disabled = feedState.busy;
  }
  function feedWipe() {
    for(const id of feedFields)el(id).value = '';
    el('personal-feed-link').hidden = true;
  }
  function feedClear() {
    feedRevision++; feedAbort?.abort(); feedAbort = null;
    googleRevision++; googleAbort?.abort(); googleAbort = null;
    feedWipe();
    Object.assign(feedState,{phase:'idle',active:null,busy:false});
    feedPanel.open = false;
    feedPaint();
    el('personal-feed-google').textContent = '확인 전입니다.';
  }
  async function feedFetch(url,options,revision,signal,google) {
    const owner = accountId;
    const response = await fetch(url,{cache:'no-store',signal,...options,headers:{'X-Personal-Account':owner,...(options?.headers??{})}});
    const result = await response.json().catch(()=>({}));
    if(revision!==(google?googleRevision:feedRevision)||owner!==accountId)throw new DOMException('stale','AbortError');
    if(!response.ok)throw new Error(result.error||'요청을 처리하지 못했습니다.');
    return result;
  }
  function googlePaint(connectors) {
    el('personal-feed-google').textContent = !connectors||typeof connectors.connected!=='boolean'?
      'Google Calendar 연결 상태를 확인하지 못했어요. 일정 옆 ‘Google Calendar에 추가’는 계속 쓸 수 있습니다.':
      connectors.expired===true?'Google Calendar 연결이 만료되었습니다. 아래 연결 화면에서 다시 연결해 주세요.':
      connectors.connected?'Google Calendar가 연결돼 있습니다. 아래 연결 화면에서 요청을 승인하세요.':
      'Google Calendar가 아직 연결되지 않았어요. 연결하지 않아도 일정 옆 ‘Google Calendar에 추가’는 쓸 수 있습니다.';
  }
  async function feedRefresh() {
    if(!ready||!accountId||view!=='schedule')return;
    feedAbort?.abort(); googleAbort?.abort();
    const revision = ++feedRevision, controller = feedAbort = new AbortController();
    const gRevision = ++googleRevision, gController = googleAbort = new AbortController();
    feedWipe(); feedState.phase = 'loading'; feedState.active = null; feedState.busy = false; feedPaint();
    el('personal-feed-google').textContent = 'Google Calendar 연결 상태를 확인하는 중입니다.';
    // 두 요청은 각자 도착하는 즉시 결과를 그린다(느린 Google이 Apple 구독 버튼을 막지 않는다).
    const status = feedFetch('/api/personal/calendar-subscription',{},revision,controller.signal).then(value=>{
      if(revision!==feedRevision||!feedPanel.open)return;
      feedState.phase='ready';feedState.active=value.active===true;feedPaint();
    },error=>{
      if(error?.name==='AbortError'||revision!==feedRevision||!feedPanel.open)return;
      feedState.phase='error';feedState.active=null;feedPaint(error?.message||undefined);
    });
    const google = feedFetch('/api/personal/connectors?view=calendar-status',{},gRevision,gController.signal,true).then(value=>{
      if(gRevision!==googleRevision||!feedPanel.open)return;
      googlePaint(value);
    },error=>{
      if(error?.name==='AbortError'||gRevision!==googleRevision||!feedPanel.open)return;
      googlePaint(null);
    });
    await Promise.all([status,google]);
  }
  async function feedChange(action) {
    if(feedState.busy||feedState.phase!=='ready'||!['create','disable'].includes(action))return;
    if(action==='disable'&&feedState.active!==true)return;
    if(action==='create'&&feedState.active===true&&!confirm('새 정보를 만들면 기존 구독이 즉시 끊깁니다. 계속할까요?'))return;
    if(action==='disable'&&!confirm('구독을 끄면 iPhone 등에서 더 이상 일정을 읽지 못합니다. 끌까요?'))return;
    feedAbort?.abort();
    const revision = ++feedRevision, controller = feedAbort = new AbortController();
    feedState.busy = true; feedPaint('처리 중입니다.');
    try {
      const result = await feedFetch('/api/personal/calendar-subscription',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action})},revision,controller.signal);
      feedState.busy = false; feedState.active = result.active===true;
      if(action==='create'&&typeof result.password==='string'){
        el('personal-feed-url').value = result.url; el('personal-feed-user').value = result.username; el('personal-feed-password').value = result.password;
        el('personal-feed-link').hidden = false;
        feedPaint('새 구독 정보를 만들었습니다. 지금 복사해 두세요. 화면을 떠나면 지워집니다.');
      } else {feedWipe();feedPaint('구독을 껐습니다.');}
    } catch(error) {
      if(error?.name==='AbortError'||revision!==feedRevision)return;
      feedWipe(); feedState.busy = false; feedState.phase = 'error'; feedState.active = null;
      feedPaint((error.message||'요청을 처리하지 못했습니다.')+' 상태를 다시 확인해 주세요.');
    }
  }
  feedPanel.addEventListener('click',async event=>{
    const copy = event.target.closest('[data-feed-copy]');
    if(copy){
      const input = el(copy.dataset.feedCopy==='password'?'personal-feed-password':'personal-feed-url');
      input.select?.();
      try{await navigator.clipboard.writeText(input.value);feedPaint('복사했습니다.');}catch{feedPaint('복사하지 못했습니다. 입력란을 길게 눌러 직접 복사하세요.');}
      return;
    }
    const control = event.target.closest('[data-feed-action]');
    if(!control)return;
    if(control.dataset.feedAction==='refresh')void feedRefresh();
    else void feedChange(control.dataset.feedAction);
  });
  feedPanel.addEventListener('toggle',()=>{if(feedPanel.open)void feedRefresh();else feedClear();});

  function exportWeek() {
    const dates=weekParts(selectedDay??day());
    const selected=items.filter(item=>item.kind==='schedule'&&dates.includes(item.dueOn));
    if(!selected.length)return;
    const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//NH HOLDINGS//NURI ONE//KO','CALSCALE:GREGORIAN'];
    for(const item of selected){
      const dateField=item.dueTime?'DTSTART:'+calendarStamp(item.dueOn+'T'+item.dueTime+':00+09:00'):
        'DTSTART;VALUE=DATE:'+item.dueOn.replaceAll('-','');
      lines.push('BEGIN:VEVENT','UID:'+item.id+'@nhholdings.xyz','DTSTAMP:'+calendarStamp(item.updatedAt),dateField,
        'SUMMARY:'+calendarText(item.title),'END:VEVENT');
    }
    const href=URL.createObjectURL(new Blob([lines.map(calendarFold).join('\r\n')+'\r\n'],{type:'text/calendar;charset=utf-8'}));
    const link=document.createElement('a');
    link.href=href;link.download='nuri-one-'+dates[0]+'.ics';
    document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(href),1000);
    el('personal-week-status').textContent='개인 일정 '+selected.length+'건을 다운로드했습니다.';
  }

  function paintAgendaSummary(tasks,schedule,now) {
    const taskLine=el('personal-today-summary'), calendarLine=el('personal-upcoming-summary');
    taskLine.hidden=calendarLine.hidden=true;
    if(!ready)return;
    const overdue=tasks.filter(item=>item.dueOn&&item.dueOn<now).length;
    const dueToday=tasks.filter(item=>item.dueOn===now).length;
    taskLine.innerHTML=(overdue?'<strong class="personal-late">기한 지남 '+overdue+'건</strong> · ':'')+'오늘 마감 '+dueToday+'건';
    taskLine.hidden=false;
    const today=schedule.filter(item=>item.dueOn===now).length;
    calendarLine.textContent='오늘 개인 일정 '+today+'건';
    calendarLine.hidden=false;
  }

  // 방금 지운 한 건만 잠깐 메모리에 들고 있다가 그 자리에서 되돌릴 수 있게 한다. 화면을 가리거나 계정이 바뀌면 바로 버린다.
  let removed = null;
  function dropRemoved() {
    if(!removed)return;
    clearTimeout(removed.timer);
    removed = null;
    const row = document.querySelector('[data-removed]');
    if(!row)return;
    const focused = row.contains(document.activeElement);
    // 다른 줄에 있는 초점을 잃지 않도록 전체를 다시 그리지 않고 이 줄만 뺀다.
    if(row.parentElement.children.length>1)row.remove();
    else row.parentElement.outerHTML = list([],'저장한 항목이 없습니다.');
    if(focused)el('personal-add').focus({preventScroll:true});
  }
  function holdRemoved(item,error='') {
    clearTimeout(removed?.timer);
    removed = {item,error,timer:setTimeout(dropRemoved,10000)};
    paintItems();
    document.querySelector('[data-personal-undo]')?.focus({preventScroll:true});
  }

  function paintItems() {
    if(removed&&items.some(item=>item.id===removed.item.id)){clearTimeout(removed.timer);removed=null;}
    const now = day();
    const tasks = items.filter(item=>item.kind==='task'&&!item.done).sort(dateOrder);
    const schedule = items.filter(item=>item.kind==='schedule'&&item.dueOn>=now).sort(dateOrder);
    const links = items.filter(item=>item.kind==='link').sort(recent);
    const todo=tasks.filter(item=>!item.dueOn||item.dueOn<=now);
    el('personal-today').innerHTML = list(todo.slice(0,6),'오늘 처리할 일이 없습니다.',true)+moreRows(todo.length-6,'‘할 일 전체’');
    const automated=automatedEvents(agenda).map(event=>({...event,title:planLabel[event.kind]+' · '+event.title}));
    const focus = tasks.filter(item=>item.focusOn>=now).map(item=>({
      ...item,title:'집중 · '+item.title,kind:'focus',dueOn:item.focusOn,dueTime:item.focusTime,
    })).sort(dateOrder);
    const upcoming=[...schedule,...automated,...focus].sort(dateOrder);
    el('personal-upcoming').innerHTML = list(upcoming.slice(0,4),'예정된 일정이 없습니다.',true)+moreRows(upcoming.length-4,'‘일정 전체’');
    paintAgendaSummary(tasks,schedule,now);
    taskFilters.hidden=view!=='tasks';
    scheduleModes.hidden=view!=='schedule';
    week.hidden=view!=='schedule'||scheduleMode!=='week';
    feedPanel.hidden=view!=='schedule';
    el('personal-add').hidden=view==='schedule'&&scheduleMode==='week';
    el('personal-list').hidden=view==='schedule'&&scheduleMode==='week';
    el('personal-automation-agenda').hidden=view!=='schedule'||scheduleMode!=='all';
    paintSearch();
    paintWeek();
    if(view==='schedule')el('personal-automation-events').innerHTML=list([...focus,...automated].sort(dateOrder),'집중 시간이나 예약이 없습니다.',true);
    el('personal-pinned').innerHTML = list(links.slice(0,5),'바로가기를 추가할 수 있습니다.',true)+moreRows(links.length-5,'‘바로가기 관리’');
    const kind = kinds[view];
    if(kind) {
      const rows = (removed?[removed.item,...items]:items).filter(item=>item.kind===kind&&(kind!=='task'||taskState==='all'||
        (taskState==='done'?item.done:!item.done&&(taskState==='active'||!!item.dueOn&&item.dueOn<now))));
      rows.sort(kind==='task'?(a,b)=>Number(a.done)-Number(b.done)||dateOrder(a,b):kind==='schedule'?dateOrder:recent);
      el('personal-list-title').textContent = view==='schedule'&&scheduleMode==='week'?'주간 계획':names[view]+' '+(rows.length-Number(rows.includes(removed?.item)))+'건';
      el('personal-list').innerHTML = list(rows,'저장한 항목이 없습니다.');
    }
  }

  function route(focus=false) {
    const newView = location.hash.slice(1).split('?')[0];
    const target = Object.hasOwn(names,newView)?newView:'home';
    const changed = target!==view;
    view = target;
    if(view!=='schedule')feedClear();
    if(view==='mail')paintMailTab();
    // 홈을 떠나면 진행 중인 '최근 만든 결과' 조회를 끊는다(늦은 응답이 숨은 홈 카드를 고치지 않도록).
    if(view!=='home'){homeCreateRead?.abort();homeCreateRead=null;}
    el('personal-title').textContent = names[view];
    if(location.pathname==='/personal')document.title = names[view]+' | NURI ONE';
    const guide = view==='website-guide';
    const inGuide = guideViews.has(view);
    const active = inGuide ? 'getting-started' : guide ? 'sites' : view;
    if(inGuide){
      for(const tab of guideTabs)tab.setAttribute('aria-current',tab.dataset.guideLink===view?'page':'false');
      for(const panel of guidePanels)panel.hidden=panel.dataset.guidePanel!==view;
    }
    for(const nav of tabs) {
      const current = nav.dataset.personalLink === active;
      nav.setAttribute('aria-current',current?'page':'false');
    }
    // 1단계 메뉴에 같은 이름이 있으면 그 메뉴를 표시한다(#create는 '만들기'). 나머지는 하위 메뉴가 속한 1단계로 묶는다.
    const section = sectionLinks.some(link=>link.dataset.personalSection===active) ? active : sectionByView.get(active) ?? active;
    for (const link of sectionLinks) {
      const selected = link.dataset.personalSection === section;
      link.setAttribute('aria-current',selected ? (view===section?'page':'location') : 'false');
    }
    for (const menu of contextMenus) menu.hidden = menu.dataset.personalContext !== section;
    more.setAttribute('aria-current',String(!quickSections.has(section)));
    if (changed && menu.open) menu.close();
    const visible = kinds[view]?'items':active;
    window.NuriPersonalSites?.select?.(guide);
    for(const section of screens) {
      section.hidden = section.dataset.personalView!==visible;
      if(!section.hidden&&changed) {
        arrive(section);
      }
    }
    if(ready){
      paintItems();
      if(view==='schedule'){void loadWeek();void loadCalendarLinks();}
    }
    if(view==='home'&&ready){void window.NuriWorkbench?.loadHome();void loadHomeCreate();}
    if(view==='workbench'&&ready)void window.NuriWorkbench.mount();
    if(view==='connector-workflow'&&ready)void window.NuriConnectorWorkflow?.mount?.();
    if(view==='revenue'&&ready)void window.NuriPersonalRevenue?.mount?.();
    if(view==='create'&&ready)void window.NuriPersonalCreate?.mount?.();
    if(visible==='sites'&&ready)void window.NuriPersonalSites?.mount?.();
    if(view==='files'&&ready) void window.NuriPersonalFiles?.mount?.();
    if(ready&&(view==='social'||view==='mail'))void window.NuriPersonalAutomation?.mount?.(view);
    if(ready&&view==='mail')window.NuriPersonalInbox?.mount?.();
    resumeEditor();
    if(focus&&changed) {
      el('personal-title').focus({preventScroll:true});
      window.scrollTo({top:0,behavior:'instant'});
    }
  }

  // 오늘 화면의 '최근 만든 결과': 오늘 화면이 보일 때만, 승인된 계정(ready)일 때만 불러온다.
  // 기존 오늘 화면 그리기와 따로 돌고, 실패하면 아무것도 보여 주지 않는다(가짜 내용 없음).
  const homeCreate = el('personal-home-create');
  const createWhen = new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
  let homeCreateRead = null;
  function clearHomeCreate() {
    homeCreateRead?.abort();
    homeCreateRead = null;
    homeCreate.hidden = true;
    homeCreate.replaceChildren();
  }
  function paintHomeCreate(creations) {
    const latest = creations.filter(item=>item?.status==='ready').sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))[0];
    const head = '<div class="personal-section-head"><h2 id="personal-home-create-title">최근 만든 결과</h2>'+
      (latest?'<a href="#create" class="personal-link">만들기 열기</a>':'')+'</div>';
    if(!latest){
      homeCreate.innerHTML = head+'<p class="personal-empty personal-home-create-empty">'+
        (creations.length?'완성된 결과가 아직 없습니다. ':'아직 만든 결과가 없습니다. ')+
        '<a href="#create" class="personal-link">원클릭 만들기 열기</a></p>';
      return;
    }
    // 시범 링크는 누리원 자체 경로(/try/토큰)만 쓴다. 다른 값이면 링크를 그리지 않는다.
    const link = typeof latest.link==='string'&&/^\/try\/[\w-]{16,}$/.test(latest.link)?latest.link:'';
    const expires = link&&latest.expiresAt&&!Number.isNaN(Date.parse(latest.expiresAt))?createWhen.format(new Date(latest.expiresAt)):'';
    // 표지는 서버가 그린 SVG를 그림 파일로만 보여 준다(스크립트가 실행되지 않는 img).
    const cover = typeof latest.cover==='string'&&latest.cover.startsWith('<svg ')?'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(latest.cover):'';
    homeCreate.innerHTML = head+'<div class="personal-home-create-card'+(cover?' has-cover':'')+'">'+
      (cover?'<img class="personal-home-create-cover" src="'+esc(cover)+'" alt="">':'')+'<div>'+
      '<p class="personal-home-create-title">'+esc(latest.title)+'</p>'+
      '<p class="personal-row-meta">'+esc(latest.kindLabel)+' · '+(link?(expires?'링크 만료 '+esc(expires):'시범 링크 있음'):'시범 링크 꺼짐')+'</p>'+
      (link?'<a class="btn primary" href="'+esc(link)+'" target="_blank" rel="noopener noreferrer" data-home-create-link>시범 링크 열기</a>':'')+
      '</div></div>';
  }
  async function loadHomeCreate() {
    const owner = accountId;
    if(!homeCreate?.isConnected||!ready||!owner)return;
    homeCreateRead?.abort();
    const read = homeCreateRead = new AbortController();
    try {
      const response = await fetch('/api/personal/create',{cache:'no-store',credentials:'same-origin',signal:read.signal,headers:{'X-Personal-Account':owner}});
      const result = response.ok ? await response.json() : null;
      if(read.signal.aborted||homeCreateRead!==read||owner!==accountId||!ready||view!=='home')return;
      if(!Array.isArray(result?.creations))throw Error('unavailable');
      const wasHidden = homeCreate.hidden;
      paintHomeCreate(result.creations);
      homeCreate.hidden = false;
      if(wasHidden&&view==='home')arrive(homeCreate);
    } catch {
      if(homeCreateRead===read&&!read.signal.aborted)clearHomeCreate();
    } finally {
      if(homeCreateRead===read)homeCreateRead=null;
    }
  }

  function saveLocal(result,id) {
    editRevision++;
    items = result.item?[result.item,...items.filter(item=>item.id!==result.item.id)]:items.filter(item=>item.id!==id);
    el('personal-message').textContent = '';
    paintItems();
  }

  async function load() {
    activeCheck?.abort();
    const check = ++checkNumber, revision = editRevision;
    const validation = new AbortController();
    activeCheck = validation;
    ready=false;
    el('personal-today-summary').hidden=el('personal-upcoming-summary').hidden=true;
    el('personal-main').setAttribute('aria-busy','true');
    el('personal-reload').hidden = true;
    try {
      const result = await api(undefined,validation.signal);
      if(check!==checkNumber||document.visibilityState==='hidden')return;
      drafts.confirm(result.account.id);
      if(accountId&&accountId!==result.account.id){
        forget();
        items=[];
        location.reload();
        return;
      }
      if(revision!==editRevision){void load();return;}
      accountId=result.account.id;
      window.NuriPersonalAccount=accountId;
      window.NuriPersonalAI?.mount?.();
      if(openAssistant){
        openAssistant=false;
        const url=new URL(location.href);
        url.searchParams.delete('ai');
        history.replaceState(history.state,'',url.href);
        el('personal-ai-open').click?.();
      }
      items = result.items;
      agenda = result.agenda||[];
      el('personal-account').textContent = result.account.email;
      el('personal-owner-links').hidden = !result.account.owner;
      if(!window.NuriWorkspace && result.account.owner){
        const bar=el('one-workspace-bar');
        bar.hidden=false;
        bar.querySelector('[href="/personal"]').setAttribute('aria-current','page');
      }
      ready = true;
      document.body.classList.remove('personal-revalidating');
      el('personal-message').textContent = '';
      syncProjects(result.projects||[]);
      settleCreates();
      route();
      drafts.settle();
    } catch(error) {
      if(check!==checkNumber)return;
      el('personal-message').textContent = error.message;
      el('personal-reload').hidden = false;
    } finally {
      if(check===checkNumber)el('personal-main').setAttribute('aria-busy','false');
    }
  }

  function openEditor(item,kind,draft=item) {
    // 다른 메뉴에서 새 편집창을 열면, 아직 되살리지 못한 입력은 따로 옮겨 두었다가 원래 메뉴에서 되살린다.
    if(suspendedEditor&&!suspendedEditor.draft)suspendedEditor.draft={item:currentItem,kind:editorKind,
      values:[...form.elements].filter(field=>field.name).map(field=>[field.name,field.value]),content:JSON.stringify(editorFields())};
    currentItem = item;
    editorKind = kind;
    form.reset();
    form.elements.title.value = draft?.title||'';
    projectChoices(form.elements.projectId,draft?.projectId,'연결 안 함','personal-item-project-label');
    // 날짜를 모르는 초안(dueOn:'')은 오늘로 채우지 않는다. 일정이면 사용자가 날짜를 골라야 저장된다.
    form.elements.dueOn.value = draft?.dueOn??(kind==='schedule'?day():'');
    form.elements.dueOn.required = kind==='schedule';
    form.elements.dueTime.value = draft?.dueTime||'';
    const isLink = kind==='link';
    form.elements.detail.value = isLink?'':draft?.detail||'';
    form.elements.url.value = isLink?item?.detail||'':'';
    form.elements.url.hidden = !isLink;
    form.elements.url.required = isLink;
    form.elements.detail.hidden = isLink;
    el('personal-detail-label').textContent = isLink?'HTTPS 주소':'내용';
    el('personal-detail-label').htmlFor = isLink?'personal-item-url':'personal-item-detail';
    el('personal-item-dates').hidden = !['task','schedule'].includes(kind);
    el('personal-item-hour').hidden = kind!=='schedule';
    el('personal-editor-title').textContent = names[view]+' '+(item?'편집':'추가');
    el('personal-editor-message').textContent = '';
    editor.showModal();
    form.elements.title.focus();
  }

  // 탭을 떠나며 닫은 편집창을 입력 그대로 다시 연다. 저장이 아직 진행 중이면 잠긴 채 열리고, 성공하면 닫히고 실패하면 이유를 보여 준다.
  function resumeEditor() {
    if(!suspendedEditor||!ready||editor.open||suspendedEditor.view!==view)return;
    const {draft}=suspendedEditor;
    suspendedEditor=null;
    if(draft){
      openEditor(draft.item,draft.kind);
      for(const [name,value] of draft.values)form.elements[name].value=value;
      return;
    }
    editor.showModal();
    form.elements.title.focus();
  }
  // 다른 계정·로그아웃·세션 만료: 보관한 입력과 이 문서에 남은 입력을 모두 버린다.
  function forget() {
    dropRemoved();
    drafts.clear();
    try{localStorage.removeItem('nuri-one-resume');}catch{}
    suspendedEditor=null;
    lastCreate.clear();
    for(const target of [form,searchForm,el('personal-quick')])target.reset?.();
  }
  // 저장 응답이 끊긴 뒤 같은 내용으로 다시 누르면 같은 ID를 보내 서버가 한 건으로 처리하게 한다.
  const lastCreate = new Map();
  function createId(slot,fields) {
    const content = JSON.stringify(fields), last = lastCreate.get(slot);
    if(last?.content===content)return last.id;
    const id = crypto.randomUUID();
    lastCreate.set(slot,{content,id});
    return id;
  }
  function editorFields() {
    const values = new FormData(form), kind = editorKind;
    return {kind,title:values.get('title'),detail:(kind==='link'?values.get('url'):values.get('detail'))||'',
      dueOn:['task','schedule'].includes(kind)?values.get('dueOn')||null:null,
      dueTime:kind==='schedule'?values.get('dueTime')||null:null,projectId:values.get('projectId')||null};
  }
  // 응답을 잃은 추가가 새 목록에 보이면 이미 끝난 일이다. ID를 지워 같은 제목을 일부러 다시 추가할 수 있게 하고, 그대로 남은 입력은 비운다.
  function settleCreates() {
    if(saving)return;
    for(const [slot,{content,id}] of lastCreate){
      if(!items.some(item=>item.id===id))continue;
      lastCreate.delete(slot);
      const quick = el('personal-quick'), pending = suspendedEditor?.draft;
      if(slot==='quick'&&JSON.parse(content).title===quick.elements.title.value)quick.reset();
      else if(slot==='editor'&&(pending?!pending.item&&pending.content===content:
        (editor.open||suspendedEditor)&&!currentItem&&JSON.stringify(editorFields())===content)){
        suspendedEditor=null;
        if(!pending&&editor.open)editor.close();
      } else continue;
      el('personal-message').textContent = '방금 추가한 내용은 저장되어 있습니다.';
    }
  }

  const lockControls = (target,locked) => target.querySelectorAll('button').forEach(button=>{button.disabled=locked;});
  el('personal-quick').addEventListener('submit',async event=>{
    event.preventDefault();
    if(saving||!ready) return;
    const quick = event.currentTarget;
    saving = true;
    lockControls(quick,true);
    try {
      const fields = {kind:event.submitter?.value==='note'?'note':'task',title:quick.elements.title.value};
      saveLocal(await api({action:'create',id:createId('quick',fields),...fields}));
      lastCreate.delete('quick');
      quick.reset();
      quick.elements.title.focus();
    } catch(error) {el('personal-message').textContent = error.message;}
    finally {saving=false;lockControls(quick,false);settleCreates();}
  });

  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(saving||!ready) return;
    saving = true;
    lockControls(form,true);
    try {
      const fields = editorFields();
      const change = currentItem?{action:'update',id:currentItem.id,version:currentItem.version,done:currentItem.done}:
        {action:'create',id:createId('editor',fields)};
      saveLocal(await api({...change,...fields}));
      if(!currentItem)lastCreate.delete('editor');
      suspendedEditor=null;
      editor.close();
      (el('personal-add').hidden?week.querySelector('[data-week-action=add]'):el('personal-add')).focus();
    } catch(error) {el('personal-editor-message').textContent = error.message;}
    finally {saving=false;lockControls(form,false);settleCreates();resumeEditor();}
  });

  document.addEventListener('click',async event=>{
    const control = event.target.closest('[data-personal-action]');
    if(!control||saving||!ready) return;
    const item = items.find(candidate=>candidate.id===control.dataset.item);
    if(!item) return;
    const action = control.dataset.personalAction;
    if(action==='edit') return openEditor(item,item.kind);
    if(action==='remove'&&!confirm('선택한 업무 기록을 삭제할까요?')) return;
    saving = true;
    const hadFocus = control===document.activeElement;
    control.disabled = true;
    try {
      saveLocal(await api({action:action==='remove'?'remove':'complete',id:item.id,version:item.version,done:!item.done}),item.id);
      if(action==='remove'){
        holdRemoved(item);
        arrive(document.querySelector('[data-removed]'));
      } else if(hadFocus) {
        const same = document.querySelector('[data-item="'+item.id+'"][data-personal-action="'+action+'"]');
        (same||el(view==='home'?'personal-home-title':'personal-add'))?.focus({preventScroll:true});
        if(action==='toggle'&&same&&window.matchMedia('(prefers-reduced-motion: no-preference)').matches)
          same.animate([{transform:'scale(.94)'},{transform:'scale(1.08)',offset:.56},{transform:'scale(1)'}],{duration:220,easing:'ease-out'});
      }
    } catch(error) {el('personal-message').textContent = error.message;}
    finally {saving=false;control.disabled=false;}
  });

  document.addEventListener('click',async event=>{
    const control = event.target.closest('[data-personal-undo]');
    if(!control||saving||!ready||!removed) return;
    const {item,timer} = removed, held = removed;
    clearTimeout(timer);
    saving = true;
    control.disabled = true;
    try {
      saveLocal(await api({...item,action:'restore'}));
      document.querySelector('[data-item="'+item.id+'"][data-personal-action="edit"]')?.focus({preventScroll:true});
    } catch(error) {if(removed===held)holdRemoved(item,'되돌리지 못했습니다. '+error.message);}
    finally {saving=false;}
  });

  taskFilters.addEventListener('click',event=>{
    const picked=event.target.closest('[data-task-state]');
    if(!ready||!picked)return;
    taskState=picked.dataset.taskState;
    for(const control of taskFilters.children)control.setAttribute('aria-pressed',String(control===picked));
    paintItems();
  });
  scheduleModes.addEventListener('click',event=>{
    const control=event.target.closest('[data-schedule-mode]');
    if(!ready||!control)return;
    const previousMode=scheduleMode;
    scheduleMode=control.dataset.scheduleMode;
    const modeChanged=scheduleMode!==previousMode;
    for(const button of scheduleModes.children)button.setAttribute('aria-pressed',String(button===control));
    paintItems();void loadWeek();
    if(modeChanged)arrive(scheduleMode==='week'?week:[el('personal-list'),el('personal-automation-agenda')]);
  });
  week.addEventListener('click',event=>{
    const control=event.target.closest('[data-plan-day],[data-week-action]');
    if(!control||!ready||saving)return;
    const {planDay,weekAction}=control.dataset;
    if(weekAction==='add')return openEditor(null,'schedule',{dueOn:selectedDay??day()});
    if(weekAction==='export')return exportWeek();
    el('personal-week-status').textContent='';
    const previousDay=selectedDay, previousWeek=monday(previousDay??day());
    selectedDay=planDay??(weekAction==='current'?day():addDays(selectedDay??day(),weekAction==='previous'?-7:7));
    paintWeek();void loadWeek();
    if(selectedDay!==previousDay)arrive(monday(selectedDay)!==previousWeek?[el('personal-week-days'),el('personal-day-events')]:el('personal-day-events'));
  });
  searchForm.addEventListener('input',paintSearch);
  searchForm.addEventListener('submit',event=>{event.preventDefault();paintSearch();});
  document.addEventListener('click',event=>{
    const target=event.target.closest('[data-open-record]');
    if(!target||!ready||saving||editor.open)return;
    const item=items.find(row=>row.id===target.dataset.openRecord);
    if(!item)return;
    const destination=Object.keys(kinds).find(key=>kinds[key]===item.kind);
    if(location.hash!=='#'+destination)history.pushState(null,'','#'+destination);
    route();
    if(!editor.open)openEditor(item,item.kind);
  });

  el('personal-reload').addEventListener('click',load);
  el('personal-add').addEventListener('click',()=>{if(ready&&!saving)openEditor(null,kinds[view]);});
  el('personal-editor-close').addEventListener('click',()=>editor.close());
  editor.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
  el('personal-logout').addEventListener('click',async()=>{
    try {
      const result = await fetch('/api/auth',{method:'DELETE'});
      const response=await result.json().catch(()=>null);
      if(!result.ok&&!response?.localCleared) throw Error('로그아웃을 다시 시도해 주세요.');
      mask();
      forget();
      items=[];
      agenda=[];
      projects=[];
      window.NuriPersonalAccount=null;
      paintItems();
      location.assign('/login');
    } catch(error) {el('personal-message').textContent = error.message;}
  });
  // 화면을 켜 둔 채 자정(한국 시간)을 넘기면 상단 날짜와 오늘 기준 목록을 새 날짜로 다시 그린다.
  const date = el('personal-date');
  let dateTimer = 0;
  function paintDate() {
    const now = day(), changed = !!date.dateTime&&date.dateTime!==now;
    date.dateTime = now;
    date.textContent = dateFormatter.format(new Date());
    if(changed&&ready)paintItems();
    if(typeof setTimeout!=='function')return;
    clearTimeout(dateTimer);
    dateTimer = setTimeout(paintDate,Math.max(1000,+dateAt(addDays(now,1))-Date.now()+500));
  }
  paintDate();
  el('personal-start-ai')?.addEventListener('click',()=>{if(ready)el('personal-ai-open').click();});
  window.addEventListener('hashchange',()=>{if(location.pathname==='/personal')route(true);});
  // 같은 출처·같은 경로(/personal)의 링크는 문서를 다시 불러오지 않고 route()로 처리한다.
  // 해시만 바뀌는 링크는 브라우저의 조각 탐색(hashchange → route)에 맡기고, 검색 문자열이 바뀌거나 해시가 없어
  // 전체 문서가 다시 열릴 링크(?workbench=·?review= 딥링크, 브랜드 홈 등)만 가로챈다. 보조키·가운데 버튼·target·download·
  // 다른 출처나 /dashboard 등 다른 경로는 그대로 둔다. pane·review 매개변수의 해석은 NuriWorkbench.mount가 맡는다.
  document.addEventListener('click',event=>{
    const link=event.target.closest?.('a[href]');
    if(!link||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
    if(link.target||link.hasAttribute('download')||location.pathname!=='/personal')return;
    let url;
    try{url=new URL(link.href,location.href);}catch{return;}
    if(url.origin!==location.origin||url.pathname!=='/personal'||url.hash&&url.search===location.search)return;
    event.preventDefault();
    const same=url.href===location.href;
    if(!same)history.pushState(null,'',url.href);
    if(menu.open)menu.close();
    route(true);
    if(same)el('personal-title').focus({preventScroll:true});
  });
  window.addEventListener('personal-automation-changed',()=>{
    if(ready&&location.pathname==='/personal'){
      weekRead?.controller.abort();weekRead=null;weekAgenda=null;
      void load();
    }
  });
  document.querySelector('.personal-skip').addEventListener('click',event=>{
    event.preventDefault();
    el('personal-main').focus();
  });
  function mask(){
    dropRemoved();
    if(ready)drafts.mark(accountId);
    checkNumber++;
    activeCheck?.abort();
    weekRead?.controller.abort();weekRead=null;weekAgenda=null;
    clearCalendarLinks();
    feedClear();
    el('personal-week-status').textContent='';
    el('personal-search-results').replaceChildren();
    clearMemorySearch();
    el('personal-search-status').textContent='';
    document.body.classList.add('personal-revalidating');
    ready=false;
    window.NuriPersonalAccount=null;
    window.NuriPersonalAutomation?.suspend?.();
    window.NuriPersonalInbox?.suspend?.();
    window.NuriPersonalSites?.suspend?.();
    window.NuriPersonalRevenue?.suspend?.();
    window.NuriPersonalCreate?.suspend?.();
    clearHomeCreate();
    window.NuriConnectorWorkflow?.suspend?.();
    window.NuriPersonalAI?.suspend?.();
    window.NuriWorkbench?.suspend();
    if(editor.open){suspendedEditor={view};editor.close();}
  }
  function checkAccount(){mask();paintDate();route();void load();}
  function reviewDraft(kind,draft){
    if(!ready||saving||editor.open||!['task','schedule','note'].includes(kind))return false;
    const destination=Object.keys(kinds).find(key=>kinds[key]===kind);
    if(location.hash!=='#'+destination)history.pushState(null,'','#'+destination);
    route();
    if(editor.open)return false;
    openEditor(null,kind,draft);
    return true;
  }
  function openProjectRecords(id){
    if(!ready||!projectName(id))return false;
    if(location.hash!=='#search')history.pushState(null,'','#search');
    searchForm.elements.query.value='';
    searchForm.elements.kind.value='all';
    searchForm.elements.projectId.value=id;
    route(true);
    return true;
  }
  window.NuriPersonalWorkspace={syncProjects,openProjectRecords,projectName(id){
    return ready&&typeof id==='string'?projectName(id):'';
  },tasks(){
    return ready?items.filter(item=>item.kind==='task'&&!item.done).sort(dateOrder).map(({id,title})=>({id,title})):[];
  },activate(){
    openAssistant=new URLSearchParams(location.search).has('ai');
    checkAccount();
  },reviewDraft,deactivate(){
    mask();
    for(const dialog of el('one-personal-view').querySelectorAll('dialog[open]'))dialog.close();
    document.body.classList.remove('personal-revalidating');
  }};
  document.addEventListener('visibilitychange',()=>{
    if(location.pathname!=='/personal')return;
    if(document.visibilityState==='hidden')mask();
    else checkAccount();
  });
  window.addEventListener('pagehide',mask);
  window.addEventListener('pageshow',event=>{if(event.persisted&&location.pathname==='/personal')checkAccount();});
  if(location.pathname==='/personal')checkAccount();
})();
