import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {NextRequest} from 'next/server';
import {GET as connectors, POST as connectorWrite} from '../src/app/api/personal/connectors/route';
import {GET as inboxGet, POST as inboxWrite} from '../src/app/api/personal/mail-inbox/route';
import {calendarConnectionStatus} from '../src/lib/personal-connectors';
import {upsertAccount} from '../src/lib/personal-mail-accounts';
import {runPersonalMailRules} from '../src/lib/personal-mail-inbox';
import {hash, seal} from '../src/lib/security';

// 메일→캘린더 규칙 cron과 일정 승인의 오류 복구. 격리 PGlite와 가짜 Google HTTP만 쓴다.
const origin = 'https://one.example.invalid';
const user = (n: number) => ({id: '2d8af025-86e5-4ef0-8fc5-075f6a3701' + String(n).padStart(2, '0'), email: `user${n}@example.invalid`, email_confirmed_at: '2026-11-19'});
type User = ReturnType<typeof user>;
const env = {DATABASE_URL: 'postgres://test-only', MARKET_MODE: 'test', MARKET_ORIGIN: origin, SUPABASE_URL: 'https://auth.example.invalid',
  SUPABASE_PUBLISHABLE_KEY: 'test-only', SESSION_SECRET: 'synthetic-test-only-mail-rules-signing-key'};
type Mail = {id: string; at: number; from?: string; subject: string; snippet: string; thread?: string; froms?: string[]; auth?: string[]};
type Post = 'ok' | 'lost' | 'created-lost' | number | {status: number; reason: string};
const json = (value: unknown, status = 200) => Response.json(value, {status});
const base = Date.now() - 86_400_000;

async function world(run: (w: Awaited<ReturnType<typeof build>>) => Promise<void>) {
  const g = globalThis as typeof globalThis & {nhPool?: unknown};
  const oldPool = g.nhPool, oldFetch = globalThis.fetch;
  const oldEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const db = new PGlite();
  try {
    Object.assign(process.env, env);
    await run(await build(db, g));
  } finally {
    globalThis.fetch = oldFetch;
    g.nhPool = oldPool;
    for (const [key, value] of Object.entries(oldEnv)) value === undefined ? delete process.env[key] : process.env[key] = value;
    await db.close();
  }
}

