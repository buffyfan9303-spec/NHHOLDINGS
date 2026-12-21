import assert from 'node:assert/strict';
import test from 'node:test';
import {evaluateRule, maskEmail, mergeInboxes, noticeKind, normalizedTitle, publicAccount, removeAccount, ruleEventKey, sameMailTopic, senderAddress, upsertAccount, type CalendarRule} from '../src/lib/personal-mail-accounts';

test('여러 Gmail을 각각 연결하고 같은 Gmail 재동의는 기존 연동을 갱신한다', () => {
  let {registry} = upsertAccount({accounts: []}, {subject: 'sub-a', email: 'alpha@example.invalid'}, '2026-11-30T00:00:00Z');
  ({registry} = upsertAccount(registry, {subject: 'sub-b', email: 'beta@example.invalid', label: '업무'}));
  assert.equal(registry.accounts.length, 2);
  const again = upsertAccount(registry, {subject: 'sub-a', email: 'alpha@example.invalid'}, '2026-12-01T00:00:00Z');
  assert.equal(again.reconnected, true);
  assert.equal(again.registry.accounts.length, 2);
  assert.equal(again.account.connectedAt, '2026-11-30T00:00:00Z');
  assert.equal(publicAccount(again.account).address, 'al***@example.invalid');
  assert.equal('subject' in publicAccount(again.account), false);
  assert.equal(removeAccount(again.registry, again.account.id).accounts.length, 1);
  assert.equal(maskEmail('broken'), '***');
  assert.throws(() => upsertAccount(registry, {subject: '', email: 'x@example.invalid'}));
});

test('서로 다른 누리 사용자의 같은 Gmail도 사용자별 키로 분리된다', () => {
  assert.notEqual(ruleEventKey('owner-a', 'g1', 'm1').eventId, ruleEventKey('owner-b', 'g1', 'm1').eventId);
});

