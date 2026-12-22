'use strict';

// 서비스 연결 작업(#connector-workflow). 모든 화면 문자열은 textContent로만 넣는다.
// 서버는 키·토큰을 돌려주지 않으며, 이 모듈도 입력한 비밀값을 상태·DOM 속성·URL에 남기지 않는다.
(() => {
  const ENDPOINT = '/api/personal/connectors';
  const dayFormatter = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit'});
  const stampFormatter = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const dateOnlyFormatter = new Intl.DateTimeFormat('ko-KR', {timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short'});

  const GOOGLE_APP = [
    'Google Cloud Console에서 프로젝트를 만들고 ‘OAuth 동의 화면’을 설정합니다. 테스트 상태라면 본인 Google 계정을 테스트 사용자로 추가하세요.',
    '아래 안내된 API를 ‘API 및 서비스 → 라이브러리’에서 사용 설정합니다.',
    '‘사용자 인증 정보 → OAuth 클라이언트 ID(웹 애플리케이션)’를 만들고, ‘승인된 리디렉션 URI’에 이 화면의 콜백 주소를 그대로 추가합니다.',
    '발급된 클라이언트 ID와 클라이언트 보안 비밀번호를 ‘앱 정보 저장’에 입력합니다. 저장 뒤에는 화면에 다시 표시되지 않습니다.',
    '‘계정 연결’을 누르고 Google 승인 화면에서 요청 권한을 확인한 뒤 허용합니다.',
  ];

  const PROVIDERS = [
    {
      id: 'gmail', name: 'Gmail', title: 'Gmail · 메일에서 할 일', kind: 'oauth',
      summary: '‘누리원’ 라벨을 붙인 메일의 연락처·기한·출처를 확인해 할 일과 일정 제안으로 저장하고, 답장은 승인 대기 초안으로만 만듭니다.',
      scope: ['요청 권한: 메일 제목·보낸 사람·미리보기 읽기(읽기 전용)', '누리원은 이 연결로 메일을 보내거나 삭제하지 않습니다. 답장 초안은 ‘보낼 메일’의 초안으로 들어가며 직접 승인해야 발송됩니다.'],
      api: 'Gmail API', credentials: ['클라이언트 ID', '클라이언트 보안 비밀번호'], steps: GOOGLE_APP,
    },
    {
      id: 'calendar', name: 'Google Calendar', kind: 'oauth',
      summary: '할 일을 일정 제안으로 만들고, 승인한 제안만 내 Google 캘린더에 한 번 저장합니다. 등록을 확인하지 못하면 완료로 표시하지 않습니다.',
      scope: ['요청 권한: 내 캘린더의 빈 시간 확인 및 일정 만들기', '제안 단계에서는 캘린더에 아무것도 저장하지 않습니다. 별도의 ‘캘린더에 저장’ 클릭이 있어야 저장됩니다.'],
      api: 'Google Calendar API', credentials: ['클라이언트 ID', '클라이언트 보안 비밀번호'], steps: GOOGLE_APP,
    },
    {
      id: 'analytics', name: 'Google Analytics · YouTube', kind: 'oauth',
      summary: '사이트 세션·사용자와 내 YouTube 채널 조회수·시청 시간을 읽습니다.',
      scope: ['요청 권한: Google Analytics 데이터와 YouTube 채널 분석 읽기(읽기 전용)', '사이트 지표는 입력한 GA4 속성, 채널 지표는 승인한 Google 계정의 YouTube 채널 기준입니다.', 'GA4 속성 ID는 Analytics 관리 → 속성 설정에 있는 숫자입니다(측정 ID “G-…”가 아닙니다).'],
      api: 'Google Analytics Data API, YouTube Analytics API, YouTube Data API v3', credentials: ['클라이언트 ID', '클라이언트 보안 비밀번호'], steps: GOOGLE_APP,
    },
    {
      id: 'kakao', name: '카카오톡 나에게 보내기', kind: 'oauth',
      summary: '지금 열려 있는 할 일 요약을 내 카카오톡 ‘나와의 채팅’으로 보냅니다.',
      scope: ['요청 권한: 카카오톡 메시지 전송(talk_message) — 나에게 보내기만 사용합니다.', '친구에게는 보내지 않으며, 메시지는 ‘보내기’를 직접 누를 때만 전송됩니다.'],
      credentials: ['REST API 키', 'Client Secret'],
      steps: [
        'Kakao Developers에서 앱을 만들고 ‘카카오 로그인’을 활성화합니다.',
        '카카오 로그인의 ‘Redirect URI’에 이 화면의 콜백 주소를 그대로 등록합니다.',
        '‘동의항목’에서 ‘카카오톡 메시지 전송(talk_message)’을 설정합니다.',
        '‘보안’에서 Client Secret을 발급하고, 앱 키의 REST API 키와 함께 아래에 저장합니다.',
        '‘계정 연결’을 누르고 카카오 동의 화면에서 권한을 확인한 뒤 허용합니다.',
      ],
    },
    {
      id: 'notion', name: 'Notion', kind: 'token',
      summary: '지정한 페이지의 본문 블록을 읽어 화면에서 확인합니다.',
      scope: ['필요한 권한: 내부 통합의 ‘콘텐츠 읽기’ 하나', '통합을 연결한 페이지만 읽습니다. 쓰기·수정·삭제는 하지 않습니다.'],
      resourceLabel: 'Notion 페이지 ID', resourceHint: 'URL 끝의 32자리 ID 또는 UUID', tokenLabel: 'Notion 통합 토큰',
      steps: [
        'Notion ‘설정 → 연결(Integrations) → 내부 통합 만들기’에서 통합을 만들고 ‘콘텐츠 읽기’만 허용합니다.',
        '통합의 내부 통합 시크릿(토큰)을 복사합니다.',
        '읽을 페이지 오른쪽 위 ‘⋯ → 연결’에서 방금 만든 통합을 추가합니다.',
        '페이지 주소 끝의 32자리 ID(또는 UUID)와 토큰을 입력해 연결합니다.',
      ],
    },
    {
      id: 'github', name: 'GitHub', kind: 'token',
      summary: '저장소 하나의 최근 워크플로 실행과 열린 풀 리퀘스트를 읽습니다.',
      scope: ['필요한 권한: 저장소 하나에 대한 Actions 읽기, Pull requests 읽기(메타데이터 읽기는 자동 포함)', '코드 쓰기·이슈 수정·병합은 하지 않습니다. 토큰은 저장소를 하나만 선택한 세분화된 토큰을 권장합니다.'],
      resourceLabel: 'GitHub 저장소', resourceHint: '소유자/저장소 형식. 예: octocat/hello-world', tokenLabel: 'GitHub 세분화된 개인 액세스 토큰',
      steps: [
        'GitHub ‘Settings → Developer settings → Fine-grained personal access tokens’에서 새 토큰을 만듭니다.',
        '‘Only select repositories’에서 읽을 저장소 하나만 고르고 Actions: Read-only, Pull requests: Read-only만 허용합니다.',
        '만료일을 짧게 정하고 토큰을 복사합니다. 한 번만 보이므로 바로 입력하세요.',
        '‘소유자/저장소’와 토큰을 입력해 연결합니다.',
      ],
    },
  ];

  const root = document.getElementById('connector-workflow-root');
  let owner = null, controller = null, services = new Map(), callback = '', serverTasks = [], projects = [], loaded = false, loadError = '';
  let busy = false, notice = null, openId = null, returnId = null;
  const cards = new Map();
  const results = new Map();
  const proposals = new Map();
  const outcomes = new Map();
  const painters = new Map();
  const savedMail = new Set();
  let approvals = [], approvalsError = false;
  let pending = null, writing = false, keptReply = null;
  // 메일·SNS·파일 연결 상태. null은 확인 중, false는 확인 실패다.
  let channels = null, inboxes = null;

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'text') node.textContent = value;
      else if (key === 'class') node.className = value;
      else if (key === 'data') for (const [name, item] of Object.entries(value)) node.dataset[name] = item;
      else if (value === true) node.setAttribute(key, '');
      else node.setAttribute(key, String(value));
    }
    for (const child of children.flat()) if (child !== undefined && child !== null && child !== false) node.append(child);
    return node;
  }
  const p = (text, cls) => h('p', {text, class: cls});
  const today = () => dayFormatter.format(new Date());
  const alive = () => !!controller && !controller.signal.aborted && window.NuriPersonalAccount === owner && owner !== null;
  const safeHttps = value => {
    try {
      const url = new URL(String(value));
      return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
    } catch { return ''; }
  };
  const clip = (value, max) => {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
  };
  const show = (value, max) => clip(value, max) || '(내용 없음)';
  const number = value => Number.isFinite(Number(value)) ? new Intl.NumberFormat('ko-KR').format(Number(value)) : '-';

  function openTasks() {
    const own = window.NuriPersonalWorkspace?.tasks?.();
    const rows = Array.isArray(own) && own.length ? own : serverTasks;
    return rows.filter(row => row && typeof row.id === 'string' && row.id);
  }
  function when(value) {
    const text = String(value ?? '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return dateOnlyFormatter.format(new Date(text + 'T00:00:00+09:00')) + ' (종일)';
    const date = new Date(text);
    return Number.isNaN(+date) ? clip(text, 40) : stampFormatter.format(date);
  }

  // ---- 요청 ---------------------------------------------------------------
  async function call(body, timeout = 30000, query = '') {
    if (!alive()) throw new DOMException('stale', 'AbortError');
    if (body && body.action !== 'read') writing = true;
    const parent = controller.signal;
    const signal = AbortSignal.any && AbortSignal.timeout ? AbortSignal.any([parent, AbortSignal.timeout(timeout)]) : parent;
    let response;
    try {
      response = await fetch(ENDPOINT + query, {
        method: body ? 'POST' : 'GET', cache: 'no-store', credentials: 'same-origin', signal,
        headers: body ? {'Content-Type': 'application/json', 'X-Personal-Account': owner} : {'X-Personal-Account': owner},
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (error) {
      if (parent.aborted) throw error;
      throw Error(error?.name === 'TimeoutError' ? '응답 시간이 지났습니다. 잠시 뒤 다시 시도해 주세요.' : '네트워크 연결을 확인해 주세요.');
    }
    if (!alive()) throw new DOMException('stale', 'AbortError');
    if (response.status === 401) { location.assign('/login'); throw Error('로그인을 확인해 주세요.'); }
    const result = await response.json().catch(() => null);
    if (!alive()) throw new DOMException('stale', 'AbortError');
    if (!response.ok) {
      const reason = response.status === 403 || response.status === 409 ? '계정 확인이 필요합니다. 화면을 다시 불러온 뒤 시도해 주세요.' : '요청을 처리하지 못했습니다.';
      throw Error(clip(typeof result?.error === 'string' && result.error ? result.error : reason, 240));
    }
    if (!result || typeof result !== 'object') throw Error('서버 응답을 읽지 못했습니다.');
    return result;
  }

  // 요청 중에는 모든 입력·버튼을 잠그고, 끝나면 원래 비활성 상태로 되돌린다.
  function lock(on) {
    busy = on;
    if (!on) writing = false;
    root.setAttribute('aria-busy', String(on));
    for (const control of root.querySelectorAll('button, input, select, textarea')) {
      if (on) {
        control.dataset.wasDisabled = control.disabled ? '1' : '';
        control.disabled = true;
      } else if (control.dataset.wasDisabled !== undefined) {
        control.disabled = control.dataset.wasDisabled === '1';
        delete control.dataset.wasDisabled;
      }
    }
  }
  async function run(card, pending, task) {
    if (busy || !alive()) return;
    const focused = root.contains(document.activeElement) ? document.activeElement : null;
    lock(true);
    say(card, pending);
    try {
      await task();
    } catch (error) {
      if (!alive() || error?.name === 'AbortError') return;
      say(card, error.message || '요청을 처리하지 못했습니다.', true);
    } finally {
      if (alive()) {
        lock(false);
        if (focused?.isConnected && !focused.disabled && document.activeElement === document.body) focused.focus({preventScroll: true});
      }
    }
  }
  function say(card, text, error = false) {
    const target = cards.get(card)?.status;
    if (!target) return;
    target.textContent = text;
    target.classList.toggle('is-error', error);
    target.setAttribute('role', error ? 'alert' : 'status');
  }
  const wipe = form => { for (const input of form.querySelectorAll('input[type=password]')) input.value = ''; };

  // ---- 화면 ---------------------------------------------------------------
  function state(provider) {
    const found = services.get(provider.id);
    if (!found) return {known: false, connected: false, configured: false};
    const config = String(found.config ?? '').trim().toLowerCase();
    return {
      known: true, connected: found.connected === true && found.expired !== true, expired: found.expired === true,
      configured: provider.kind === 'oauth' ? config !== '' && !['missing', 'none', 'unconfigured', 'false', '0'].includes(config) : true,
    };
  }

  function badge(text, tone) { return h('span', {class: 'cw-badge cw-' + tone, text}); }

  // 정렬 순서: 연결됨 → 승인 대기 → 설정 필요 → 확인 불가
  function rank(provider) {
    const s = state(provider);
    if (!s.known) return 3;
    if (s.connected) return 0;
    if (s.expired) return 1;
    return provider.kind === 'oauth' && s.configured ? 1 : 2;
  }
  function statusOf(provider) {
    const s = state(provider);
    if (!s.known) return badge('확인 불가', 'warn');
    if (s.connected) return badge('연결됨', 'ok');
    if (s.expired) return badge('다시 연결 필요', 'warn');
    if (provider.kind === 'oauth' && s.configured) return badge('계정 연결 필요', 'idle');
    return badge('설정 필요', 'warn');
  }

  // 메일·SNS·파일은 각자의 화면에서 연결한다. 여기서는 상태를 한곳에 모으고 그 화면의 연결 자리로 보낸다. rank는 위 정렬과 같고 -1은 확인 중이다.
  const SOCIAL = {instagram: 'Instagram', threads: 'Threads', youtube: 'YouTube', x: 'X'};
  function accountState(connected, waiting, configured, many) {
    if (waiting) return {rank: 1, text: many && connected ? connected + '개 연결 · ' + waiting + '개 다시 연결' : '다시 연결 필요', tone: 'warn'};
    if (connected) return {rank: 0, text: many ? connected + '개 연결됨' : '연결됨', tone: 'ok'};
    return configured ? {rank: 1, text: '계정 연결 필요', tone: 'idle'} : {rank: 2, text: '설정 필요', tone: 'warn'};
  }
  function channelRows() {
    const from = (source, read) => {
      if (source === null) return {rank: -1, text: '확인 중', tone: 'idle'};
      const row = source && read(source);
      return row || {rank: 3, text: '확인 불가', tone: 'warn'};
    };
    const single = row => row && (row.connected && row.paused ? {rank: 0, text: '발송 일시정지', tone: 'warn'}
      : accountState(row.connected ? 1 : 0, !row.connected && row.hasSavedConnection ? 1 : 0, row.configured));
    return [
      {name: '보내는 Gmail', href: '#mail?tab=accounts', ...from(channels, data => single(data.mail))},
      {name: '받은편지함 Gmail', href: '#mail?tab=accounts', ...from(inboxes, data => {
        const active = data.accounts.filter(row => row?.status === 'active').length;
        return accountState(active, data.accounts.length - active, data.configured !== false, true);
      })},
      ...Object.entries(SOCIAL).map(([id, name]) => {
        const found = channels && Array.isArray(channels.social) ? channels.social.find(row => row?.id === id) : null;
        return {name, href: '#social', social: id, recover: !!found?.stale, ...from(channels, () => found && (found.connected && found.paused && !found.stale
          ? {rank: 0, text: found.connected + '개 연결 · ' + found.paused + '개 일시정지', tone: 'warn'}
          : accountState(found.connected, found.stale, found.configured, true)))};
      }),
      {name: 'Google Drive', href: '#files', ...from(channels, data => single(data.drive))},
    ];
  }
  function channelEntry(row) {
    const link = h('a', {class: 'cw-link', href: row.href}, h('h3', {text: row.name}), badge(row.text, row.tone));
    if (row.social) link.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (window.NuriPersonalAutomation?.focusProvider(row.social, row.recover)) event.preventDefault();
    });
    return h('li', {class: 'cw-entry'}, link);
  }
  function countParts(rows) {
    const ranks = [...PROVIDERS.map(rank), ...rows.map(row => row.rank)];
    const count = value => ranks.filter(item => item === value).length;
    return ['연결됨 ' + count(0) + '/' + ranks.length, ...[[1, '계정 연결 필요 '], [2, '설정 필요 '], [3, '확인 불가 '], [-1, '확인 중 ']]
      .filter(([value]) => count(value)).map(([value, label]) => label + count(value))];
  }
  function paintChannels() {
    const list = root.querySelector('[data-cw-channels]'), count = root.querySelector('.cw-count');
    if (!list || !count) return;
    const rows = channelRows();
    const at = [...list.children].findIndex(item => item.contains(document.activeElement));
    list.replaceChildren(...rows.map(channelEntry));
    if (at >= 0) list.children[at].querySelector('a').focus({preventScroll: true});
    count.replaceChildren(...countParts(rows).map(text => h('li', {text})));
  }
  // 두 조회는 서로 기다리지 않고, 실패해도 업무 도구 목록은 그대로 쓴다.
  function loadChannels() {
    const signal = controller.signal, headers = {'X-Personal-Account': owner};
    const read = async url => {
      const response = await fetch(url, {cache: 'no-store', credentials: 'same-origin', signal, headers});
      const result = await response.json();
      return response.ok && result && typeof result === 'object' ? result : false;
    };
    const settle = (request, apply) => void request.catch(() => false).then(value => {
      if (signal.aborted || !alive()) return;
      apply(value);
      paintChannels();
    });
    settle(read('/api/personal/workbench?view=channels'), value => { channels = value; });
    settle(read('/api/personal/mail-inbox?view=accounts'), value => { inboxes = value && Array.isArray(value.accounts) ? value : false; });
  }
  function focusCard(id) {
    const entry = cards.get(id);
    if (!entry) return;
    entry.node.open = true;
    openId = id;
    entry.node.querySelector('summary')?.focus();
  }

  function guide(provider) {
    return h('details', {class: 'cw-guide'},
      h('summary', {text: '설정 방법과 권한 범위'}),
      provider.api ? p('사용 설정할 API: ' + provider.api) : null,
      h('ol', null, provider.steps.map(step => h('li', {text: step}))),
      h('ul', {class: 'cw-scope'}, provider.scope.map(line => h('li', {text: line}))),
    );
  }

  function field(id, label, props) {
    return h('div', {class: 'cw-field'}, h('label', {for: id, text: label}), h('input', {id, ...props}));
  }

  function callbackRow(provider) {
    const id = 'cw-' + provider.id + '-callback';
    const input = h('input', {id, readonly: true, value: callback || '', placeholder: callback ? '' : '서버에서 콜백 주소를 받지 못했습니다'});
    input.value = callback || '';
    const status = h('span', {class: 'cw-copy-status', role: 'status'});
    const copy = h('button', {type: 'button', class: 'btn', text: '주소 복사', disabled: !callback});
    copy.addEventListener('click', async () => {
      if (!callback) return;
      try {
        await navigator.clipboard.writeText(callback);
        status.textContent = '복사했습니다.';
      } catch {
        input.focus(); input.select();
        status.textContent = '직접 선택해 복사해 주세요.';
      }
    });
    return h('div', {class: 'cw-field cw-callback'},
      h('label', {for: id, text: '콜백(리디렉션) 주소 — 제공 서비스 앱 설정에 그대로 등록'}),
      h('div', {class: 'cw-inline'}, input, copy), status);
  }

  function configureForm(provider, open) {
    const form = h('form', {class: 'cw-form', autocomplete: 'off', novalidate: true});
    const [idLabel, secretLabel] = provider.credentials;
    form.append(
      callbackRow(provider),
      field('cw-' + provider.id + '-client', idLabel, {name: 'clientId', type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', required: true, maxlength: 300}),
      field('cw-' + provider.id + '-secret', secretLabel, {name: 'clientSecret', type: 'password', autocomplete: 'new-password', required: true, maxlength: 600}),
      h('div', {class: 'cw-actions'}, h('button', {type: 'submit', class: 'btn primary', text: '앱 정보 저장'})),
    );
    form.addEventListener('submit', event => {
      event.preventDefault();
      const clientId = form.elements.clientId.value.trim(), clientSecret = form.elements.clientSecret.value.trim();
      if (!clientId || !clientSecret) { say(provider.id, idLabel + '와 ' + secretLabel + '를 모두 입력해 주세요.', true); return; }
      void run(provider.id, '앱 정보를 저장하는 중입니다…', async () => {
        try {
          await call({action: 'configure', provider: provider.id, clientId, clientSecret});
        } finally {
          if (alive()) wipe(form);
        }
        await reload('앱 정보를 저장했습니다. 이제 ‘계정 연결’을 눌러 승인하세요.', provider.id);
      });
    });
    return open ? form : h('details', {class: 'cw-guide'}, h('summary', {text: '앱 정보 다시 입력'}), form);
  }

  function tokenForm(provider) {
    const form = h('form', {class: 'cw-form', autocomplete: 'off', novalidate: true});
    const resourceId = 'cw-' + provider.id + '-resource';
    form.append(
      h('div', {class: 'cw-field'}, h('label', {for: resourceId, text: provider.resourceLabel}),
        h('input', {id: resourceId, name: 'resource', type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', required: true, maxlength: 140, 'aria-describedby': resourceId + '-hint'}),
        h('small', {id: resourceId + '-hint', text: provider.resourceHint})),
      field('cw-' + provider.id + '-token', provider.tokenLabel, {name: 'token', type: 'password', autocomplete: 'new-password', required: true, maxlength: 600}),
      h('div', {class: 'cw-actions'}, h('button', {type: 'submit', class: 'btn primary', text: '연결'})),
    );
    form.addEventListener('submit', event => {
      event.preventDefault();
      const resource = form.elements.resource.value.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/+$/, '');
      const token = form.elements.token.value.trim();
      const valid = provider.id === 'notion'
        ? /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(resource)
        : /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(resource);
      if (!valid) { say(provider.id, provider.id === 'notion' ? 'Notion 페이지 ID는 32자리 영문·숫자(또는 UUID)여야 합니다.' : '저장소는 ‘소유자/저장소’ 형식으로 입력해 주세요.', true); form.elements.resource.focus(); return; }
      if (!token) { say(provider.id, '토큰을 입력해 주세요.', true); form.elements.token.focus(); return; }
      void run(provider.id, '연결을 확인하는 중입니다…', async () => {
        try {
          await call({action: 'connect', provider: provider.id, token, resource});
        } finally {
          if (alive()) wipe(form);
        }
        results.delete(provider.id);
        await reload(provider.name + ' 연결을 저장했습니다.', provider.id);
      });
    });
    return form;
  }

  function authorizeButton(provider, text = '계정 연결') {
    const button = h('button', {type: 'button', class: 'btn primary', text});
    button.addEventListener('click', () => void run(provider.id, '승인 주소를 받는 중입니다…', async () => {
      const result = await call({action: 'authorize', provider: provider.id});
      const url = safeHttps(result.url);
      if (!url) throw Error('승인 주소가 올바르지 않아 이동하지 않았습니다.');
      say(provider.id, '승인 화면으로 이동합니다…');
      location.assign(url);
    }));
    return button;
  }

  function disconnectControl(provider) {
    const box = h('div', {class: 'cw-disconnect'});
    const ask = h('button', {type: 'button', class: 'btn', text: '연결 해제'});
    const confirm = h('div', {class: 'cw-confirm', hidden: true},
      p(provider.name + ' 연결을 해제하면 저장된 인증이 사라지고 이 화면의 읽은 내용도 지워집니다.'));
    const yes = h('button', {type: 'button', class: 'btn cw-danger', text: '해제하기'});
    const no = h('button', {type: 'button', class: 'btn', text: '취소'});
    confirm.append(h('div', {class: 'cw-actions'}, yes, no));
    ask.addEventListener('click', () => { confirm.hidden = false; ask.hidden = true; no.focus(); });
    no.addEventListener('click', () => { confirm.hidden = true; ask.hidden = false; ask.focus(); });
    yes.addEventListener('click', () => void run(provider.id, '연결을 해제하는 중입니다…', async () => {
      await call({action: 'disconnect', provider: provider.id});
      results.delete(provider.id); proposals.delete(provider.id);
      await reload(provider.name + ' 연결을 해제했습니다.', provider.id);
    }));
    box.append(ask, confirm);
    return box;
  }

  // ---- 연결된 서비스별 작업 ------------------------------------------------
  function taskSelect(id, label) {
    const select = h('select', {id, name: 'taskId', required: true, data: {taskSelect: '1'}});
    fillTasks(select);
    return h('div', {class: 'cw-field'}, h('label', {for: id, text: label}), select,
      h('small', {text: '‘할 일’ 화면의 미완료 항목에서 고릅니다.'}));
  }
  function fillTasks(select) {
    const rows = openTasks(), keep = select.value;
    const signature = rows.map(row => row.id + '\n' + row.title).join('\u0000');
    if (select.dataset.signature === signature) return;
    select.dataset.signature = signature;
    select.replaceChildren(h('option', {value: '', text: rows.length ? '할 일을 선택하세요' : '선택할 미완료 할 일이 없습니다'}),
      ...rows.map(row => h('option', {value: row.id, text: clip(row.title, 80) || '(제목 없음)'})));
    select.value = rows.some(row => row.id === keep) ? keep : '';
  }

  // 서버가 확인해 준 일정 상태만 그대로 옮긴다. ‘등록 완료’는 Google에서 같은 일정을 확인했을 때만 쓴다.
  const APPROVAL_STATE = {proposed: ['승인 대기', 'idle'], expired: ['제안 만료', 'idle'], registered: ['등록 완료', 'ok'],
    uncertain: ['등록 여부 미확인', 'warn'], failed: ['등록 실패', 'warn']};
  const sourceLine = source => [source?.label ? '출처 ' + clip(source.label, 90) : '', source?.contact ? '연락 ' + clip(source.contact, 90) : ''].filter(Boolean).join(' · ');
  const sourceRows = source => [source?.label ? [h('dt', {text: '출처'}), h('dd', {text: clip(source.label, 200)})] : null,
    source?.contact ? [h('dt', {text: '연락'}), h('dd', {text: clip(source.contact, 200)})] : null].flat();
  async function loadApprovals() {
    try {
      const result = await call(null, 30000, '?view=calendar-approvals');
      approvals = Array.isArray(result.approvals) ? result.approvals.filter(row => row && typeof row.id === 'string') : [];
      approvalsError = false;
    } catch (error) {
      if (!alive() || error?.name === 'AbortError') throw error;
      approvals = []; approvalsError = true;
    }
  }

  function calendarPanel(provider) {
    const wrap = h('div', {class: 'cw-work'});
    const form = h('form', {class: 'cw-form', novalidate: true});
    form.append(
      h('div', {class: 'cw-field'}, h('label', {for: 'cw-calendar-date', text: '일정 날짜'}),
        h('input', {id: 'cw-calendar-date', name: 'date', type: 'date', value: today(), required: true})),
      taskSelect('cw-calendar-task', '일정으로 만들 할 일'),
      h('div', {class: 'cw-actions'}, h('button', {type: 'submit', class: 'btn primary', text: '일정 제안 만들기'})),
    );
    const slot = h('div', {class: 'cw-proposal', 'aria-live': 'polite'});
    const history = h('div', {class: 'cw-out cw-history'});
    // 승인과 ‘다시 확인’은 같은 요청이다. 서버가 같은 일정 ID로 먼저 조회하므로 여러 번 눌러도 일정은 하나다.
    const settle = (row, pending, extra) => void run(provider.id, pending, async () => {
      const result = await call({action: 'approve', provider: 'calendar', proposalId: row.id, ...(extra || {})});
      const registered = result.saved === true;
      outcomes.set(provider.id, {id: row.id, title: result.title || row.title, start: result.start || row.start, source: result.source || row.source,
        state: registered ? 'registered' : result.state === 'failed' ? 'failed' : 'uncertain', receipt: result.receipt || null, failure: result.failure || null});
      proposals.delete(provider.id);
      await loadApprovals();
      paint(true);
      if (registered) {
        say(provider.id, '‘' + clip(row.title, 60) + '’ 일정이 Google Calendar에 등록된 것을 확인했습니다.');
        window.dispatchEvent(new Event('personal-automation-changed'));
      } else if (result.failure?.code === 'dismissed') say(provider.id, '‘' + clip(row.title, 60) + '’ 일정은 등록되지 않은 것으로 정리했습니다. 새 일정을 제안할 수 있습니다.');
      else say(provider.id, clip(result.failure?.message || '등록 결과를 확인하지 못했습니다. 등록 완료로 처리하지 않았습니다.', 240), true);
    });
    // ‘등록 안 됨으로 정리’는 연결한 Google 계정이 바뀌어 지금 캘린더로는 확인할 수 없을 때만 보인다.
    // 사용자가 처음 쓰던 캘린더를 직접 확인한 뒤 누르는 버튼이며, 외부 호출 없이 기록만 닫는다.
    const canDismiss = row => row.state === 'uncertain' && row.failure?.code === 'account-changed';
    const dismissButton = row => {
      const button = h('button', {type: 'button', class: 'btn', text: '등록 안 됨으로 정리',
        'aria-label': '‘' + clip(row.title, 40) + '’ 처음 캘린더에 없음을 확인했으니 등록 안 됨으로 정리'});
      button.addEventListener('click', () => settle(row, '등록 안 됨으로 정리하는 중입니다…', {resolve: 'not-created'}));
      return button;
    };
    const dismissed = row => row.state === 'failed' && row.failure?.code === 'dismissed';
    // 서버가 같은 일정으로 스스로 다시 시도할 시각. 지났으면 다음 실행을 기다리는 중이다.
    const autoRetry = row => {
      const at = row.state === 'failed' || row.state === 'uncertain' ? Date.parse(row.failure?.autoRetryAt) : NaN;
      return Number.isNaN(at) ? null : p(at > Date.now() ? '자동 재시도 예정: ' + when(row.failure.autoRetryAt) : '곧 자동으로 다시 시도합니다.', 'cw-note');
    };
    const retryButton = row => {
      const uncertain = row.state === 'uncertain';
      const button = h('button', {type: 'button', class: 'btn', text: uncertain ? '등록 여부 다시 확인' : '같은 일정으로 다시 시도',
        'aria-label': '‘' + clip(row.title, 40) + '’ ' + (uncertain ? '등록 여부 다시 확인' : '같은 일정으로 다시 시도')});
      button.addEventListener('click', () => settle(row, uncertain ? 'Google Calendar에서 같은 일정을 조회하는 중입니다…' : '같은 일정으로 다시 시도하는 중입니다…'));
      return button;
    };
    const outcomeView = row => {
      if (row.state === 'registered') {
        const link = safeHttps(row.receipt?.link);
        return h('div', {class: 'cw-card-inner cw-receipt'},
          h('strong', {text: '등록 완료 — Google Calendar에서 확인했습니다'}),
          h('dl', null, h('dt', {text: '제목'}), h('dd', {text: show(row.title, 160)}),
            h('dt', {text: '시작'}), h('dd', {text: when(row.start)}),
            row.receipt?.confirmedAt ? [h('dt', {text: '확인 시각'}), h('dd', {text: when(row.receipt.confirmedAt)})] : null,
            sourceRows(row.source)),
          h('div', {class: 'cw-actions'},
            link ? h('a', {class: 'personal-link', href: link, target: '_blank', rel: 'noopener noreferrer', text: 'Google Calendar에서 열기'}) : null,
            h('a', {class: 'personal-link', href: '/personal?workbench=weekly#workbench', text: '주간 리뷰에서 보기'})));
      }
      if (dismissed(row)) {
        return h('div', {class: 'cw-card-inner', role: 'status'},
          h('strong', {text: '정리됨 — 캘린더에 등록되지 않은 것으로 기록했습니다'}),
          p(clip(row.failure?.message, 240)));
      }
      return h('div', {class: 'cw-callout', role: 'alert'},
        h('strong', {text: row.state === 'uncertain' ? '등록 여부를 확인하지 못했습니다' : '캘린더에 등록되지 않았습니다'}),
        p(clip(row.failure?.message || '등록 완료로 처리하지 않았습니다. 캘린더를 직접 확인해 주세요.', 240)),
        autoRetry(row),
        row.state === 'uncertain' || row.failure?.retryable
          ? h('div', {class: 'cw-actions'}, retryButton(row), canDismiss(row) ? dismissButton(row) : null) : null);
    };
    const paint = arrive => {
      const proposal = proposals.get(provider.id), outcome = outcomes.get(provider.id);
      slot.replaceChildren();
      if (proposal) {
        const approve = h('button', {type: 'button', class: 'btn primary', text: '이 일정을 Google Calendar에 저장'});
        approve.addEventListener('click', () => settle(proposal, '캘린더에 저장하는 중입니다…'));
        slot.append(h('div', {class: 'cw-card-inner'},
          h('strong', {text: '저장 전 제안 — 아직 캘린더에 없습니다'}),
          h('dl', null, h('dt', {text: '제목'}), h('dd', {text: show(proposal.title, 160)}),
            h('dt', {text: '시작'}), h('dd', {text: when(proposal.start)}), h('dt', {text: '종료'}), h('dd', {text: when(proposal.end)}),
            sourceRows(proposal.source)),
          h('div', {class: 'cw-actions'}, approve)));
      } else if (outcome) slot.append(outcomeView(outcome));
      if (arrive && slot.firstElementChild) window.NuriMotion?.arrive?.(slot.firstElementChild);
      history.replaceChildren(h('h4', {text: '일정 등록 내역'}));
      if (approvalsError) history.append(p('등록 내역을 불러오지 못했습니다. ‘다시 불러오기’로 확인해 주세요.', 'cw-empty'));
      else if (!approvals.length) history.append(p('아직 일정 제안이 없습니다.', 'cw-empty'));
      else history.append(resultList(approvals.slice(0, 8), row => {
        const [label, tone] = dismissed(row) ? ['정리됨 · 등록 안 됨', 'idle'] : APPROVAL_STATE[row.state] || ['확인 불가', 'warn'];
        const detail = [when(row.start), sourceLine(row.source)].filter(Boolean).join(' · ');
        const retry = row.state === 'uncertain' || row.state === 'failed' && row.failure?.retryable;
        return h('li', null, h('div', {class: 'cw-row-text'}, h('strong', {text: show(row.title, 120)}), h('small', {text: detail}),
          row.state === 'failed' || row.state === 'uncertain' ? p(clip(row.failure?.message, 200), 'cw-note') : null, autoRetry(row)),
          h('div', {class: 'cw-row-actions'}, badge(label, tone), retry ? retryButton(row) : null, canDismiss(row) ? dismissButton(row) : null));
      }));
      if (!approvalsError) append(history, moreNote(approvals.length, 8, 'Google Calendar에서 확인'));
    };
    painters.set(provider.id, paint);
    const invalidate = () => { if (proposals.delete(provider.id)) { paint(); say(provider.id, '조건이 바뀌어 이전 제안을 지웠습니다. 다시 제안을 만들어 주세요.'); } };
    form.elements.date.addEventListener('change', invalidate);
    form.elements.taskId.addEventListener('change', invalidate);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const date = form.elements.date.value, taskId = form.elements.taskId.value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { say(provider.id, '날짜를 선택해 주세요.', true); return; }
      if (!taskId) { say(provider.id, '일정으로 만들 할 일을 선택해 주세요.', true); return; }
      void run(provider.id, '일정 제안을 만드는 중입니다…', async () => {
        const result = await call({action: 'propose', provider: 'calendar', date, taskId});
        const row = result.proposal;
        if (!row || typeof row.id !== 'string' || !row.id) throw Error('일정 제안을 받지 못했습니다.');
        proposals.set(provider.id, {id: row.id, title: row.title, start: row.start, end: row.end, source: row.source || null});
        outcomes.delete(provider.id);
        await loadApprovals();
        paint(true);
        say(provider.id, '제안을 확인한 뒤, 맞으면 저장 버튼을 눌러 주세요.');
      });
    });
    paint();
    wrap.append(form, slot, history);
    return wrap;
  }

  const moreNote = (total, shown, where) => total > shown ? p(shown + '건까지 보입니다 · ' + (total - shown) + '건 더 있음' + (where ? ' (' + where + ')' : ''), 'cw-note') : null;
  const append = (node, ...items) => node.append(...items.filter(Boolean));
  function resultList(items, render) {
    return h('ul', {class: 'cw-list'}, items.map(render));
  }

  function readButton(provider, label, apply, extra) {
    const button = h('button', {type: 'button', class: 'btn', text: label});
    button.addEventListener('click', () => {
      const more = extra ? extra() : {};
      if (more === null) return;
      const body = {action: 'read', provider: provider.id, ...more};
      void run(provider.id, '불러오는 중입니다…', async () => {
        const result = await call(body);
        if (!result.data) throw Error('불러온 내용이 없습니다.');
        results.set(provider.id, result.data);
        apply();
        say(provider.id, '최신 내용을 불러왔습니다.');
      });
    });
    return button;
  }

  function gmailPanel(provider) {
    const out = h('div', {class: 'cw-out', 'aria-live': 'polite'});
    const draft = gmailDraft(provider);
    let editing = pending?.mail?.id ?? null;
    const calendarReady = () => services.get('calendar')?.connected === true;
    // 메일에서 읽은 값은 제안일 뿐이다. 제목·연락·기한·출처를 직접 확인하고 고친 뒤 저장한다.
    const taskEditor = mail => {
      const from = clip(mail.from, 160);
      const form = h('form', {class: 'cw-form cw-task-editor', novalidate: true, 'aria-label': '‘' + clip(mail.title, 40) + '’ 메일을 할 일로 저장'});
      const projectSelect = h('select', {id: 'cw-mail-project', name: 'projectId'}, h('option', {value: '', text: '선택 안 함'}),
        projects.map(project => h('option', {value: project.id, text: clip(project.name, 100)})));
      const withProposal = h('button', {type: 'button', class: 'btn', text: '저장하고 일정 제안 만들기', disabled: !calendarReady()});
      const close = h('button', {type: 'button', class: 'btn', text: '닫기'});
      form.append(
        field('cw-mail-title', '할 일 제목', {name: 'title', type: 'text', required: true, maxlength: 160, value: clip(mail.title, 160)}),
        h('div', {class: 'cw-field'}, h('label', {for: 'cw-mail-contact', text: '연락처'}),
          h('input', {id: 'cw-mail-contact', name: 'contact', type: 'text', maxlength: 200, autocomplete: 'off', value: clip(mail.address || from, 200)}),
          h('small', {text: '회신하거나 연락할 주소·전화번호입니다. 직접 고칠 수 있습니다.'})),
        h('div', {class: 'cw-field'}, h('label', {for: 'cw-mail-due', text: '기한(선택)'}),
          h('input', {id: 'cw-mail-due', name: 'dueOn', type: 'date', min: today()}),
          h('small', {text: '메일에 적힌 날짜를 자동으로 넣지 않습니다. 확인한 날짜를 직접 선택하세요.'})),
        h('div', {class: 'cw-field'}, h('label', {for: 'cw-mail-source', text: '출처'}),
          h('input', {id: 'cw-mail-source', name: 'source', type: 'text', maxlength: 200, value: clip('Gmail · ' + (from || '보낸 사람 미상'), 200)}),
          h('small', {text: '할 일·일정·주간 리뷰에 함께 표시됩니다.'})),
        h('div', {class: 'cw-field'}, h('label', {for: 'cw-mail-project', text: '프로젝트(선택)'}), projectSelect,
          h('small', {text: '프로젝트를 고르면 그 프로젝트의 주간 리뷰에 제안·승인·등록 상태가 표시됩니다.'})),
        h('div', {class: 'cw-actions'}, h('button', {type: 'submit', class: 'btn primary', text: '할 일로 저장'}), withProposal, close));
      if (!calendarReady()) form.append(p('일정 제안은 Google Calendar를 연결한 뒤 만들 수 있습니다.', 'cw-note'));
      const save = proposing => {
        const title = form.elements.title.value.trim(), contact = form.elements.contact.value.trim(), dueOn = form.elements.dueOn.value;
        const source = form.elements.source.value.trim(), projectId = form.elements.projectId.value;
        if (!title) { say(provider.id, '할 일 제목을 입력해 주세요.', true); form.elements.title.focus(); return; }
        if (dueOn && (!/^\d{4}-\d{2}-\d{2}$/.test(dueOn) || dueOn < today())) { say(provider.id, '기한은 오늘 이후 날짜로 선택해 주세요.', true); form.elements.dueOn.focus(); return; }
        void run(provider.id, '할 일로 저장하는 중입니다…', async () => {
          if (typeof mail.id !== 'string' || !mail.id) throw Error('메일 ID가 없어 저장하지 못했습니다.');
          const result = await call({action: 'task', provider: 'gmail', messageId: mail.id, title, contact, dueOn: dueOn || null, source, ...(projectId ? {projectId} : {})});
          if (!result.task || typeof result.task.id !== 'string') throw Error('할 일 저장 결과를 확인하지 못했습니다.');
          savedMail.add(mail.id); editing = null;
          window.dispatchEvent(new Event('personal-automation-changed'));
          const made = result.existing ? '이 메일로 만든 할 일이 이미 있어 저장된 내용을 그대로 두었습니다.'
            : '‘' + clip(result.task.title || title, 60) + '’ 할 일을 만들었습니다. 같은 메일은 중복해서 만들지 않습니다.';
          if (!proposing) { paint(); say(provider.id, made); return; }
          let proposal;
          try {
            proposal = (await call({action: 'propose', provider: 'calendar', date: dueOn || today(), taskId: result.task.id})).proposal;
            if (!proposal || typeof proposal.id !== 'string') throw Error('일정 제안을 받지 못했습니다.');
          } catch (error) {
            if (!alive() || error?.name === 'AbortError') throw error;
            paint();
            say(provider.id, made + ' 일정 제안은 만들지 못했습니다: ' + clip(error.message, 160), true);
            return;
          }
          proposals.set('calendar', {id: proposal.id, title: proposal.title, start: proposal.start, end: proposal.end, source: proposal.source || null});
          outcomes.delete('calendar');
          await loadApprovals();
          paint();
          painters.get('calendar')?.(true);
          say(provider.id, made + ' 일정 제안을 Google Calendar 항목에 넣었습니다.');
          focusCard('calendar');
          say('calendar', '제안을 확인한 뒤, 맞으면 저장 버튼을 눌러 주세요. 아직 캘린더에 저장되지 않았습니다.');
        });
      };
      form.addEventListener('submit', event => { event.preventDefault(); save(false); });
      withProposal.addEventListener('click', () => save(true));
      close.addEventListener('click', () => { editing = null; paint(); out.querySelector('[data-mail-open="' + CSS.escape(mail.id) + '"]')?.focus(); });
      return form;
    };
    const paint = () => {
      const data = results.get(provider.id);
      out.replaceChildren();
      if (!Array.isArray(data)) return;
      if (!data.length) { out.append(p('표시할 메일이 없습니다.', 'cw-empty')); return; }
      out.append(resultList(data.slice(0, 20), mail => {
        const done = savedMail.has(mail.id);
        const task = h('button', {type: 'button', class: 'btn', text: done ? '할 일 저장됨' : '할 일로 저장', disabled: done,
          'aria-expanded': String(editing === mail.id), data: {mailOpen: String(mail.id ?? '')}, 'aria-label': '‘' + clip(mail.title, 40) + '’ 메일을 할 일로 저장'});
        task.addEventListener('click', () => {
          editing = editing === mail.id ? null : mail.id;
          paint();
          const form = out.querySelector('.cw-task-editor');
          if (form) { window.NuriMotion?.arrive?.(form); form.elements.title.focus(); }
        });
        const reply = h('button', {type: 'button', class: 'btn', text: '답장 초안 쓰기', 'aria-label': '‘' + clip(mail.title, 40) + '’ 메일 답장 초안 쓰기'});
        reply.addEventListener('click', () => {
          const form = draft.querySelector('form');
          const match = String(mail.from ?? '').match(/<([^<>\s@]+@[^<>\s@]+)>/) || String(mail.from ?? '').match(/^([^<>\s@]+@[^<>\s@]+)$/);
          form.elements.to.value = match ? match[1] : '';
          form.elements.subject.value = /^re:/i.test(mail.title ?? '') ? clip(mail.title, 160) : 'Re: ' + clip(mail.title, 150);
          draft.open = true;
          form.elements[match ? 'body' : 'to'].focus();
        });
        return h('li', null, h('div', {class: 'cw-row-text'}, h('strong', {text: show(mail.title, 120)}),
          h('small', {text: show(mail.from, 100)}), p(clip(mail.snippet, 200), 'cw-snippet')),
          h('div', {class: 'cw-row-actions'}, task, reply), editing === mail.id && !done ? taskEditor(mail) : null);
      }));
      append(out, moreNote(data.length, 20, 'Gmail에서 확인'));
    };
    paint();
    return h('div', {class: 'cw-work'},
      h('div', {class: 'cw-actions'}, readButton(provider, '받은 메일 불러오기', paint)), out, draft);
  }

  function gmailDraft(provider) {
    const details = h('details', {class: 'cw-guide cw-draft'}, h('summary', {text: '답장 초안 만들기(승인 전에는 발송되지 않음)'}));
    const form = h('form', {class: 'cw-form', novalidate: true});
    const done = h('p', {class: 'cw-note', hidden: true});
    form.append(
      field('cw-gmail-to', '받는 사람 이메일', {name: 'to', type: 'email', autocomplete: 'off', required: true, maxlength: 254}),
      field('cw-gmail-subject', '제목', {name: 'subject', type: 'text', required: true, maxlength: 160}),
      h('div', {class: 'cw-field'}, h('label', {for: 'cw-gmail-body', text: '본문'}), h('textarea', {id: 'cw-gmail-body', name: 'body', rows: 5, required: true, maxlength: 5000})),
      h('div', {class: 'cw-actions'}, h('button', {type: 'submit', class: 'btn primary', text: '메일 예약 초안으로 보내기'})), done);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const to = form.elements.to.value.trim(), subject = form.elements.subject.value.trim(), body = form.elements.body.value.trim();
      if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)) { say(provider.id, '받는 사람 이메일 형식을 확인해 주세요.', true); form.elements.to.focus(); return; }
      if (!subject || !body) { say(provider.id, '제목과 본문을 입력해 주세요.', true); return; }
      void run(provider.id, '초안을 만드는 중입니다…', async () => {
        const result = await call({action: 'draft', provider: 'gmail', to, subject, body});
        if (!result.draft) throw Error('초안 생성 결과를 확인하지 못했습니다.');
        form.reset();
        done.hidden = false;
        done.replaceChildren('초안을 만들었습니다. 아직 발송되지 않았습니다. ',
          h('a', {href: '#mail?tab=send', class: 'personal-link', text: '보낼 메일에서 확인하고 승인하기'}));
        say(provider.id, '초안을 ‘보낼 메일’에 넣었습니다. 승인 전에는 발송되지 않습니다.');
        window.dispatchEvent(new Event('personal-automation-changed'));
      });
    });
    details.append(form);
    return details;
  }

  function projectPicker(id,label) {
    const select=h('select',{id},h('option',{value:'',text:'프로젝트 선택'}),
      projects.map(project=>h('option',{value:project.id,text:clip(project.name,100)})));
    return h('div',{class:'cw-field'},h('label',{for:id,text:label}),select);
  }

  function analyticsPanel(provider) {
    const out = h('div', {class: 'cw-out', 'aria-live': 'polite'});
    const prop = h('div', {class: 'cw-field'}, h('label', {for: 'cw-analytics-property', text: 'GA4 속성 ID(숫자)'}),
      h('input', {id: 'cw-analytics-property', name: 'property', type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: 20, pattern: '[0-9]*'}),
      h('small', {text: 'Analytics 관리 → 속성 설정의 숫자입니다. 비워 두면 채널 지표만 요청합니다.'}));
    const input = prop.querySelector('input');
    const project = projectPicker('cw-analytics-project','주간 리뷰에 저장할 프로젝트');
    const paint = () => {
      const data = results.get(provider.id);
      out.replaceChildren();
      if (!data || typeof data !== 'object') return;
      const channel = Array.isArray(data.channel) ? data.channel : [], site = Array.isArray(data.site) ? data.site : [];
      if(data.period)out.append(p(data.period.start+' ~ '+data.period.end,'cw-note'));
      if(data.unavailable?.length)out.append(p(data.unavailable.join(', ')+' 지표의 연결 권한을 확인해 주세요.','cw-note'));
      out.append(h('h4', {text: 'YouTube 채널'}), channel.length ? table(['조회수', '시청 시간(분)'], channel.map(row => [number(row.views), number(row.minutes)])) : p('채널 지표가 없습니다.', 'cw-empty'),
        h('h4', {text: '사이트(GA4)'}), site.length ? table(['세션', '사용자'], site.map(row => [number(row.sessions), number(row.users)])) : p('사이트 지표가 없습니다.', 'cw-empty'));
    };
    const button = readButton(provider, '지표 불러오기', paint, () => {
      const value = input.value.trim();
      if (value && !/^\d{1,20}$/.test(value)) { say(provider.id, 'GA4 속성 ID는 숫자만 입력해 주세요.', true); input.focus(); return null; }
      return {property:value,projectId:project.querySelector('select').value};
    });
    paint();
    return h('div', {class: 'cw-work'}, prop, project, h('div', {class: 'cw-actions'}, button,
      h('a',{class:'personal-link',href:'/personal?workbench=weekly#workbench',text:'프로젝트 주간 리뷰'})), out);
  }

  function table(headers, rows) {
    return h('div', {class: 'cw-table'}, h('table', null,
      h('thead', null, h('tr', null, headers.map(text => h('th', {scope: 'col', text})))),
      h('tbody', null, rows.slice(0, 20).map(row => h('tr', null, row.map(cell => h('td', {text: cell})))))), moreNote(rows.length, 20));
  }

  function notionPanel(provider) {
    const out = h('div', {class: 'cw-out', 'aria-live': 'polite'});
    const paint = () => {
      const data = results.get(provider.id);
      out.replaceChildren();
      if (!data || !Array.isArray(data.blocks)) return;
      out.append(data.blocks.length ? h('ul', {class: 'cw-list cw-blocks'}, data.blocks.slice(0, 60).map(block => h('li', null, p(clip(block, 400))))) : p('표시할 블록이 없습니다.', 'cw-empty'));
      append(out, moreNote(data.blocks.length, 60, 'Notion에서 확인'));
    };
    const project=projectPicker('cw-notion-project','참고 자료를 저장할 프로젝트');
    const save=h('button',{type:'button',class:'btn',text:'프로젝트 메모에 저장'});
    save.addEventListener('click',()=>{
      const projectId=project.querySelector('select').value;
      if(!projectId){say(provider.id,'프로젝트를 선택해 주세요.',true);return;}
      void run(provider.id,'참고 자료를 저장하는 중입니다…',async()=>{
        await call({action:'save-reference',provider:'notion',projectId});
        say(provider.id,'선택한 프로젝트에 Notion 참고 자료를 저장했습니다.');
        window.dispatchEvent(new Event('personal-automation-changed'));
      });
    });
    paint();
    return h('div', {class: 'cw-work'}, h('div', {class: 'cw-actions'}, readButton(provider, '페이지 내용 불러오기', paint)), out, project, save);
  }

  function githubPanel(provider) {
    const out = h('div', {class: 'cw-out', 'aria-live': 'polite'});
    const entry = (title, status, url) => {
      const href = safeHttps(url);
      return h('li', null, h('div', {class: 'cw-row-text'},
        href ? h('a', {href, target: '_blank', rel: 'noopener noreferrer', text: show(title, 140)}) : h('strong', {text: show(title, 140)}),
        status ? h('small', {text: clip(status, 40)}) : null));
    };
    const paint = () => {
      const data = results.get(provider.id);
      out.replaceChildren();
      if (!data || typeof data !== 'object') return;
      const runs = Array.isArray(data.runs) ? data.runs : [], pulls = Array.isArray(data.pulls) ? data.pulls : [];
      out.append(h('h4', {text: '최근 워크플로 실행'}), runs.length ? h('ul', {class: 'cw-list'}, runs.slice(0, 15).map(row => entry(row.name, row.status, row.url))) : p('실행 기록이 없습니다.', 'cw-empty'));
      append(out, moreNote(runs.length, 15, 'GitHub에서 확인'), h('h4', {text: '열린 풀 리퀘스트'}), pulls.length ? h('ul', {class: 'cw-list'}, pulls.slice(0, 15).map(row => entry(row.title, '', row.url))) : p('열린 풀 리퀘스트가 없습니다.', 'cw-empty'), moreNote(pulls.length, 15, 'GitHub에서 확인'));
    };
    paint();
    return h('div', {class: 'cw-work'}, h('div', {class: 'cw-actions'}, readButton(provider, '저장소 상태 불러오기', paint)), out);
  }

  function kakaoPanel(provider) {
    const tasks = openTasks();
    const send = h('button', {type: 'button', class: 'btn primary', text: '내 카카오톡으로 지금 보내기'});
    send.addEventListener('click', () => void run(provider.id, '카카오톡으로 보내는 중입니다…', async () => {
      await call({action: 'deliver', provider: 'kakao'});
      say(provider.id, '내 카카오톡 ‘나와의 채팅’으로 요약을 보냈습니다.');
    }));
    return h('div', {class: 'cw-work'},
      p('버튼을 누르면 그 시점의 미완료 할 일 요약을 내 카카오톡 ‘나와의 채팅’으로 한 번 보냅니다. 자동으로 반복 발송하지 않습니다.'),
      p('이 화면 기준 미완료 할 일: ' + tasks.length + '건', 'cw-note'),
      h('div', {class: 'cw-actions'}, send));
  }

  const PANELS = {calendar: calendarPanel, gmail: gmailPanel, analytics: analyticsPanel, notion: notionPanel, github: githubPanel, kakao: kakaoPanel};

  function card(provider) {
    const s = state(provider);
    const title = h('h3', {id: 'cw-' + provider.id + '-title', text: provider.title || provider.name});
    const status = h('p', {class: 'cw-status', role: 'status'});
    const body = h('div', {class: 'cw-body'});
    body.append(p(provider.summary, 'cw-summary'));
    if (!s.known) {
      body.append(p('서버에서 이 서비스의 연결 상태를 받지 못했습니다. 아래 ‘다시 불러오기’로 확인해 주세요.', 'cw-note'));
    } else if (s.connected) {
      body.append(PANELS[provider.id](provider));
      if (provider.kind === 'oauth') body.append(configureForm(provider, false));
      body.append(guide(provider), disconnectControl(provider));
    } else if (s.expired) {
      const oauth = provider.kind === 'oauth' && s.configured;
      body.append(h('div', {class: 'cw-callout', role: 'status'}, h('strong', {text: '연결이 만료되었습니다'}),
        p(provider.name + ' 접근 권한이 만료되거나 해제되어 자동 작업을 멈췄습니다. 다시 연결하면 이어서 쓸 수 있습니다.'),
        oauth ? h('div', {class: 'cw-actions'}, authorizeButton(provider, '다시 연결')) : null));
      body.append(provider.kind === 'oauth' ? configureForm(provider, !oauth) : tokenForm(provider), guide(provider), disconnectControl(provider));
    } else if (provider.kind === 'oauth' && !s.configured) {
      body.append(h('div', {class: 'cw-callout'}, h('strong', {text: '먼저 앱 설정이 필요합니다'}),
        p(provider.name + ' 연결에 쓸 클라이언트 정보가 아직 저장되지 않았습니다. 아래 안내대로 앱을 만들고 정보를 저장하면 ‘계정 연결’이 열립니다.')),
        guide(provider), configureForm(provider, true));
    } else if (provider.kind === 'oauth') {
      body.append(h('div', {class: 'cw-actions'}, authorizeButton(provider)), configureForm(provider, false), guide(provider));
    } else {
      body.append(guide(provider), tokenForm(provider));
    }
    const node = h('details', {class: 'cw-item', name: 'nuri-personal-connector', open: openId === provider.id, data: {provider: provider.id}},
      h('summary', null, title, statusOf(provider)), body);
    node.addEventListener('toggle', () => {
      if (node.open) {
        openId = provider.id;
        for (const [id, entry] of cards) if (id !== provider.id && entry.node.open) entry.node.open = false;
      } else if (openId === provider.id) openId = null;
    });
    cards.set(provider.id, {node, status});
    return h('li', {class: 'cw-entry'}, node, status);
  }

  function paintAll() {
    cards.clear(); painters.clear();
    const reloadButton = h('button', {type: 'button', class: 'cw-text-button', text: '다시 불러오기', data: {cwReload: '1'}});
    const message = h('p', {class: 'cw-global', role: 'status', data: {cwGlobal: '1'}});
    if (notice) { message.textContent = notice.text; message.classList.toggle('is-error', notice.error); message.setAttribute('role', notice.error ? 'alert' : 'status'); }
    const flow=h('nav',{class:'cw-actions cw-steps','aria-label':'메일에서 성과까지'},
      [['gmail','메일에서 할 일'],['calendar','일정 제안·승인'],['analytics','성과 보기']].map(([id,text],index)=>{
        const button=h('button',{class:'btn',type:'button',text:String(index+1)+'. '+text});
        button.addEventListener('click',()=>focusCard(id));
        return button;
      }));
    const panel = h('div', {class: 'cw-panel'}, message);
    if (loadError) panel.append(h('div', {class: 'cw-overview'}, p(loadError, 'cw-status is-error'), reloadButton));
    else if (!loaded) panel.append(p('연결 상태를 불러오는 중입니다…', 'cw-empty'));
    else {
      const sorted = PROVIDERS.map(provider => ({provider, rank: rank(provider)})).sort((x, y) => x.rank - y.rank);
      const rows = channelRows(), parts = countParts(rows);
      const links = h('div', {class: 'cw-related'},
        h('a', {class: 'personal-link', href: '#guide-connections', text: '서비스 연결 가이드'}),
        h('a', {class: 'personal-link', href: '/personal?workbench=connect#workbench', text: 'AI 구독 연결'}));
      panel.append(h('div', {class: 'cw-overview'}, h('ul', {class: 'cw-count', 'aria-label': '연결 상태 요약'}, parts.map(text => h('li', {text}))), reloadButton),
        h('h2', {class: 'cw-group', text: '메일·SNS·파일'}),
        h('ul', {class: 'cw-channels', data: {cwChannels: '1'}}, rows.map(channelEntry)),
        h('h2', {class: 'cw-group', text: '업무 도구'}),
        h('ul', {class: 'cw-grid'}, sorted.map(item => card(item.provider))), flow, links);
    }
    root.replaceChildren(panel);
  }

  // ---- 수명 주기 -----------------------------------------------------------
  async function reload(done, focusId) {
    loadChannels();
    const result = await call();
    if (!Array.isArray(result.services)) throw Error('서버 응답 형식이 올바르지 않습니다.');
    services = new Map(result.services.filter(row => row && typeof row.id === 'string').map(row => [row.id, row]));
    callback = typeof result.callback === 'string' ? result.callback : '';
    serverTasks = Array.isArray(result.tasks) ? result.tasks.filter(row => row && typeof row.id === 'string').map(row => ({id: row.id, title: String(row.title ?? '')})) : [];
    projects = Array.isArray(result.projects) ? result.projects : [];
    loaded = true; loadError = '';
    for (const provider of PROVIDERS) if (!state(provider).connected) { results.delete(provider.id); proposals.delete(provider.id); outcomes.delete(provider.id); }
    if (services.get('calendar')?.connected === true) await loadApprovals();
    else { approvals = []; approvalsError = false; }
    keptReply = typedReply() ?? keptReply;
    paintAll();
    placeReply();
    if (busy) lock(true);
    if (focusId && cards.has(focusId)) {
      focusCard(focusId);
      if (done) say(focusId, done);
    }
  }

  // 선택 딥링크: #connector-workflow?service=calendar. OAuth 복귀의 provider와는 별개이며 허용 목록의 값만 쓴다.
  let appliedService = '';
  function requestedService() {
    const [hashName, hashQuery = ''] = location.hash.slice(1).split('?');
    if (hashName !== 'connector-workflow') return '';
    const id = new URLSearchParams(hashQuery).get('service');
    return PROVIDERS.some(item => item.id === id) ? id : '';
  }
  function applyService() {
    const id = requestedService();
    if (!id) { appliedService = ''; return; }
    if (appliedService === id || !alive() || !loaded || !cards.has(id)) return;
    appliedService = id;
    focusCard(id);
  }

  function readReturn() {
    const url = new URL(location.href);
    const [hashName, hashQuery = ''] = url.hash.slice(1).split('?');
    const params = [url.searchParams, new URLSearchParams(hashQuery)];
    const value = params.map(item => item.get('connect')).find(Boolean);
    const id = params.map(item => item.get('provider')).find(Boolean);
    const touched = params.some(item => item.has('connect') || item.has('provider'));
    if (touched) {
      url.searchParams.delete('connect'); url.searchParams.delete('provider');
      const rest = new URLSearchParams(hashQuery);
      rest.delete('connect'); rest.delete('provider');
      const tail = rest.toString();
      url.hash = hashName ? '#' + hashName + (tail ? '?' + tail : '') : '';
      history.replaceState(history.state, '', url.href);
    }
    if (value !== 'connected' && value !== 'failed') return null;
    if (PROVIDERS.some(item => item.id === id)) returnId = id;
    const name = PROVIDERS.find(item => item.id === id)?.name;
    return value === 'connected'
      ? {text: (name ? name + ' ' : '') + '연결을 마쳤습니다. 아래에서 연결 상태를 확인해 주세요.', error: false}
      : {text: (name ? name + ' ' : '') + '연결에 실패했습니다. 승인 화면에서 취소했거나, 앱 정보(클라이언트 ID·비밀번호)나 콜백 주소가 서비스 앱 설정과 다른지 확인한 뒤 다시 시도해 주세요.', error: true};
  }

  // Gmail 연결이 끊기면 답장 칸도 사라진다. 쓰던 답장은 메모리에 두었다가 칸이 다시 생기면 넣고, 그 전에는 복사할 수 있게 보여 준다.
  const REPLY = {'#cw-gmail-to': '받는 사람', '#cw-gmail-subject': '제목', '#cw-gmail-body': '본문', '#cw-mail-title': '할 일 제목', '#cw-mail-contact': '연락처', '#cw-mail-due': '기한', '#cw-mail-source': '출처'};
  function typedReply(values = window.NuriPersonalDrafts?.capture(root).values ?? []) {
    const rows = values.filter(row => Object.hasOwn(REPLY, row.key));
    return rows.length ? rows : null;
  }
  function placeReply() {
    if (!keptReply || !loaded || loadError) return;
    if (root.querySelector('#cw-gmail-body')) {
      window.NuriPersonalDrafts.apply(root, {values: keptReply, open: [], focus: null});
      if (keptReply.some(row => row.key.startsWith('#cw-gmail-'))) root.querySelector('.cw-draft').open = true;
      keptReply = null;
      return;
    }
    const body = cards.get('gmail')?.node.querySelector('.cw-body');
    if (!body || body.querySelector('.cw-kept')) return;
    const area = h('textarea', {id: 'cw-gmail-kept', rows: 6, readonly: true});
    area.value = keptReply.map(row => REPLY[row.key] + ': ' + row.value).join('\n');
    const copied = h('span', {class: 'cw-copy-status', role: 'status'});
    const copy = h('button', {type: 'button', class: 'btn', text: '쓰던 내용 복사'});
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(area.value); copied.textContent = '복사했습니다.'; }
      catch { area.focus(); area.select(); copied.textContent = '직접 선택해 복사해 주세요.'; }
    });
    body.prepend(h('div', {class: 'cw-callout cw-kept'}, h('strong', {text: '쓰던 내용을 남겨 두었습니다'}),
      p('Gmail 연결이 끊겨 답장 칸을 열 수 없습니다. 다시 연결하면 이 화면이 새로 열려 내용이 사라지니 먼저 복사해 주세요.'),
      h('div', {class: 'cw-field'}, h('label', {for: 'cw-gmail-kept', text: '쓰던 내용'}), area), h('div', {class: 'cw-actions'}, copy, copied)));
  }

  // 탭을 떠나는 순간의 입력(답장 본문, 할 일 저장 내용, 날짜 선택 등)을 소유자 ID와 함께 메모리에만 두었다가, 같은 계정으로
  // 연결 상태를 다시 읽은 뒤 되살린다. 비밀번호·토큰 칸은 personal.js의 보관함이 읽지 않는다. pending은 아직 못 되살린 입력이다.
  function keepDrafts() {
    const drafts = window.NuriPersonalDrafts;
    if (!drafts || !owner) return;
    if (!loaded || loadError) { if (pending) drafts.keep(owner, 'connectors', pending); return; }
    const id = root.querySelector('.cw-task-editor') && root.querySelector('[data-mail-open][aria-expanded="true"]')?.dataset.mailOpen;
    const mail = id ? results.get('gmail')?.find(row => row.id === id) ?? null : null;
    drafts.keep(owner, 'connectors', {openId, mail, sending: writing, service: appliedService, reply: keptReply, fields: drafts.capture(root)});
  }
  function restoreDrafts() {
    const drafts = window.NuriPersonalDrafts, kept = pending;
    if (!kept || !drafts || !alive() || !loaded || loadError) return;
    pending = null;
    drafts.drop('connectors');
    // 떠나기 전에 이미 연 딥링크만 적용된 것으로 본다. 그사이 주소가 바뀌었으면 mount가 새 카드를 연다.
    appliedService = kept.service === requestedService() ? kept.service : '';
    drafts.apply(root, kept.fields);
    keptReply = root.querySelector('#cw-gmail-body') ? kept.reply : typedReply(kept.fields.values) ?? kept.reply;
    placeReply();
    if (kept.sending && cards.has(kept.openId)) say(kept.openId, '요청 결과를 확인하지 못했습니다. 이미 처리됐는지 확인한 뒤 다시 시도해 주세요.', true);
    drafts.settle();
  }

  async function mount() {
    const account = window.NuriPersonalAccount;
    if (!root || !account) return;
    if (controller && owner === account) {
      for (const select of root.querySelectorAll('[data-task-select]')) fillTasks(select);
      applyService();
      return;
    }
    suspend();
    owner = account;
    controller = new AbortController();
    notice = readReturn();
    appliedService = '';
    loaded = false; loadError = '';
    pending = returnId ? null : window.NuriPersonalDrafts?.peek(owner, 'connectors') ?? null;
    openId = pending?.openId ?? null;
    if (pending?.mail) results.set('gmail', [pending.mail]);
    paintAll();
    lock(true);
    try {
      await reload();
    } catch (error) {
      if (!alive() || error?.name === 'AbortError') return;
      loadError = error.message || '연결 상태를 불러오지 못했습니다.';
      paintAll();
    } finally {
      if (alive()) lock(false);
    }
    restoreDrafts();
    if (alive() && returnId && cards.has(returnId)) { focusCard(returnId); appliedService = requestedService(); returnId = null; }
    else applyService();
  }

  function suspend() {
    keepDrafts();
    pending = null;
    controller?.abort();
    controller = null; owner = null; appliedService = ''; busy = false; writing = false; keptReply = null; loaded = false; loadError = ''; notice = null; openId = null; returnId = null;
    channels = null; inboxes = null;
    services = new Map(); callback = ''; serverTasks = []; projects = [];
    cards.clear(); results.clear(); proposals.clear(); outcomes.clear(); painters.clear(); savedMail.clear(); approvals = []; approvalsError = false;
    if (root) { root.removeAttribute('aria-busy'); root.replaceChildren(); }
  }

  if (root) {
    root.addEventListener('click', event => {
      if (!event.target.closest('[data-cw-reload]') || busy || !alive()) return;
      loadError = ''; notice = null;
      lock(true);
      reload().then(() => {
        notice = {text: '연결 상태를 다시 불러왔습니다.', error: false};
        const global = root.querySelector('[data-cw-global]');
        if (global) global.textContent = notice.text;
      }).catch(error => {
        if (!alive() || error?.name === 'AbortError') return;
        loadError = error.message || '연결 상태를 불러오지 못했습니다.';
        paintAll();
      }).finally(() => { if (alive()) { lock(false); restoreDrafts(); applyService(); } });
    });
    root.addEventListener('focusin', event => {
      if (event.target.matches?.('[data-task-select]') && !busy) fillTasks(event.target);
    });
  }

  window.addEventListener('hashchange', () => { if (!requestedService()) appliedService = ''; });
  window.NuriConnectorWorkflow = {mount, suspend};
})();