async function build(db: PGlite, g: {nhPool?: unknown}) {
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE nh_web;');
  await db.exec(await readFile('db/dashboard.sql', 'utf8'));
  // 운영과 같은 연결 1개짜리 풀. 연결을 잡은 채 외부를 부르면 바로 실패한다.
  let tail: Promise<void> = Promise.resolve(), held = 0;
  const acquire = async () => {
    let release!: () => void;
    const wait = tail;
    tail = new Promise<void>(resolve => {release = resolve;});
    await wait;
    return release;
  };
  const exec = async (sql: string, args: unknown[] = []) => {const result = await db.query(sql, args); return {...result, rowCount: result.affectedRows || result.rows.length};};
  g.nhPool = {
    query: async (sql: string, args?: unknown[]) => {const release = await acquire(); try {return await exec(sql, args);} finally {release();}},
    connect: async () => {const release = await acquire(); held++; return {query: exec, release: () => {held--; release();}};},
  };
  const boxes: Record<string, Mail[]> = {}, users = new Map<string, User>();
  const google = {post: 'ok' as Post, get: 'ok' as 'ok' | 'down' | 'limited', posts: 0, gets: 0, reads: [] as string[], lists: 0, unread: new Set<string>(), listFail: 0,
    refresh: 'ok' as 'ok' | 'invalid_grant' | 'down', delay: 0, heldCalls: 0, busy: [] as {start: string; end: string}[], events: new Map<string, {summary: string; start: string; status: string}>()};
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input)), path = url.pathname, bearer = new Headers(init?.headers).get('Authorization')?.slice(7) ?? '';
    if (url.origin === env.SUPABASE_URL) return users.has(bearer) ? json(users.get(bearer)) : new Response(null, {status: 401});
    if (held) google.heldCalls++;
    if (google.delay) await new Promise(resolve => setTimeout(resolve, google.delay));
    if (url.hostname === 'oauth2.googleapis.com') {
      if (google.refresh === 'invalid_grant') return json({error: 'invalid_grant'}, 400);
      if (google.refresh === 'down') return new Response('<html>bad gateway</html>', {status: 502});
      return json({access_token: 'cal', expires_in: 3600, token_type: 'Bearer'});
    }
    if (url.hostname === 'gmail.googleapis.com') {
      const box = boxes[bearer.slice(3)] ?? [];
      if (path.endsWith('/messages')) {
        google.lists++;
        if (google.listFail && google.lists === google.listFail) return json({}, 503);
        const after = Number(/after:(\d+)/.exec(url.searchParams.get('q') ?? '')?.[1] ?? 0) * 1000, at = Number(url.searchParams.get('pageToken')?.slice(1) ?? 0);
        const rows = box.filter(mail => mail.at >= after).sort((x, y) => y.at - x.at);
        return json({messages: rows.slice(at, at + 10).map(({id}) => ({id})), ...(rows.length > at + 10 ? {nextPageToken: 'p' + (at + 10)} : {})});
      }
      const id = path.split('/').at(-1)!, mail = box.find(row => row.id === id);
      google.reads.push(id);
      if (google.unread.has(id)) return json({}, 503);
      return mail ? json({id, threadId: mail.thread ?? 't-' + id, internalDate: String(mail.at), labelIds: ['INBOX'], snippet: mail.snippet,
        payload: {headers: [...(mail.froms ?? [mail.from ?? '담당 <pm@partner.invalid>']).map(value => ({name: 'From', value})), {name: 'Subject', value: mail.subject},
          ...(url.searchParams.getAll('metadataHeaders').includes('Authentication-Results') ? (mail.auth ?? []).map(value => ({name: 'Authentication-Results', value})) : [])]}}) : json({}, 404);
    }
    assert.equal(url.hostname, 'www.googleapis.com');
    if (path.endsWith('/freeBusy')) return json({calendars: {primary: {busy: google.busy}}});
    if (init?.method === 'POST') {
      google.posts++;
      const data = JSON.parse(String(init.body)), mode = google.post;
      const create = () => google.events.set(data.id, {summary: data.summary, start: data.start.dateTime, status: 'confirmed'});
      if (mode === 'lost') throw new TypeError('network');
      if (mode === 'created-lost') {create(); google.get = 'down'; throw new TypeError('network');}
      if (typeof mode === 'number') return json({error: {code: mode}}, mode);
      if (typeof mode === 'object') return json({error: {code: mode.status, errors: [{reason: mode.reason}]}}, mode.status);
      if (google.events.has(data.id)) return json({}, 409);
      create();
      return json({id: data.id, status: 'confirmed', htmlLink: 'https://www.google.com/calendar/event?eid=' + data.id});
    }
    google.gets++;
    if (google.get === 'down') throw new TypeError('network');
    if (google.get === 'limited') return json({error: {errors: [{reason: 'userRateLimitExceeded'}]}}, 403);
    const id = path.split('/').at(-1)!, event = google.events.get(id);
    return event ? json({id, status: event.status}) : json({}, 404);
  };
  const app = seal(JSON.stringify({clientId: 'fixture.apps.googleusercontent.com', clientSecret: 'fixture'}));
  const calendarToken = (expiresAt = Date.now() + 3_600_000, connectionId = 'conn-1') => seal(JSON.stringify({accessToken: 'cal', refreshToken: 'rf', expiresAt, connectionId}));
  const setCalendar = (who: User, token: string) => db.query("UPDATE nh_documents SET data=jsonb_set(data,'{token}',to_jsonb($2::text)) WHERE kind='personal-connectors' AND id=$1", [who.id + ':calendar', token]);
  const add = async (n: number, order = n) => {
    const who = user(n);
    users.set(who.id, who);
    boxes[n] = [];
    const {registry, account} = upsertAccount({accounts: []}, {subject: 'sub' + n, email: `box${n}@example.invalid`});
    await db.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','access',$1,$2)", [who.id, JSON.stringify({email: who.email, scope: 'personal', status: 'approved'})]);
    await db.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','personal-connectors',$1,$2)", [who.id + ':calendar', JSON.stringify({ownerId: who.id, app, token: calendarToken()})]);
    await db.query("INSERT INTO nh_documents(workspace,kind,id,data,updated) VALUES('live','personal-mail-inbox',$1,$2,now()-interval '1 day'+$3*interval '1 second')", [who.id + ':accounts', JSON.stringify({
      ownerId: who.id, ownerEmail: who.email, accounts: registry.accounts,
      secrets: {[account.id]: seal(JSON.stringify({accessToken: 'gm-' + n, refreshToken: 'rf', expiresAt: Date.now() + 3_600_000, appHash: hash(app)}))},
      rules: {[account.id]: {enabled: true, activatedAt: new Date(base - 1_000).toISOString(), senders: ['@partner.invalid'], calendarId: 'primary', timeZone: 'Asia/Seoul', durationMinutes: 60}}}), order]);
    return {...who, account: account.id};
  };
  const call = async (handler: (req: NextRequest) => Promise<Response>, path: string, who: User, payload?: Record<string, unknown>) => {
    const response = await handler(new NextRequest(origin + path, {method: payload ? 'POST' : 'GET',
      headers: {Origin: origin, Cookie: 'nh_access=' + who.id, 'X-Personal-Account': who.id, ...(payload ? {'Content-Type': 'application/json'} : {})}, ...(payload ? {body: JSON.stringify(payload)} : {})}));
    return {status: response.status, body: await response.json() as Record<string, any>};
  };
  return {db, boxes, google, add, calendarToken, setCalendar,
    approvals: async (who: User) => (await call(connectors, '/api/personal/connectors?view=calendar-approvals', who)).body.approvals as Record<string, any>[],
    links: async (who: User) => (await call(connectors, '/api/personal/connectors?view=calendar-links', who)).body.links as Record<string, any>[],
    approve: (who: User, proposalId: string, more = {}) => call(connectorWrite, '/api/personal/connectors', who, {provider: 'calendar', action: 'approve', proposalId, ...more}),
    propose: (who: User, taskId: string, date: string) => call(connectorWrite, '/api/personal/connectors', who, {provider: 'calendar', action: 'propose', taskId, date}),
    inbox: async (who: User) => (await call(inboxGet, '/api/personal/mail-inbox?view=accounts', who)).body,
    saveRule: (who: User, payload: Record<string, unknown>) => call(inboxWrite, '/api/personal/mail-inbox', who, {action: 'save-rule', ...payload}),
    rule: async (who: User & {account: string}) => (await db.query<{rule: Record<string, any>}>("SELECT data->'rules'->$2 AS rule FROM nh_documents WHERE kind='personal-mail-inbox' AND id=$1", [who.id + ':accounts', who.account])).rows[0].rule,
    documents: async (kind: string, who: User) => (await db.query<{id: string; data: Record<string, any>}>("SELECT id,data FROM nh_documents WHERE kind=$1 AND data->>'ownerId'=$2 ORDER BY id", [kind, who.id])).rows};
}