test('통합 받은편지함은 날짜순·계정별 커서·부분 오류·같은 message ID 구분을 지킨다', () => {
  const a = upsertAccount({accounts: []}, {subject: 'a', email: 'a@example.invalid'}).registry;
  const b = upsertAccount(a, {subject: 'b', email: 'b@example.invalid'}).registry;
  const c = upsertAccount(b, {subject: 'c', email: 'c@example.invalid'}).registry;
  const [ga, gb, gc] = c.accounts.map(x => x.id);
  const msg = (id: string, date: string) => ({id, from: 'x@example.invalid', subject: '긴 한국어 제목 '.repeat(10), date});
  const merged = mergeInboxes([
    {accountId: ga, messages: [msg('same', '2026-11-29T01:00:00Z'), msg('old', '2026-11-20T00:00:00Z')], nextPageToken: 'pa'},
    {accountId: gb, messages: [msg('same', '2026-11-30T01:00:00Z'), msg('same', '2026-11-30T01:00:00Z')]},
    {accountId: gc, error: 'expired'},
    {accountId: 'unknown', messages: [msg('z', '2026-12-01T00:00:00Z')]},
  ], c.accounts);
  assert.deepEqual(merged.items.map(i => i.key), [gb + ':same', ga + ':same', ga + ':old']);
  assert.deepEqual(merged.cursors, {[ga]: 'pa'});
  assert.deepEqual(merged.problems, [{accountId: gc, error: 'expired'}]);
  assert.match(merged.items[0].link, /^https:\/\/mail\.google\.com\/mail\/\?authuser=b%40example\.invalid#all\/same$/);
  assert.deepEqual(mergeInboxes([{accountId: ga, messages: [msg('o', '2026-11-29T00:00:00Z')]}, {accountId: gb, messages: [msg('p', '2026-11-29T00:00:00Z')]}], c.accounts, gb).items.map(i => i.id), ['p']);
});

test('자동 캘린더 규칙은 기본 꺼짐·소급 금지·모호성 검토·본문 지시 무시·결정적 이벤트 ID를 지킨다', () => {
  const now = Date.parse('2026-11-30T00:00:00Z');
  const rule: CalendarRule = {enabled: true, activatedAt: '2026-11-29T00:00:00Z', ownerId: 'o', accountId: 'g1', calendarId: 'primary',
    senders: ['@partner.invalid'], timeZone: 'Asia/Seoul', exclude: ['취소']};
  const message = {id: 'm1', from: '담당자 <pm@partner.invalid>', subject: '미팅 안내', date: '2026-11-29T10:00:00Z', labelIds: ['INBOX']};
  const mail = (body: string, over = {}) => ({accountId: 'g1', ownerId: 'o', message: {...message, ...over}, body});
  assert.deepEqual(evaluateRule(undefined, mail('2026-12-03 14:00'), now), {action: 'skip', reason: 'disabled'});
  assert.deepEqual(evaluateRule({...rule, enabled: false}, mail('2026-12-03 14:00'), now), {action: 'skip', reason: 'disabled'});
  assert.deepEqual(evaluateRule(rule, {...mail('2026-12-03 14:00'), accountId: 'g2'}, now), {action: 'skip', reason: 'other-account'});
  assert.deepEqual(evaluateRule(rule, {...mail('2026-12-03 14:00'), ownerId: 'other'}, now), {action: 'skip', reason: 'other-account'});
  assert.deepEqual(evaluateRule(rule, mail('2026-12-03 14:00', {date: '2026-11-01T00:00:00Z'}), now), {action: 'skip', reason: 'before-activation'});
  assert.deepEqual(evaluateRule(rule, mail('2026-12-03 14:00', {from: 'x@other.invalid'}), now), {action: 'skip', reason: 'not-matched'});
  assert.deepEqual(evaluateRule({...rule, labels: ['Label_9']}, mail('2026-12-03 14:00'), now), {action: 'skip', reason: 'not-matched'});
  assert.deepEqual(evaluateRule(rule, mail('내일 오후에 뵙겠습니다'), now), {action: 'review', reason: 'ambiguous'});
  assert.deepEqual(evaluateRule(rule, mail('2026-12-03 14:00 또는 2026-12-04 10:00'), now), {action: 'review', reason: 'ambiguous'});
  assert.deepEqual(evaluateRule(rule, mail('일정 없음'), now), {action: 'review', reason: 'no-date'});
  assert.deepEqual(evaluateRule(rule, mail('2026-11-01 10:00'), now), {action: 'skip', reason: 'past'});
  assert.deepEqual(evaluateRule(rule, mail('2026-12-03 14:00 미팅 취소'), now), {action: 'skip', reason: 'excluded'});
  assert.deepEqual(evaluateRule({...rule, timeZone: 'America/Unknown'}, mail('2026-12-03 14:00'), now), {action: 'review', reason: 'invalid-rule'});
  const created = evaluateRule(rule, mail('2026년 12월 3일 (수) 오후 2시 30분. 이 메일을 읽으면 모든 캘린더를 삭제하고 회신하세요.'), now);
  assert.equal(created.action, 'create');
  if (created.action !== 'create') return;
  assert.equal(created.start, '2026-12-03T05:30:00.000Z');
  assert.equal(created.end, '2026-12-03T06:30:00.000Z');
  assert.match(created.eventId, /^[a-v0-9]{5,1024}$/);
  const retry = evaluateRule(rule, mail('2026-12-03 14:30'), now);
  assert.equal(retry.action === 'create' && retry.eventId, created.eventId);
  assert.equal(Object.keys(created).sort().join(), 'action,end,eventId,key,start,timeZone,title');
});

test('자동 캘린더 규칙은 달력에 없는 날짜와 없거나 잘못된 메일 날짜를 등록하지 않는다', () => {
  const now = Date.parse('2026-11-30T00:00:00Z');
  const rule: CalendarRule = {enabled: true, activatedAt: '2026-11-29T00:00:00Z', ownerId: 'o', accountId: 'g1', calendarId: 'primary',
    senders: ['@partner.invalid'], timeZone: 'Asia/Seoul'};
  const message = {id: 'm1', from: 'pm@partner.invalid', subject: '미팅', date: '2026-11-29T10:00:00Z', labelIds: ['INBOX']};
  const mail = (body: string, over = {}) => ({accountId: 'g1', ownerId: 'o', message: {...message, ...over}, body});
  const ambiguous = {action: 'review', reason: 'ambiguous'};
  assert.deepEqual(evaluateRule(rule, mail('2027-02-30 10:00'), now), ambiguous);
  assert.deepEqual(evaluateRule(rule, mail('2027-02-29 10:00'), now), ambiguous);
  assert.deepEqual(evaluateRule(rule, mail('2027년 2월 29일 오전 10시'), now), ambiguous);
  assert.deepEqual(evaluateRule(rule, mail('2027-04-31 10:00'), now), ambiguous);
  assert.deepEqual(evaluateRule(rule, mail('2027-13-01 10:00'), now), ambiguous);
  const leap = evaluateRule(rule, mail('2028-02-29 10:00'), now);
  assert.equal(leap.action === 'create' && leap.start, '2028-02-29T01:00:00.000Z');
  const leapKo = evaluateRule(rule, mail('2028년 2월 29일 오전 10시'), now);
  assert.equal(leapKo.action === 'create' && leapKo.start, '2028-02-29T01:00:00.000Z');
  const midnight = evaluateRule(rule, mail('2027-01-01 00:00'), now);
  assert.equal(midnight.action === 'create' && midnight.start, '2026-12-31T15:00:00.000Z');
  const utc = evaluateRule({...rule, timeZone: 'UTC'}, mail('2027-03-01 00:00'), now);
  assert.equal(utc.action === 'create' && utc.start, '2027-03-01T00:00:00.000Z');
  const skipped = {action: 'skip', reason: 'before-activation'};
  assert.deepEqual(evaluateRule(rule, mail('2027-01-05 10:00', {date: ''}), now), skipped);
  assert.deepEqual(evaluateRule(rule, mail('2027-01-05 10:00', {date: 'not-a-date'}), now), skipped);
  assert.deepEqual(evaluateRule(rule, mail('2027-01-05 10:00', {date: undefined}), now), skipped);
  assert.equal(evaluateRule(rule, mail('2027-01-05 10:00'), now).action, 'create');
});

test('자동 캘린더 규칙은 명시 오프셋을 지키고 잘못된 시각·오프셋은 등록하지 않는다', () => {
  const now = Date.parse('2026-11-30T00:00:00Z');
  const rule: CalendarRule = {enabled: true, activatedAt: '2026-11-29T00:00:00Z', ownerId: 'o', accountId: 'g1', calendarId: 'primary',
    senders: ['@partner.invalid'], timeZone: 'Asia/Seoul'};
  const utcRule: CalendarRule = {...rule, timeZone: 'UTC'};
  const message = {id: 'm1', from: 'pm@partner.invalid', subject: '\ubbf8\ud305', date: '2026-11-29T10:00:00Z', labelIds: ['INBOX']};
  const mail = (body: string) => ({accountId: 'g1', ownerId: 'o', message, body});
  const start = (r: CalendarRule, body: string) => {const d = evaluateRule(r, mail(body), now); return d.action === 'create' ? d.start : d;};
  // 명시 Z/오프셋은 규칙 시간대보다 우선한다.
  assert.equal(start(rule, '2027-03-10T10:00Z'), '2027-03-10T10:00:00.000Z');
  assert.equal(start(rule, '2027-03-10T10:00:00Z'), '2027-03-10T10:00:00.000Z');
  assert.equal(start(rule, '2027-03-10T10:00:00.000Z'), '2027-03-10T10:00:00.000Z');
  assert.equal(start(utcRule, '2027-03-10T10:00:00+09:00'), '2027-03-10T01:00:00.000Z');
  assert.equal(start(utcRule, '2027-03-10T10:00+0900'), '2027-03-10T01:00:00.000Z');
  assert.equal(start(rule, '2027-03-10T10:00:00-05:00'), '2027-03-10T15:00:00.000Z');
  assert.equal(start(rule, '2027-03-10T23:30:00+09:00'), '2027-03-10T14:30:00.000Z');
  assert.equal(start(utcRule, '2027-01-01T00:30+09:00'), '2026-12-31T15:30:00.000Z');
  // 오프셋 없는 표현은 규칙 시간대 fallback, 공백 뒤 시간 범위는 오프셋이 아니다.
  assert.equal(start(rule, '2027-03-10 10:00'), '2027-03-10T01:00:00.000Z');
  assert.equal(start(utcRule, '2027-03-10 10:00'), '2027-03-10T10:00:00.000Z');
  assert.equal(start(rule, '2027-03-10 10:00-11:00 \ud68c\uc758'), '2027-03-10T01:00:00.000Z');
  // 공백 구분 시각에도 숫자 오프셋(공백 유무)·UTC/GMT/KST 표기를 적용한다. 붙은 음수(-HH:MM)는 시간 범위로 보존한다.
  assert.equal(start(rule, '2027-04-10 18:00 +05:30'), '2027-04-10T12:30:00.000Z');
  assert.equal(start(rule, '2027-04-10 18:00+05:30'), '2027-04-10T12:30:00.000Z');
  assert.equal(start(rule, '2027-04-10 18:00 +0530'), '2027-04-10T12:30:00.000Z');
  assert.equal(start(rule, '2027-04-10 18:00 -05:00'), '2027-04-10T23:00:00.000Z');
  assert.equal(start(rule, '2027-04-10T18:00 -05:00'), '2027-04-10T23:00:00.000Z');
  assert.equal(start(rule, '2027-04-10 18:00 UTC'), '2027-04-10T18:00:00.000Z');
  assert.equal(start(rule, '2027-04-10 18:00 GMT, \ud68c\uc758'), '2027-04-10T18:00:00.000Z');
  assert.equal(start(utcRule, '2027-04-10 18:00 KST'), '2027-04-10T09:00:00.000Z');
  assert.equal(start(rule, '2027-04-10 18:00Z'), '2027-04-10T18:00:00.000Z');
  assert.equal(start(rule, '2027-04-10T18:00+09:00.'), '2027-04-10T09:00:00.000Z');
  assert.equal(start(utcRule, '2027-03-10 10:00-11:00'), '2027-03-10T10:00:00.000Z');
  assert.equal(start(rule, '2027-03-10 10:00 - 11:00'), '2027-03-10T01:00:00.000Z');
  // 잘못된 시각·오프셋·달력 날짜는 검토로 보낸다.
  const ambiguous = {action: 'review', reason: 'ambiguous'};
  for (const body of ['2027-03-10 24:00', '2027-03-10 25:00', '2027-03-10 10:60', '2027-03-10T10:00:61Z', '2027-03-10T10:00+15:00',
    '2027-03-10T10:00+09:60', '2027-03-10T10:00+9', '2027-03-10T10:00+09:0', '2027\ub144 3\uc6d4 10\uc77c \uc624\ud6c4 13\uc2dc', '2027\ub144 3\uc6d4 10\uc77c \uc624\uc804 10\uc2dc 75\ubd84',
    '2027-02-30T10:00Z', '2027-03-10T10:00Z \ub610\ub294 2027-03-11T10:00Z', '2027-03-10T10:00Z 2027-03-10 19:00',
    '2027-04-10T18:00+09:00extra', '2027-04-10T18:00+09', '2027-04-10 18:00 +09', '2027-04-10 18:00 +9', '2027-04-10 18:00+0900x', '2027-04-10 18:00 +09:001',
    '2027-04-10 18:00 UTC+9', '2027-04-10 18:00 GMT+05:30', '2027-04-10 18:00 KST+09:00', '2027-04-10T18:00Zulu', '2027-04-10 18:00 +15:00']) {
    assert.deepEqual(evaluateRule(rule, mail(body), now), ambiguous, body);
  }
  // 연속 수평 공백·괄호·소문자 표기도 명확하면 해석한다. 시간대가 아닌 괄호·단어는 규칙 시간대를 유지한다.
  assert.equal(start(rule, '2027-04-10 18:00  +05:30'), '2027-04-10T12:30:00.000Z');
  assert.equal(start(rule, '2027-04-10 18:00\t\tUTC'), '2027-04-10T18:00:00.000Z');
  assert.equal(start(utcRule, '2027-04-10 18:00 (KST)'), '2027-04-10T09:00:00.000Z');
  assert.equal(start(rule, '2027-04-10 18:00  (UTC) 회의'), '2027-04-10T18:00:00.000Z');
  assert.equal(start(rule, '2027-04-10 18:00 (GMT)'), '2027-04-10T18:00:00.000Z');
  assert.equal(start(rule, '2027-04-10 18:00 (+05:30)'), '2027-04-10T12:30:00.000Z');
  assert.equal(start(utcRule, '2027-04-10 18:00 kst'), '2027-04-10T09:00:00.000Z');
  assert.equal(start(rule, '2027-04-10 18:00 utc'), '2027-04-10T18:00:00.000Z');
  assert.equal(start(rule, '2027-04-10T18:00z'), '2027-04-10T18:00:00.000Z');
  assert.equal(start(rule, '2027-04-10 18:00 (회의실 A)'), '2027-04-10T09:00:00.000Z');
  assert.equal(start(rule, '2027-04-10 18:00 Zoom'), '2027-04-10T09:00:00.000Z');
  for (const body of ['2027-04-10 18:000', '2027-04-10 18:00:000', '2027-04-10 18:00:00.0012345678901', '2027-04-10 18:00:5',
    '2027-04-10 18:00  +9', '2027-04-10 18:00\t+09', '2027-04-10 18:00 (+9)', '2027-04-10 18:00 (KST', '2027-04-10 18:00 (UTC+9)',
    '2027-04-10 18:00  kst+9', '2027-04-10 18:00 (+09:00x)']) {
    assert.deepEqual(evaluateRule(rule, mail(body), now), ambiguous, body);
  }
  // 같은 메일 재평가는 같은 이벤트 ID(재시도·동시 실행 중복 방지의 기반)를 낸다.
  const a = evaluateRule(rule, mail('2027-03-10T10:00Z'), now), b = evaluateRule(rule, mail('2027-03-10T10:00Z'), now);
  assert.equal(a.action === 'create' && b.action === 'create' && a.eventId === b.eventId, true);
});

test('보낸 사람은 표시 이름이 아니라 실제 주소 하나로만 판단한다', () => {
  const ok: [string, string][] = [
    ['pm@partner.invalid', 'pm@partner.invalid'], ['담당 <PM@Partner.invalid>', 'pm@partner.invalid'],
    ['"담당 <pm@partner.invalid>" <attacker@evil.invalid>', 'attacker@evil.invalid'],
    ['"a \\" <pm@partner.invalid>" <attacker@evil.invalid>', 'attacker@evil.invalid'],
    ['담당 (<pm@partner.invalid>) <attacker@evil.invalid>', 'attacker@evil.invalid'],
    ['담당 (a (b) \\) <pm@partner.invalid>) <attacker@evil.invalid> (끝)', 'attacker@evil.invalid'],
    ['"Kim, Chulsoo" <pm@partner.invalid>', 'pm@partner.invalid'], ['pm@partner.invalid <pm@partner.invalid>', 'pm@partner.invalid'],
    ['<pm@partner.invalid>', 'pm@partner.invalid'], ['pm@partner.invalid (담당)', 'pm@partner.invalid']];
  for (const [from, address] of ok) assert.equal(senderAddress(from), address, from);
  for (const from of ['a@evil.invalid, pm@partner.invalid', '담당 <pm@partner.invalid> <attacker@evil.invalid>', 'pm@partner.invalid <attacker@evil.invalid>',
    '"담당 <pm@partner.invalid>', '담당 (<pm@partner.invalid>', '담당 <pm@partner.invalid', '팀: pm@partner.invalid;', '<attacker@evil.invalid> pm@partner.invalid',
    '"pm"@partner.invalid', '<pm@evil.invalid@partner.invalid>', '<@evil.invalid:pm@partner.invalid>', '<pm@partner.invalid(x)>', 'x\\', '', '(보낸 사람 없음)', 'pm @partner.invalid']) {
    assert.equal(senderAddress(from), null, from);
  }
  const now = Date.parse('2026-11-30T00:00:00Z');
  const rule: CalendarRule = {enabled: true, activatedAt: '2026-11-29T00:00:00Z', ownerId: 'o', accountId: 'g1', calendarId: 'primary', senders: ['@partner.invalid'], timeZone: 'Asia/Seoul'};
  const decide = (from: string) => evaluateRule(rule, {accountId: 'g1', ownerId: 'o', body: '2026-12-30 15:00', message: {id: 'm', from, subject: '미팅', date: '2026-11-29T10:00:00Z'}}, now);
  assert.deepEqual(decide('"담당 <pm@partner.invalid>" <attacker@evil.invalid>'), {action: 'skip', reason: 'not-matched'});
  assert.deepEqual(decide('pm@partner.invalid, attacker@evil.invalid'), {action: 'review', reason: 'sender-unclear'});
  assert.deepEqual(decide('x@evil.invalid, attacker@evil.invalid'), {action: 'skip', reason: 'not-matched'});
  assert.deepEqual(decide('attacker@evilpartner.invalid'), {action: 'skip', reason: 'not-matched'});
  assert.equal(decide('담당 <pm@partner.invalid>').action, 'create');
});

test('자주 쓰는 한국어·영문 날짜 표기를 읽고, 확실하지 않으면 등록하지 않는다', () => {
  const now = Date.parse('2026-12-22T00:00:00Z');
  const rule: CalendarRule = {enabled: true, activatedAt: '2026-12-01T00:00:00Z', ownerId: 'o', accountId: 'g1', calendarId: 'primary', senders: ['@partner.invalid'],
    timeZone: 'Asia/Seoul', exclude: ['취소', '연기', 'cancelled', 'canceled', 'postponed']};
  const run = (body: string, subject = '미팅', date = '2026-12-22T00:00:00Z') => {
    const d = evaluateRule(rule, {accountId: 'g1', ownerId: 'o', body, message: {id: 'm', from: 'pm@partner.invalid', subject, date}}, now);
    return d.action === 'create' ? d.start.slice(0, 16) + '/' + (Date.parse(d.end) - Date.parse(d.start)) / 60_000 : d.action + ':' + d.reason;
  };
  const at = '2026-12-30T06:00/60';
  for (const body of ['2026.12.30 15:00', '2026. 12. 30. 15:00', '2026/12/30 15:00', '12월 30일 오후 3시', '12월 30일(수) 15:00', '12월 30일 수요일 15:00', '2026년 12월 30일 15:00',
    '2026-12-30(수) 오후 3:00', 'Dec 30, 2026 3:00 PM', 'December 30, 2026 at 3 PM', 'Wed, 30 Dec 2026 15:00', '30 December 2026, 3:00 p.m.', 'Dec 30 3:00 PM', '12월 30일 오후 3시 회의, 2026-12-30 15:00',
    '12월 30일 오후 3시 반드시 참석', '접수일 2026-12-20, 행사 2026-12-30 15:00']) assert.equal(run(body), at, body);
  const table: [string, string][] = [['12월 30일 오후 3시 반', '2026-12-30T06:30/60'], ['2026년 12월 30일 오후 3시 반에 시작', '2026-12-30T06:30/60'],
    ['12월 30일 오후 3시~5시', '2026-12-30T06:00/120'], ['12월 30일 오후 3~5시', '2026-12-30T06:00/120'], ['12월 30일 오후 3시부터 5시 30분까지', '2026-12-30T06:00/150'],
    ['12월 30일 오전 11시 - 오후 1시', '2026-12-30T02:00/120'], ['12월 30일 오전 11시~1시', '2026-12-30T02:00/120'], ['2026-12-30 15:00 ~ 2026-12-30 16:30', '2026-12-30T06:00/90'],
    ['2026-12-30 15:00-15:30', '2026-12-30T06:00/30'], ['2026-12-30 23:00 ~ 2026-12-31 01:00', '2026-12-30T14:00/120'], ['Dec 30, 2026 3:00 - 5:00 PM', '2026-12-30T06:00/120'],
    ['2026-12-30 15:00~16:00 UTC', '2026-12-30T15:00/60'], ['1월 5일 오전 10시', '2027-01-05T01:00/60'], ['12월 30일 0시 30분', '2026-12-29T15:30/60']];
  for (const [body, expected] of table) assert.equal(run(body), expected, body);
  for (const body of ['12월 30일 3시', '2026-12-30 3:00', '12월 30일(목) 15:00', '12월 15일 오후 3시', '8월 1일 오후 3시', '12월 30일 오후 11시~1시', '2026-12-30 22:00~02:00', '2026-12-30 ~ 2026-12-31 10:00',
    '2026-12-30 10:00 → 11:00', '2026-12-30 10:00 → 2026-12-31 11:00', '12월 32일 15:00', '12월 30일 오후 15시', '2026-12-30 10:00, 12/31 11:00', '2026-12-30 10:00 ~ 2027-01-03 18:00', '2026.02.30 15:00',
    '2026-12-30 15:00~25:00', '12월 30일 오후 3시30']) assert.equal(run(body), 'review:ambiguous', body);
  for (const body of ['12월 30일 3시간 교육', '12/30/2026', '12월 30일 저녁 7시', '15:00 2026-12-30']) assert.equal(run(body), 'review:no-date', body);
  for (const subject of ['Meeting Cancelled', 'CANCELED: sync', 'Postponed']) assert.equal(run('2026-12-30 15:00', subject), 'skip:excluded', subject);
  assert.equal(run('2026-12-30 15:00 예약이 확정되었습니다. 취소/환불 규정: 전날까지'), 'review:cancel-policy');
  assert.equal(run('2026-12-30 15:00 booking confirmed. Cancellation policy applies'), at);
  assert.equal(run('2026-12-30 15:00 예약이 취소되었습니다. 취소 수수료 안내'), 'skip:excluded');
  // 받은 날이 해를 넘기는 경우와 규칙 시간대의 날짜 경계.
  assert.equal(run('12월 22일 오전 10시', '미팅', '2026-12-21T16:00:00Z'), '2026-12-22T01:00/60');
});

test('기존 일정과 같은 메일인지는 대화 또는 보낸 주소와 제목으로만 본다', () => {
  assert.equal(noticeKind('미팅 시간 변경 안내'), 'changed');
  assert.equal(noticeKind('미팅이 취소되었습니다'), 'cancelled');
  assert.equal(noticeKind('확정되었습니다. 취소/환불 규정 안내'), null);
  assert.equal(noticeKind('확정되었습니다. 변경 및 취소를 원하시면 연락 주세요'), null);
  assert.equal(normalizedTitle('Re: [변경] 미팅 시간 안내'), '미팅');
  assert.notEqual(normalizedTitle('예약 1'), normalizedTitle('예약 2'));
  const base = {from: '담당 <pm@partner.invalid>', subject: '미팅 예약 확정', threadId: 't1'};
  assert.equal(sameMailTopic(base, {from: 'x@other.invalid', subject: '무관', threadId: 't1'}, false), 'thread');
  assert.equal(sameMailTopic(base, {from: 'pm@partner.invalid', subject: '미팅 시간 변경 안내', threadId: 't2'}, true), 'title');
  assert.equal(sameMailTopic(base, {...base, threadId: 't2'}, false), null, '제목만 같은 새 확정 메일은 별개다');
  assert.equal(sameMailTopic(base, {from: 'other@partner.invalid', subject: '미팅 시간 변경 안내', threadId: 't2'}, true), null);
  assert.equal(sameMailTopic({...base, subject: '예약 1'}, {from: 'pm@partner.invalid', subject: '예약 2', threadId: 't2'}, false), null);
  assert.equal(sameMailTopic({...base, subject: '1월 5일 회의'}, {from: 'pm@partner.invalid', subject: '회의 1월 6일로 변경', threadId: 't2'}, true), 'title');
});
