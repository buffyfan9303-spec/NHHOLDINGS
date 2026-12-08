(() => {
  'use strict';
  // 원클릭 만들기. 요청 하나 = 결과 하나: 같은 요청 ID로 보내므로 두 번 눌러도, 실패 후 다시 눌러도 한 건만 생긴다.
  // 실패하면 적은 내용과 선택을 그대로 둔다. 진행률은 서버가 알려 주지 않으므로 숫자를 지어내지 않는다.
  const api = '/api/personal/create';
  const kinds = {
    shop:['쇼핑몰','상품 목록·분류·장바구니·시범 주문까지','예: 제주 감귤로 만든 수제 잼 쇼핑몰. 선물세트와 정기배송을 함께 팔고 싶어요.'],
    landing:['웹페이지','서비스 소개·특징·진행 방법·문의 안내','예: 1인 세무사 사무실 소개 페이지. 프리랜서와 소상공인 대상, 첫 상담 무료.'],
    app:['앱','탭·검색·목록·새 항목 추가가 되는 모바일 웹 앱','예: 동네 헬스장 회원이 수업을 보고 예약 메모를 남기는 앱.'],
    poster:['포스터 이미지','세로 포스터 SVG + 이미지 생성 AI용 프롬프트','예: 12월 20일 성수동 플리마켓 홍보 포스터, 따뜻하고 경쾌하게.'],
    motion:['모션 영상','장면이 이어지는 모션 시안 + 영상 생성 AI용 프롬프트','예: 새로 연 베이커리 인스타 릴스 15초, 아침 빵 굽는 분위기.'],
  };
  let root, owner = null, controller = null, state = null, busy = false, requestId = null, last = null;

  const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
  const uuid = () => crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
  // 받침이 있으면 '을', 없으면 '를'(쇼핑몰을, 웹페이지를).
  const object = word => { const code = word.charCodeAt(word.length - 1) - 0xac00; return word + (code >= 0 && code <= 11171 && code % 28 ? '을' : '를'); };
  const when = new Intl.DateTimeFormat('ko-KR', {timeZone:'Asia/Seoul', month:'short', day:'numeric', hour:'2-digit', minute:'2-digit'});

  async function call(body, signal) {
    const r = await fetch(api, {method:body ? 'POST' : 'GET', cache:'no-store', signal,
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

  function card(item, featured) {
    const node = el('article', null, 'create-card' + (featured ? ' is-featured' : ''));
    node.dataset.createId = item.id;
    node.dataset.status = item.status;
    const head = el('div', null, 'create-card-head');
    const title = el(featured ? 'h3' : 'h4', item.title);
    const meta = el('p', item.kindLabel + ' · ' + (item.source === 'draft' ? 'AI 없이 기본 초안' : (state?.providerNames?.[item.source] ?? item.source)) + ' · ' + when.format(new Date(item.createdAt)), 'create-meta');
    head.append(title, meta);
    node.append(head);
    if (item.status === 'failed') node.append(el('p', item.error || '만들지 못했습니다.', 'create-error'));
    if (item.status === 'running') node.append(el('p', '만드는 중입니다. 잠시 후 새로고침해 주세요.', 'create-meta'));
    if (item.status === 'ready') {
      const actions = el('div', null, 'create-actions');
      if (item.link) {
        const open = el('a', '시범 링크 열기', 'btn primary');
        open.href = item.link; open.target = '_blank'; open.rel = 'noopener noreferrer'; open.dataset.createLink = '';
        const share = el('button', '링크 복사', 'btn'); share.type = 'button';
        share.addEventListener('click', () => copy(absolute(item.link), share));
        actions.append(open, share, button('링크 끄기', () => change(item, 'unshare', '시범 링크를 껐습니다.')));
        node.append(el('p', '링크 만료: ' + when.format(new Date(item.expiresAt)) + ' · 링크를 아는 사람은 로그인 없이 볼 수 있습니다.', 'create-meta'));
      } else actions.append(button('시범 링크 만들기', () => change(item, 'share', '새 시범 링크를 만들었습니다.')));
      node.append(actions);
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
        node.append(el('p', '자체 검사' + (item.rounds > 1 ? ' · AI에 ' + (item.rounds - 1) + '회 수정 요청' : ''), 'create-label'), checks);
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
      (node.querySelector('.create-actions') ?? node.appendChild(el('div', null, 'create-actions'))).append(remove);
    }
    return node;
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
    paintJev();
    result.replaceChildren(...(last ? [card(last, true)] : []));
    const rest = state.creations.filter(item => item.id !== last?.id);
    list.replaceChildren(...(rest.length ? rest.map(item => card(item, false)) : last ? [] : [el('p', '아직 만든 결과가 없습니다.', 'create-meta')]));
    root.querySelector('.create-list-title').hidden = !!last && !rest.length;
  }

  async function load(message, tone) {
    const signal = controller.signal;
    try {
      const data = await call(null, signal);
      if (signal.aborted) return;
      state = {...data, providerNames:Object.fromEntries(data.providers.map(p => [p.id, p.name]))};
      if (last) last = state.creations.find(item => item.id === last.id) ?? null;
      paint();
      if (message) status(message, tone);
    } catch (error) {
      if (!signal.aborted) status(error.message, 'error');
    }
  }

  async function change(item, action, message) {
    if (busy) return;
    busy = true;
    try {
      const result = await call({action, id:item.id, version:item.version}, controller.signal);
      if (action === 'remove' && last?.id === item.id) last = null;
      else if (last?.id === item.id) last = result;
      await load(message, 'info');
    } catch (error) {
      if (!controller.signal.aborted) status(error.message, 'error');
    } finally { busy = false; }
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
    busy = true;
    try {
      state.jev = await call(action === 'jev-save' ? {action, apiKey:input.value.trim()} : {action}, controller.signal);
      input.value = '';
      paintJev();
      status(action === 'jev-save' ? 'Jev 검수를 연결했습니다.' : 'Jev 검수 연결을 해제했습니다.', 'info');
    } catch (error) {
      if (!controller.signal.aborted) status(error.message, 'error');
    } finally { busy = false; }
  }

  function setBusy(on) {
    busy = on;
    root.querySelector('[data-create-form]').setAttribute('aria-busy', String(on));
    root.querySelectorAll('[data-create-form] :is(button,input,select,textarea)').forEach(control => { control.disabled = on; });
  }

  async function submit(event) {
    event.preventDefault();
    if (busy || !owner) return;
    const form = event.currentTarget;
    const kind = form.elements.kind.value, brief = form.elements.brief.value.trim(), source = form.elements.source.value;
    if ([...brief].length < 4) { status('무엇을 만들지 4자 이상 적어 주세요.', 'error'); form.elements.brief.focus(); return; }
    requestId ??= uuid();
    const account = owner, signal = controller.signal;
    setBusy(true);
    status(object(kinds[kind][0]) + ' 만드는 중입니다. 내용 생성 → 검증·수정 → 화면 만들기 → 시범 링크 순서로 진행하며 AI를 쓰면 1~3분 걸릴 수 있습니다.', 'pending');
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
      if (!signal.aborted && owner === account) setBusy(false);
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
      const text = el('span'); text.append(el('strong', label), el('small', desc));
      option.append(input, text);
      fieldset.append(option);
    }
    const brief = el('label', '요청 내용');
    const area = el('textarea'); area.name = 'brief'; area.rows = 4; area.maxLength = 2000; area.required = true; area.placeholder = kinds.shop[2];
    brief.append(area);
    const source = el('label', '만드는 방법');
    const select = el('select'); select.name = 'source';
    source.append(select);
    const note = el('p', 'AI 비서 → API 설정에서 OpenAI·Anthropic·Gemini 키를 연결하면 요청에 맞춘 내용으로 만듭니다. 지금은 기본 초안으로 바로 만들 수 있습니다.', 'create-meta');
    note.dataset.createAiNote = '';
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
    form.append(fieldset, brief, source, note, jev, actions);
    form.addEventListener('submit', submit);
    form.addEventListener('change', event => {
      if (event.target.name === 'kind') { area.placeholder = kinds[event.target.value][2]; requestId = null; }
      if (event.target.name === 'source') requestId = null;
    });
    area.addEventListener('input', () => { requestId = null; });
    const head = el('div', null, 'personal-section-head');
    const h2 = el('h2', '원클릭 만들기'); h2.id = 'personal-create-title';
    head.append(h2);
    const lead = el('p', '요청을 적고 한 번 누르면 쇼핑몰·웹페이지·앱·포스터·모션 시안과 바로 열 수 있는 시범 링크를 받습니다. AI가 만든 내용은 검증을 통과해야 화면으로 만들어집니다.', 'create-lead');
    const statusNode = el('p', null, 'personal-message create-status'); statusNode.setAttribute('role', 'status'); statusNode.dataset.createStatus = '';
    const result = el('section'); result.dataset.createResult = ''; result.setAttribute('aria-label', '방금 만든 결과');
    const listHead = el('h3', '만든 결과', 'create-list-title');
    const list = el('div', null, 'create-list'); list.dataset.createList = '';
    return [head, lead, form, statusNode, result, listHead, list];
  }

  window.NuriPersonalCreate = {
    async mount() {
      root ??= document.getElementById('personal-create-root');
      if (!root || !window.NuriPersonalAccount) return;
      if (owner === window.NuriPersonalAccount && state) { void load(); return; }
      controller?.abort();
      controller = new AbortController();
      owner = window.NuriPersonalAccount; state = null; last = null; requestId = null; busy = false;
      root.replaceChildren(...template());
      root.querySelector('[name=source]').append(Object.assign(el('option', '불러오는 중'), {value:'draft'}));
      await load();
    },
    suspend() {
      controller?.abort(); controller = null; owner = null; state = null; last = null; requestId = null; busy = false;
      root?.replaceChildren();
    },
  };
})();