const day = (offset: number) => new Date(Date.now() + 9 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const minutes = (n: number) => () => Date.now() + n * 60_000;

test('캘린더 일시 오류는 같은 이벤트 ID로 간격·횟수를 지켜 다시 시도하고, 권한 거부는 자동으로 되살리지 않는다', () => world(async w => {
  const who = await w.add(1), {google} = w;
  const modes: [string, Post][] = [['429', 429], ['5xx', 503], ['lost', 'lost'], ['rate', {status: 403, reason: 'rateLimitExceeded'}], ['denied', {status: 403, reason: 'forbidden'}], ['plain403', 403]];
  for (const [index, [name, mode]] of modes.entries()) {
    google.post = mode;
    w.boxes[1].push({id: 'm-' + name, at: base + index, subject: '회의 ' + name, snippet: `${day(30 + index)} 10:00`});
    assert.equal((await runPersonalMailRules()).failed, 1, name);
  }
  const state = async (name: string) => (await w.approvals(who)).find(row => row.title === '회의 ' + name)!;
  assert.equal((await state('429')).failure.code, 'unreachable');
  assert.equal((await state('5xx')).failure.code, 'not-created');
  assert.equal((await state('rate')).failure.code, 'unreachable');
  assert.equal((await state('denied')).failure.code, 'permission');
  assert.ok(Date.parse((await state('429')).failure.autoRetryAt) > Date.now());
  assert.equal((await state('denied')).failure.autoRetryAt, undefined);
  google.post = 'ok';
  let posts = google.posts;
  await runPersonalMailRules();
  assert.equal(google.posts, posts, '간격이 지나기 전에는 다시 보내지 않는다');
  const recovered = await runPersonalMailRules({now: minutes(6)});
  assert.equal(recovered.created, 4);
  assert.equal(recovered.failed, 0);
  assert.equal(google.events.size, 4);
  for (const name of ['429', '5xx', 'lost', 'rate']) assert.equal((await state(name)).state, 'registered', name);
  await runPersonalMailRules({now: minutes(600)});
  assert.equal(google.events.size, 4, '권한 거부는 시간이 지나도 자동으로 만들지 않는다');
  assert.equal((await state('denied')).state, 'failed');
  // 할 일이 없는 메일 규칙 일정도 사용자가 다시 시도할 수 있고, 연결을 다시 한 뒤에도 가능하다.
  assert.equal((await w.approve(who, (await state('denied')).id)).body.state, 'registered');
  await w.setCalendar(who, w.calendarToken(undefined, 'conn-2'));
  assert.equal((await w.approve(who, (await state('plain403')).id)).body.state, 'registered');
  assert.equal(google.events.size, 6);
  assert.equal((await w.documents('personal-item', who)).length, 6, '누리원 일정도 하나씩만 생긴다');
}));

test('결과를 모르는 등록은 먼저 조회해 이미 있으면 새로 만들지 않고, 계속 실패하면 다섯 번에서 멈춘다', () => world(async w => {
  const who = await w.add(1), {google} = w;
  google.post = 'created-lost';
  w.boxes[1].push({id: 'm1', at: base, subject: '회의', snippet: `${day(30)} 10:00`});
  assert.equal((await runPersonalMailRules()).failed, 1);
  assert.equal((await w.approvals(who))[0].state, 'uncertain');
  google.get = 'limited';
  assert.equal((await runPersonalMailRules({now: minutes(6)})).failed, 1);
  assert.equal((await w.approvals(who))[0].state, 'uncertain', '조회하지 못하면 결과를 단정하지 않는다');
  google.get = 'ok'; google.post = 'ok';
  const both = await Promise.all([runPersonalMailRules({now: minutes(60)}), runPersonalMailRules({now: minutes(60)})]);
  assert.equal(both[0].created + both[1].created, 1);
  assert.equal(google.posts, 1);
  const [found] = await w.approvals(who);
  assert.deepEqual([found.state, found.receipt.via], ['registered', 'found']);
  google.post = 429;
  w.boxes[1].push({id: 'm2', at: base + 1, subject: '다른 회의', snippet: `${day(40)} 10:00`});
  for (let i = 0; i < 9; i++) await runPersonalMailRules({now: minutes(i * 300)});
  assert.equal(google.posts, 6, '같은 일정은 다섯 번까지만 보낸다');
  // Google에서 지운 일정은 되살리지 않는다.
  google.post = 'created-lost';
  w.boxes[1].push({id: 'm3', at: base + 2, subject: '지울 회의', snippet: `${day(41)} 10:00`});
  await runPersonalMailRules();
  google.get = 'ok'; google.post = 'ok';
  for (const event of google.events.values()) if (event.summary === '지울 회의') event.status = 'cancelled';
  await runPersonalMailRules({now: minutes(6)});
  assert.equal((await w.approvals(who)).find(row => row.title === '지울 회의')!.failure.code, 'cancelled');
}));

test('30통이 넘거나 읽지 못한 메일이 있으면 이어 읽어 끝까지 처리하고 그 전에는 위치를 올리지 않는다', () => world(async w => {
  const who = await w.add(1), {google} = w;
  for (let i = 0; i < 45; i++) w.boxes[1].push({id: 'b' + i, at: base + i * 1_800_000, subject: '예약 ' + i, snippet: `${day(30 + Math.floor(i / 10))} ${String(9 + i % 10).padStart(2, '0')}:00`});
  google.listFail = 3;
  assert.equal((await runPersonalMailRules()).failed, 1, '목록이 끊기면 실패로 센다');
  assert.equal((await w.rule(who)).watermark, undefined);
  assert.equal(google.events.size, 0, '목록을 끝까지 모으기 전에는 최신 메일부터 등록하지 않는다');
  const second = await runPersonalMailRules();
  assert.deepEqual([second.created, second.pending], [30, 1]);
  assert.equal((await w.rule(who)).watermark, undefined);
  assert.ok([...google.events.values()].some(event => event.summary === '예약 0'), '오래된 메일부터 처리한다');
  google.unread.add('b40');
  const third = await runPersonalMailRules();
  assert.deepEqual([third.created, third.failed, third.pending], [14, 1, 1]);
  assert.equal((await w.rule(who)).watermark, undefined, '읽지 못한 메일이 남아 있으면 올리지 않는다');
  w.boxes[1].push({id: 'new', at: base + 46 * 1_800_000, subject: '새 예약', snippet: `${day(40)} 10:00`});
  assert.equal((await runPersonalMailRules()).created, 1, '한 통이 막혀도 새 메일은 계속 처리한다');
  google.unread.clear();
  const last = await runPersonalMailRules();
  assert.deepEqual([last.created, last.pending], [1, 0]);
  assert.equal(google.events.size, 46);
  const rule = await w.rule(who);
  assert.equal(rule.scan, undefined);
  assert.equal(Date.parse(rule.watermark), base + 46 * 1_800_000);
  // 끝내 읽지 못하는 메일은 다섯 번 뒤 확인 목록에 남기고 넘어간다.
  google.unread.add('dead');
  w.boxes[1].push({id: 'dead', at: base + 47 * 1_800_000, subject: 'x', snippet: 'x'});
  for (let i = 0; i < 6; i++) await runPersonalMailRules();
  assert.equal(google.reads.filter(id => id === 'dead').length >= 5, true);
  const [review] = (await w.inbox(who)).reviews;
  assert.deepEqual([review.messageId, review.reason], ['dead', 'unreadable']);
  assert.match(review.link, /authuser=box1%40example\.invalid#all\/dead$/);
}));

test('한 사용자가 시간을 독점하지 않고, 건너뛴 사용자가 다른 사용자의 차례를 막지 않는다', () => world(async w => {
  const [a, b, c] = [await w.add(1), await w.add(2), await w.add(3)];
  for (let i = 0; i < 30; i++) w.boxes[1].push({id: 'a' + i, at: base + i, subject: '예약 ' + i, snippet: `${day(30)} ${String(i % 24).padStart(2, '0')}:${i < 24 ? '00' : '30'}`});
  w.boxes[2].push({id: 'b1', at: base, subject: '회의', snippet: `${day(30)} 10:00`});
  w.boxes[3].push({id: 'c1', at: base, subject: '회의', snippet: `${day(30)} 10:00`});
  // 가짜 시계: 시각을 물을 때마다 1초가 흐른다.
  let time = 0;
  const first = await runPersonalMailRules({budgetMs: 60_000, clock: () => time += 1_000});
  assert.ok(first.pending >= 1);
  assert.equal((await w.approvals(b)).length, 1, '앞 사용자의 메일이 많아도 다음 사용자를 처리한다');
  assert.equal((await w.approvals(c)).length, 1);
  assert.ok((await w.approvals(a)).length < 20);
  for (let i = 0; i < 4; i++) await runPersonalMailRules();
  assert.equal((await w.documents('personal-calendar-approval', a)).length, 30);
  // 항상 건너뛰는 사용자가 있어도 ownerLimit 안에서 순환한다.
  w.boxes[3].push({id: 'c2', at: base + 9, subject: '두 번째', snippet: `${day(31)} 10:00`});
  const canRun = async (owner: string) => owner === c.id;
  let created = 0;
  for (let i = 0; i < 3; i++) {
    // PGlite의 시계는 밀리초 단위라 같은 순간의 갱신은 순서를 가릴 수 없다.
    await new Promise(resolve => setTimeout(resolve, 3));
    created += (await runPersonalMailRules({canRun, ownerLimit: 1})).created;
  }
  assert.equal(created, 1);
}));

test('변경·취소 메일은 새 일정을 만들지 않고 기존 일정과 함께 확인 목록으로 보낸다', () => world(async w => {
  const who = await w.add(1), {google} = w;
  w.boxes[1].push({id: 'c1', at: base, subject: '미팅 예약 확정', snippet: `${day(30)} 10:00`, thread: 'T'},
    {id: 'c2', at: base + 1, subject: '미팅 시간 변경 안내', snippet: `${day(31)} 15:00 으로 변경되었습니다`},
    {id: 'c3', at: base + 2, subject: '알림', from: 'other@partner.invalid', snippet: `${day(31)} 15:00 미팅이 취소되었습니다`, thread: 'T'},
    {id: 'c4', at: base + 3, subject: 'Re: 미팅 예약 확정', snippet: `${day(30)} 10:00 에 뵙겠습니다`, thread: 'T'},
    {id: 'c5', at: base + 4, subject: '숙소 예약 확정', snippet: `${day(33)} 15:00 확정. 취소/환불 규정: 전날까지`},
    {id: 'c6', at: base + 5, subject: '별도 회의', snippet: `${day(34)} 15:00`},
    {id: 'c7', at: base + 6, subject: '위조', froms: ['pm@partner.invalid', 'x@evil.invalid'], snippet: `${day(35)} 15:00`},
    {id: 'c8', at: base + 7, subject: '위조', from: '"담당 <pm@partner.invalid>" <x@evil.invalid>', snippet: `${day(35)} 15:00`});
  const totals = await runPersonalMailRules();
  assert.deepEqual([...google.events.values()].map(event => event.summary), ['미팅 예약 확정', '별도 회의']);
  assert.deepEqual([totals.created, totals.existing, totals.review], [2, 1, 4]);
  const reviews = Object.fromEntries((await w.inbox(who)).reviews.map((row: any) => [row.messageId, row]));
  assert.deepEqual(Object.fromEntries(Object.entries(reviews).map(([id, row]: [string, any]) => [id, row.reason])), {c2: 'changed', c3: 'cancelled', c5: 'cancel-policy', c7: 'sender-unclear'});
  assert.equal(reviews.c2.existing.title, '미팅 예약 확정');
  assert.equal(reviews.c2.existing.registered, true);
  assert.match(reviews.c2.existing.link, /google\.com\/calendar/);
  assert.equal(Date.parse(reviews.c2.existing.start), Date.parse(day(30) + 'T10:00:00+09:00'));
  assert.match(reviews.c2.link, /#all\/c2$/);
  await runPersonalMailRules();
  assert.equal(google.events.size, 2);
  // 아직 재시도 중이던 일정에 변경 메일이 오면 예전 시각으로 자동 등록하지 않는다.
  google.post = 429;
  w.boxes[1].push({id: 'd1', at: base + 10, subject: '점검 예약', snippet: `${day(36)} 10:00`, thread: 'D'});
  await runPersonalMailRules();
  google.post = 'ok';
  w.boxes[1].push({id: 'd2', at: base + 11, subject: '점검 변경', snippet: `${day(37)} 10:00`, thread: 'D'});
  await runPersonalMailRules();
  await runPersonalMailRules({now: minutes(60)});
  assert.equal(google.events.size, 2);
}));

test('Google이 DMARC 실패로 판정한 메일은 확인 목록으로 보내고, 다른 곳이 쓴 인증 결과는 믿지 않는다', () => world(async w => {
  const who = await w.add(1), {google} = w;
  const fail = 'mx.google.com;\r\n       spf=pass (google.com: domain of x@evil.invalid designates 192.0.2.1 as permitted sender) smtp.mailfrom=x@evil.invalid;\r\n       dmarc=fail (p=NONE sp=NONE dis=NONE) header.from=partner.invalid';
  const pass = fail.replace('dmarc=fail', 'dmarc=pass'), none = 'mx.google.com; spf=pass smtp.mailfrom=x@partner.invalid';
  const cases: [string, string[] | undefined, boolean][] = [
    ['fail', [fail], false], ['fail-over-forged-pass', [fail, pass], false], ['fail-upper', [fail.replace('dmarc=fail', 'DMARC = FAIL')], false],
    ['pass', [pass], true], ['missing', undefined, true], ['no-dmarc', [none], true], ['none', [none + '; dmarc=none header.from=partner.invalid'], true],
    ['forged-below', [pass, fail], true], ['other-server', ['mx.evil.invalid; dmarc=fail header.from=partner.invalid', fail], true],
    ['lookalike', [fail.replace('mx.google.com;', 'mx.google.com.evil.invalid;')], true],
  ];
  for (const [index, [id, auth]] of cases.entries()) w.boxes[1].push({id, at: base + index, subject: '회의 ' + id, snippet: `${day(30 + index)} 10:00`, auth});
  // 실패한 메일의 취소 안내로 기존 일정을 건드리거나 보여 주지 않는다.
  w.boxes[1].push({id: 'fake-cancel', at: base + 50, subject: '회의 pass', snippet: `${day(33)} 10:00 회의가 취소되었습니다`, thread: 't-pass', auth: [fail]});
  await runPersonalMailRules();
  assert.deepEqual([...google.events.values()].map(event => event.summary).sort(), cases.filter(row => row[2]).map(row => '회의 ' + row[0]).sort());
  const reviews = (await w.inbox(who)).reviews as Record<string, any>[];
  assert.deepEqual(reviews.map(row => row.messageId).sort(), ['fail', 'fail-over-forged-pass', 'fail-upper', 'fake-cancel']);
  assert.ok(reviews.every(row => row.reason === 'sender-unverified' && !row.existing));
}));

// 배포 전 문서: 메일 정보(proposal.mail)와 다음 시도 시각이 없다.
async function stored(w: Awaited<ReturnType<typeof build>>, who: User & {account: string}, n: number, {title = '일정 ' + n, state = 'failed', code = 'unreachable', connectionId = 'conn-1', legacy = false} = {}) {
  const id = '2d8af025-86e5-4ef0-8fc5-0000000000' + String(n).padStart(2, '0'), at = new Date(base).toISOString();
  await w.db.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','personal-calendar-approval',$1,$2)", [who.id + ':' + id, JSON.stringify({ownerId: who.id, createdAt: at, approvedAt: at, attempts: 1, state,
    ...(state === 'registered' ? {receipt: {eventId: 'abcde' + n, link: null, confirmedAt: at, via: 'created'}} : {failure: {at, code}}),
    proposal: {id, taskId: 'mail-rule:x' + n, taskVersion: 0, title, start: day(30) + 'T01:00:00.000Z', end: day(30) + 'T02:00:00.000Z', connectionId, expiresAt: Date.parse(day(30)), eventId: 'abcde' + String(n).padStart(4, '0'), origin: 'mail-rule',
      source: {kind: 'gmail', label: 'Gmail 자동 등록 · box', contact: 'pm@partner.invalid'},
      ...(legacy ? {} : {mail: {accountId: who.account, messageId: 'x' + n, threadId: 'tx' + n, from: 'pm@partner.invalid', subject: title}})}})]);
  return id;
}

