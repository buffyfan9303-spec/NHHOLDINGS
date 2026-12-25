(() => {
  'use strict';
  const el = id => document.getElementById('personal-revenue-' + id);
  const period = el('period'), dialog = el('editor'), editor = el('editor-form');
  const list = el('list'), status = el('status'), editorStatus = el('editor-status');
  const monthFormat = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Seoul',year:'numeric',month:'2-digit'});
  const amount = new Intl.NumberFormat('ko-KR');
  const won = number => amount.format(number) + '원';
  let context, rows, record, saving = false, waiting = false;
  const saveControls = [editor.querySelector('button[type="submit"]'), el('remove-confirm')];

  function currentMonth() {
    const parts = Object.fromEntries(monthFormat.formatToParts(new Date()).map(({type,value}) => [type,value]));
    return parts.year + '-' + parts.month;
  }

  function node(tag, text, className) {
    const item = document.createElement(tag);
    item.textContent = text;
    if (className) item.className = className;
    return item;
  }

  function render() {
    list.replaceChildren();
    el('add').disabled = !rows;
    let income = 0n, expense = 0n;
    for (const entry of rows ?? []) {
      income += BigInt(entry.income);
      expense += BigInt(entry.expense);
      const row = node('article', '', 'personal-site-row');
      row.dataset.revenueId = entry.id;
      const meta = node('p', '', 'personal-revenue-meta');
      meta.append(node('span', entry.category), node('span', '수익 ' + won(entry.income)), node('span', '비용 ' + won(entry.expense)));
      row.append(node('h3', entry.name), meta);
      const actions = node('div', '', 'personal-site-actions');
      const manage = node('button', '관리', 'btn');
      manage.type = 'button';
      manage.addEventListener('click', () => open(entry));
      actions.append(manage);
      row.append(actions);
      list.append(row);
    }
    if (rows && !rows.length) list.append(node('p','이달에 기록한 수익이나 비용이 없습니다.','personal-site-empty'));
    const figures = {income, expense, net:income - expense};
    for (const [name,total] of Object.entries(figures)) el(name).textContent = rows?.length ? won(total) : '—';
  }

  async function api(request, input) {
    const response = await fetch('/api/personal/revenue?month=' + encodeURIComponent(request.month), {
      cache:'no-store', signal:request.abort.signal, headers:{
        'X-Personal-Account':request.account, ...(input ? {'Content-Type':'application/json'} : {}),
      }, ...(input ? {method:'POST', body:JSON.stringify(input)} : {}),
    });
    const data = await response.json().catch(() => null);
    if (context !== request || request.account !== window.NuriPersonalAccount) throw new DOMException('', 'AbortError');
    if (!response.ok || !data) {
      const error = Error(data?.error || '수익 기록을 불러오지 못했습니다.');
      error.status = response.status;
      throw error;
    }
    return data;
  }

  // 월 선택기를 지원하는 브라우저에서는 형식 안내가 필요 없다. 글자로 적어야 하는 브라우저에서만 보인다.
  if (period.type === 'month') el('period-hint').hidden = true;

  async function load() {
    const account = window.NuriPersonalAccount;
    if (!account || saving) return;
    if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(period.value)) {
      status.textContent = '정산 월을 YYYY-MM 형식으로 입력해 주세요.';
      return;
    }
    context?.abort.abort();
    const request = {account, month:period.value, abort:new AbortController()};
    context = request;
    rows = null;
    render();
    status.textContent = '수익 기록을 불러오는 중입니다.';
    try {
      rows = (await api(request)).entries;
      status.textContent = '';
      render();
      restore(request.account);
    } catch (error) {
      if (context !== request || error.name === 'AbortError') return;
      status.textContent = error.message + ' 조회를 눌러 다시 시도해 주세요.';
    }
  }

  function mount() {
    const kept = window.NuriPersonalDrafts?.peek(window.NuriPersonalAccount, 'revenue');
    if (!context && kept) period.value = kept.month;
    if (!period.value) period.value = currentMonth();
    if (!context) void load();
    else if (rows) restore(context.account);
  }

  // 탭을 떠나며 닫힌 기록 창을 같은 계정으로 확인된 뒤 같은 달·같은 기록 ID로 다시 연다.
  function restore(account) {
    const drafts = window.NuriPersonalDrafts, kept = drafts?.peek(account, 'revenue');
    // 기록 창은 화면 전체를 덮으므로 수익 메뉴가 보일 때만 연다. 아니면 보관한 채 다시 들어올 때를 기다린다.
    waiting = !!kept && (saving || dialog.open || !drafts.here('revenue'));
    if (!kept || waiting) return;
    if (!kept.record || kept.month !== context.month) {drafts.drop('revenue'); return;}
    const saved = !kept.record.version && rows.find(row => row.id === kept.record.id);
    drafts.drop('revenue');
    if (saved) {
      // 떠나는 순간 진행 중이던 저장이 서버에는 끝나 있던 경우: 같은 기록을 두 번 만들지 않는다.
      status.textContent = '수익 기록을 저장했습니다.';
      return;
    }
    open(kept.record.version ? kept.record : null);
    record = kept.record;
    drafts.apply(editor, kept.fields);
    for (const [name, value] of Object.entries(kept.values)) editor.elements[name].value = value;
    if (kept.removing) el('delete-prompt').hidden = false;
    if (kept.saving) editorStatus.textContent = '저장 결과를 확인하지 못했습니다. 내용을 확인하고 다시 저장해 주세요.';
    drafts.settle();
  }

  function suspend() {
    if (context) keep(context);
    waiting = false;
    context?.abort.abort();
    context = null;
    rows = null;
    record = null;
    saving = false;
    if (dialog.open) dialog.close();
    editor.reset();
    period.value = currentMonth();
    for (const control of saveControls) control.disabled = false;
    status.textContent = '';
    editorStatus.textContent = '';
    render();
  }

  function keep(request) {
    const drafts = window.NuriPersonalDrafts;
    if (!drafts) return;
    // 목록을 아직 못 불러와 되살리지 못한 입력은 그대로 둔다.
    if (!dialog.open && (!rows || waiting)) return;
    drafts.drop('revenue');
    if (!dialog.open && request.month === currentMonth()) return;
    drafts.keep(request.account, 'revenue', {month:request.month, record:dialog.open ? record : null, saving,
      removing:!el('delete-prompt').hidden, fields:drafts.capture(editor),
      values:Object.fromEntries(['name','category','income','expense'].map(name => [name, editor.elements[name].value]))});
  }

  function open(entry) {
    if (!rows || saving) return;
    record = entry || {id:crypto.randomUUID()};
    editor.reset();
    el('editor-title').textContent = entry ? '수익 기록 관리' : '수익 기록 추가';
    el('remove').hidden = !entry;
    el('delete-prompt').hidden = true;
    editorStatus.textContent = '';
    if (entry) {
      for (const name of ['name','category','income','expense']) editor.elements[name].value = entry[name];
    }
    dialog.showModal();
    el('name').focus();
  }

  async function save(action) {
    if (saving || !context || !record) return;
    saving = true;
    for (const button of saveControls) button.disabled = true;
    const request = context;
    const {id, version} = record;
    const fields = Object.fromEntries(new FormData(editor));
    const payload = action === 'remove' ? {action,id,version} : {
      ...fields, action, id, version, period:request.month,
      income:editor.elements.income.valueAsNumber, expense:editor.elements.expense.valueAsNumber,
    };
    editorStatus.textContent = '처리 중입니다.';
    try {
      const result = await api(request, payload);
      rows = rows.filter(row => row.id !== id);
      if (result.entry) rows.unshift(result.entry);
      dialog.close();
      render();
      status.textContent = action === 'remove' ? '수익 기록을 삭제했습니다.' : '수익 기록을 저장했습니다.';
      const saved = [...list.children].find(row => row.dataset.revenueId === id);
      (saved?.querySelector('button') || el('add')).focus({preventScroll:true});
    } catch (error) {
      if (context !== request || error.name === 'AbortError') return;
      editorStatus.textContent = error.message;
      if (!dialog.open) status.textContent = error.message;
    } finally {
      if (context === request) {
        saving = false;
        for (const button of saveControls) button.disabled = false;
      }
    }
  }

  el('period-form').addEventListener('submit', event => {event.preventDefault(); void load();});
  el('add').addEventListener('click', () => open(null));
  el('close').addEventListener('click', () => dialog.close());
  el('remove').addEventListener('click', () => {
    el('delete-prompt').hidden = false;
    el('remove-confirm').focus();
  });
  el('remove-confirm').addEventListener('click', () => void save('remove'));
  editor.addEventListener('submit', event => {event.preventDefault(); void save(record?.version ? 'update' : 'create');});
  window.NuriPersonalRevenue = {mount, suspend};
})();
