(() => {
  'use strict';
  // 원클릭 만들기. 요청 하나 = 결과 하나: 같은 요청 ID로 보내므로 두 번 눌러도, 실패 후 다시 눌러도 한 건만 생긴다.
  // 실패하면 적은 내용과 선택을 그대로 둔다. 진행률은 서버가 알려 주지 않으므로 숫자를 지어내지 않는다.
  const api = '/api/personal/create';
  const kinds = {
    shop:['쇼핑몰','상품 목록·분류·장바구니·시범 주문까지','예: 제주 감귤로 만든 수제 잼 쇼핑몰. 선물세트와 정기배송을 함께 팔고 싶어요.'],
    landing:['웹페이지','서비스 소개·특징·진행 방법·문의 안내','예: 1인 세무사 사무실 소개 페이지. 프리랜서와 소상공인 대상, 첫 상담 무료.'],
    app:['앱','탭·검색·목록·새 항목 추가가 되는 모바일 웹 앱','예: 동네 헬스장 회원이 수업을 보고 예약 메모를 남기는 앱.'],
    poster:['포스터 이미지','바로 올릴 수 있는 세로 포스터 PNG와 이미지 AI용 프롬프트','예: 12월 20일 성수동 플리마켓 홍보 포스터, 따뜻하고 경쾌하게.'],
    motion:['모션 영상','영상 파일로 저장되는 장면 영상과 영상 AI용 프롬프트','예: 새로 연 베이커리 인스타 릴스 15초, 아침 빵 굽는 분위기.'],
  };
  // 요청에 넣으면 결과가 크게 달라지는 것들. 누르면 요청 끝에 '이름: '을 붙여 이어서 적게 한다.
  const hints = {
    shop:['대표 상품과 가격', '주요 손님', '배송 조건', '색·분위기'],
    landing:['대상 손님', '일정·가격·정원', '다른 곳과 다른 점', '색·분위기'],
    app:['누가 언제 쓰나', '목록에 보일 것', '새 항목 입력 칸', '색·분위기'],
    poster:['날짜·시간·장소', '입장·참여 방법', '주인공이 될 사물', '색·분위기'],
    motion:['쓰일 곳', '길이', '첫 장면 한마디', '색·분위기'],
  };
  const hintNames = new Set(Object.values(hints).flat());
  // 이름만 붙이고 비워 둔 줄은 보내지 않는다.
  const cleanBrief = text => text.split('\n').filter(line => !(/:\s*$/.test(line) && hintNames.has(line.replace(/:\s*$/, '').trim()))).join('\n').trim();
  let root, owner = null, controller = null, state = null, busy = false, requestId = null, last = null;
  // 고쳐 만들기 입력은 목록을 다시 그려도 남도록 따로 둔다(같은 지시로 다시 누르면 같은 요청 ID).
  let revise = null, undoBrief = null;
  // 다른 탭에 다녀오면 화면을 비운다. 적던 내용은 계정 ID와 함께 메모리에만 두고, 같은 계정이 다시 확인됐을 때만 되살린다.
  // 다른 계정이 열거나 로그아웃하면 버린다(personal.js의 보관함이 있으면 거기에 둔다). 브라우저 저장소에는 쓰지 않고, Jev 키는 보관하지 않는다.
  let kept = null;
  function keep() {
    const form = root?.querySelector('[data-create-form]');
    if (!owner || !form) return;
    const value = {owner, kind:form.elements.kind.value, brief:form.elements.brief.value, source:form.elements.source.value, requestId, revise};
    if (window.NuriPersonalDrafts) window.NuriPersonalDrafts.keep(owner, 'create', value);
    else kept = value;
  }
  function restore(saved) {
    const form = root.querySelector('[data-create-form]');
    form.elements.kind.value = saved.kind;
    form.elements.brief.value = saved.brief;
    root.querySelector('[name=kind]:checked').dispatchEvent(new Event('change', {bubbles:true}));
    requestId = saved.requestId; revise = saved.revise;
    // 만드는 방법은 목록을 불러온 뒤 paint()가 고른다. 그사이 연결이 끊긴 AI면 기본값으로 돌아간다.
    const source = form.elements.source;
    if (saved.source) { source.append(Object.assign(el('option', '불러오는 중'), {value:saved.source})); source.value = saved.source; }
  }
  // 펼친 판 묶음(원본 ID)과 경과 시간 타이머. 목록을 다시 그려도 펼친 상태는 유지한다.
  const openFamilies = new Set(), openMore = new Set();
  let ticker = null;
  // 종류별 작은 아이콘(장식). 이름은 옆 글자가 알려 주므로 화면 읽기 프로그램에는 숨긴다.
  const kindIcons = {
    shop:'<path d="M5 8h14l-1.2 12H6.2L5 8z"/><path d="M9 10V6.5a3 3 0 0 1 6 0V10"/>',
    landing:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M7 13h7M7 16.5h10"/>',
    app:'<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 18h3"/>',
    poster:'<rect x="4" y="3" width="16" height="18" rx="2"/><circle cx="9.5" cy="8.5" r="1.6"/><path d="m4 17 5-5 4 4 2-2 5 5"/>',
    motion:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9.2 5 2.8-5 2.8z"/>',
  };
  const steps = ['요청 정리', '내용 만들기', '검사·수정', '화면·링크'];
  const revisePlaceholders = {
    shop:'예: 첫 상품 가격을 9천 원으로 낮추고, 색을 초록 계열로 바꿔 주세요.',
    landing:'예: 헤드라인을 더 짧게, 특징에 주말 상담 가능을 추가해 주세요.',
    app:'예: 탭 이름을 오늘·이번 주·완료로 바꾸고 입력 칸에 메모를 추가해 주세요.',
    poster:'예: 배경을 따뜻한 베이지로, 하단 문구에 장소를 성수동으로 적어 주세요.',
    motion:'예: 세로 화면으로 바꾸고 마지막 장면 문구를 예약 안내로 바꿔 주세요.',
  };

  const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
  const uuid = () => crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
  // 받침이 있으면 '을', 없으면 '를'(쇼핑몰을, 웹페이지를).
  const object = word => { const code = word.charCodeAt(word.length - 1) - 0xac00; return word + (code >= 0 && code <= 11171 && code % 28 ? '을' : '를'); };
  const when = new Intl.DateTimeFormat('ko-KR', {timeZone:'Asia/Seoul', month:'short', day:'numeric', hour:'2-digit', minute:'2-digit'});

  async function call(body, signal, query = '') {
    const r = await fetch(api + query, {method:body ? 'POST' : 'GET', cache:'no-store', signal,
      headers:{'X-Personal-Account':owner, ...(body ? {'Content-Type':'application/json'} : {})}, ...(body ? {body:JSON.stringify(body)} : {})});
    const data = await r.json().catch(() => null);
    if (!r.ok || !data) throw Object.assign(Error(typeof data?.error === 'string' && data.error.length < 400 ? data.error : '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.'), {status:r.status});
    return data;
  }

  function status(text, tone) {
    const node = root.querySelector('[data-create-status]');
    node.textContent = text;
    if (text && tone) node.dataset.state = tone; else delete node.dataset.state;
  }

  async function copy(text, button) {
    const label = button.textContent;
    try { await navigator.clipboard.writeText(text); button.textContent = '복사했습니다'; }
    catch { button.textContent = '복사하지 못했습니다'; }
    setTimeout(() => { button.textContent = label; }, 1400);
  }

  function absolute(link) { return new URL(link, location.origin).href; }

  function icon(paths, cls) {
    const span = el('span', null, cls);
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" focusable="false">' + paths + '</svg>';
    return span;
  }

  // 진행 표시: 서버가 단계별 진행을 알려 주지 않으므로 지금 단계를 지어내지 않는다.
  // 순서만 보여 주고, 화면에서 센 경과 시간만 표시한다(읽기 프로그램에는 role=status 문장이 따로 알린다).
  function progress(on) {
    clearInterval(ticker); ticker = null;
    const box = root?.querySelector('[data-create-progress]');
    if (!box) return;
    box.hidden = !on;
    if (!on) return;
    const out = box.querySelector('[data-create-elapsed]'), started = Date.now();
    const tick = () => { const s = Math.floor((Date.now() - started) / 1000); out.textContent = '경과 시간 ' + (s < 60 ? s + '초' : Math.floor(s / 60) + '분 ' + (s % 60) + '초'); };
    tick();
    ticker = setInterval(tick, 1000);
  }

  function card(item, featured) {
    const node = el('article', null, 'create-card' + (featured ? ' is-featured' : ''));
    node.dataset.createId = item.id;
    node.dataset.status = item.status;
    const head = el('div', null, 'create-card-head');
    const title = el(featured ? 'h3' : 'h4', item.title);
    const meta = el('p', item.kindLabel + ' · ' + (item.source === 'draft' ? 'AI 없이 기본 초안' : (state?.providerNames?.[item.source] ?? item.source)) + ' · ' + when.format(new Date(item.createdAt)), 'create-meta');
    head.append(title, meta);
    if (item.parentId) {
      const origin = state?.creations?.find(c => c.id === item.parentId);
      head.append(el('p', '고친 판' + (origin ? ' · 원본: ' + origin.title : '') + (item.instruction ? ' · 지시: ' + item.instruction : ''), 'create-meta create-lineage'));
    }
    // 표지: 이미지로만 불러오므로 안에 무엇이 있어도 실행되지 않는다. 예전 결과에는 표지가 없다.
    if (item.cover) {
      const cover = el('div', null, 'create-cover'), image = el('img');
      cover.dataset.kind = item.kind;
      image.alt = ''; image.decoding = 'async';
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(item.cover);
      cover.append(image);
      node.append(cover);
      node.classList.add('has-cover');
    }
    node.append(head);
    if (item.status === 'failed') node.append(el('p', item.error || '만들지 못했습니다.', 'create-error'));
    if (item.status === 'running') node.append(el('p', '만드는 중입니다. 잠시 후 새로고침해 주세요.', 'create-meta'));
    if (item.status === 'ready') {
      const actions = el('div', null, 'create-actions');
      // 목록 카드는 자주 쓰는 동작만 밖에 두고, 링크·파일 관리는 접어 둔다. 방금 만든 결과에서는 모두 펼쳐 보인다.
      const more = featured ? actions : el('div', null, 'create-actions');
      let expiry = null;
      if (item.link) {
        const open = el('a', '시범 링크 열기', 'btn primary');
        open.href = item.link; open.target = '_blank'; open.rel = 'noopener noreferrer'; open.dataset.createLink = '';
        const share = el('button', '링크 복사', 'btn'); share.type = 'button';
        share.addEventListener('click', () => copy(absolute(item.link), share));
        actions.append(open);
        more.append(share, button('링크 끄기', () => change(item, 'unshare', '시범 링크를 껐습니다.')));
        expiry = el('p', '링크 만료: ' + when.format(new Date(item.expiresAt)) + ' · 링크를 아는 사람은 로그인 없이 볼 수 있습니다.', 'create-meta create-expiry');
      } else actions.append(button('시범 링크 만들기', () => change(item, 'share', '새 시범 링크를 만들었습니다.')));
      // 가져가기: 링크가 꺼져 있어도 쓸 수 있다. 포스터는 바로 올릴 수 있는 그림 파일을 먼저 둔다.
      if (item.kind === 'poster') actions.append(button('PNG 저장', event => void take(item, 'png', event.currentTarget)));
      more.append(button('HTML 저장', event => void take(item, 'html', event.currentTarget)));
      if (item.revisable && state?.providers?.length) {
        const open = revise?.id === item.id;
        const toggle = button(open ? '고쳐 만들기 닫기' : '고쳐 만들기', () => {
          const closing = revise?.id === item.id;
          revise = closing ? null : {id:item.id, text:'', requestId:null};
          paint();
          // 닫으면 다시 그려진 같은 카드의 버튼으로, 열면 입력 칸으로 초점을 옮긴다.
          root.querySelector('[data-create-id="' + item.id + '"] ' + (closing ? '[data-create-revise]' : '[name=instruction]'))?.focus();
        });
        toggle.setAttribute('aria-expanded', String(open));
        toggle.dataset.createRevise = '';
        actions.append(toggle);
      }
      if (item.revisable) {
        const restyle = button('다른 디자인으로', () => void submitEdit(item, 'restyle', true, '다른 디자인'));
        restyle.dataset.createRestyle = '';
        actions.append(restyle);
      }
      // 위계: 제목 → 링크 동작 → 바뀐 점 → 자체 검사 → 프롬프트.
      node.append(actions);
      if (!featured) {
        const manage = el('details', null, 'create-more');
        manage.open = openMore.has(item.id);
        manage.addEventListener('toggle', () => { if (manage.open) openMore.add(item.id); else openMore.delete(item.id); });
        manage.append(el('summary', '링크·파일 관리'), more);
        if (expiry) manage.append(expiry);
        node.append(manage);
      } else if (expiry) node.append(expiry);
      if (item.revisable && revise?.id === item.id) node.append(reviseForm(item));
      if (featured && !item.revisable) node.append(el('p', '이 결과는 고쳐 만들기 기능 전에 만들어 내용이 남아 있지 않습니다. 같은 요청으로 새로 만들면 고칠 수 있습니다.', 'create-meta'));
      else if (featured && !state?.providers?.length) node.append(el('p', 'AI 비서 → API 설정에서 AI를 연결하면 이 결과를 말로 고쳐 새 판을 만들 수 있습니다.', 'create-meta'));
      if (item.changes?.length) {
        // 되돌릴 수 있는 판은 목록에서도 모든 바뀐 점과 되돌리기를 보여 준다(새로고침 뒤에도 이전 판을 되돌릴 수 있게).
        const canRevert = !!item.revertible?.some(Boolean);
        const shown = featured || canRevert ? item.changes : item.changes.slice(0, 2);
        const changes = el('ul', null, 'create-changes');
        changes.setAttribute('aria-label', '바뀐 점');
        shown.forEach((text, i) => {
          const li = el('li', null);
          li.style.setProperty('--i', String(i));
          li.append(el('span', text));
          // 하나씩 되돌리기: AI 없이 이 값만 이전 판으로 돌린 새 판을 만든다. 원본·이 판은 그대로 남는다.
          if (item.revertible?.[i] && item.changePaths?.[i]) {
            const undo = button('되돌리기', () => void submitEdit(item, 'revert', [item.changePaths[i]], text));
            undo.classList.add('create-revert');
            undo.dataset.createRevert = item.changePaths[i];
            undo.setAttribute('aria-label', '‘' + text + '’ 되돌린 새 판 만들기');
            li.classList.add('has-revert');
            li.append(undo);
          }
          changes.append(li);
        });
        if (shown.length < item.changes.length) changes.append(el('li', '외 ' + (item.changes.length - shown.length) + '개'));
        const box = el('div', null, 'create-section');
        box.append(el('p', '바뀐 점', 'create-label'), changes);
        node.append(box);
      }
      if (item.held?.length) node.append(heldSection(item));
      if (featured && item.checks?.length) {
        const checks = el('ul', null, 'create-checks');
        checks.setAttribute('aria-label', '자체 검사');
        for (const check of item.checks) {
          const li = el('li', (check.fixed ? '자동 수정 · ' : '') + check.label);
          li.dataset.ok = String(check.ok);
          if (check.warn) li.dataset.warn = '';
          if (check.skipped) li.dataset.skipped = '';
          checks.append(li);
        }
        const box = el('div', null, 'create-section');
        box.append(el('p', '자체 검사' + (item.rounds > 1 ? ' · AI에 ' + (item.rounds - 1) + '회 수정 요청' : ''), 'create-label'), checks);
        node.append(box);
      }
      for (const [key, label] of [['imagePrompt', '이미지 생성 AI용 프롬프트'], ['videoPrompt', '영상 생성 AI용 프롬프트']]) {
        if (!featured || !item[key]) continue;
        const box = el('div', null, 'create-prompt');
        const pre = el('pre', item[key]);
        const c = el('button', '프롬프트 복사', 'btn'); c.type = 'button';
        c.addEventListener('click', () => copy(item[key], c));
        box.append(el('p', label, 'create-label'), pre, c);
        node.append(box);
      }
    }
    if (item.status !== 'running') {
      const remove = button('삭제', () => {
        if (window.confirm('이 결과와 시범 링크를 삭제할까요?')) change(item, 'remove', '삭제했습니다.');
      });
      remove.classList.add('create-remove');
      (node.querySelector('.create-more .create-actions') ?? node.querySelector('.create-actions') ?? node.appendChild(el('div', null, 'create-actions'))).append(remove);
    }
    return node;
  }

  // 보류한 변경: AI가 냈지만 지시에 없어 적용하지 않은 가격·배송·날짜 같은 값. 고른 것만 적용한 새 판을 만든다(AI 재호출 없음).
  function heldSection(item) {
    const list = el('ul', null, 'create-changes');
    list.setAttribute('aria-label', '보류한 변경');
    item.held.forEach(({path, label}, i) => {
      const li = el('li', null, 'has-revert');
      li.style.setProperty('--i', String(i));
      const apply = button('적용', () => void submitEdit(item, 'apply', [path], label));
      apply.classList.add('create-revert');
      apply.dataset.createApply = path;
      apply.setAttribute('aria-label', '‘' + label + '’ 적용한 새 판 만들기');
      li.append(el('span', label), apply);
      list.append(li);
    });
    const box = el('div', null, 'create-section create-held');
    box.append(el('p', '보류한 변경', 'create-label'), el('p', '지시에 없던 변경이라 적용하지 않았습니다. 필요한 것만 적용하세요.', 'create-meta'), list);
    if (item.held.length > 1) {
      const all = button('모두 적용', () => void submitEdit(item, 'apply', item.held.map(h => h.path), '보류한 변경 ' + item.held.length + '개'));
      all.dataset.createApplyAll = '';
      const actions = el('div', null, 'create-actions');
      actions.append(all);
      box.append(actions);
    }
    return box;
  }

  // 고쳐 만들기 양식: 원본은 그대로 두고, 지시를 반영한 새 판과 새 시범 링크를 만든다.
  function reviseForm(item) {
    const form = el('form', null, 'create-revise');
    form.noValidate = true;
    const label = el('label', '무엇을 고칠까요?');
    const area = el('textarea'); area.name = 'instruction'; area.rows = 3; area.maxLength = 500;
    area.placeholder = revisePlaceholders[item.kind] ?? '고칠 내용을 적어 주세요.';
    area.value = revise.text;
    area.addEventListener('input', () => { revise.text = area.value; revise.requestId = null; });
    label.append(area);
    const note = el('p', '원본과 원본 링크는 그대로 남습니다. 바뀐 값만 반영해 다시 검사한 뒤 새 시범 링크를 드립니다.', 'create-meta');
    const actions = el('div', null, 'create-actions');
    const go = el('button', '고쳐서 새 판 만들기', 'btn primary'); go.type = 'submit';
    actions.append(go, button('취소', () => { revise = null; paint(); root.querySelector('[data-create-id="' + item.id + '"] [data-create-revise]')?.focus(); }));
    form.append(label, note, actions);
    form.addEventListener('submit', event => { event.preventDefault(); void submitRevise(item, area); });
    area.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) { event.preventDefault(); void submitRevise(item, area); } });
    return form;
  }

  function revisedMessage(result) {
    if (!result.held?.length) return '새 판을 만들었습니다. 바뀐 점을 확인하고 시범 링크를 열어 보세요.';
    return result.changes?.length ? '새 판을 만들었습니다. 지시에 없던 변경 ' + result.held.length + '개는 보류했습니다. 필요한 것만 적용하세요.'
      : '지시에 맞게 바뀐 값이 없습니다. 지시에 없던 변경 ' + result.held.length + '개를 보류했습니다. 필요한 것만 적용하거나 지시를 더 구체적으로 적어 주세요.';
  }

  async function submitRevise(item, area) {
    if (busy || !owner) return;
    const instruction = area.value.trim();
    if ([...instruction].length < 2) { status('무엇을 고칠지 2자 이상 적어 주세요.', 'error'); area.focus(); return; }
    const chosen = root.querySelector('[name=source]').value;
    const source = chosen === 'draft' ? 'auto' : chosen;
    revise.requestId ??= uuid();
    const account = owner, signal = controller.signal, draft = revise;
    setBusy(true);
    status('‘' + item.title + '’을(를) 고치는 중입니다. 바뀐 값만 반영해 다시 검사하며 1~2분 걸릴 수 있습니다.', 'pending');
    progress(true);
    try {
      const result = await call({action:'create', requestId:draft.requestId, parentId:item.id, instruction, source}, signal);
      if (signal.aborted || owner !== account) return;
      if (revise === draft) revise = null;
      last = result;
      await load(result.status === 'ready' ? revisedMessage(result) : (result.error || '고치지 못했습니다.'), result.status === 'ready' ? 'done' : 'error');
      (root.querySelector('[data-create-result] [data-create-link]') ?? root.querySelector('[data-create-result] h3'))?.focus();
    } catch (error) {
      if (signal.aborted || owner !== account) return;
      status(error.message + ' 적은 지시는 그대로 두었습니다. 다시 누르면 같은 요청으로 이어서 만듭니다.', 'error');
      void load();
    } finally {
      if (!signal.aborted && owner === account) { setBusy(false); progress(false); }
    }
  }

  // 같은 판·같은 값을 다시 누르면 같은 요청 ID로 이어 가도록 기억한다(중복 판 방지).
  const revertIds = new Map();
  // mode: 'revert'(바로 앞 판 값으로), 'apply'(보류한 변경 적용), 'restyle'(배치·글꼴만 바꾸기). 모두 AI 없이 새 판을 만든다.
  async function submitEdit(item, mode, paths, label) {
    if (busy || !owner) return;
    const [doing, did, failed] = {
      apply:['‘' + label + '’을(를) 적용한 새 판을 만드는 중입니다.', '적용한 새 판을 만들었습니다.', '적용하지 못했습니다.'],
      revert:['‘' + label + '’을(를) 이전 값으로 되돌린 새 판을 만드는 중입니다.', '되돌린 새 판을 만들었습니다.', '되돌리지 못했습니다.'],
      restyle:['내용은 그대로 두고 배치와 글꼴을 바꾼 새 판을 만드는 중입니다.', '다른 디자인으로 새 판을 만들었습니다.', '디자인을 바꾸지 못했습니다.'],
    }[mode];
    const key = [item.id, mode, ...[paths].flat()].join('\n');
    if (!revertIds.has(key)) revertIds.set(key, uuid());
    const account = owner, signal = controller.signal;
    setBusy(true);
    status(doing + ' AI를 쓰지 않습니다.', 'pending');
    try {
      const result = await call({action:'create', requestId:revertIds.get(key), parentId:item.id, [mode]:paths, source:'draft'}, signal);
      if (signal.aborted || owner !== account) return;
      revertIds.delete(key);
      last = result;
      await load(result.status === 'ready' ? did + ' 이전 판과 링크는 그대로 남아 있습니다.' : (result.error || failed), result.status === 'ready' ? 'done' : 'error');
      (root.querySelector('[data-create-result] [data-create-link]') ?? root.querySelector('[data-create-result] h3'))?.focus();
    } catch (error) {
      if (signal.aborted || owner !== account) return;
      status(error.message + ' 다시 누르면 같은 요청으로 이어서 만듭니다.', 'error');
      void load();
    } finally {
      if (!signal.aborted && owner === account) setBusy(false);
    }
  }

  // 요청 다듬기: AI가 짧은 요청을 구체화한 제안을 보여 주고, 사용자가 바꾸기를 눌러야 입력이 바뀐다(서버 저장 없음).
  async function refine() {
    if (busy || !owner) return;
    const form = root.querySelector('[data-create-form]');
    const area = form.elements.brief, kind = form.elements.kind.value, brief = cleanBrief(area.value);
    if ([...brief].length < 4) { status('다듬을 요청을 4자 이상 적어 주세요.', 'error'); area.focus(); return; }
    const chosen = form.elements.source.value;
    const account = owner, signal = controller.signal;
    const panel = root.querySelector('[data-create-refine]');
    setBusy(true);
    panel.hidden = false;
    panel.replaceChildren(el('p', 'AI가 요청을 다듬는 중입니다. 적은 사실은 그대로 살리고 빠진 정보를 채웁니다.', 'create-meta create-pending'));
    status('', null);
    try {
      const result = await call({action:'refine', kind, brief, source:chosen === 'draft' ? 'auto' : chosen}, signal);
      // 늦게 도착한 제안은 버린다: 계정·종류·입력이 바뀌었으면 적용하지 않는다.
      if (signal.aborted || owner !== account || form.elements.kind.value !== kind || cleanBrief(area.value) !== brief) { panel.hidden = true; panel.replaceChildren(); return; }
      paintRefine(panel, result, brief);
    } catch (error) {
      if (signal.aborted || owner !== account) return;
      panel.hidden = true; panel.replaceChildren();
      status(error.message + ' 적은 요청은 그대로 두었습니다.', 'error');
    } finally {
      if (!signal.aborted && owner === account) setBusy(false);
    }
  }

  function paintRefine(panel, result, original) {
    const area = root.querySelector('[data-create-form] [name=brief]');
    const lists = [['넣은 가정', result.added], ['확인하면 더 좋아지는 점', result.questions]].filter(([, items]) => items?.length).flatMap(([label, items]) => {
      const ul = el('ul', null, 'create-refine-list');
      items.forEach(text => ul.append(el('li', text)));
      return [el('p', label, 'create-label'), ul];
    });
    const actions = el('div', null, 'create-actions');
    const apply = button('이 요청으로 바꾸기', () => {
      undoBrief = original;
      area.value = result.brief;
      requestId = null;
      panel.replaceChildren(el('p', '요청을 바꿨습니다. 질문에 답할 내용이 있으면 요청에 이어서 적어 주세요.', 'create-meta'),
        button('원래 요청으로 되돌리기', () => { area.value = undoBrief ?? area.value; undoBrief = null; requestId = null; panel.hidden = true; panel.replaceChildren(); area.focus(); }));
      area.focus();
    });
    apply.classList.add('primary');
    actions.append(apply, button('닫기', () => { panel.hidden = true; panel.replaceChildren(); area.focus(); }));
    const text = el('p', result.brief, 'create-refine-brief');
    panel.replaceChildren(el('p', 'AI가 다듬은 요청' + (state?.providerNames?.[result.provider] ? ' · ' + state.providerNames[result.provider] : ''), 'create-label'), text, ...lists, actions);
    apply.focus();
  }

  function button(text, handler) { const b = el('button', text, 'btn'); b.type = 'button'; b.addEventListener('click', handler); return b; }

  function paint() {
    const list = root.querySelector('[data-create-list]');
    const result = root.querySelector('[data-create-result]');
    const select = root.querySelector('[name=source]');
    const chosen = select.value;
    select.replaceChildren(...[['auto', state.providers.length ? '연결된 AI 자동 선택(실패하면 다음 AI로)' : '연결된 AI 없음'],
      ...state.providers.map(p => [p.id, p.name + ' · ' + p.model]), ['draft', 'AI 없이 기본 초안']].map(([value, label]) => {
      const o = el('option', label); o.value = value; o.disabled = value === 'auto' && !state.providers.length; return o; }));
    select.value = [...select.options].some(o => o.value === chosen && !o.disabled) ? chosen : state.providers.length ? 'auto' : 'draft';
    root.querySelector('[data-create-ai-note]').hidden = !!state.providers.length;
    root.querySelector('[data-create-refine-open]').hidden = !state.providers.length;
    if (revise && !state.creations.some(item => item.id === revise.id && item.revisable)) revise = null;
    paintJev();
    result.replaceChildren(...(last ? [card(last, true)] : []));
    const rest = state.creations.filter(item => item.id !== last?.id);
    list.replaceChildren(...(rest.length ? families(rest).map(family) : last ? [] : [empty()]));
    root.querySelector('.create-list-title').hidden = !!last && !rest.length;
    // 진행 중에 다시 그려도(고쳐 만들기 열기 등) 새로 생긴 입력·버튼이 눌리지 않게 한다.
    if (busy) setBusy(true);
  }

  function empty() {
    const box = el('div', null, 'create-empty');
    box.append(icon('<rect x="4" y="5" width="16" height="14" rx="2" stroke-dasharray="3 2.4"/><path d="M12 9v6M9 12h6"/>', 'create-empty-icon'),
      el('p', '아직 만든 결과가 없습니다', 'create-empty-title'),
      el('p', '종류를 고르고 요청을 적어 ‘한 번에 만들기’를 누르면 결과와 시범 링크가 여기에 쌓입니다.', 'create-meta'));
    return box;
  }

  // 고친 판 묶기: 같은 원본에서 나온 판을 한 묶음으로 모은다. 원본이 지워진 판은 따로 보인다.
  // 묶음 맨 위에는 가장 최근 판을 두고, 이전 판은 펼쳐서 본다.
  function families(items) {
    const byId = new Map(state.creations.map(item => [item.id, item]));
    const rootOf = item => {
      const seen = new Set([item.id]);
      let current = item;
      while (current.parentId && byId.has(current.parentId) && !seen.has(current.parentId)) { current = byId.get(current.parentId); seen.add(current.id); }
      return current.id;
    };
    const groups = new Map();
    for (const item of items) {
      const key = rootOf(item);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    const time = item => Date.parse(item.createdAt) || 0;
    return [...groups].map(([key, members]) => ({key, members:members.sort((a, b) => time(b) - time(a))}));
  }

  function family({key, members}) {
    const [head, ...older] = members;
    const node = card(head, false);
    if (!older.length) return node;
    node.querySelector('.create-card-head').append(el('p', '판 ' + members.length + '개', 'create-badge'));
    const wrap = el('div', null, 'create-family');
    wrap.dataset.createFamily = key;
    const open = openFamilies.has(key) || older.some(item => item.id === revise?.id);
    const region = el('div', null, 'create-versions');
    region.id = 'create-versions-' + key;
    region.setAttribute('role', 'group');
    region.setAttribute('aria-label', '이전 판 ' + older.length + '개');
    region.hidden = !open;
    region.append(...older.map(item => card(item, false)));
    const toggle = el('button', null, 'create-versions-toggle');
    toggle.type = 'button';
    toggle.dataset.createVersions = '';
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-controls', region.id);
    toggle.append(icon('<path d="m9 6 6 6-6 6"/>', 'create-chevron'), el('span', '이전 판 ' + older.length + '개'));
    toggle.addEventListener('click', () => {
      const next = toggle.getAttribute('aria-expanded') !== 'true';
      if (next) openFamilies.add(key); else openFamilies.delete(key);
      toggle.setAttribute('aria-expanded', String(next));
      region.hidden = !next;
    });
    wrap.append(node, toggle, region);
    return wrap;
  }

  async function load(message, tone) {
    if (!controller) return;
    const signal = controller.signal;
    try {
      const data = await call(null, signal);
      if (signal.aborted) return;
      state = {...data, providerNames:Object.fromEntries(data.providers.map(p => [p.id, p.name]))};
      if (last) last = state.creations.find(item => item.id === last.id) ?? null;
      paint();
      if (message) status(message, tone);
    } catch (error) {
      if (signal.aborted) return;
      status(error.message, 'error');
      const pending = state ? null : root.querySelector('[name=source] option[value=""]');
      if (pending) pending.textContent = '불러오지 못했습니다';
    }
  }

  async function change(item, action, message) {
    if (busy || !controller) return;
    // 화면을 떠나면(suspend) controller가 비워지므로 신호를 먼저 잡아 둔다.
    const signal = controller.signal;
    setBusy(true);
    try {
      const result = await call({action, id:item.id, version:item.version}, signal);
      if (signal.aborted) return;
      if (action === 'remove' && last?.id === item.id) last = null;
      else if (last?.id === item.id) last = result;
      await load(message, 'info');
    } catch (error) {
      if (!signal.aborted) status(error.message, 'error');
    } finally { if (!signal.aborted) setBusy(false); }
  }

  // 저장된 결과를 파일로 가져간다. 결과 HTML은 이 화면에 그리거나 실행하지 않고 파일로만 저장한다.
  async function take(item, type, control) {
    if (busy || !controller) return;
    const signal = controller.signal, account = owner;
    setBusy(true);
    status('파일을 준비하고 있습니다.', 'info');
    try {
      const made = await call(null, signal, '?export=' + encodeURIComponent(item.id));
      const file = type === 'png' ? await posterPng(made.html) : new Blob([made.html], {type:'text/html;charset=utf-8'});
      if (signal.aborted || owner !== account) return;
      const name = (made.title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 60).replace(/[\uD800-\uDBFF]$/, '').trim() || '만든 결과') + '.' + type;
      const href = URL.createObjectURL(file), link = el('a');
      link.href = href; link.download = name;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
      status('‘' + name + '’ 파일을 내려받았습니다.', 'info');
      // 목록 아래쪽 카드에서는 위의 안내가 보이지 않으므로 누른 버튼에도 잠깐 알린다(링크 복사와 같은 방식).
      const label = type.toUpperCase() + ' 저장';
      control.textContent = '저장했습니다';
      setTimeout(() => { control.textContent = label; }, 1400);
    } catch (error) {
      if (!signal.aborted) status(error.message, 'error');
    } finally { if (!signal.aborted) setBusy(false); }
  }

  // 포스터 SVG를 원래 크기(1080×1350) 그림으로 바꾼다. 이미지로 불러온 SVG 안의 스크립트는 실행되지 않는다.
  async function posterPng(html) {
    const failed = () => Error('그림으로 바꾸지 못했습니다. HTML로 저장해 주세요.');
    const svg = new DOMParser().parseFromString(html, 'text/html').querySelector('[data-nuri=poster] svg');
    const [, , width, height] = (svg?.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
    if (!(width > 0 && height > 0 && width <= 4096 && height <= 4096)) throw failed();
    svg.setAttribute('width', width); svg.setAttribute('height', height);
    const image = new Image();
    // 화면 보안 정책이 그림에 data:만 허용하므로 blob: 주소를 쓰지 않는다.
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    await image.decode().catch(() => { throw failed(); });
    const canvas = el('canvas');
    canvas.width = width; canvas.height = height;
    canvas.getContext('2d').drawImage(image, 0, 0, width, height);
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!png) throw failed();
    return png;
  }

  // Jev(TypeSafe) 검수 연결. 키는 저장 후 다시 보여 주지 않고, 화면에는 연결 여부만 남긴다.
  function paintJev() {
    const box = root.querySelector('[data-create-jev]');
    const on = !!state?.jev?.configured;
    box.querySelector('[data-jev-state]').textContent = on ? '연결됨 · AI로 만든 결과를 공개 전에 판정합니다.' : '연결 안 됨';
    box.querySelector('[data-jev-remove]').hidden = !on;
    box.querySelector('[name=jevKey]').placeholder = on ? '새 키로 바꿀 때만 입력' : 'TypeSafe 콘솔에서 발급한 키';
  }

  async function saveJev(action) {
    if (busy) return;
    const input = root.querySelector('[name=jevKey]');
    if (action === 'jev-save' && input.value.trim().length < 16) { status('Jev API 키를 입력해 주세요.', 'error'); input.focus(); return; }
    if (!controller) return;
    const signal = controller.signal;
    busy = true;
    try {
      const jev = await call(action === 'jev-save' ? {action, apiKey:input.value.trim()} : {action}, signal);
      if (signal.aborted) return;
      state.jev = jev;
      input.value = '';
      paintJev();
      status(action === 'jev-save' ? 'Jev 검수를 연결했습니다.' : 'Jev 검수 연결을 해제했습니다.', 'info');
    } catch (error) {
      if (!signal.aborted) status(error.message, 'error');
    } finally { if (!signal.aborted) busy = false; }
  }

  function setBusy(on) {
    busy = on;
    root.querySelector('[data-create-form]').setAttribute('aria-busy', String(on));
    root.querySelectorAll(':is([data-create-form],.create-revise) :is(button,input,select,textarea), .create-revert, [data-create-apply-all], [data-create-restyle]').forEach(control => { control.disabled = on; });
    root.querySelector('.create-revise')?.setAttribute('aria-busy', String(on));
  }

  async function submit(event) {
    event.preventDefault();
    if (busy || !owner) return;
    const form = event.currentTarget;
    const kind = form.elements.kind.value, brief = cleanBrief(form.elements.brief.value), source = form.elements.source.value;
    if ([...brief].length < 4) { status('무엇을 만들지 4자 이상 적어 주세요.', 'error'); form.elements.brief.focus(); return; }
    if (!source) { status('연결된 AI를 불러오는 중입니다. 잠시 후 다시 눌러 주세요.', 'info'); if (!state) void load(); return; }
    requestId ??= uuid();
    const account = owner, signal = controller.signal;
    setBusy(true);
    status(object(kinds[kind][0]) + ' 만드는 중입니다. AI를 쓰면 1~3분 걸릴 수 있습니다.', 'pending');
    progress(true);
    try {
      const result = await call({action:'create', requestId, kind, brief, source}, signal);
      if (signal.aborted || owner !== account) return;
      requestId = null;
      last = result;
      await load(result.status === 'ready' ? '완성했습니다. 시범 링크를 열어 확인해 보세요.' : (result.error || '만들지 못했습니다.'), result.status === 'ready' ? 'done' : 'error');
      const target = root.querySelector('[data-create-result] [data-create-link]') ?? root.querySelector('[data-create-result] h3');
      target?.focus({preventScroll:false});
    } catch (error) {
      if (signal.aborted || owner !== account) return;
      status(error.message + ' 적은 내용과 선택은 그대로 두었습니다. 다시 누르면 같은 요청으로 이어서 만듭니다.', 'error');
      void load();
    } finally {
      if (!signal.aborted && owner === account) { setBusy(false); progress(false); }
    }
  }

  function template() {
    const form = el('form', null, 'personal-form create-form');
    form.dataset.createForm = '';
    form.noValidate = true;
    const fieldset = el('fieldset', null, 'create-kinds');
    fieldset.append(el('legend', '무엇을 만들까요?'));
    for (const [id, [label, desc]] of Object.entries(kinds)) {
      const option = el('label', null, 'create-kind');
      const input = el('input'); input.type = 'radio'; input.name = 'kind'; input.value = id; input.checked = id === 'shop';
      const text = el('span', null, 'create-kind-text'); text.append(el('strong', label), el('small', desc));
      option.dataset.kind = id;
      option.append(input, icon(kindIcons[id], 'create-kind-icon'), text);
      fieldset.append(option);
    }
    const brief = el('label', '요청 내용');
    const area = el('textarea'); area.name = 'brief'; area.rows = 4; area.maxLength = 2000; area.required = true; area.placeholder = kinds.shop[2];
    brief.append(area);
    const hintBox = el('div', null, 'create-hints');
    hintBox.setAttribute('role', 'group'); hintBox.setAttribute('aria-label', '요청에 넣으면 좋은 것');
    const paintHints = kind => hintBox.replaceChildren(el('span', '적으면 더 정확해져요', 'create-meta'), ...hints[kind].map(name => {
      const chip = el('button', name, 'create-hint'); chip.type = 'button';
      chip.addEventListener('click', () => {
        const mark = name + ': ';
        let at = ('\n' + area.value).indexOf('\n' + name + ':');
        if (at < 0) {
          const next = (area.value.trimEnd() ? area.value.trimEnd() + '\n' : '') + mark;
          if (next.length > area.maxLength) { area.focus(); return; }
          area.value = next; at = next.length;
          area.dispatchEvent(new Event('input', {bubbles:true}));
        } else { const end = area.value.indexOf('\n', at); at = end < 0 ? area.value.length : end; }
        area.focus(); area.setSelectionRange(at, at);
      });
      return chip;
    }));
    paintHints('shop');
    const tools = el('div', null, 'create-brief-tools');
    const refineOpen = button('AI로 요청 다듬기', () => void refine());
    refineOpen.dataset.createRefineOpen = ''; refineOpen.hidden = true;
    tools.append(refineOpen, el('span', '짧게 적어도 대상·분위기·구성을 채운 제안을 받습니다. 바꾸기 전에는 입력이 그대로입니다.', 'create-meta'));
    const refinePanel = el('div', null, 'create-refine'); refinePanel.dataset.createRefine = ''; refinePanel.hidden = true;
    refinePanel.setAttribute('role', 'region'); refinePanel.setAttribute('aria-label', 'AI가 다듬은 요청'); refinePanel.setAttribute('aria-live', 'polite');
    const source = el('label', '만드는 방법');
    const select = el('select'); select.name = 'source';
    source.append(select);
    const note = el('p', 'AI 비서 → API 설정에서 OpenAI·Anthropic·Gemini 키를 연결하면 요청에 맞춘 내용으로 만듭니다. 지금은 기본 초안으로 바로 만들 수 있습니다.', 'create-meta');
    note.dataset.createAiNote = '';
    note.hidden = true; // 연결 상태를 확인하기 전에는 AI 키가 없다고 말하지 않는다.
    const actions = el('div', null, 'create-submit');
    const go = el('button', '한 번에 만들기', 'btn primary'); go.type = 'submit';
    actions.append(go);
    const jev = el('details', null, 'create-jev');
    jev.dataset.createJev = '';
    const summary = el('summary', 'Jev 검수 연결(선택)');
    const jevState = el('p', '연결 안 됨', 'create-meta'); jevState.dataset.jevState = '';
    const jevHelp = el('p', 'Jev는 글을 만드는 대신 판정만 하는 TypeSafe 모델입니다. 연결하면 AI가 만든 결과의 과장 표현·가짜 후기·다른 회사 사칭·개인정보 요구·요청 불일치를 검사해, 걸린 항목은 AI에 다시 고치도록 요청합니다. 호출마다 TypeSafe 사용량이 차감됩니다.', 'create-meta');
    const keyLabel = el('label', 'Jev API 키');
    const keyInput = el('input'); keyInput.type = 'password'; keyInput.name = 'jevKey'; keyInput.autocomplete = 'off'; keyInput.spellcheck = false;
    keyLabel.append(keyInput);
    const jevActions = el('div', null, 'create-actions');
    const jevSave = button('저장', () => saveJev('jev-save'));
    const jevRemove = button('연결 해제', () => saveJev('jev-remove')); jevRemove.dataset.jevRemove = ''; jevRemove.hidden = true;
    jevActions.append(jevSave, jevRemove);
    jev.append(summary, jevState, jevHelp, keyLabel, jevActions);
    keyInput.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void saveJev('jev-save'); } });
    form.append(fieldset, brief, hintBox, tools, refinePanel, source, note, jev, actions);
    form.addEventListener('submit', submit);
    form.addEventListener('change', event => {
      if (event.target.name === 'kind') { area.placeholder = kinds[event.target.value][2]; paintHints(event.target.value); requestId = null; refinePanel.hidden = true; refinePanel.replaceChildren(); }
      if (event.target.name === 'source') { requestId = null; if (revise) revise.requestId = null; }
    });
    // 요청을 고치면 예전 입력으로 받은 제안은 닫는다(바꾸기가 새로 적은 내용을 지우지 않도록).
    area.addEventListener('input', () => { requestId = null; undoBrief = null; refinePanel.hidden = true; refinePanel.replaceChildren(); });
    const head = el('div', null, 'personal-section-head');
    const h2 = el('h2', '원클릭 만들기'); h2.id = 'personal-create-title';
    head.append(h2);
    const lead = el('p', '요청을 적고 한 번 누르면 쇼핑몰·웹페이지·앱·포스터·모션 시안과 바로 열 수 있는 시범 링크를 받습니다. AI가 만든 내용은 검증을 통과해야 화면으로 만들어집니다.', 'create-lead');
    const statusNode = el('p', null, 'personal-message create-status'); statusNode.setAttribute('role', 'status'); statusNode.dataset.createStatus = '';
    const progressBox = el('div', null, 'create-progress'); progressBox.dataset.createProgress = ''; progressBox.hidden = true;
    const progressHead = el('p', null, 'create-progress-head');
    const elapsed = el('span', '경과 시간 0초', 'create-elapsed'); elapsed.dataset.createElapsed = '';
    const dot = el('span', null, 'create-progress-dot'); dot.setAttribute('aria-hidden', 'true');
    progressHead.append(dot, el('strong', '진행 중'), elapsed);
    const stepList = el('ol', null, 'create-steps');
    stepList.setAttribute('aria-label', '진행 순서');
    steps.forEach(text => stepList.append(el('li', text)));
    progressBox.append(progressHead, stepList, el('p', '지금 어느 단계인지는 서버가 알려 주지 않아 순서만 보여 드립니다.', 'create-meta'));
    const result = el('section'); result.dataset.createResult = ''; result.setAttribute('aria-label', '방금 만든 결과');
    const listHead = el('h3', '만든 결과', 'create-list-title');
    const list = el('div', null, 'create-list'); list.dataset.createList = '';
    // 넓은 화면에서는 왼쪽 입력, 오른쪽 진행·결과·목록(위에 고정). 좁은 화면에서는 같은 순서로 한 줄.
    const compose = el('div', null, 'create-compose');
    compose.append(form);
    // 상태·진행 표시는 결과 쪽 맨 위에 둔다: 넓은 화면에서도 고정된 오른쪽 위에서 늘 보인다.
    const output = el('div', null, 'create-output');
    output.dataset.createOutput = '';
    output.append(statusNode, progressBox, result, listHead, list);
    const layout = el('div', null, 'create-layout');
    layout.append(compose, output);
    return [head, lead, layout];
  }

  window.NuriPersonalCreate = {
    async mount() {
      root ??= document.getElementById('personal-create-root');
      if (!root || !window.NuriPersonalAccount) return;
      if (owner === window.NuriPersonalAccount && state) { void load(); return; }
      const drafts = window.NuriPersonalDrafts, saved = drafts ? drafts.peek(window.NuriPersonalAccount, 'create') : kept;
      kept = null; drafts?.drop('create');
      controller?.abort();
      clearInterval(ticker); ticker = null; openFamilies.clear(); openMore.clear(); revertIds.clear();
      controller = new AbortController();
      owner = window.NuriPersonalAccount; state = null; last = null; requestId = null; busy = false; revise = null; undoBrief = null;
      root.replaceChildren(...template());
      // 불러오기 전 자리 표시는 빈 값으로 둔다. 'draft'로 두면 AI가 연결된 사용자도 첫 화면에서 기본 초안이 선택된 채 남는다.
      root.querySelector('[name=source]').append(Object.assign(el('option', '불러오는 중'), {value:''}));
      if (saved?.owner === owner) restore(saved);
      await load();
    },
    suspend() {
      keep();
      controller?.abort(); controller = null; clearInterval(ticker); ticker = null; openFamilies.clear(); openMore.clear(); revertIds.clear(); owner = null; state = null; last = null; requestId = null; busy = false; revise = null; undoBrief = null;
      root?.replaceChildren();
    },
  };
})();