test('배포 전에 실패한 일정은 자동으로 되살리지 않고 수동 재시도만 받는다', () => world(async w => {
  const who = await w.add(1), {google} = w;
  const id = await stored(w, who, 1, {title: '미팅 예약', legacy: true});
  await stored(w, who, 2, {title: '결과 모름', state: 'uncertain', code: 'unconfirmed', legacy: true});
  await stored(w, who, 3, {title: '미팅 예약 변경', state: 'registered', legacy: true});
  for (const at of [0, 600, 3000]) assert.equal((await runPersonalMailRules({now: minutes(at)})).created, 0);
  assert.deepEqual([google.posts, google.gets], [0, 0]);
  // 수동 재시도가 다시 일시 오류여도 자동 재시도 대상이 되지 않는다.
  google.post = 429;
  await w.approve(who, id);
  assert.equal((await w.approvals(who)).find(row => row.id === id)!.failure.autoRetryAt, undefined);
  google.post = 'ok';
  await runPersonalMailRules({now: minutes(3000)});
  assert.equal(google.events.size, 0);
  assert.equal((await w.approve(who, id)).body.state, 'registered');
}));

test('이전 연결의 결과 모름 기록이 쌓여도 정상 재시도가 밀리지 않고, 할 일이 없으면 토큰을 갱신하지 않는다', () => world(async w => {
  const who = await w.add(1), {google} = w;
  for (let i = 1; i <= 7; i++) await stored(w, who, i, {state: 'uncertain', code: 'unconfirmed', connectionId: 'old'});
  // 토큰을 갱신하면 만료로 바뀌므로 갱신하지 않았음을 확인할 수 있다.
  await w.setCalendar(who, w.calendarToken(Date.now() - 1));
  google.refresh = 'invalid_grant';
  assert.equal((await runPersonalMailRules()).failed, 0);
  assert.deepEqual(await calendarConnectionStatus(who.id), {connected: true, expired: false});
  await w.setCalendar(who, w.calendarToken());
  await stored(w, who, 8, {title: '정상 재시도'});
  await stored(w, who, 9, {title: '이전 연결의 확인된 실패', connectionId: 'old'});
  await stored(w, who, 10, {title: '지금 연결의 결과 모름', state: 'uncertain', code: 'unconfirmed'});
  assert.equal((await runPersonalMailRules()).created, 3);
  assert.deepEqual([...google.events.values()].map(event => event.summary).sort(), ['이전 연결의 확인된 실패', '정상 재시도', '지금 연결의 결과 모름']);
}));

