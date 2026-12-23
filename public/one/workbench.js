'use strict';
(() => {
  const root=document.getElementById('workbench');
  if(!root)return;
  const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
  const sections={projects:'프로젝트',weekly:'주간 리뷰',schedule:'일정 재계획',approvals:'승인함',activity:'실행 내역',connect:'연결 관리'};
  const categories={business:'사업 운영',content:'콘텐츠',seller:'판매 준비',mail:'메일',drive:'Drive',schedule:'일정',cards:'카드뉴스'};
  const providers={chatgpt:['ChatGPT','웹(chatgpt.com)의 플러그인(Plugins)에서 + → 사용자 지정 MCP 서버 추가(Add custom MCP server)를 누르고 연결 주소에 이 주소를 넣으세요. 개발자 모드는 필요 없습니다. 승인함에 초안을 넣는 작성 기능은 Business·Enterprise·Edu에서, Pro는 조회만 지원합니다. 그 밖의 요금제는 OpenAI 문서에 지원 여부가 없어 확인되지 않았습니다.','https://chatgpt.com/'],claude:['Claude','웹이나 데스크톱 앱의 Customize → Connectors → Add → Add custom connector에서 이름과 이 주소를 넣고, OAuth 클라이언트는 자동 등록(Register automatically)을 선택한 뒤 Connect를 누르세요. Free 요금제는 사용자 지정 커넥터를 1개까지 쓸 수 있고, Team·Enterprise는 조직 소유자가 먼저 추가해야 합니다. 연결한 뒤에는 모바일 앱에서도 쓸 수 있습니다.','https://claude.ai/'],gemini:['Gemini','Gemini 앱의 사용자 지정 연결은 현재 미국의 개인 Google 계정에서 영어로만 지원되어, 누리원은 Gemini 앱과 연결되어 있지 않습니다. 대신 본인 Gemini API 키를 ‘AI 비서 → API 설정’에 저장하면 누리원 AI 비서에서 정식으로 사용할 수 있고, 구독 AI의 요청 복사 기능도 쓸 수 있습니다.','https://gemini.google.com/']};
  // 사용자 지정 MCP 연결을 아직 지원하지 않는 앱. 연결 기록이 없으면 ‘연결 필요’ 대신 ‘연결 안 됨’으로 사실대로 보여 준다.
  const unsupportedApp=new Set(['gemini']);
  const templates={
    business:{label:'1인 AI 사업자',name:'고객 제안과 주간 운영',rules:'고객이 요청한 범위와 확인되지 않은 가정을 구분한다. 제안서는 목표, 범위, 일정, 검토할 질문 순으로 쓴다. 확인되지 않은 비용이나 성과를 확정 표현으로 쓰지 않는다.',step:'고객 요청 요약 → 제안 초안 → 마감 배치 → 메일 검토',prompt:'프로젝트 기억을 읽고, 내가 제공하는 고객 요청으로 제안서 초안을 작성해 누리원 승인함에 넣어줘. 확정되지 않은 조건에는 확인 필요라고 표시해줘.'},
    content:{label:'콘텐츠 크리에이터',name:'주간 콘텐츠 제작',rules:'독자가 바로 사용할 수 있는 예시를 넣는다. 인용과 이미지의 출처를 확인한다. 채널마다 첫 문장과 길이를 조정하고, 과장 표현을 피한다.',step:'아이디어 → 카드뉴스 원고 → 채널별 문구 → 게시 전 검토',prompt:'프로젝트 기억을 읽고 내가 주는 주제를 바탕으로 카드뉴스 5장은 카드뉴스 도구로, 채널별 문구는 별도의 콘텐츠 초안으로 작성해 누리원 승인함에 넣어줘.'},
    seller:{label:'개인마켓 셀러',name:'상품 출시 준비',rules:'제공받은 상품 사양만 사용한다. 배송, 반품, 가격 등 미정인 조건은 확인 필요로 표시한다. 고객 정보는 초안에 포함하지 않는다.',step:'실제 상품 자료 → 상세페이지 문구 → 고객 질문 → 판매 전 점검',prompt:'프로젝트 기억을 읽고 내가 제공하는 상품 자료로 상세페이지 문구와 고객 질문 답변 초안을 작성해 누리원 승인함에 넣어줘.'},
    personal:{label:'개인 업무',name:'내 일과 자료 정리',rules:'마감이 가까운 일부터 정리한다. 문서는 제목, 정리 위치, 다음 할 일만 간단히 적는다. 가족이나 지인의 정보를 별도 승인 없이 공유하지 않는다.',step:'오늘 할 일 → 집중 시간 → 자료 정리 → 확인',prompt:'오늘 업무와 프로젝트 기억을 읽고, 중요한 일 세 가지와 자료 정리 순서를 제안해서 누리원 승인함에 넣어줘.'},
  };
  let pane='projects', owner=null, controller=null, data=null, projectId=null, detailId=null, selectedTemplate=null, showHistory=false;
  const home=document.getElementById('personal-resume');
  let homeRead=null,activityData=null,profileData=null,projectFilter='';
  let weeklyProject='',weeklyStart='',weeklyData=null,weeklyRead=0;
  let running=false, resume=null, channels=null, checkingChannels=false, channelError=false, channelFilter='all';
  const now=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'});
  function today(){return now.format(new Date());}
  function connectionURL(){return location.origin+'/api/one/mcp';}
  function status(message){const el=root.querySelector('[data-workbench-status]');if(el)el.textContent=message;}
  function action(label,key,id='',tone=''){return '<button type="button" class="btn'+(tone?' '+tone:'')+'" data-action="'+key+'" data-id="'+esc(id)+'">'+label+'</button>';}
  const selectProject=(selected=projectId)=>'<option value="">선택 안 함</option>'+data.projects.map(p=>'<option value="'+esc(p.id)+'"'+(p.id===selected?' selected':'')+'>'+esc(p.name)+'</option>').join('');
  // 프로젝트 기억의 최근 갱신·프리셋·자료 출처. 모두 사용자가 직접 쓰고 고치는 글이며 화면에는 이스케이프해서만 넣는다.
  const memoryDay=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',year:'numeric',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const memoryWhen=value=>{const at=new Date(value??'');return Number.isNaN(+at)?'':memoryDay.format(at);};
  const httpsLink=value=>{try{const url=new URL(String(value));return url.protocol==='https:'&&!url.username&&!url.password?url.href:'';}catch{return '';}};
  const presetFields=[['weekly','presetWeekly','주간 리뷰','예: 매출·문의·미완료 순으로 정리하고 다음 주 첫 행동을 한 줄로'],
    ['content','presetContent','콘텐츠','예: 첫 문장은 질문으로, 과장 표현 금지, 출처가 필요한 수치는 표시'],
    ['mail','presetMail','메일','예: 존댓말, 세 문단 이내, 약속한 날짜는 확인 필요로 표시']];
  function memoryFields(project){
    const presets=project?.presets??{},sources=project?.sources??[];
    const updated=project?'<p class="workbench-muted" data-project-updated>기억 v'+esc(project.version)+(memoryWhen(project.updatedAt)?' · 최근 갱신 '+esc(memoryWhen(project.updatedAt)):'')+'</p>':'';
    const lines=sources.map(row=>row.label+(row.ref?' | '+row.ref:'')).join('\n');
    return updated+'<details data-project-presets'+(Object.keys(presets).length?' open':'')+'><summary>프로젝트 프리셋 (주간 리뷰·콘텐츠·메일)</summary>'+
      '<p class="workbench-muted">이 프로젝트에서 주간 리뷰·콘텐츠 초안·메일 초안을 만들 때 누리원 AI 비서가 함께 참고합니다. 연결한 AI는 프로젝트 기억 조회로 읽습니다.</p>'+
      presetFields.map(([kind,name,label,hint])=>'<label>'+label+'<textarea name="'+name+'" rows="2" maxlength="600" placeholder="'+esc(hint)+'">'+esc(presets[kind])+'</textarea></label>').join('')+'</details>'+
      '<details data-project-sources'+(sources.length?' open':'')+'><summary>자료와 출처 ('+sources.length+')</summary>'+
      (sources.length?'<ul class="workbench-list workbench-sources">'+sources.map(row=>'<li><strong>'+esc(row.label)+'</strong>'+
        (httpsLink(row.ref)?'<a class="personal-link" href="'+esc(httpsLink(row.ref))+'" target="_blank" rel="noopener noreferrer">'+esc(row.ref)+'</a>':row.ref?'<small>'+esc(row.ref)+'</small>':'')+
        (memoryWhen(row.addedAt)?'<small>추가 '+esc(memoryWhen(row.addedAt))+'</small>':'')+'</li>').join('')+'</ul>':'')+
      '<label>자료 목록 (한 줄에 하나, 최대 12개)<textarea name="sourceLines" rows="3" maxlength="4800" placeholder="자료 이름 | https://주소 또는 위치 메모">'+esc(lines)+'</textarea></label>'+
      '<small>초안에 쓴 문장과 자료의 출처를 적어 두면 업무 검색과 AI 답변에서 함께 확인할 수 있습니다.</small></details>';
  }
  function memoryPayload(payload){
    payload.presets=Object.fromEntries(presetFields.map(([kind,name])=>[kind,String(payload[name]??'').trim()]));
    const sources=String(payload.sourceLines??'').split(/\r?\n/).map(line=>line.trim()).filter(Boolean).map(line=>{
      const at=line.indexOf('|');
      return at<0?{label:line,ref:''}:{label:line.slice(0,at).trim(),ref:line.slice(at+1).trim()};
    });
    for(const [,name] of presetFields)delete payload[name];
    delete payload.sourceLines;
    if(sources.length>12)return '자료 출처는 12개까지 저장할 수 있습니다.';
    if(sources.some(row=>!row.label||row.label.length>80||row.ref.length>300))return '자료 이름(80자 이내)과 주소·메모(300자 이내)를 확인해 주세요.';
    payload.sources=sources;
    return '';
  }
  function projects(){
    const project=data.projects.find(p=>p.id===projectId);
    const template=templates[selectedTemplate];
    const related=project?data.decisions.filter(row=>row.projectId===project.id):[];
    const starter=!data.projects.length||!!template;
    const firstRun=starter?'<section class="workbench-narrow"><h2>첫 업무 시작</h2><p>자주 할 일을 선택하면 업무 원칙과 첫 검토 항목을 준비합니다.</p>'+
      '<div class="workbench-actions workbench-starter-options">'+Object.entries(templates).map(([id,value])=>
        '<button type="button" class="btn" data-action="template" data-id="'+id+'" aria-pressed="'+(selectedTemplate===id)+'">'+esc(value.label)+'</button>').join('')+'</div>'+
      (template?'<p>'+esc(template.step)+'</p>'+action('프로젝트와 첫 업무 만들기','start',selectedTemplate)+
        '<details><summary>연결한 AI에 요청하기</summary><p>'+esc(template.prompt)+'</p>'+
        '<div class="workbench-actions">'+action('요청 문장 복사','copy-example',selectedTemplate)+
        '<a class="personal-link" href="#workbench" data-action="connect-pane">AI 연결 확인</a></div></details>':'')+'</section>':'';
    const waiting=related.filter(row=>row.status==='pending').length;
    const next=project?'<section class="workbench-narrow"><div class="workbench-heading"><h2>이 프로젝트 이어서 하기</h2>'+
      '<div class="workbench-actions">'+action('콘텐츠 묶음 만들기','open-pack',project.id)+action('프로젝트 AI 대화','project-chat',project.id)+action('프로젝트 승인함'+(waiting?' ('+waiting+')':''),'project-queue',project.id)+action('주간 리뷰 열기','project-weekly',project.id)+action('프로젝트 기록','project-records',project.id)+action('할 일 추가','project-task',project.id)+'</div>'+'</div>'+
      (related.length?'<ul class="workbench-list">'+related.slice(0,6).map(row=>'<li>'+action(esc(row.title),'go-review',row.id)+
      '<small>'+decisionLabel(row)+'</small></li>').join('')+'</ul>'+(related.length>6?'<p class="workbench-muted">'+(related.length-6)+'건 더 있음 · ‘프로젝트 승인함’에서 볼 수 있습니다.</p>':'')+packProgress(related):'<p class="workbench-muted">이 프로젝트에 연결된 제안이 없습니다.</p>')+
      contentForm(project.id)+'</section>':'';

    return firstRun+next+'<div class="workbench-body'+(starter?' workbench-body-single':'')+'">'+
      '<section><h2>프로젝트 기억</h2><p class="workbench-muted">프로젝트마다 말투, 기준, 확인할 사실을 저장합니다. 연결된 AI는 선택한 프로젝트의 기억을 읽습니다.</p>'+
      '<ul class="workbench-list">'+data.projects.map(p=>'<li>'+action(esc(p.name),'edit',p.id)+'</li>').join('')+'</ul>'+
      '<form data-form="project" class="personal-form"><label>프로젝트 이름<input name="name" maxlength="80" required value="'+esc(project?.name??template?.name)+'"></label>'+
      '<label>AI가 참고할 업무 원칙<textarea name="rules" rows="4" maxlength="1600" required>'+esc(project?.rules??template?.rules)+'</textarea></label>'+
      memoryFields(project)+
      '<div class="workbench-actions"><button class="btn primary" type="submit">기억 저장</button>'+
      (project?action('새 프로젝트','new')+action('기억 삭제','remove-project',project.id):'')+'</div></form></section>'+
      (!starter?'<section><h2>업무별 시작 가이드</h2><ul class="workbench-list">'+Object.entries(templates).map(([id,entry])=>
        '<li class="workbench-guide-item"><strong>'+entry.label+'</strong><p>'+entry.step+'</p>'+'<button type="button" class="btn" data-action="template" data-id="'+id+'" aria-label="'+esc(entry.label)+' 예제로 시작">예제로 시작</button></li>').join('')+'</ul></section>':'')+'</div>';
  }

  function schedule(){
    return '<section class="workbench-narrow"><h2>빈 시간에 할 일 배치</h2><p class="workbench-muted">선택한 날의 빈 시간에 마감이 가까운 할 일을 30분씩 배치합니다. 날짜가 없는 할 일은 제외합니다. 기존 마감과 일정을 유지하고 제안은 승인함에서 확인합니다.</p>'+
      '<form class="personal-form" data-form="plan"><label>배치할 날짜<input type="date" name="day" min="'+today()+'" value="'+today()+'" required></label>'+
      '<label>관련 프로젝트<select name="projectId">'+selectProject()+'</select></label>'+
      '<div class="workbench-time"><label>시작 시간<input type="time" name="start" value="09:00" required></label><label>끝 시간<input type="time" name="end" value="18:00" required></label></div>'+
      '<label class="workbench-check"><input type="checkbox" name="projectOnly"> 선택한 프로젝트의 할 일만 배치</label>'+
      '<small>한국 시간 기준. 시간이 있는 일정과 예약은 시작부터 30분을 비워 둡니다.</small>'+
      '<div><button class="btn primary" type="submit">일정 제안 만들기</button></div></form><a class="personal-link" href="#schedule">내 일정 보기</a></section>';
  }
  const decisionLabel=row=>({pending:'검토 대기',applied:'승인 완료',declined:'반려',undone:'되돌림'})[row.status]||'';
  // 작성 중인 묶음 입력은 같은 계정의 같은 문서 안에서만 프로젝트별로 보관한다. 다른 계정이면 읽지 않는다.
  const packDrafts={owner:null,map:new Map()};
  const packFields=['title','topic','short','blog','social','card'];
  const packDraft=id=>packDrafts.owner&&packDrafts.owner===owner?packDrafts.map.get(id)||null:null;
  const packFormat={short:'숏폼 대본',blog:'블로그 초안',social:'SNS 문구',cards:'카드뉴스'};
  // 승인 뒤 열리는 곳. 묶음 형식이 없는 기존 콘텐츠와 SNS 문구만 SNS 게시 초안으로 간다.
  function handoffLabel(row){
    const format=row.pack?.format;
    if(row.category==='cards')return row.cardId?'SNS 카드 게시 초안 열기':'';
    if(row.category==='content')return !row.pack||format==='social'?'게시 초안 열기':format==='blog'?'블로그 노트로 열기':format==='short'?'숏폼 대본 노트로 열기':'노트로 열기';
    return ({mail:'메일 초안 열기',drive:'정리 메모 열기',business:'업무 메모 열기',seller:'판매 준비 메모 열기'})[row.category]||'';
  }
  function packRows(row){return row.pack?data.decisions.filter(item=>item.pack?.id===row.pack.id).reverse():[];}
  function packProgress(rows){
    const packs=new Map();
    rows.filter(row=>row.pack).forEach(row=>{if(!packs.has(row.pack.id))packs.set(row.pack.id,[]);});
    return [...packs.keys()].slice(0,2).map(id=>{
      const list=packRows({pack:{id}});
      const wait=list.filter(row=>row.status==='pending').length,done=list.filter(row=>row.status==='applied').length;
      return '<div class="workbench-pack"><strong>'+esc(list[0].pack.topic.slice(0,60))+'</strong><small>'+(wait?'검토할 초안 '+wait+'건':'검토 끝')+(done?' · 승인 '+done+'건':'')+'</small>'+
        '<ul class="workbench-list">'+list.map(row=>'<li data-status="'+row.status+'">'+action(esc(packFormat[row.pack.format]||row.title),'go-review',row.id)+
        '<small>'+decisionLabel(row)+(row.status==='applied'&&handoffLabel(row)?' · 다음: '+handoffLabel(row):'')+'</small></li>').join('')+'</ul></div>';
    }).join('');
  }
  function contentForm(id){
    const draft=packDraft(id)||{};
    const field=name=>esc(draft[name]??'');
    return '<details data-pack-form'+(packDraft(id)?' open':'')+'><summary>콘텐츠 묶음 만들기</summary><form class="personal-form" data-form="content-pack">'+
      '<input type="hidden" name="projectId" value="'+esc(id)+'">'+
      '<label>묶음 제목<input name="title" maxlength="80" required value="'+field('title')+'"></label><label>주제와 원본 자료<textarea name="topic" rows="3" maxlength="2000" required>'+field('topic')+'</textarea></label>'+
      '<label>숏폼 대본<textarea name="short" rows="3" maxlength="4000">'+field('short')+'</textarea></label><label>블로그 초안<textarea name="blog" rows="3" maxlength="4000">'+field('blog')+'</textarea></label>'+
      '<label>SNS 문구<textarea name="social" rows="3" maxlength="4000">'+field('social')+'</textarea></label>'+
      '<label>카드뉴스 JSON<textarea name="card" rows="3" maxlength="18000">'+field('card')+'</textarea></label>'+
      '<div class="workbench-actions"><button class="btn primary" type="submit">초안을 승인함에 추가</button>'+
      action('AI 요청 예시 복사','copy-pack',id)+'</div></form></details>';
  }
  function approvals(){
    const decision=data.decisions.find(item=>item.id===detailId);
    const rows=data.decisions.filter(item=>(!projectFilter||item.projectId===projectFilter)&&(showHistory?item.status!=='pending':item.status==='pending'));
    const statusText={pending:'검토 대기',applied:'승인 완료',declined:'반려',undone:'되돌림'};
    let details='<p class="personal-empty">목록에서 검토할 항목을 고르세요.</p>';
    if(decision) {
      const project=data.projects.find(item=>item.id===decision.projectId);
      const stale=decision.projectId&&(!project||decision.projectVersion&&project.version!==decision.projectVersion);
      const link=handoffLabel(decision);
      const siblings=packRows(decision),nextWaiting=siblings.find(row=>row.status==='pending'&&row.id!==decision.id);
      const packLine=siblings.length>1?'<p class="workbench-muted" data-pack-remaining>이 묶음 '+siblings.length+'건 · 검토 대기 '+siblings.filter(row=>row.status==='pending').length+'건 · 승인 '+siblings.filter(row=>row.status==='applied').length+'건</p>':'';
      const cardList=decision.card?.slides.map((slide,index)=>'<li><small>'+(index+1)+'장</small><strong>'+esc(slide.headline)+'</strong><p>'+esc(slide.body)+'</p>'+
        (decision.status==='applied'&&decision.cardId?'<a class="btn" href="/api/personal/ai/cards/'+esc(decision.cardId)+'?slide='+index+'" target="_blank" rel="noopener">이미지 확인</a>':'')+'</li>').join('');
      details='<section class="workbench-detail">'+action('목록으로','close-review')+'<h3>'+esc(decision.title)+'</h3><p class="workbench-muted">'+esc([statusText[decision.status],decision.source,project?.name].filter(Boolean).join(' · '))+(project&&decision.projectVersion?' (기억 v'+esc(decision.projectVersion)+')':'')+'</p>'+
        '<p>'+esc(decision.text)+'</p>'+packLine+
        (decision.pack?'<details><summary>원본 자료와 이 묶음의 다른 초안</summary><p>'+esc(decision.pack.topic)+'</p><ul class="workbench-list">'+
          data.decisions.filter(row=>row.pack?.id===decision.pack.id&&row.id!==decision.id).map(row=>'<li>'+action(esc(row.title),'go-review',row.id)+'</li>').join('')+'</ul></details>':'')+
        (decision.originalText?'<details open><summary>수정 전 초안</summary><p>'+esc(decision.originalText)+'</p></details>':'')+
        (decision.status==='pending'&&!decision.card&&!decision.moves?'<details><summary>초안 수정</summary><form class="personal-form" data-form="revise">'+
          '<label>수정안<textarea name="text" maxlength="4000" rows="4" required>'+esc(decision.text)+'</textarea></label><div><button class="btn" type="submit">수정안 저장</button></div></form></details>':'')+
        (stale?'<p>초안 제안 이후 프로젝트 기억이 바뀌었습니다. 최신 기준과 대조해 주세요.</p>':'')+
        (decision.moves?'<ul class="workbench-list">'+decision.moves.map(move=>'<li><time>'+esc(move.day+' '+move.time)+'</time><strong>'+esc(move.title)+'</strong></li>').join('')+'</ul>':'')+
        (cardList?'<ol class="workbench-list">'+cardList+'</ol>':'')+
        '<div class="workbench-actions">'+(decision.status==='pending'?action(decision.category==='schedule'?'승인하고 일정에 반영':cardList?'승인하고 이미지 만들기':'초안 승인','approve',decision.id,'primary')+action('반려','decline',decision.id,'cw-danger'):'')+
        (decision.status==='applied'&&!cardList?action('되돌리기','undo',decision.id)+(!['schedule','cards'].includes(decision.category)?action('초안 복사','copy-draft',decision.id)+(link?action(link,'open-draft',decision.id):'')+(decision.category==='drive'?'<a href="#files">비공개 저장소</a>':''):''):'')+
        (decision.status==='applied'&&cardList&&link?action(link,'open-draft',decision.id):'')+
        (nextWaiting?action('다음 검토할 초안','go-review',nextWaiting.id):'')+(project?action('프로젝트로 돌아가기','back-project',project.id):'')+'</div></section>';
    }
    return '<div class="workbench-body workbench-review"'+(decision?' data-detail-open':'')+'><section class="workbench-queue"><div class="workbench-heading"><h2>검토할 제안</h2>'+action(showHistory?'대기 항목':'처리 내역','history')+'</div>'+
      (projectFilter?'<div class="workbench-actions"><small>'+esc(data.projects.find(row=>row.id===projectFilter)?.name)+'</small>'+action('모든 프로젝트','all-projects')+'</div>':'')+
      (rows.length?'<ul class="workbench-list">'+rows.map(row=>'<li>'+action(esc(row.title),'review',row.id)+'<small>'+esc(categories[row.category])+' · '+statusText[row.status]+'</small></li>').join('')+'</ul>':'<p class="personal-empty">'+(showHistory?'처리한 제안이 없습니다.':'대기 중인 제안이 없습니다.')+'</p>')+
      '<details><summary>직접 초안 추가</summary><form class="personal-form" data-form="draft"><label>업무 종류<select name="category">'+Object.entries(categories).filter(([id])=>!['schedule','cards'].includes(id)).map(([id,label])=>'<option value="'+id+'">'+label+'</option>').join('')+'</select></label>'+
      '<label>관련 프로젝트<select name="projectId">'+selectProject()+'</select></label><label>제목<input name="title" maxlength="160" required></label>'+
      '<label>초안<textarea name="text" rows="4" maxlength="4000" required></textarea></label><div><button class="btn primary" type="submit">승인함에 추가</button></div></form></details>'+
      '<details><summary>구독 AI 카드뉴스 가져오기</summary><form class="personal-form" data-form="cards-import">'+
      '<p class="workbench-muted">직접 연결 메뉴가 없어도 AI에서 받은 카드뉴스 답변으로 이미지를 만들 수 있습니다.</p>'+
      '<div>'+action('카드뉴스 요청 예시 복사','copy-card-prompt')+'</div>'+
      '<label>관련 프로젝트<select name="projectId">'+selectProject()+'</select></label>'+
      '<label>AI가 반환한 카드뉴스 JSON<textarea name="text" rows="5" maxlength="18000" required></textarea></label>'+
      '<div><button type="submit" class="btn primary">카드뉴스 검토 요청</button></div></form></details></section>'+details+'</div>';
  }

  const serviceNames={instagram:'Instagram',threads:'Threads',youtube:'YouTube',x:'X'};
  const channelFilters={all:'전체',attention:'조치 필요',setup:'앱 준비'};

  function channelRow({name,state,href,label,service,recover}){
    const target=service?' data-connect-service="'+service+'"'+(recover?' data-connect-recover':''):'';
    return '<li><div><strong>'+name+'</strong><p>'+state+'</p></div><a class="btn" href="'+href+'"'+target+
      ' aria-label="'+name+' '+label+'">'+label+'</a></li>';
  }

  function storageRow(name,href,channel,readyLabel){
    const connected=channel?.connected, paused=connected&&channel.paused;
    const reconnect=!connected&&channel?.hasSavedConnection;
    const attention=!channel||paused||reconnect;
    const setup=!!channel&&!channel.configured;
    const state=!channel?'상태 확인 실패':paused?'발송 일시정지':connected?'계정 연결됨':
      reconnect?'다시 연결 필요':setup?'운영 앱 준비 필요':'계정 연결 가능';
    const label=!channel?'화면 확인':paused?'일시정지 확인':connected?readyLabel:
      reconnect?'다시 연결':setup?'설정 안내':'연결 화면';
    return {name,href,state,label,attention,setup};
  }

  function socialRow(name,service,channel){
    const recover=!!channel?.stale;
    const attention=!channel||recover||!!channel.paused;
    const setup=!!channel&&!channel.configured;
    const state=!channel?'상태 확인 실패':channel.connected?channel.connected+'개 연결'+(channel.paused?' · '+channel.paused+'개 일시정지':'')+
      (recover?' · '+channel.stale+'개 재연결 필요':''):recover?'다시 연결 필요':setup?'운영 앱 준비 필요':'계정 연결 가능';
    const label=!channel?'화면 확인':recover?'다시 연결':channel.paused?'일시정지 확인':
      channel.connected?'계정 보기':setup?'설정 안내':'연결 화면';
    return {name,state,label,service,recover,attention,setup,href:'#social'};
  }

  function channelOverview(){
    if(!channels)return '<p role="status" class="workbench-muted">'+(channelError?'연결 상태를 불러오지 못했습니다.':'연결 상태를 확인하고 있습니다.')+'</p>'+
      (channelError?action('상태 다시 확인','retry-channels'):'');
    const {social,mail,drive}=channels;
    const work=[storageRow('Google Drive','#files',drive,'저장소 열기'),storageRow('Gmail',mail?.connected&&!mail.paused?'#mail':'#mail?tab=accounts',mail,'메일 열기')];
    const sns=Object.entries(serviceNames).map(([id,name])=>socialRow(name,id,social?.find(row=>row.id===id)));
    const counts={all:work.length+sns.length,attention:0,setup:0};
    for(const item of [...work,...sns]){
      if(item.attention)counts.attention++;
      if(item.setup)counts.setup++;
    }
    const show=item=>channelFilter==='all'||item[channelFilter];
    const list=rows=>'<ul class="workbench-list workbench-channel-list">'+rows.map(channelRow).join('')+'</ul>';
    const workRows=work.filter(show),snsRows=sns.filter(show);
    return '<div class="workbench-channel-filters" role="group" aria-label="작업 채널 상태 필터">'+
      Object.entries(channelFilters).map(([id,label])=>'<button type="button" data-channel-filter="'+id+'" aria-pressed="'+
        (channelFilter===id)+'">'+label+' <span>'+counts[id]+'</span></button>').join('')+'</div>'+
      (workRows.length?list(workRows):'')+(snsRows.length?'<h3>SNS</h3>'+list(snsRows):'')+
      (!counts[channelFilter]?'<p class="workbench-muted workbench-channel-empty" role="status">'+
        (channelFilter==='attention'?'다시 연결하거나 확인할 작업 채널이 없습니다.':'앱 설정을 기다리는 작업 채널이 없습니다.')+'</p>':'');
  }

  function connect(){
    return '<div class="workbench-body workbench-connections"><section class="personal-sheet workbench-connection-panel" aria-labelledby="workbench-channels-title"><h2 id="workbench-channels-title">내 작업 채널</h2><a class="personal-link" href="#guide-connections">서비스 연결 가이드</a> <a class="personal-link" href="#connector-workflow">Gmail·캘린더·Notion·GitHub·Analytics·카카오톡 연결 작업</a><div data-channel-overview>'+channelOverview()+'</div><h3>캘린더</h3><ul class="workbench-list workbench-channel-list">'+[
      {name:'Google Calendar',state:'개별 일정 작성',label:'일정 열기',href:'#schedule'},
      {name:'Apple 캘린더 · Outlook',state:'주간 일정 파일 가져오기',label:'사용 방법',href:'#guide-connections'}
    ].map(channelRow).join('')+'</ul></section><section class="personal-sheet workbench-connection-panel" aria-labelledby="workbench-ai-title"><h2 id="workbench-ai-title">본인 AI 구독 연결</h2><p class="workbench-muted">AI 앱에서 누리원을 한 번 연결하면 같은 대화에서 내 프로젝트와 업무를 조회하고 승인함에 초안을 넣을 수 있습니다. 연결은 최대 30일 동안 유지됩니다.</p>'+
      '<ul class="workbench-list workbench-scope-list" aria-label="연결한 AI의 권한 범위"><li><strong>연결한 AI가 할 수 있는 일</strong><p>내 프로젝트 기억·오늘 업무·주간 리뷰 조회, 초안을 승인함에 넣기. 본인 계정의 자료만 읽습니다.</p></li>'+
      '<li><strong>누리원에서 직접 승인해야 하는 일</strong><p>메일 발송, SNS 게시, Google Calendar 일정 등록. 연결한 AI는 이 작업을 실행할 수 없습니다.</p></li></ul>'+
      '<div class="workbench-address"><p>누리원 서버 주소</p><div class="workbench-copy"><code id="workbench-server-address">'+esc(connectionURL())+'</code>'+
      action('주소 복사','copy-url')+'</div></div>'+
      '<ul class="workbench-list workbench-provider-list">'+Object.entries(providers).map(([id,[name,instructions,link]])=>{
        const active=data.connections?.find(c=>c.provider===id&&c.active);
        return '<li><div class="workbench-provider-heading"><strong>'+name+'</strong><span>'+(active?'연결됨':unsupportedApp.has(id)?'연결 안 됨':'연결 필요')+'</span></div>'+
          '<p>'+instructions+'</p>'+(active?'<p class="workbench-muted">'+(active.socialRead?'SNS 목록 조회 허용':'SNS 목록 조회는 AI 앱에서 다시 연결')+'</p>':'')+
          '<div class="workbench-actions"><a class="btn" href="'+link+'" target="_blank" rel="noopener noreferrer">'+name+' 열기</a>'+
          (active?action('연결 끊기','disconnect',id):'')+'</div></li>';
      }).join('')+'</ul><p>누리원 AI 비서의 API 연결과 구독 AI로 요청을 보내는 기능도 사용할 수 있습니다. API 키와 모델은 각자 본인 계정에 저장하며, 모델은 각 제공사의 공식 모델 목록에서 확인된 것만 저장됩니다.</p>'+
      '<div class="workbench-actions">'+action('AI 비서 열기','open-ai')+'</div>'+
      '<h3>아직 연결되지 않은 방식</h3><ul class="workbench-list workbench-scope-list">'+
      '<li><div class="workbench-provider-heading"><strong>ChatGPT 구독으로 누리원이 직접 답변 만들기</strong><span>연결 안 됨</span></div><p>OpenAI의 구독 사용 로그인은 오픈소스·로컬 실행 앱이 대상이고, 누리원 같은 원격 서비스는 별도 승인이 필요합니다. 승인 전에는 위의 ‘AI 앱에서 누리원 연결’이나 본인 API 키를 사용하세요.</p></li>'+
      '<li><div class="workbench-provider-heading"><strong>Google Workspace 공식 MCP</strong><span>연결 안 됨</span></div><p>누리원과 연결되어 있지 않습니다. Gmail과 Google Calendar는 ‘연결 작업’에서 본인이 승인한 범위로만 사용합니다.</p></li></ul></section></div>';
  }
  function activity(){
    const labels={review:'확인 필요',scheduled:'예약됨',sent:'발송 완료',published:'게시 완료',sending:'발송 중',publishing:'게시 중',cancelled:'취소'};
    return '<section class="workbench-narrow"><div class="workbench-heading"><h2>최근 게시·발송 내역</h2>'+action('내역 갱신','refresh-activity')+'</div>'+
      (activityData?.error?'<p role="status">실행 내역을 불러오지 못했습니다.</p>':!activityData?'<p>내역을 불러오고 있습니다.</p>':
       activityData.length?'<ul class="workbench-list workbench-activity">'+activityData.map(item=>'<li><div><strong>'+esc(item.title)+'</strong><small>'+
       esc(item.kind==='mail'?'Gmail':serviceNames[item.provider]||'SNS')+' · '+labels[item.status]+'</small>'+
       (item.reason?'<p>'+esc(item.reason)+'</p>':'')+'</div>'+
       action(item.status==='review'?(item.unconfirmed?'결과 확인':'작업 복구'):'작업 보기','open-activity',item.id)+'</li>').join('')+'</ul>':
       '<p class="personal-empty">아직 처리할 게시·발송 내역이 없습니다.</p>')+'</section>';
  }
  function preferences(){
    return '<section class="workbench-narrow"><h2>내 업무 선호</h2>'+
      '<p class="workbench-muted">누리원 AI 비서에 적용됩니다. 외부 구독 AI에서 쓰려면 직접 복사해 요청에 추가하세요.</p>'+
      (!profileData||profileData.error?'<p>'+(!profileData?'선호를 불러오는 중입니다.':'선호를 불러오지 못했습니다.')+'</p>'+
        (profileData?.error?action('다시 불러오기','refresh-profile'):''):
        '<form class="personal-form" data-form="profile"><label>업무 시간·글쓰기 톤·검토 기준<textarea name="instructions" rows="5" maxlength="1200" placeholder="예: 오전에는 집중 업무를 먼저 배치">'+
        esc(profileData.instructions)+'</textarea></label><div class="workbench-actions"><button class="btn primary" type="submit">선호 저장</button>'+
        (profileData.instructions?action('저장한 선호 복사','copy-profile'):'')+'</div></form>')+'</section>';
  }
  const calendarDay=(date,offset)=>new Date(Date.parse(date+'T00:00:00Z')+offset*86400000).toISOString().slice(0,10);
  const currentWeek=()=>{const date=today();return calendarDay(date,-((new Date(date+'T00:00:00Z').getUTCDay()+6)%7));};
  const repeatLabels={daily:'매일',weekly:'매주',monthly:'매월'};
  // 화면에 적는 날짜는 목록과 같은 점 표기. 입력 값·파일 이름·서버로 보내는 값은 그대로다.
  const shownDay=date=>String(date??'').replaceAll('-','.');
  const listReview=(rows,body,empty)=>rows.length?'<ul class="workbench-list">'+rows.map(body).join('')+'</ul>':'<p class="personal-empty">'+empty+'</p>';
  // 주간 리뷰의 일정·콘텐츠 기록. 서버가 확인한 상태만 표시하고, 확인하지 못한 결과를 완료로 바꿔 쓰지 않는다.
  const scheduleStates={proposed:'승인 대기',expired:'제안 만료',registered:'등록 완료',uncertain:'등록 여부 미확인',failed:'등록 실패'};
  const deliveryStates={draft:'초안',review:'확인 필요',scheduled:'예약됨',sent:'발송 완료',published:'게시 완료',sending:'발송 중',publishing:'게시 중',cancelled:'취소'};
  const reviewStamp=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'long',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const reviewWhen=value=>{const at=new Date(value??'');return Number.isNaN(+at)?'':reviewStamp.format(at);};
  const scheduleSource=row=>[row.source?.label?'출처 '+row.source.label:'',row.source?.contact?'연락 '+row.source.contact:''].filter(Boolean).join(' · ');
  function scheduleCounts(rows){
    return [['제안',rows.length],['승인',rows.filter(row=>row.approvedAt).length],['등록',rows.filter(row=>row.state==='registered').length],
      ['실패',rows.filter(row=>row.state==='failed').length],['미확인',rows.filter(row=>row.state==='uncertain').length]];
  }
  function deliveryState(row){
    if(row.connected===false)return (row.kind==='mail'?'Gmail':'SNS 계정')+' 연결 안 됨 · '+(deliveryStates[row.status]||'상태 확인 불가');
    return (deliveryStates[row.status]||'상태 확인 불가')+(row.unconfirmed?' · 결과 미확인':'')+(row.connected===null?' · 채널 상태 확인 불가':'')+(row.paused?' · 일시정지':'');
  }
  function weeklySchedules(review){
    const rows=review.schedules??[];
    const counts='<ul class="workbench-week-counts" aria-label="일정 제안 현황">'+scheduleCounts(rows).map(([label,count])=>
      '<li><strong>'+count+'</strong><span>'+label+'</span></li>').join('')+'</ul>';
    return '<section class="workbench-week-schedules"><h3>일정 제안과 등록</h3><p class="workbench-muted">승인한 제안만 Google Calendar에 한 번 등록합니다. 등록을 확인하지 못한 일정은 완료로 세지 않습니다.</p>'+
      (rows.length?counts:'')+listReview(rows,row=>'<li data-schedule-state="'+esc(row.state)+'"><strong>'+esc(row.title)+'</strong>'+
        '<small>'+esc([reviewWhen(row.start),scheduleStates[row.state]||'상태 확인 불가'].filter(Boolean).join(' · '))+'</small>'+
        (scheduleSource(row)?'<small>'+esc(scheduleSource(row))+'</small>':'')+
        (row.state==='registered'&&row.receipt?.confirmedAt?'<small>'+esc('등록 확인 '+reviewWhen(row.receipt.confirmedAt))+'</small>':'')+
        (row.failure?.message?'<p>'+esc(row.failure.message)+'</p>':'')+
        (row.state==='uncertain'||row.state==='failed'||row.state==='proposed'?'<a class="personal-link" href="#connector-workflow?service=calendar">'+
          (row.state==='proposed'?'연결 작업에서 승인하기':'연결 작업에서 다시 확인')+'</a>':'')+'</li>',
        '이 주에 만든 일정 제안이 없습니다.')+
      '<a class="personal-link" href="#connector-workflow?service=gmail">메일에서 할 일과 일정 제안 만들기</a></section>';
  }
  function weeklyRecords(review){
    const drafts=review.drafts??[],deliveries=review.deliveries??[],channels=review.channels;
    const social=channels?.social,mail=channels?.mail;
    const connected=[mail?.connected?'Gmail'+(mail.paused?'(일시정지)':''):'',...(social??[]).map(row=>(serviceNames[row.provider]||'SNS')+' '+row.label+(row.paused?'(일시정지)':''))].filter(Boolean);
    const channelLine=!channels||social===null&&mail===null?'채널 연결 상태를 확인하지 못했습니다.':
      connected.length?'연결한 채널: '+connected.join(', '):'연결한 메일·SNS 채널이 없습니다. 초안은 저장되지만 발송·게시는 채널을 연결한 뒤에만 할 수 있습니다.';
    return '<section class="workbench-week-records"><h3>콘텐츠·메일 기록</h3><p class="workbench-muted">'+esc(channelLine)+'</p>'+
      '<h4>초안과 승인</h4>'+listReview(drafts,row=>'<li><a class="personal-link" href="?review='+encodeURIComponent(row.id)+'#workbench">'+esc(row.title)+'</a>'+
        '<small>'+esc([categories[row.category]||'초안',decisionLabel(row),row.source].filter(Boolean).join(' · '))+'</small></li>','이 주에 만든 프로젝트 초안이 없습니다.')+
      '<h4>발송·게시</h4>'+listReview(deliveries,row=>'<li><strong>'+esc(row.title)+'</strong><small>'+
        esc([row.kind==='mail'?'Gmail':[serviceNames[row.provider]||'SNS',row.channel].filter(Boolean).join(' '),deliveryState(row)].join(' · '))+'</small>'+
        '<a class="personal-link" href="#'+(row.kind==='mail'?'mail?tab=send':'social')+'">'+(row.kind==='mail'?'보낼 메일에서 보기':'내 SNS에서 보기')+'</a></li>',
        '이 프로젝트에 연결된 메일·SNS 초안이 없습니다.')+'</section>';
  }
  function weeklyReport(project,review,maxRows=Infinity){
    const {window:dates,completed,unfinished,approvals}=review;
    const line=value=>String(value??'').replace(/\s+/g,' ').trim();
    const show=(title,rows)=>{
      const listed=rows.slice(0,maxRows).map(row=>'- '+line(row.title)+(row.dueOn?' · 마감 '+line(row.dueOn):''));
      if(rows.length>listed.length)listed.push('외 '+(rows.length-listed.length)+'건');
      return [title+' ('+rows.length+'건)',...(listed.length?listed:['없음'])].join('\n');
    };
    return ['프로젝트 주간 리뷰 · '+line(project.name),dates.start+' – '+dates.end+' · 한국 시간',
      show('완료',completed),show('미완료',unfinished),show('현재 승인 대기',approvals),
      // 일정은 서버가 확인한 상태 그대로 적는다. 등록 완료는 Google에서 확인된 일정만이다.
      ['일정 제안과 등록 ('+scheduleCounts(review.schedules??[]).map(([label,count])=>label+' '+count).join(' · ')+')',
        ...((review.schedules??[]).slice(0,maxRows).map(row=>'- '+line(row.title)+' · '+(scheduleStates[row.state]||'상태 확인 불가')+
          (row.source?.label?' · 출처 '+line(row.source.label):'')))].join('\n')].join('\n\n');
  }

  function shareWeekly(key,trigger){
    if(owner!==window.NuriPersonalAccount||!weeklyData||weeklyData.error)return;
    const project=data.projects.find(row=>row.id===weeklyProject);
    if(!project)return;
    if(key==='weekly-ai'){
      // 가져오기 기간은 오늘(한국 시간)과 nextStart 중 늦은 날짜부터. 전부 지났으면 plan 없이 열어 가져오기·JSON 기간을 숨긴다.
      // start는 원래 주 그대로 두어 focusPlanImport가 실제 리뷰 화면과 대조할 수 있게 한다.
      const {nextStart,nextEnd}=weeklyData.window;
      const importFrom=nextStart<today()?today():nextStart;
      const plan=importFrom<=nextEnd?{projectId:project.id,...weeklyData.window,nextStart:importFrom}:null;
      if(!window.NuriPersonalAI?.openWeeklyReview(owner,weeklyReport(project,weeklyData,12),trigger,plan)){
        status('AI 도우미를 열 수 없습니다. 잠시 후 다시 시도해 주세요.');
      }
      return;
    }
    const url=URL.createObjectURL(new Blob([weeklyReport(project,weeklyData)+'\n'],{type:'text/plain;charset=utf-8'}));
    const link=document.createElement('a');
    link.href=url;link.download='nuri-one-weekly-'+weeklyData.window.start+'.txt';
    document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  function parseWeeklyPlan(value){
    const source=value.trim();
    const fenced=source.match(/```(?:json)?[ \t]*\r?\n([\s\S]*?)```/i);
    let rows;
    try{
      const parsed=JSON.parse(fenced?.[1]??source);
      rows=Array.isArray(parsed)?parsed:parsed?.items;
    }catch{
      if(fenced||/^[{\[]/.test(source)&&!/^\[(할 일|일정)\]/.test(source))throw Error('AI 답변의 JSON 전체를 붙여넣어 주세요.');
      let group='';
      rows=source.split(/\r?\n/).flatMap(line=>{
        const heading=line.trim().replace(/^#{1,6}\s+|\*\*|:$/g,'');
        const named=heading.match(/^(?:다음 주\s+)?(할 일|일정)$/);
        if(named){group=named[1];return [];}
        if(/^\s*#{1,6}\s/.test(line))group='';
        const marked=line.match(/^\s*(?:[-*]\s+|\d+[.)]\s+)?\[(할 일|일정)\]\s+(.+)$/);
        const bullet=group&&line.match(/^\s*(?:[-*]\s+|\d+[.)]\s+)(.+)$/);
        if(!marked&&!bullet)return [];
        const kind=(marked?.[1]??group)==='일정'?'schedule':'task';
        const text=(marked?.[2]??bullet[1]).replace(/^\[[xX ]\]\s+/,'').trim();
        const when=text.match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?\s*\|\s*(.+)$/);
        return [{kind,title:when?.[3]??text,dueOn:when?.[1]??'',dueTime:when?.[2]??''}];
      });
    }
    if(!Array.isArray(rows)||rows.length<1||rows.length>20)throw Error('할 일·일정 1~20개가 담긴 AI 답변을 붙여넣어 주세요.');
    return rows.map((row,index)=>{
      if((row?.kind!=='task'&&row?.kind!=='schedule')||typeof row.title!=='string'||!row.title.trim()||row.title.length>160||
        (row.detail!=null&&(typeof row.detail!=='string'||row.detail.length>1000))||
        (row.dueTime!=null&&row.dueTime!==''&&(typeof row.dueTime!=='string'||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(row.dueTime)))){
        throw Error((index+1)+'번째 항목의 제목·유형·시간을 확인해 주세요.');
      }
      // 존재하지 않는 날짜(예: 2월 30일)는 답변 전체를 막지 않고 그 항목만 날짜 보류로 남긴다.
      // 날짜를 비운 채 할 일로 등록되지 않도록 보류 표시는 사용자가 유효한 날짜를 넣을 때까지 등록을 막는다.
      const date=row.dueOn??'';
      if(date!==''&&(typeof date!=='string'||!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date)||
        !Number.isFinite(Date.parse(date+'T00:00:00Z'))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date)){
        return {...row,dueOn:'',held:'원문 날짜 '+String(date).slice(0,20)+'는 없는 날짜입니다'};
      }
      return row;
    });
  }

  function planItemWhen(item,held){
    if(held)return '날짜 보류';
    const date=[item.dueOn,item.dueTime].filter(Boolean).join(' ');
    return date||(item.kind==='schedule'?'날짜 필요':'마감일 없음');
  }
  function togglePlanEditor(button,open){
    button.nextElementSibling.hidden=!open;
    button.setAttribute('aria-expanded',String(open));
  }
  // 상태 문구와 시각 상태(info·pending·error)를 함께 바꾼다. 문구 자체가 정보이며 색은 보조 신호다.
  function planStatus(note,text,state){
    if(!note)return;
    note.textContent=text;
    if(text&&state)note.dataset.state=state;else delete note.dataset.state;
  }
  // 미리보기 항목 진입(T2): 사용자가 정리를 누른 때만 한 번 재생한다. 이후 화면 갱신·패널 이동에서는 다시 재생하지 않고,
  // 모션 감소 설정이나 WAAPI 미지원이면 즉시 최종 상태다. 포커스와 입력은 애니메이션을 기다리지 않는다.
  function revealPlanItems(list){
    if(!('animate' in Element.prototype)||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    [...list.querySelectorAll('h3,[data-weekly-plan-item]')].slice(0,8).forEach((node,index)=>{
      node.animate([{opacity:0,transform:'translateY(6px)'},{opacity:1,transform:'none'}],
        {duration:240,delay:index*28,easing:'cubic-bezier(.22,1,.36,1)',fill:'backwards'});
    });
  }
  function planItemFields(row){
    return Object.fromEntries(['kind','title','detail','dueOn','dueTime'].map(name=>[name,row.querySelector('[name='+name+']').value]));
  }

  function planReview(form,dates){
    const block=form.parentElement;
    const note=block.querySelector('[data-weekly-plan-status]');
    const preview=block.querySelector('[data-form="import-plan"]');
    preview.hidden=true;
    preview.querySelector('[data-weekly-plan-items]').replaceChildren();
    try{
      const rows=parseWeeklyPlan(form.elements.answer.value);
      const min=dates.nextStart<today()?today():dates.nextStart;
      // 가져올 수 있는 기간 밖 날짜도 보류로 표시한다. 입력의 min/max가 등록을 막고, 이유는 미리보기에서 바로 보인다.
      rows.forEach(row=>{
        if(!row.held&&row.dueOn&&(row.dueOn<min||row.dueOn>dates.nextEnd))row.held=row.dueOn+'는 가져올 수 있는 기간('+min+' – '+dates.nextEnd+') 밖입니다';
      });
      const card=(row,index)=>{
        const editor='weekly-plan-'+row.kind+'-'+index;
        return '<div class="workbench-plan-item" data-weekly-plan-item data-plan-kind="'+row.kind+'"'+(row.held?' data-plan-held':'')+'>'+
        '<label class="workbench-check"><input type="checkbox" name="item"><span data-plan-title>'+esc(row.title)+'</span></label>'+
        '<small data-plan-when>'+esc(planItemWhen(row,row.held))+'</small>'+
        (row.held?'<p class="workbench-plan-held" data-plan-held-note>'+esc(row.held)+'. 날짜를 고친 뒤 선택하세요.</p>':'')+
        '<button type="button" class="workbench-quiet" aria-expanded="false" aria-controls="'+editor+'" data-action="plan-edit">항목 수정</button>'+
        '<div class="personal-form workbench-plan-fields" id="'+editor+'" hidden>'+
        '<label>제목<input name="title" maxlength="160" value="'+esc(row.title)+'"></label>'+
        '<label>유형<select name="kind"><option value="task">할 일</option><option value="schedule"'+(row.kind==='schedule'?' selected':'')+'>일정</option></select></label>'+
        '<div class="workbench-time"><label>날짜<input name="dueOn" type="date" min="'+esc(min)+'" max="'+esc(dates.nextEnd)+'" value="'+esc(row.dueOn)+'"></label>'+
        '<label>시간<input name="dueTime" type="time" value="'+esc(row.dueTime)+'"></label></div>'+
        '<label>메모<textarea name="detail" rows="2" maxlength="1000">'+esc(row.detail)+'</textarea></label></div></div>';
      };
      preview.querySelector('[data-weekly-plan-items]').innerHTML=[['task','할 일'],['schedule','일정']].map(([kind,label])=>{
        const matches=rows.filter(row=>row.kind===kind);
        return matches.length?'<section class="workbench-plan-items"><h3>'+label+' '+matches.length+'개</h3>'+matches.map(card).join('')+'</section>':'';
      }).join('');
      preview.hidden=false;
      const held=rows.filter(row=>row.held).length;
      planStatus(note,rows.length+'개 제안을 정리했습니다. 아직 등록하지 않았습니다. '+(held?'날짜 확인이 필요한 '+held+'개는 보류했습니다. ':'')+'확인 후 등록할 항목을 선택하세요.','info');
      preview.querySelector('input[type=checkbox]').focus({preventScroll:true});
      revealPlanItems(preview.querySelector('[data-weekly-plan-items]'));
    }catch(error){planStatus(note,error.message,'error');}
  }

  function weeklyImport(dates){
    return '<details class="workbench-plan-import" data-weekly-plan><summary>AI 다음 주 계획 가져오기</summary>'+
      '<p class="workbench-muted">'+esc(dates.nextStart)+' – '+esc(dates.nextEnd)+' · 한국 시간</p>'+
      '<form class="personal-form" data-form="preview-plan">'+
      '<label>AI 답변<textarea name="answer" rows="5" maxlength="28000" required placeholder="AI의 다음 주 계획 답변을 붙여넣으세요."></textarea></label>'+
      '<div><button type="submit" class="btn">할 일과 일정 정리</button></div></form>'+
      '<p class="personal-message" role="status" data-weekly-plan-status></p>'+
      '<form class="personal-form" data-form="import-plan" novalidate hidden><div class="workbench-plan-items" data-weekly-plan-items></div>'+
      '<div><button class="btn primary" type="submit">선택한 항목 승인·등록</button></div></form></details>';
  }

  function weekly(){
    const available=data.projects.some(project=>project.id===weeklyProject);
    const header='<section class="workbench-week-header"><h2>프로젝트 주간 리뷰</h2>'+
      '<label class="workbench-week-project">프로젝트<select data-weekly-project>'+selectProject(weeklyProject)+'</select></label>'+
      '<div class="workbench-week-navigation"><p class="workbench-muted">'+esc(shownDay(weeklyStart)+' – '+shownDay(calendarDay(weeklyStart,6)))+' · 한국 시간</p>'+
      '<div class="workbench-actions" role="group" aria-label="리뷰 기간">'+action('이전 주','review-previous')+action('이번 주','review-current')+action('다음 주','review-next')+'</div></div></section>';
    if(!available)return header+'<p>리뷰할 프로젝트를 선택해 주세요.</p>';
    if(!weeklyData)return header+'<p>주간 기록을 불러오고 있습니다.</p>';
    if(weeklyData.error)return header+'<p>'+esc(weeklyData.error)+'</p>'+action('다시 조회','review-refresh');
    const {completed,unfinished,approvals,rules,window:dates}=weeklyData;
    const earliest=dates.nextStart<today()?today():dates.nextStart;
    const canCarry=earliest<=dates.nextEnd;
    const counts='<ul class="workbench-week-counts" aria-label="주간 현황">'+[[completed,'완료'],[unfinished,'미완료'],[approvals,'승인 대기']].map(([rows,label])=>
      '<li><strong>'+rows.length+'</strong><span>'+label+'</span></li>').join('')+'</ul>';
    const done='<section><h3>완료</h3>'+listReview(completed,row=>'<li><strong>'+esc(row.title)+'</strong></li>','이 주에 완료한 일이 없습니다.')+'</section>';
    const pending='<section><h3>승인 대기</h3>'+listReview(approvals,row=>'<li><a class="personal-link" href="?review='+encodeURIComponent(row.id)+'#workbench">'+esc(row.title)+'</a></li>','현재 승인 대기 항목이 없습니다.')+'</section>';
    const carry='<section><h3>미완료</h3><p class="workbench-muted">이 주까지 마감이거나 마감일이 없는 미완료 할 일입니다.</p>'+
      '<form class="personal-form" data-form="carry">'+listReview(unfinished,row=>'<li><label class="workbench-check">'+
        (canCarry?'<input type="checkbox" name="item" value="'+esc(row.id)+'">':'')+'<span>'+esc(row.title)+
        '<small>'+esc(shownDay(row.dueOn)||'마감일 없음')+'</small></span></label></li>','이월할 일이 없습니다.')+
      (unfinished.length&&canCarry?'<label>옮길 날짜<input name="target" type="date" value="'+earliest+'" min="'+earliest+'" max="'+dates.nextEnd+'" required></label>'+
        '<div><button class="btn primary" type="submit">선택한 일 다음 주로 넘기기</button></div>':'')+'</form></section>';
    const repeats='<section class="workbench-repeat"><h3>반복 업무</h3><p class="workbench-muted">프로젝트에 새 할 일을 생성합니다. 매월 같은 날짜가 없으면 그 달의 마지막 날에 생성합니다.</p>'+
      listReview(rules,row=>'<li><div><strong>'+esc(row.title)+'</strong><small>'+repeatLabels[row.frequency]+' · '+
        esc(row.active?'다음 '+shownDay(row.nextOn):'일시정지')+'</small></div>'+action(row.active?'일시정지':'다시 시작','repeat-state',row.id)+'</li>','등록한 반복 업무가 없습니다.')+
      '<details><summary>반복 업무 추가</summary><form class="personal-form" data-form="repeat-create">'+
      '<label>할 일 이름<input name="title" maxlength="160" required></label><div class="workbench-time">'+
      '<label>주기<select name="frequency"><option value="daily">매일</option><option value="weekly" selected>매주</option><option value="monthly">매월</option></select></label>'+
      '<label>시작 날짜<input name="startOn" type="date" value="'+today()+'" min="'+today()+'" required></label></div>'+
      '<div><button class="btn primary" type="submit">반복 설정 저장</button></div></form></details></section>';
    const tools='<div class="workbench-actions workbench-week-tools">'+action('주간 리뷰 내려받기','weekly-download')+
      action('AI로 다음 주 준비','weekly-ai')+'</div>';
    const metrics=weeklyData.performance;
    const n=value=>esc(new Intl.NumberFormat('ko-KR').format(value));
    const channel=metrics?.channel?.[0],site=metrics?.site?.[0];
    const performance=metrics?'<section class="workbench-week-tools"><h3>콘텐츠 · 웹사이트 성과</h3><p class="workbench-muted">'+
      esc(shownDay(metrics.period.start)+' – '+shownDay(metrics.period.end))+'</p>'+
      (channel?'<p>YouTube 조회 '+n(channel.views)+'회 · 시청 '+n(channel.minutes)+'분</p>':'')+
      (site?'<p>GA4 세션 '+n(site.sessions)+'회 · 사용자 '+n(site.users)+'명</p>':'')+'</section>':'';
    return header+counts+tools+'<div class="workbench-body workbench-week-details workbench-week-flow">'+weeklySchedules(weeklyData)+weeklyRecords(weeklyData)+'</div>'+
      performance+(canCarry?weeklyImport(dates):'')+'<div class="workbench-body workbench-week-details">'+carry+done+pending+repeats+'</div>';
  }
  function setupWeekly(){
    weeklyStart||=currentWeek();
    if(!data.projects.some(row=>row.id===weeklyProject))weeklyProject=data.projects.find(row=>row.id===projectId)?.id??data.projects[0]?.id??'';
  }
  async function weeklyRequest(input){
    const signal=controller.signal;
    const query=input?'':'?'+new URLSearchParams({project:weeklyProject,week:weeklyStart});
    const response=await fetch('/api/personal/project-planning'+query,{
      signal,cache:'no-store',headers:{'X-Personal-Account':owner,...(input?{'Content-Type':'application/json'}:{})},
      ...(input?{method:'POST',body:JSON.stringify(input)}:{}),
    });
    signal.throwIfAborted();
    const result=await response.json();
    signal.throwIfAborted();
    if(!response.ok)throw Error(result.error||'주간 리뷰를 처리하지 못했습니다.');
    return result;
  }
  // 등록 성공 후 같은 계정·프로젝트·주의 가져오기 폼을 재사용한다. 승인 처리한 항목만 제거하고
  // 붙여넣은 답변·미선택 항목의 편집은 기존 DOM 그대로 둔다. 새 화면에 가져오기 영역이 없으면 폐기한다.
  function keepPlanImport(panel,submitted){
    const fresh=root.querySelector('[data-weekly-plan]');
    if(!fresh)return;
    const form=panel.querySelector('[data-form="import-plan"]');
    const list=form.querySelector('[data-weekly-plan-items]');
    submitted.forEach(row=>row.remove());
    list.querySelectorAll(':scope > section').forEach(section=>{
      const rows=section.querySelectorAll('[data-weekly-plan-item]');
      if(!rows.length){section.remove();return;}
      section.querySelector('h3').textContent=(rows[0].dataset.planKind==='schedule'?'일정':'할 일')+' '+rows.length+'개';
    });
    if(!list.querySelector('[data-weekly-plan-item]')){form.hidden=true;list.replaceChildren();}
    planStatus(panel.querySelector('[data-weekly-plan-status]'),'');
    panel.querySelectorAll('button,input,select,textarea').forEach(control=>{control.disabled=false;});
    fresh.replaceWith(panel);
  }
  async function loadWeekly(message='',restore){
    if(!weeklyProject||!controller||pane!=='weekly')return;
    const ref=++weeklyRead,signal=controller.signal;
    const retained=restore?null:root.querySelector('[data-weekly-plan][open]');
    const account=owner;
    try{
      const result=await weeklyRequest();
      if(ref!==weeklyRead||signal.aborted)return;
      weeklyData=result;
    }catch(error){
      if(ref!==weeklyRead||signal.aborted)return;
      if(restore||retained)message=[message,'주간 목록을 다시 불러오지 못했습니다.'].filter(Boolean).join(' ');
      else weeklyData={error:error.message};
    }
    if(pane==='weekly'){
      const focused=root.contains(document.activeElement);
      render(message||root.querySelector('[data-workbench-status]')?.textContent||'');
      restore?.();
      if(retained&&owner===account&&owner===window.NuriPersonalAccount){
        root.querySelector('[data-weekly-plan]')?.replaceWith(retained);
      }
      if(focused)(root.querySelector('[data-weekly-project]')??root.querySelector('[aria-current=page]'))?.focus({preventScroll:true});
    }
  }
  async function writeWeekly(input,message){
    if(running||!controller||owner!==window.NuriPersonalAccount)return;
    const signal=controller.signal;
    const account=owner,context={project:weeklyProject,start:weeklyStart};
    const planPanel=input.action==='import-plan'?root.querySelector('[data-weekly-plan]'):null;
    const submitted=planPanel?[...planPanel.querySelectorAll('[data-form="import-plan"] [data-weekly-plan-item]')]
      .filter(row=>row.querySelector('[name=item]').checked):[];
    running=true;
    const planNote=planPanel?.querySelector('[data-weekly-plan-status]');
    planStatus(planNote,'선택한 '+submitted.length+'개 항목을 등록하는 중입니다.','pending');
    root.setAttribute('aria-busy','true');
    root.querySelectorAll('button,input,select,textarea').forEach(control=>{control.disabled=true;});
    try{
      const result=await weeklyRequest({...input,projectId:weeklyProject,week:weeklyStart});
      let restore;
      if(input.action==='import-plan'){
        message=result.created+'개 등록'+(result.skipped?' · 중복 '+result.skipped+'개 건너뜀':'')+'.';
        restore=()=>{
          if(planPanel&&!signal.aborted&&owner===account&&owner===window.NuriPersonalAccount&&weeklyProject===context.project&&weeklyStart===context.start)keepPlanImport(planPanel,submitted);
        };
      }
      if(input.action==='repeat-create'&&!result.created){
        message=weeklyData?.rules?.find(rule=>rule.id===result.id)?.active===false?
          '같은 반복 설정이 일시정지되어 있습니다. 아래 반복 업무에서 ‘다시 시작’을 눌러 주세요.':'같은 반복 설정이 이미 있습니다.';
      }
      await loadWeekly(message,restore);
      if(input.action==='carry'||input.action==='import-plan')window.dispatchEvent(new Event('personal-automation-changed'));
    }catch(error){
      if(!signal.aborted){
        const notice=input.action==='import-plan'&&root.querySelector('[data-weekly-plan-status]');
        if(notice)planStatus(notice,error.message+' 선택과 수정 내용은 그대로 두었습니다. 같은 내용 그대로 다시 승인·등록하면 이 프로젝트에 이미 등록된 같은 항목은 건너뜁니다.','error');
        else status(error.message);
        root.querySelectorAll('button,input,select,textarea').forEach(control=>{control.disabled=false;});
      }
    }finally{
      if(!signal.aborted){running=false;root.removeAttribute('aria-busy');}
    }
  }
  const renderers={projects,schedule,approvals,activity,connect,preferences,weekly};

  // 탭을 떠나는 순간의 입력(업무 원칙·선호·초안·주간 계획 붙여넣기 등). personal.js의 보관함이 소유자 ID와 함께 메모리에만 두고,
  // 같은 계정으로 다시 확인된 뒤 떠날 때와 같은 화면(pane·프로젝트·주)을 그렸을 때만 되살린다. pending은 아직 못 되살린 입력이다.
  let pending=null;
  const draftPlace=()=>[pane,projectId,detailId,selectedTemplate,pane==='weekly'?weeklyProject+'/'+weeklyStart:''].join('|');
  const draftVersion=form=>({project:data.projects.find(row=>row.id===projectId)?.version,
    revise:data.decisions.find(row=>row.id===detailId)?.revision??1,profile:profileData?.version})[form];
  function keepDrafts(){
    const drafts=window.NuriPersonalDrafts;
    if(!drafts||!owner)return;
    drafts.drop('workbench');
    if(pending)drafts.keep(owner,'workbench',pending);
    if(!data)return;
    const fields=drafts.capture(root);
    const panel=pane==='weekly'?root.querySelector('[data-weekly-plan]'):null;
    const typed=panel&&(panel.open||panel.querySelector('textarea').value);
    if(!fields.values.length&&!fields.focus&&!fields.open.length&&!typed)return;
    // 정리해 둔 계획 미리보기는 항목별 수정·선택까지 그대로 두려고 떼어 낸 영역 자체를 메모리에 둔다.
    drafts.keep(owner,'workbench',{place:draftPlace(),template:selectedTemplate,fields,panel:typed?panel:null,sending:root.hasAttribute('aria-busy'),
      versions:Object.fromEntries(['project','revise','profile'].map(form=>[form,Number(root.querySelector('[data-form="'+form+'"]')?.dataset.draftVersion)||draftVersion(form)]))});
  }
  function restoreDrafts(){
    const drafts=window.NuriPersonalDrafts;
    if(!pending||!drafts||owner!==window.NuriPersonalAccount)return;
    const {place,fields,panel,versions,sending,failed}=pending;
    if(place!==draftPlace())return;
    if(pane==='weekly'&&(!weeklyData||weeklyData.error)||pane==='preferences'&&(!profileData||profileData.error))return;
    pending=null;drafts.drop('workbench');
    if(panel){
      panel.querySelectorAll('button,input,select,textarea').forEach(control=>{control.disabled=false;});
      if(sending)planStatus(panel.querySelector('[data-weekly-plan-status]'),'등록 결과를 확인하지 못했습니다. 같은 내용 그대로 다시 승인·등록하면 이미 등록된 같은 항목은 건너뜁니다.','error');
      root.querySelector('[data-weekly-plan]')?.replaceWith(panel);
    }
    drafts.apply(root,fields);
    let settled=false;
    for(const [name,version] of Object.entries(versions)){
      const typed=fields.values.filter(({key})=>key.startsWith('data-form='+name+'|'));
      if(!typed.length)continue;
      const form=root.querySelector('[data-form="'+name+'"]');
      if(!form){
        const detail=name==='revise'&&root.querySelector('.workbench-detail');
        if(!detail)continue;
        const box=document.createElement('details');
        box.open=true;box.innerHTML='<summary>저장하지 못한 수정안</summary><p>'+esc(typed[0].value)+'</p>';
        detail.append(box);settled=true;
        status('쓰는 동안 이 제안이 이미 처리되었습니다. 쓰던 수정안은 아래에 두었습니다.');
        continue;
      }
      if([...form.querySelectorAll('input,textarea')].every(field=>field.value.trim()===field.defaultValue.trim())){
        // 저장이 이미 끝나 서버 내용과 같다. 새 버전에서 이어 쓴다.
        settled=true;status('내용이 저장되어 있습니다.');
      }else if(version!==undefined&&version!==draftVersion(name)){
        // 다른 곳에서 바뀐 원본을 모르는 채 덮어쓰지 않도록, 쓰기 시작한 버전을 붙잡아 두고 최신 내용을 볼 방법을 준다.
        settled=true;form.dataset.draftVersion=version;offerLatest(form);
        status('쓰는 동안 다른 곳에서 내용이 바뀌었습니다. 쓰던 글은 그대로 두었습니다.');
      }
    }
    if(!settled&&!panel&&(sending||failed))status(failed||'저장 결과를 확인하지 못했습니다. 내용을 확인하고 다시 저장해 주세요.');
    drafts.settle();
  }
  // 최신 내용을 불러와도 쓰던 글은 되돌릴 수 있다. 최신 내용을 본 뒤의 저장은 최신 버전으로 보낸다.
  function offerLatest(form){
    const drafts=window.NuriPersonalDrafts,box=document.createElement('div');
    box.className='workbench-actions';box.dataset.draftLatest='';
    const swap=(text,label,act)=>{
      box.innerHTML='<span>'+esc(text)+'</span><button type="button" class="btn">'+esc(label)+'</button>';
      box.querySelector('button').onclick=()=>{if(!running&&owner===window.NuriPersonalAccount){act();form.querySelector('textarea').focus({preventScroll:true});}};
    };
    swap('이대로는 저장되지 않습니다. 최신 내용을 먼저 확인해 주세요.','최신 내용 불러오기',()=>{
      const mine=drafts.capture(form);
      form.reset();delete form.dataset.draftVersion;status('');
      swap('최신 내용입니다.','쓰던 글로 되돌리기',()=>{drafts.apply(form,mine);box.remove();status('쓰던 글로 되돌렸습니다. 저장하면 최신 내용을 대신합니다.');});
    });
    form.append(box);
  }
  // 저장이 옛 버전으로 거절되면 최신 원본을 읽어, 이미 저장된 내용인지 다른 곳에서 바뀐 것인지 가른다. 쓰던 글은 유지한다.
  async function reconcile(name,failed){
    const drafts=window.NuriPersonalDrafts,form=root.querySelector('[data-form="'+name+'"]');
    if(!drafts||!form)return false;
    const signal=controller.signal,version=Number(form.dataset.draftVersion)||draftVersion(name),fields=drafts.capture(root),place=draftPlace();
    try{if(name==='profile')profileData=await profileRequest();else data=await api();}catch{return false;}
    if(signal.aborted||place!==draftPlace())return false;
    pending={place,template:selectedTemplate,fields,panel:null,sending:false,failed,versions:{[name]:version}};
    render();
    return true;
  }

  function render(message=''){
    if(data&&pane==='weekly')setupWeekly();
    if(data)window.NuriPersonalWorkspace?.syncProjects?.(data.projects);
    const head=document.createElement('template');
    head.innerHTML='<nav class="workbench-nav" aria-label="업무 작업대 메뉴">'+Object.entries({...sections,preferences:'내 선호'}).map(([id,label])=>
      '<button type="button" data-pane="'+id+'"'+(id===pane?' aria-current="page"':'')+'>'+label+'</button>').join('')+
      (data?action('새로고침','refresh'):'')+'</nav><p class="personal-message" data-workbench-status role="status">'+esc(message)+'</p>';
    // 본문 컨테이너는 한 번 만들면 계속 유지한다. 재렌더는 안쪽 내용만 바꾸므로 진행 중인 진입 전환(WAAPI/CSS)이 끊기지 않는다.
    // 컨테이너는 블록 흐름이라 자식 여백이 그대로 겹치고, nav·상태 줄은 이전처럼 root의 직계 자식이다.
    let body=root.querySelector(':scope>[data-workbench-pane]');
    if(!body){root.textContent='';body=document.createElement('div');body.setAttribute('data-workbench-pane','');root.append(head.content,body);}
    else{
      root.querySelector(':scope>nav').replaceWith(head.content.querySelector('nav'));
      root.querySelector(':scope>[data-workbench-status]').replaceWith(head.content.querySelector('[data-workbench-status]'));
    }
    body.innerHTML=data?renderers[pane]():'<p class="workbench-muted">업무 작업대를 불러오는 중입니다.</p>';
    if(data)restoreDrafts();
  }
  // pane 전환·재mount 때만 본문 컨테이너를 부드럽게 들인다. 데이터 재검증 렌더에서는 호출하지 않으며 비공개 데이터 스냅샷(view transition)을 쓰지 않는다.
  function arrivePane(){
    const body=root.querySelector(':scope>[data-workbench-pane]');
    if(body)window.NuriMotion?.arrive?.(body);
  }
  async function api(input,query=''){
    const signal=controller.signal;
    const response=await fetch('/api/personal/workbench'+query,{signal,cache:'no-store',headers:{'X-Personal-Account':owner,
      ...(input?{'Content-Type':'application/json'}:{})},...(input?{method:'POST',body:JSON.stringify(input)}:{})});
    signal.throwIfAborted();
    const result=await response.json();
    signal.throwIfAborted();
    if(!response.ok)throw Object.assign(Error(result.error||'작업을 처리하지 못했습니다.'),{status:response.status});
    return result;
  }
  async function loadChannels(){
    if(checkingChannels||!controller)return;
    const signal=controller.signal;
    checkingChannels=true;
    try{channels=await api(undefined,'?view=channels');channelError=false;}
    catch{if(!signal.aborted){channels=null;channelError=true;}}
    finally{
      if(!signal.aborted){
        checkingChannels=false;
        const panel=root.querySelector('[data-channel-overview]');
        if(panel)panel.innerHTML=channelOverview();
      }
    }
  }
  async function loadPane(target,force=false){
    if(!controller)return;
    if(target==='connect'){void loadChannels();return;}
    if(target==='weekly'){if(!weeklyData||force)void loadWeekly();return;}
    if(target!=='activity'&&target!=='preferences')return;
    const signal=controller.signal;
    try{
      if(target==='activity'&&(force||!activityData)){
        activityData=(await api(undefined,'?view=activity')).activity;
      }
      if(target==='preferences'&&(force||!profileData)){
        profileData=await profileRequest();
      }
    }catch{if(signal.aborted)return;if(target==='activity')activityData={error:true};else profileData={error:true};}
    if(!signal.aborted&&pane===target){
      const focus=root.contains(document.activeElement)?document.activeElement.dataset:null;
      if(focus&&document.activeElement.matches('input,textarea,select'))return;
      render();
      if(focus?.pane)root.querySelector('[aria-current="page"]')?.focus({preventScroll:true});
      else if(focus?.action)root.querySelector('[data-action="'+focus.action+'"]')?.focus({preventScroll:true});
    }
  }
  async function profileRequest(input){
    const signal=controller.signal;
    const response=await fetch('/api/personal/ai/profile',{signal,cache:'no-store',headers:{'X-Personal-Account':owner,
      ...(input?{'Content-Type':'application/json'}:{})},...(input?{method:'POST',body:JSON.stringify(input)}:{})});
    const result=await response.json();
    signal.throwIfAborted();
    if(!response.ok)throw Object.assign(Error(result.error||'선호를 저장하지 못했습니다.'),{status:response.status});
    return result;
  }
  function review(id){
    const row=data.decisions.find(item=>item.id===id);
    if(!row)return false;
    detailId=id;showHistory=row.status!=='pending';pane='approvals';
    return true;
  }
  async function mount(){
    if(!window.NuriPersonalAccount)return;
    if(controller){
      if(data){
        // 해시가 바뀌어 다시 mount되면 현재 주소의 pane·review를 반영한다(뒤로·앞으로 포함).
        if(acceptRoute(new URL(location.href))){render();arrivePane();focusCurrent();}
        void loadPane(pane,pane!=='preferences');
      }
      return;
    }
    owner=window.NuriPersonalAccount;
    pane=resume?.owner===owner?resume.pane:'projects';
    const previous=resume?.owner===owner?resume:null;
    channelFilter=previous?.channelFilter??'all';
    weeklyProject=previous?.weeklyProject??'';weeklyStart=previous?.weeklyStart??'';
    projectId=previous?.projectId??null;detailId=previous?.detailId??null;
    projectFilter=previous?.projectFilter??'';showHistory=previous?.showHistory??false;
    resume=null;
    pending=window.NuriPersonalDrafts?.peek(owner,'workbench');
    selectedTemplate=pending?.template??null;
    controller=new AbortController();
    const signal=controller.signal;
    render();
    try{
      data=await api();
      // 응답을 기다리는 동안 다른 링크로 이동했을 수 있으므로 mount 시점이 아닌 지금 주소를 읽는다.
      const moved=acceptRoute(new URL(location.href));
      render();void loadPane(pane);
      if(moved&&detailId)focusCurrent();
    }
    catch(error){if(!signal.aborted){controller=null;root.innerHTML='<p role="status">'+esc(error.message)+'</p>'+action('다시 불러오기','retry');}}
  }
  // 주소 형식: 기존 딥링크 /personal?workbench=<pane>#workbench, /personal?review=<id>#workbench 는 계속 받는다.
  // 받은 뒤에는 #workbench?pane=<pane>[&review=<id>] 로 정규화해 새로고침·뒤로·앞으로에서 같은 pane이 열린다.
  function routeParams(url){
    const [name,query='']=url.hash.slice(1).split('?');
    const inHash=new URLSearchParams(query);
    return {name,inHash,legacy:url.searchParams.has('workbench')||url.searchParams.has('review'),
      requested:url.searchParams.get('workbench')??inHash.get('pane'),id:url.searchParams.get('review')??inHash.get('review')};
  }
  function workbenchHash(){
    const query=new URLSearchParams({pane});
    if(pane==='approvals'&&detailId)query.set('review',detailId);
    return '#workbench?'+query;
  }
  // 현재 pane·검토 항목을 주소에 반영한다. push는 사용자가 pane을 바꾼 경우(뒤로 가기로 돌아올 수 있게), 그 외는 교체.
  function syncLocation(push=false){
    if(location.pathname!=='/personal'||routeParams(new URL(location.href)).name!=='workbench')return;
    const url=new URL(location.href);
    url.searchParams.delete('workbench');url.searchParams.delete('review');
    url.hash=workbenchHash();
    if(url.href===location.href)return;
    history[push?'pushState':'replaceState'](history.state,'',url.href);
  }
  function acceptRoute(url){
    const {name,inHash,legacy,requested,id}=routeParams(url);
    if(name!=='workbench'||!data)return false;
    const before=pane+'/'+detailId+'/'+projectId;
    // 검색 결과에서 온 #workbench?pane=projects&project=… 는 본인 프로젝트일 때만 그 프로젝트를 연다.
    const wanted=inHash.get('project');
    if(wanted&&data.projects.some(row=>row.id===wanted)){projectId=wanted;selectedTemplate=null;}
    if(url.searchParams.has('workbench')?['connect','activity','weekly','approvals'].includes(requested):Object.hasOwn(renderers,requested??''))pane=requested;
    if(id){
      projectFilter='';
      if(!review(id)){pane='approvals';detailId=null;}
    } else if(inHash.has('pane')&&pane==='approvals')detailId=null;
    syncLocation();
    return legacy||before!==pane+'/'+detailId+'/'+projectId;
  }
  async function loadHome(){
    const account=window.NuriPersonalAccount;
    if(!home||!account)return;
    homeRead?.abort();
    const read=new AbortController();
    homeRead=read;
    // 휴대폰에서는 직전에 이어할 일이 있었을 때만 응답이 올 때까지 자리를 비워 둔다(personal.css). 없던 계정에서 비워 두면 오히려 밀린다.
    // 있었는지 여부만 남기며, 로그아웃·계정 전환 때 personal.js가 지운다.
    let had='';
    try{had=localStorage.getItem('nuri-one-resume');}catch{}
    if(home.hidden&&had)home.dataset.loading='';
    try{
      const response=await fetch('/api/personal/workbench?view=resume',{signal:read.signal,cache:'no-store',headers:{'X-Personal-Account':account}});
      if(!response.ok)return;
      const {pending,reviews,latest,firstRun}=await response.json();
      if(read.signal.aborted||window.NuriPersonalAccount!==account)return;
      home.hidden=!pending&&!reviews&&!firstRun;
      try{if(home.hidden)localStorage.removeItem('nuri-one-resume');else localStorage.setItem('nuri-one-resume','1');}catch{}
      home.innerHTML='<div class="personal-section-head"><h2>이어서 할 일</h2></div>'+
        (latest.length?'<ul class="workbench-list">'+latest.map(row=>'<li><a class="personal-link" href="?review='+encodeURIComponent(row.id)+'#workbench">'+
           esc(row.title)+'</a>'+(row.project?'<small>'+esc(row.project)+'</small>':'')+'</li>').join('')+'</ul>':'')+
        (reviews?'<a class="personal-link" href="?workbench=activity#workbench">게시·발송 확인 '+reviews+'건</a>':'')+
        (firstRun?'<a class="personal-link" href="#workbench">첫 프로젝트 시작</a>':'');
    }catch{}
    finally{if(homeRead===read)delete home.dataset.loading;}
  }
  async function mutate(input,message){
    if(running||!data||!controller)return;
    const signal=controller.signal, before=pane;
    running=true;
    root.setAttribute('aria-busy','true');
    root.querySelectorAll('button').forEach(button=>{button.disabled=true;});
    try {
      const result=input.action==='profile'?{profile:await profileRequest({instructions:input.instructions,version:input.version??profileData.version})}:await api(input);
      if(result.profile)profileData=result.profile;
      if(input.action==='content-pack')packDrafts.map.delete(input.projectId);
      if(result.decisions&&!result.projects){
        data.decisions=[...result.decisions,...data.decisions];
        projectFilter=projectId;review(result.decisions[0].id);
      }
      if(result.connections)data=result;
      else if(result.projects){data.projects=result.projects;data.decisions=result.decisions;}
      else if(result.decision){
        const decision=result.decision;
        data.decisions=[decision,...data.decisions.filter(row=>row.id!==decision.id)];
        detailId=decision.id;
        showHistory=decision.status!=='pending';
        pane='approvals';
      }
      if(result.projectId){projectId=result.projectId;selectedTemplate=null;}
      if(input.action==='project-remove'){projectId=null;projectFilter='';}
      if(input.action==='project') {
        projectId=input.id??result.projects.at(-1)?.id??null;
      }
      syncLocation(pane!==before);
      render(message);
      focusCurrent();
      if(result.decision?.category==='schedule'&&['approve','undo'].includes(input.action)){
        window.dispatchEvent(new Event('personal-automation-changed'));
      }
    } catch(error) {
      const kept=!signal.aborted&&error.status===409&&['project','revise','profile'].includes(input.action)&&await reconcile(input.action,error.message);
      if(!signal.aborted&&!kept){status(error.message);root.querySelectorAll('button').forEach(button=>{button.disabled=false;});}
    } finally {
      if(!signal.aborted){running=false;root.removeAttribute('aria-busy');}
    }
  }
  function focusCurrent(){
    const heading=root.querySelector(pane==='approvals'&&detailId?'.workbench-detail h3':'h2');
    if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true});}
  }
  function switchPane(next){
    pane=next;syncLocation(true);render();arrivePane();root.querySelector('[aria-current="page"]').focus({preventScroll:true});
    void loadPane(next);
  }
  root.addEventListener('click',async event=>{
    const channel=event.target.closest('[data-connect-service]');
    if(channel&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey&&window.NuriPersonalAutomation?.focusProvider(channel.dataset.connectService,channel.hasAttribute('data-connect-recover'))){
      event.preventDefault();return;
    }
    const filter=event.target.closest('[data-channel-filter]');
    if(filter&&Object.hasOwn(channelFilters,filter.dataset.channelFilter)){
      channelFilter=filter.dataset.channelFilter;
      const panel=root.querySelector('[data-channel-overview]');
      panel.innerHTML=channelOverview();
      panel.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
      return;
    }
    const trigger=event.target.closest('[data-action],[data-pane]');
    if(!trigger||running)return;
    const {action:key,id,pane:next}=trigger.dataset;
    if(key==='retry'){void mount();return;}
    if(!data)return;
    if(next){switchPane(next);return;}
    if(key==='weekly-download'||key==='weekly-ai'){shareWeekly(key,trigger);return;}
    if(key==='plan-edit'){togglePlanEditor(trigger,trigger.getAttribute('aria-expanded')==='false');return;}
    if(key==='refresh-activity'||key==='refresh-profile'){void loadPane(pane,true);return;}
    if(key==='open-activity'){
      const item=Array.isArray(activityData)&&activityData.find(row=>row.id===id);
      if(item)window.NuriPersonalAutomation?.focusActivity(item.kind,item.id);
      return;
    }
    if(key==='all-projects'||key==='project-queue'){
      projectFilter=key==='project-queue'?id:'';showHistory=false;detailId=null;switchPane('approvals');return;
    }
    if(key==='go-review'&&review(id)){syncLocation(true);render();focusCurrent();return;}
    if(key==='start'&&templates[id]){
      const {name,rules,step}=templates[id];
      void mutate({action:'start-project',starter:id,name,rules,firstStep:step},'프로젝트와 첫 업무를 준비했습니다.');
      return;
    }
    if(key==='copy-profile'||key==='copy-pack'){
      const value=key==='copy-profile'?profileData?.instructions:
        '프로젝트 기억을 읽고, 아래 주제와 원본 자료를 바탕으로 숏폼 대본·블로그·SNS 문구를 따로 작성해 줘. 연결된 SNS 목록 조회 권한이 있으면 내 채널에 맞춰 줘. 카드뉴스 초안도 함께 만들고 propose_content_pack 도구로 원본 자료와 모든 초안을 묶어 승인함에 추가해 줘. 도구 연결이 없으면 결과를 각각 복사할 수 있게 제공해 줘.\n주제와 자료: '+(trigger.closest('form')?.elements.topic.value||'[여기에 입력]');
      try{if(value)await navigator.clipboard.writeText(value);status('복사했습니다.');}catch{status('자동 복사가 안 됩니다.');}
      return;
    }
    if(key.startsWith('review-')){
      weeklyStart=key==='review-current'?currentWeek():calendarDay(weeklyStart,key==='review-previous'?-7:key==='review-next'?7:0);
      weeklyData=null;render();void loadWeekly();return;
    }
    if(key==='repeat-state'){
      const rule=weeklyData?.rules?.find(entry=>entry.id===id);
      if(rule)void writeWeekly({action:key,id,version:rule.version,active:!rule.active},rule.active?'반복 업무를 일시정지했습니다.':'반복 업무를 다시 시작했습니다.');
      return;
    }
    if(key==='retry-channels'){void loadChannels();return;}
    if(key==='refresh'){
      const signal=controller.signal;
      running=true;
      try{data=await api();render('최신 상태를 불러왔습니다.');void loadPane(pane,true);root.querySelector('[data-action="refresh"]').focus({preventScroll:true});}
      catch(error){if(!signal.aborted)status(error.message);}
      finally{if(!signal.aborted)running=false;}
      return;
    }
    const project=data.projects.find(row=>row.id===id),decision=data.decisions.find(row=>row.id===id);
    if(key==='project-weekly'&&project){weeklyProject=project.id;weeklyData=null;switchPane('weekly');return;}
    if(key==='project-records'&&project){window.NuriPersonalWorkspace?.openProjectRecords?.(project.id);return;}
    if(key==='open-pack'&&project){
      const form=root.querySelector('[data-pack-form]');
      if(form){form.open=true;form.scrollIntoView({block:'start'});form.querySelector('[name="title"]').focus({preventScroll:true});}
      return;
    }
    if(key==='back-project'&&project){
      projectId=project.id;selectedTemplate=null;detailId=null;pane='projects';
      syncLocation(true);render();arrivePane();focusCurrent();return;
    }
    if(key==='project-task'&&project){window.NuriPersonalWorkspace?.reviewDraft?.('task',{projectId:project.id});return;}
    if(key==='project-chat'&&project){window.NuriPersonalAI?.openProject(project.id,project.name);return;}
    if(key==='connect-pane'){event.preventDefault();switchPane('connect');return;}
    if(key==='open-ai'){document.getElementById('personal-ai-open')?.click();return;}
    if(key==='edit'||key==='new'||key==='template'){
      projectId=key==='edit'?id:null;selectedTemplate=key==='template'?id:null;
      render();
      (key==='template'?root.querySelector('[data-action="start"]'):root.querySelector('input[name="name"]'))?.focus();return;
    }
    if(key==='review'||key==='history'||key==='close-review'){
      detailId=key==='review'?id:null;
      if(key==='history')showHistory=!showHistory;
      syncLocation();render();focusCurrent();
      if(detailId&&window.matchMedia('(max-width:780px)').matches)root.scrollIntoView({block:'start',behavior:'instant'});
      return;
    }
    if(key==='copy-url'||key==='copy-draft'||key==='copy-example'||key==='copy-card-prompt'){
      const value=key==='copy-card-prompt'?'[주제와 독자를 여기에 입력] 카드뉴스를 JSON 한 개로 작성해 줘. 형식은 {"title":"제목","theme":"mint","slides":[{"headline":"첫 장 제목","body":"본문","label":"분류"}]}. 1~8장, 제목 64자, 장별 제목 58자, 본문 180자 이하. 확인되지 않은 사실은 확정해서 쓰지 마.':key==='copy-url'?connectionURL():key==='copy-draft'?decision?.text:templates[id]?.prompt;
      if(!value)return;
      try{await navigator.clipboard.writeText(value);status('복사했습니다.');}
      catch{status('자동 복사가 안 됩니다. 화면에서 직접 복사해 주세요.');}
      return;
    }
    if(key==='open-draft'&&decision?.status==='applied'){
      const {category,title,text}=decision;
      if(category==='cards'){
        if(decision.cardId)window.NuriPersonalAutomation?.selectSocialCard?.(decision.cardId,0);
      }else if(category==='mail'||category==='content'&&(!decision.pack||decision.pack.format==='social')){
        const linked=data.projects.find(row=>row.id===decision.projectId);
        window.NuriPersonalAutomation?.reviewApprovedDraft(category==='mail'?'mail':'social',title,text,null,linked?{id:linked.id,name:linked.name}:null);
      }else window.NuriPersonalWorkspace?.reviewDraft('note',{title,detail:text,projectId:decision.projectId});
      return;
    }
    if(key==='disconnect')void mutate({action:key,provider:id},'연결을 끊었습니다.');
    if(key==='remove-project'&&project&&window.confirm('이 프로젝트 기억을 삭제할까요?')){
      void mutate({action:'project-remove',id,version:project.version},'기억을 삭제했습니다.');
    }
    if(['approve','decline','undo'].includes(key)) void mutate({action:key,id,revision:decision?.revision??1},key==='approve'?'승인했습니다.':key==='decline'?'반려했습니다.':'되돌렸습니다.');
  });
  // '이어서 할 일'(#personal-resume)의 ?review=·?workbench= 링크는 personal.js의 공통 같은 문서 탐색이 처리한다.
  root.addEventListener('change',event=>{
    if(!event.target.matches('[data-weekly-project]')||running)return;
    weeklyProject=event.target.value;weeklyData=null;weeklyRead++;
    render();root.querySelector('[data-weekly-project]')?.focus({preventScroll:true});
    void loadWeekly();
  });
  // 편집 input의 Enter가 암묵적 제출로 선택 항목을 등록하지 않게 한다. IME 조합 중 Enter는 그대로 둔다.
  // 승인 버튼은 button 요소라 대상이 아니므로 Enter·Space 동작이 유지된다.
  root.addEventListener('keydown',event=>{
    if(event.key!=='Enter'||event.isComposing||event.keyCode===229)return;
    if(event.target.matches('[data-form="import-plan"] input'))event.preventDefault();
  });
  root.addEventListener('input',event=>{
    const packForm=event.target.closest('[data-form="content-pack"]');
    if(packForm&&owner&&owner===window.NuriPersonalAccount){
      if(packDrafts.owner!==owner){packDrafts.owner=owner;packDrafts.map=new Map();}
      packDrafts.map.set(packForm.elements.projectId.value,Object.fromEntries(packFields.map(name=>[name,packForm.elements[name].value])));
    }
    const row=event.target.closest('[data-weekly-plan-item]');
    if(row){
      const due=row.querySelector('[name=dueOn]');
      if(event.target===due&&due.value&&due.validity.valid&&row.hasAttribute('data-plan-held')){
        row.removeAttribute('data-plan-held');row.querySelector('[data-plan-held-note]')?.remove();
      }
      const item=planItemFields(row);
      row.querySelector('[data-plan-title]').textContent=item.title.trim()||'제목 없음';
      const changed=item.kind!==row.dataset.planKind;
      row.querySelector('[data-plan-when]').textContent=(changed?(item.kind==='schedule'?'일정으로 변경 · ':'할 일로 변경 · '):'')+planItemWhen(item,row.hasAttribute('data-plan-held'));
    }
    if(!event.target.matches('[data-form="preview-plan"] textarea'))return;
    const panel=event.target.closest('[data-weekly-plan]');
    const preview=panel.querySelector('[data-form="import-plan"]');
    if(preview.hidden)return;
    preview.hidden=true;
    preview.querySelector('[data-weekly-plan-items]').replaceChildren();
    planStatus(panel.querySelector('[data-weekly-plan-status]'),'수정한 답변을 다시 정리해 주세요.','info');
  });
  root.addEventListener('submit',event=>{
    event.preventDefault();
    if(running||owner!==window.NuriPersonalAccount)return;
    const form=event.target;
    const action=form.dataset.form;
    if(action==='preview-plan'){planReview(form,weeklyData.window);return;}
    if(action==='import-plan'){
      const fields=[...form.querySelectorAll('[data-weekly-plan-item]')].filter(row=>row.querySelector('[name=item]').checked);
      const note=form.parentElement.querySelector('[data-weekly-plan-status]');
      if(!fields.length){planStatus(note,'등록할 항목을 선택해 주세요.','error');return;}
      const items=fields.map(planItemFields);
      const invalid=items.findIndex((item,index)=>!item.title.trim()||(item.kind==='schedule'||item.dueTime)&&!item.dueOn||
        !fields[index].querySelector('[name=dueOn]').validity.valid||fields[index].hasAttribute('data-plan-held'));
      if(invalid>=0){
        planStatus(note,'선택한 항목의 제목과 날짜를 확인해 주세요. 날짜는 해당 주의 오늘 이후로 입력할 수 있습니다.','error');
        togglePlanEditor(fields[invalid].querySelector('[data-action=plan-edit]'),true);
        fields[invalid].querySelector(items[invalid].title.trim()?'[name=dueOn]':'[name=title]').focus();
        return;
      }
      void writeWeekly({action,items},'');return;
    }
    const fields=new FormData(form);
    const payload=Object.fromEntries(fields);
    if(action==='carry'){
      const picked=new Set(fields.getAll('item'));
      const items=weeklyData.unfinished.filter(row=>picked.has(row.id)).map(({id,version})=>({id,version}));
      if(!items.length){status('옮길 일을 선택해 주세요.');return;}
      void writeWeekly({action,target:payload.target,items},items.length+'건을 다음 주로 옮겼습니다.');return;
    }
    if(action==='repeat-create'){
      void writeWeekly({action,...payload},'반복 설정을 저장했습니다.');return;
    }
    if(action==='project'){
      const problem=memoryPayload(payload);
      if(problem){status(problem);return;}
    }
    const kept=form.dataset.draftVersion?Number(form.dataset.draftVersion):undefined;
    if(action==='project'&&projectId){
      payload.id=projectId;payload.version=kept??draftVersion('project');
    }
    if(action==='profile')payload.version=kept??profileData.version;
    if(action==='plan')payload.projectOnly=form.elements.projectOnly.checked;
    if(action==='revise'){payload.id=detailId;payload.revision=kept??draftVersion('revise');}
    if(action==='content-pack'&&payload.card){
      try{payload.card=JSON.parse(payload.card);if(!payload.card||typeof payload.card!=='object'||Array.isArray(payload.card))throw Error();}catch{status('카드뉴스 JSON 형식을 확인해 주세요.');return;}
    }
    void mutate({action,...payload},action==='profile'?'업무 선호를 저장했습니다.':action==='revise'?'수정안을 저장했습니다.':action==='project'?'프로젝트 기억을 저장했습니다.':'승인함에 제안을 추가했습니다.');
  });
  function focusPlanImport(context,focus=true){
    if(owner!==window.NuriPersonalAccount||pane!=='weekly'||weeklyProject!==context.projectId||weeklyStart!==context.start)return false;
    const details=root.querySelector('[data-weekly-plan]');
    if(!details)return false;
    if(focus){details.open=true;details.querySelector('textarea').focus();}
    return true;
  }
  window.NuriWorkbench={mount,loadHome,focusPlanImport,suspend(){
    keepDrafts();pending=null;
    homeRead?.abort();homeRead=null;
    if(home){home.hidden=true;delete home.dataset.loading;home.replaceChildren();}
    activityData=null;profileData=null;projectFilter='';
    if(owner)resume={owner,pane,channelFilter,projectId,detailId,projectFilter,showHistory,weeklyProject,weeklyStart};
    weeklyRead++;weeklyData=null;weeklyProject='';weeklyStart='';
    controller?.abort();controller=null;owner=null;data=null;channels=null;checkingChannels=false;channelError=false;channelFilter='all';pane='projects';projectId=null;detailId=null;selectedTemplate=null;showHistory=false;running=false;
    root.removeAttribute('aria-busy');root.replaceChildren();
  }};
})();