test('제목만 같은 확정 메일은 별개 일정으로 등록하고 앞 일정의 재시도를 멈추지 않는다', () => world(async w => {
  const who = await w.add(1), {google} = w, subject = '예약이 확정되었습니다';
  google.post = 503;
  w.boxes[1].push({id: 'a', at: base, subject, snippet: `${day(30)} 10:00`});
  await runPersonalMailRules();
  google.post = 'ok';
  w.boxes[1].push({id: 'b', at: base + 1, subject, snippet: `${day(40)} 15:00`}, {id: 'c', at: base + 2, subject, snippet: `회의실 B ${day(40)} 15:00`});
  assert.equal((await runPersonalMailRules()).created, 2, '같은 시각이어도 버리지 않는다');
  assert.equal((await runPersonalMailRules({now: minutes(600)})).created, 1);
  assert.equal(google.events.size, 3);
  assert.deepEqual((await w.inbox(who)).reviews, []);
}));

test('제목만으로 묶인 변경 메일은 후보가 하나일 때만 재시도를 멈추고, 여럿이면 확인 목록에만 남긴다', () => world(async w => {
  const who = await w.add(1), {google} = w;
  google.post = 503;
  w.boxes[1].push({id: 'a', at: base, subject: '상담 예약', snippet: `${day(30)} 10:00`}, {id: 'b', at: base + 1, subject: '상담 예약', snippet: `${day(31)} 10:00`},
    {id: 'c', at: base + 2, subject: '점검 예약', snippet: `${day(32)} 10:00`});
  await runPersonalMailRules();
  google.post = 'ok';
  w.boxes[1].push({id: 'a2', at: base + 3, subject: '상담 예약 변경', snippet: `${day(33)} 10:00`}, {id: 'c2', at: base + 4, subject: '점검 예약 변경', snippet: `${day(32)} 10:00`});
  assert.equal((await runPersonalMailRules()).created, 0);
  const reviews = Object.fromEntries((await w.inbox(who)).reviews.map((row: any) => [row.messageId, row]));
  assert.deepEqual([reviews.a2.reason, reviews.a2.existing], ['changed', null]);
  assert.deepEqual([reviews.c2.reason, reviews.c2.existing.title], ['changed', '점검 예약'], '제목만 같으면 같은 시각이어도 확인받는다');
  await runPersonalMailRules({now: minutes(600)});
  assert.deepEqual([...google.events.values()].map(event => event.summary), ['상담 예약', '상담 예약']);
}));

test('캘린더 연결 만료를 저장·표시하고 재연결하면 풀며, 일시 오류는 만료로 보지 않는다', () => world(async w => {
  const who = await w.add(1), {google} = w;
  w.boxes[1].push({id: 'm1', at: base, subject: '회의', snippet: `${day(30)} 10:00`});
  await w.setCalendar(who, w.calendarToken(Date.now() - 1));
  google.refresh = 'down';
  assert.equal((await runPersonalMailRules()).failed, 1);
  assert.deepEqual(await calendarConnectionStatus(who.id), {connected: true, expired: false});
  google.refresh = 'invalid_grant';
  assert.equal((await runPersonalMailRules()).failed, 1);
  assert.deepEqual(await calendarConnectionStatus(who.id), {connected: false, expired: true});
  const view = await w.inbox(who);
  assert.deepEqual([view.calendarConnected, view.calendarExpired], [false, true]);
  const reads = google.reads.length, idle = await runPersonalMailRules();
  assert.deepEqual([idle.skipped, idle.expired, google.reads.length], [1, 1, reads]);
  assert.equal((await w.saveRule(who, {accountId: who.account, enabled: true, sender: '@partner.invalid'})).status, 412);
  assert.equal((await w.rule(who)).watermark, undefined, '등록하지 못한 메일은 위치를 넘기지 않는다');
  // 새 토큰 저장은 만료 표시를 지운다(콜백이 쓰는 setToken과 같은 결과).
  await w.db.query("UPDATE nh_documents SET data=jsonb_set(data - 'expiredAt','{token}',to_jsonb($2::text)) WHERE kind='personal-connectors' AND id=$1", [who.id + ':calendar', w.calendarToken()]);
  assert.equal((await runPersonalMailRules()).created, 1, '재연결하면 밀린 메일부터 이어서 등록한다');
}));

test('일정 승인은 DB 연결을 놓고 Google을 부르며, 겹친 승인·멈춘 승인에도 일정은 하나다', () => world(async w => {
  const who = await w.add(1), {google} = w;
  const task = async (n: number) => {
    const id = '3d8af025-86e5-4ef0-8fc5-075f6a3703' + String(n).padStart(2, '0');
    await w.db.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','personal-item',$1,$2)", [who.id + ':' + id,
      JSON.stringify({ownerId: who.id, kind: 'task', title: '할 일 ' + n, detail: '', dueOn: null, dueTime: null, done: false, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()})]);
    return id;
  };
  const doc = async (id: string) => (await w.documents('personal-calendar-approval', who)).find(row => row.id.endsWith(id))!.data;
  const propose = async (id: string) => (await w.propose(who, id, day(1))).body.proposal.id as string;
  const [one, two] = [await propose(await task(1)), await propose(await task(2))];
  google.delay = 60;
  const results = await Promise.all([w.approve(who, one), w.approve(who, one), w.approve(who, two)]);
  assert.equal(google.heldCalls, 0, '외부 호출 중에는 연결을 잡지 않는다');
  assert.equal(google.posts, 2);
  assert.deepEqual(results.map(row => row.body.state), ['registered', 'registered', 'registered']);
  assert.equal(new Set(results.slice(0, 2).map(row => row.body.receipt.confirmedAt)).size, 1);
  assert.equal((await doc(one)).claim, undefined);
  // 첫 승인이 검증에서 막히면 제안을 그대로 둔다.
  const blocked = await propose(await task(3)), before = await doc(blocked);
  google.busy = [{start: before.proposal.start, end: before.proposal.end}];
  assert.equal((await w.approve(who, blocked)).status, 409);
  google.busy = [];
  assert.deepEqual(await doc(blocked), before);
  // Google을 부르는 동안 연결이 바뀌면 만들지 않는다.
  const posts = google.posts;
  google.delay = 150;
  const moving = w.approve(who, blocked);
  await new Promise(resolve => setTimeout(resolve, 60));
  await w.setCalendar(who, w.calendarToken(undefined, 'conn-9'));
  assert.equal((await moving).status, 409);
  assert.equal(google.posts, posts);
  await w.setCalendar(who, w.calendarToken());
  google.delay = 0;
  // 선점한 채 멈춘 실행: 선점 시간이 지나면 ‘결과 모름’으로 이어서 조회한다.
  const stuck = await doc(blocked);
  await w.db.query("UPDATE nh_documents SET data=$2 WHERE id=$1", [who.id + ':' + blocked, JSON.stringify({...stuck, state: 'uncertain', failure: {at: new Date().toISOString(), code: 'unconfirmed'}, claim: {id: 'dead', until: Date.now() - 1}})]);
  assert.equal((await w.approvals(who)).find(row => row.id === blocked)!.state, 'uncertain');
  assert.equal((await w.approve(who, blocked)).body.state, 'registered');
  assert.equal(google.events.size, 3);
  // 화면·구독 달력이 쓰는 연결 정보.
  const links = await w.links(who), items = (await w.documents('personal-item', who)).filter(row => row.data.kind === 'schedule').map(row => row.id.slice(who.id.length + 1));
  assert.deepEqual(links.map(row => row.itemId).sort(), items.sort());
  assert.equal((await w.approvals(who))[0].itemId, links[0].itemId);
}));

test('잘리는 자리에 이모지가 걸린 메일도 저장되고, 뒤에 온 메일까지 처리한다', () => world(async w => {
  const who = await w.add(1), {google} = w;
  w.boxes[1].push(
    {id: 'title', at: base, subject: '가'.repeat(119) + '📅 회의', snippet: `${day(30)} 10:00`},
    {id: 'review', at: base + 1, subject: '나'.repeat(149) + '📅 회의', from: '다'.repeat(198) + '📅 <pm@partner.invalid>', snippet: '시간은 다시 알려 드립니다'},
    {id: 'after', at: base + 2, subject: '다음 회의', snippet: `${day(31)} 10:00`});
  const run = await runPersonalMailRules();
  assert.deepEqual([run.created, run.review, run.failed, run.pending], [2, 1, 0, 0]);
  assert.deepEqual([...google.events.values()].map(event => event.summary), ['가'.repeat(119), '다음 회의']);
  assert.equal(Date.parse((await w.rule(who)).watermark), base + 2);
}));

test('캘린더 토큰을 동시에 갱신해도 같은 연결이면 승인이 거절되지 않는다', () => world(async w => {
  const who = await w.add(1), {google} = w;
  const ids: string[] = [];
  for (const n of [1, 2]) {
    const id = '3d8af025-86e5-4ef0-8fc5-075f6a37040' + n;
    await w.db.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','personal-item',$1,$2)", [who.id + ':' + id,
      JSON.stringify({ownerId: who.id, kind: 'task', title: '할 일 ' + n, detail: '', dueOn: null, dueTime: null, done: false, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()})]);
    ids.push((await w.propose(who, id, day(1))).body.proposal.id);
  }
  await w.setCalendar(who, w.calendarToken(Date.now() - 1));
  google.delay = 40;
  const results = await Promise.all(ids.map(id => w.approve(who, id)));
  assert.deepEqual(results.map(row => [row.status, row.body.state]), [[200, 'registered'], [200, 'registered']]);
  // 갱신하는 동안 다른 계정으로 다시 연결했으면 예전 토큰을 쓰지 않는다.
  await w.setCalendar(who, w.calendarToken(Date.now() - 1));
  const moving = w.propose(who, '3d8af025-86e5-4ef0-8fc5-075f6a370401', day(2));
  await new Promise(resolve => setTimeout(resolve, 20));
  await w.setCalendar(who, w.calendarToken(undefined, 'conn-2'));
  assert.equal((await moving).status, 409);
}));

test('Google 앱을 다시 저장해 못 쓰게 된 받은편지함 계정은 재연결 필요로 표시한다', () => world(async w => {
  const who = await w.add(1), {google} = w;
  w.boxes[1].push({id: 'm1', at: base, subject: '회의', snippet: `${day(30)} 10:00`});
  await w.db.query("UPDATE nh_documents SET data=jsonb_set(data,'{app}',to_jsonb($2::text)) WHERE kind='personal-connectors' AND id=$1",
    [who.id + ':calendar', seal(JSON.stringify({clientId: 'other.apps.googleusercontent.com', clientSecret: 'fixture'}))]);
  assert.equal((await runPersonalMailRules()).failed, 1);
  assert.equal(google.reads.length, 0);
  assert.equal((await w.inbox(who)).accounts[0].status, 'expired');
  assert.equal((await runPersonalMailRules()).failed, 0, '다시 연결할 때까지 매번 실패로 세지 않는다');
}));

test('확인이 필요한 일정 등록은 새 등록이 많아도 목록 앞에 남는다', () => world(async w => {
  const who = await w.add(1), {google} = w;
  google.post = 'created-lost';
  w.boxes[1].push({id: 'm0', at: base, subject: '확인할 회의', snippet: `${day(60)} 10:00`});
  await runPersonalMailRules();
  google.get = 'ok'; google.post = 'ok';
  for (let i = 0; i < 22; i++) w.boxes[1].push({id: 'n' + i, at: base + 1 + i, subject: '새 회의 ' + i, snippet: `${day(30 + i)} 10:00`});
  await runPersonalMailRules();
  const list = await w.approvals(who);
  assert.deepEqual([list[0].title, list[0].state], ['확인할 회의', 'uncertain']);
}));
