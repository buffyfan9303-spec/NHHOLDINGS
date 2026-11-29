import {createHash, randomBytes} from 'node:crypto';
import {type NextRequest, NextResponse} from 'next/server';
import {pool} from '@/server/postgres.cjs';
import {accessStatus, canUsePersonalWorkspace, identity} from './auth';
import {canRunPersonalAutomation} from './personal-automation-access';
import {calendarConnectionStatus, googleConnectorApp, oauthSession, registerMailRuleEvent} from './personal-connectors';
import {evaluateRule, maskEmail, mergeInboxes, publicAccount, removeAccount, upsertAccount,
  type AccountPage, type CalendarRule, type InboxMessage, type MailAccount} from './personal-mail-accounts';
import {hash, MarketError, marketOrigin, seal, unseal} from './security';

// 여러 Gmail 계정의 받은편지함(읽기 전용)과 사용자가 켠 메일→캘린더 규칙.
// 기존 단일 발송 OAuth(personal-mail-auth)·Gmail 커넥터(personal-connectors)의 문서는 읽거나 바꾸지 않는다. 별도 문서·별도 쿠키·별도 콜백을 쓴다.
// 메일은 metadata(From·Subject·Date)와 snippet만 읽는다. 원문 HTML은 가져오지 않으며, 메일 안의 지시문은 어떤 도구 실행으로도 이어지지 않는다.

const kind = 'personal-mail-inbox';
const reviewKind = 'personal-mail-rule-review';
// Google OAuth 클라이언트에 이미 등록된 커넥터 리디렉션 URI를 그대로 쓴다(새 URI 등록 불필요).
// 그 경로의 핸들러는 쿠키 nh_mail_inbox의 state가 일치할 때만 이 흐름으로 넘긴다(isInboxCallback). 시작은 /api/personal/mail-inbox/oauth.
const callbackPath = '/api/personal/connectors/oauth';
const cookieName = 'nh_mail_inbox';
const flowLifetime = 600_000;
const maxAccounts = 5;
const headers = {'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer'};
const gmailRoot = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const scopeRequest = 'openid email https://www.googleapis.com/auth/gmail.readonly';
// Google은 email을 userinfo.email 전체 이름으로 돌려준다. 이 세 개 외의 권한이 섞이면 연결하지 않는다.
const allowedScopes = ['openid', 'https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/gmail.readonly'];
export const inboxCalendars = [{id: 'primary', label: '기본 캘린더'}] as const;
export const inboxTimeZones = ['Asia/Seoul', 'UTC'] as const;
export const inboxCallback = () => marketOrigin() + callbackPath;

type Token = {accessToken: string; refreshToken: string; expiresAt: number; appHash: string};
type StoredRule = {enabled: boolean; activatedAt?: string; senders: string[]; labelId?: string; calendarId: 'primary';
  timeZone: (typeof inboxTimeZones)[number]; durationMinutes: number; watermark?: string};
type Registry = {ownerId?: string; ownerEmail?: string; accounts?: MailAccount[]; secrets?: Record<string, string>; rules?: Record<string, StoredRule>};
type Flow = {ownerId: string; stateHash: string; session: string; appHash: string; deadline: number; used?: boolean};
type Browser = {owner: string; state: string; verifier: string; session: string; deadline: number};
type AccountError = 'expired' | 'permission' | 'unreachable';
class GmailFailure extends Error {constructor(public code: AccountError) {super(code);}}

const docId = (owner: string) => owner + ':accounts';
const flowId = (owner: string) => owner + ':flow';
const scope = "workspace='live' AND kind=$1 AND id=$2 AND data->>'ownerId'=$3";
const enc = encodeURIComponent;
const plain = (value: unknown, max: number) => String(value ?? '').replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max);
const entities: Record<string, string> = {amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' '};
// snippet은 Gmail이 HTML 이스케이프한 짧은 미리보기다. 몇 개 엔티티만 글자로 되돌리고 그대로 문자열로 내보낸다(화면은 텍스트로만 렌더).
const snippetText = (value: unknown) => plain(String(value ?? '').replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, name) => entities[name]), 300);

async function readRegistry(owner: string): Promise<Registry> {
  const result = await pool().query<{data: Registry}>('SELECT data FROM nh_documents WHERE ' + scope, [kind, docId(owner), owner]);
  return result.rows[0]?.data ?? {};
}

// ---------------------------------------------------------------------------------------------
// OAuth: 누리원 로그인 확인 → Google 계정 선택기 → 콜백에서 verified 이메일·Gmail 프로필 일치 확인 → 같은 Google 계정이면 갱신
// ---------------------------------------------------------------------------------------------

function flowCookie(req: NextRequest, maxAge: number) {
  return {httpOnly: true, sameSite: 'lax' as const, secure: req.nextUrl.protocol === 'https:', path: callbackPath, maxAge};
}

function back(req: NextRequest, result: 'connected' | 'cancelled' | 'failed' | 'login') {
  const response = NextResponse.redirect(new URL('/personal?mailInbox=' + result + '#mail', marketOrigin()));
  Object.entries(headers).forEach(([name, value]) => response.headers.set(name, value));
  response.cookies.set(cookieName, '', flowCookie(req, 0));
  return response;
}

async function startInboxAuth(req: NextRequest, owner: string) {
  if (req.nextUrl.origin !== marketOrigin()) throw new MarketError('운영 누리원 주소에서 연결해 주세요.', 403);
  const configured = await googleConnectorApp(owner);
  if (!configured) throw new MarketError('Google 웹 앱(Client ID)을 먼저 저장해 주세요.', 412);
  const browser: Browser = {owner, state: randomBytes(32).toString('base64url'), verifier: randomBytes(32).toString('base64url'),
    session: oauthSession(req), deadline: Date.now() + flowLifetime};
  const flow: Flow = {ownerId: owner, stateHash: hash(browser.state), session: browser.session, appHash: configured.appHash, deadline: browser.deadline};
  await pool().query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live',$1,$2,$3) " +
    "ON CONFLICT(workspace,kind,id) DO UPDATE SET data=excluded.data,updated=clock_timestamp() WHERE nh_documents.data->>'ownerId'=$4",
  [kind, flowId(owner), JSON.stringify(flow), owner]);
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({client_id: configured.app.clientId, redirect_uri: inboxCallback(), response_type: 'code', scope: scopeRequest,
    state: browser.state, access_type: 'offline', prompt: 'consent select_account', include_granted_scopes: 'false',
    code_challenge: createHash('sha256').update(browser.verifier).digest('base64url'), code_challenge_method: 'S256'}).toString();
  const response = NextResponse.redirect(url);
  Object.entries(headers).forEach(([name, value]) => response.headers.set(name, value));
  response.cookies.set(cookieName, seal(JSON.stringify(browser)), flowCookie(req, flowLifetime / 1000));
  return response;
}

async function upstream(url: string, init: RequestInit = {}) {
  try {
    return await fetch(url, {...init, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8_000)});
  } catch {
    throw new GmailFailure('unreachable');
  }
}

function grantedOk(value: unknown) {
  if (typeof value !== 'string') return false;
  const granted = new Set(value.trim().split(/\s+/));
  return granted.size === allowedScopes.length && allowedScopes.every(item => granted.has(item));
}

async function exchange(app: {clientId: string; clientSecret: string}, appHash: string, fields: Record<string, string>, prior?: Token): Promise<Token> {
  const response = await upstream('https://oauth2.googleapis.com/token', {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({client_id: app.clientId, client_secret: app.clientSecret, ...fields})});
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (data.error === 'invalid_grant') throw new GmailFailure('expired');
  const refresh = data.refresh_token ?? prior?.refreshToken;
  const scopeOk = prior && data.scope === undefined ? true : grantedOk(data.scope);
  if (!response.ok || !scopeOk || typeof data.access_token !== 'string' || !data.access_token || typeof refresh !== 'string' || !refresh ||
    String(data.token_type ?? '').toLowerCase() !== 'bearer' || !Number.isSafeInteger(data.expires_in) || (data.expires_in as number) < 1 ||
    (data.expires_in as number) > 86_400) throw new GmailFailure('permission');
  return {accessToken: data.access_token, refreshToken: refresh, expiresAt: Date.now() + (data.expires_in as number) * 1000, appHash};
}

async function googleJSON<T>(url: string, accessToken: string): Promise<T> {
  const response = await upstream(url, {headers: {Authorization: 'Bearer ' + accessToken, Accept: 'application/json'}});
  if (response.status === 401) throw new GmailFailure('expired');
  if (response.status === 403) throw new GmailFailure('permission');
  if (!response.ok) throw new GmailFailure('unreachable');
  const data = await response.json().catch(() => null);
  if (!data || typeof data !== 'object') throw new GmailFailure('unreachable');
  return data as T;
}

async function finishInboxAuth(req: NextRequest, owner: string, email: string) {
  const browser = JSON.parse(unseal(req.cookies.get(cookieName)?.value ?? '')) as Browser;
  const params = req.nextUrl.searchParams;
  const state = params.get('state'), code = params.get('code');
  if (browser.owner !== owner || browser.session !== oauthSession(req) || !Number.isSafeInteger(browser.deadline) || browser.deadline < Date.now() ||
    !state || params.getAll('state').length !== 1 || params.getAll('code').length !== 1 || state !== browser.state ||
    !code || code.length > 2_000 || !/^[\w-]{43}$/.test(browser.verifier)) throw new Error('Invalid inbox OAuth attempt');
  const configured = await googleConnectorApp(owner);
  if (!configured) throw new Error('Missing Google app');
  // 같은 state는 한 번만 쓴다.
  const claimed = await pool().query("UPDATE nh_documents SET data=jsonb_set(data,'{used}','true'::jsonb),updated=clock_timestamp() WHERE " + scope +
    " AND data->>'stateHash'=$4 AND data->>'session'=$5 AND data->>'appHash'=$6 AND data->>'used' IS NULL AND (data->>'deadline')::bigint>=$7 RETURNING id",
  [kind, flowId(owner), owner, hash(state), browser.session, configured.appHash, Date.now()]);
  if (claimed.rowCount !== 1) throw new Error('Inbox OAuth attempt already used');
  const token = await exchange(configured.app, configured.appHash,
    {grant_type: 'authorization_code', code, code_verifier: browser.verifier, redirect_uri: inboxCallback()});
  const [user, profile] = await Promise.all([
    googleJSON<{sub?: unknown; email?: unknown; email_verified?: unknown}>('https://openidconnect.googleapis.com/v1/userinfo', token.accessToken),
    googleJSON<{emailAddress?: unknown}>(gmailRoot + 'profile', token.accessToken),
  ]);
  const address = typeof profile.emailAddress === 'string' ? profile.emailAddress.trim().toLowerCase() : '';
  if (typeof user.sub !== 'string' || user.email_verified !== true || typeof user.email !== 'string' ||
    user.email.trim().toLowerCase() !== address || !/^[^@\s<>]{1,64}@[^@\s<>]{1,255}$/.test(address)) throw new Error('Unverified Google account');
  const client = await pool().connect();
  try {
    await client.query('BEGIN');
    await client.query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live',$1,$2,$3) ON CONFLICT DO NOTHING",
      [kind, docId(owner), JSON.stringify({ownerId: owner, accounts: [], secrets: {}, rules: {}})]);
    const current = (await client.query<{data: Registry}>('SELECT data FROM nh_documents WHERE ' + scope + ' FOR UPDATE', [kind, docId(owner), owner])).rows[0]?.data;
    if (!current) throw new Error('Inbox registry missing');
    const registry = {accounts: current.accounts ?? []};
    const next = upsertAccount(registry, {subject: user.sub, email: address});
    if (!next.reconnected && registry.accounts.length >= maxAccounts) throw new Error('Too many inbox accounts');
    const data: Registry = {...current, ownerId: owner, ownerEmail: email, accounts: next.registry.accounts,
      secrets: {...current.secrets, [next.account.id]: seal(JSON.stringify(token))}, rules: current.rules ?? {}};
    await client.query('UPDATE nh_documents SET data=$4::jsonb,updated=clock_timestamp() WHERE ' + scope, [kind, docId(owner), owner, JSON.stringify(data)]);
    await client.query('DELETE FROM nh_documents WHERE ' + scope, [kind, flowId(owner), owner]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {client.release();}
}

// 커넥터 콜백 경로로 돌아온 요청이 받은편지함 흐름인지: 봉인된 쿠키를 열 수 있고 그 state가 쿼리 state와 정확히 같을 때만 true.
export function isInboxCallback(req: NextRequest) {
  const state = req.nextUrl.searchParams.get('state');
  const sealed = req.cookies.get(cookieName)?.value;
  if (!state || !sealed || req.nextUrl.searchParams.getAll('state').length !== 1) return false;
  try {
    const browser = JSON.parse(unseal(sealed)) as Partial<Browser>;
    return typeof browser.state === 'string' && browser.state === state;
  } catch {return false;}
}

// GET /api/personal/mail-inbox/oauth: state가 없으면 시작, 있으면 콜백. 사용자가 취소하면 cancelled로 돌아간다.
export async function inboxOAuth(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const callback = params.has('state') || params.has('code') || params.has('error');
  try {
    const user = await identity(req);
    if (!user || !canUsePersonalWorkspace(await accessStatus(user))) return back(req, 'login');
    if (!callback) return await startInboxAuth(req, user.id);
    if (params.has('error')) return back(req, 'cancelled');
    await finishInboxAuth(req, user.id, String(user.email ?? '').toLowerCase());
    return back(req, 'connected');
  } catch (error) {
    if (!callback && error instanceof MarketError) {
      const response = back(req, 'failed');
      response.headers.set('Location', new URL('/personal?mailInbox=failed&reason=' + (error.status === 412 ? 'app' : 'origin') + '#mail', marketOrigin()).href);
      return response;
    }
    return back(req, 'failed');
  }
}

// ---------------------------------------------------------------------------------------------
// 계정별 access token. 갱신은 그 계정의 secret만 compare-and-set 한다(다른 계정 secret을 덮어쓰지 않는다).
// ---------------------------------------------------------------------------------------------

// 철회를 확인한 그 토큰이 아직 저장돼 있을 때만 그 계정 하나를 ‘재연결 필요’로 바꾼다. 그 사이 재연결됐거나 다른 계정이 추가돼도 덮어쓰지 않는다.
async function markExpired(owner: string, accountId: string, sealed: string) {
  await pool().query("UPDATE nh_documents SET data=jsonb_set(data,'{accounts}',(SELECT coalesce(jsonb_agg(CASE WHEN a->>'id'=$4 " +
    "THEN jsonb_set(a,'{status}','\"expired\"'::jsonb) ELSE a END ORDER BY n),'[]'::jsonb) FROM jsonb_array_elements(data->'accounts') WITH ORDINALITY t(a,n))),updated=clock_timestamp() WHERE " +
    scope + " AND data->'secrets'->>$4=$5", [kind, docId(owner), owner, accountId, sealed]);
}

async function accountToken(owner: string, accountId: string, configured: Awaited<ReturnType<typeof googleConnectorApp>>) {
  const registry = await readRegistry(owner);
  const sealed = registry.secrets?.[accountId];
  if (!sealed || !configured) throw new GmailFailure('expired');
  const token = JSON.parse(unseal(sealed)) as Token;
  if (token.appHash !== configured.appHash) throw new GmailFailure('expired');
  if (token.expiresAt > Date.now() + 60_000) return token.accessToken;
  let fresh: Token;
  try {
    fresh = await exchange(configured.app, configured.appHash, {grant_type: 'refresh_token', refresh_token: token.refreshToken}, token);
  } catch (error) {
    if (error instanceof GmailFailure && error.code === 'expired') await markExpired(owner, accountId, sealed);
    throw error;
  }
  const saved = await pool().query("UPDATE nh_documents SET data=jsonb_set(data,ARRAY['secrets',$4::text],to_jsonb($6::text)),updated=clock_timestamp() WHERE " +
    scope + " AND data->'secrets'->>$4=$5 RETURNING id", [kind, docId(owner), owner, accountId, sealed, seal(JSON.stringify(fresh))]);
  if (saved.rowCount === 1) return fresh.accessToken;
  // 다른 요청이 먼저 갱신했으면 그 값을 다시 읽어 쓴다.
  const again = (await readRegistry(owner)).secrets?.[accountId];
  if (!again) throw new GmailFailure('expired');
  const other = JSON.parse(unseal(again)) as Token;
  return other.expiresAt > Date.now() + 30_000 ? other.accessToken : fresh.accessToken;
}

type GmailMessage = {id?: unknown; threadId?: unknown; internalDate?: unknown; labelIds?: unknown; snippet?: unknown;
  payload?: {headers?: {name?: unknown; value?: unknown}[]}};

async function readMessage(accessToken: string, id: string): Promise<InboxMessage | null> {
  const query = '?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date';
  const row = await googleJSON<GmailMessage>(gmailRoot + 'messages/' + enc(id) + query, accessToken);
  const internal = Number(row.internalDate);
  if (row.id !== id || !Number.isSafeInteger(internal) || internal <= 0) return null;
  const header = (name: string) => row.payload?.headers?.find(item => String(item.name).toLowerCase() === name.toLowerCase())?.value;
  return {id, threadId: typeof row.threadId === 'string' ? row.threadId.slice(0, 64) : undefined, from: plain(header('From'), 300) || '(보낸 사람 없음)',
    subject: plain(header('Subject'), 300) || '(제목 없음)', date: new Date(internal).toISOString(),
    labelIds: Array.isArray(row.labelIds) ? row.labelIds.filter((label): label is string => typeof label === 'string').slice(0, 50) : [],
    snippet: snippetText(row.snippet)};
}

async function listMessages(accessToken: string, query: Record<string, string>) {
  const data = await googleJSON<{messages?: {id?: unknown}[]; nextPageToken?: unknown}>(gmailRoot + 'messages?' + new URLSearchParams(query), accessToken);
  const ids = (data.messages ?? []).map(row => row.id).filter((id): id is string => typeof id === 'string' && /^[\w-]{1,64}$/.test(id)).slice(0, 10);
  const messages = (await Promise.all(ids.map(id => readMessage(accessToken, id).catch(error => {
    if (error instanceof GmailFailure && error.code !== 'unreachable') throw error;
    return null;
  })))).filter((row): row is InboxMessage => !!row);
  const next = typeof data.nextPageToken === 'string' && /^[\w.~-]{1,512}$/.test(data.nextPageToken) ? data.nextPageToken : null;
  return {messages, nextPageToken: next};
}

// ---------------------------------------------------------------------------------------------
// 화면용 조회: view=accounts, view=inbox
// ---------------------------------------------------------------------------------------------

const publicRule = (accountId: string, rule: StoredRule) => ({accountId, enabled: rule.enabled, sender: rule.senders.join(', '), labelId: rule.labelId ?? '',
  calendarId: rule.calendarId, timezone: rule.timeZone, durationMinutes: rule.durationMinutes, activatedAt: rule.enabled ? rule.activatedAt ?? null : null});

export async function inboxAccounts(owner: string) {
  const [registry, calendar, configured, reviews] = await Promise.all([readRegistry(owner), calendarConnectionStatus(owner), googleConnectorApp(owner),
    pool().query<{data: Record<string, unknown>}>("SELECT data FROM nh_documents WHERE workspace='live' AND kind=$1 AND id LIKE $2||':%' AND data->>'ownerId'=$2 " +
      'ORDER BY updated DESC,id LIMIT 20', [reviewKind, owner])]);
  const accounts = registry.accounts ?? [];
  return {
    accounts: accounts.map(account => {const {id, address, label, status} = publicAccount(account); return {id, address, label: label ?? '', status};}),
    rules: accounts.filter(account => registry.rules?.[account.id]).map(account => publicRule(account.id, registry.rules![account.id])),
    calendarConnected: calendar.connected,
    calendars: inboxCalendars, timezones: inboxTimeZones, configured: !!configured, callback: inboxCallback(), maxAccounts,
    reviews: reviews.rows.map(({data}) => ({accountId: String(data.accountId ?? ''), messageId: String(data.messageId ?? ''), subject: plain(data.subject, 150),
      from: plain(data.from, 200), reason: String(data.reason ?? ''), at: String(data.at ?? '')})),
  };
}

// 규칙의 라벨 선택용. 라벨 이름과 ID만 내려준다.
export async function inboxLabels(owner: string, accountId: string | null) {
  const registry = await readRegistry(owner);
  const account = registry.accounts?.find(item => item.id === accountId);
  if (!account) throw new MarketError('이 계정에 연결된 Gmail을 선택해 주세요.', 404);
  if (account.status !== 'active') throw new MarketError('Gmail 계정을 다시 연결해 주세요.', 412);
  try {
    const token = await accountToken(owner, account.id, await googleConnectorApp(owner));
    const data = await googleJSON<{labels?: {id?: unknown; name?: unknown; type?: unknown}[]}>(gmailRoot + 'labels', token);
    return {labels: (data.labels ?? []).filter(label => typeof label.id === 'string' && /^[\w-]{1,100}$/.test(label.id))
      .map(label => ({id: label.id as string, name: plain(label.name, 100), system: label.type === 'system'})).slice(0, 200)};
  } catch (error) {
    if (error instanceof GmailFailure) throw new MarketError(error.code === 'unreachable' ? 'Gmail 응답이 지연됐습니다. 잠시 후 다시 시도해 주세요.' : 'Gmail 계정을 다시 연결해 주세요.', error.code === 'unreachable' ? 502 : 412);
    throw error;
  }
}

function readCursor(value: string | null, known: Set<string>) {
  if (!value) return null;
  try {
    if (value.length > 4_000) throw Error();
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error();
    const entries = Object.entries(parsed);
    if (!entries.length || entries.some(([id, token]) => !known.has(id) || typeof token !== 'string' || !/^[\w.~-]{1,512}$/.test(token))) throw Error();
    return Object.fromEntries(entries) as Record<string, string>;
  } catch {
    throw new MarketError('이전 메일 목록 위치를 확인하지 못했습니다. 새로고침해 주세요.', 400);
  }
}

export async function inboxMessages(owner: string, input: {accountId?: string | null; cursor?: string | null}) {
  const [registry, calendar, configured] = await Promise.all([readRegistry(owner), calendarConnectionStatus(owner), googleConnectorApp(owner)]);
  const accounts = registry.accounts ?? [];
  const known = new Set(accounts.map(account => account.id));
  if (input.accountId && !known.has(input.accountId)) throw new MarketError('이 계정에 연결된 Gmail을 선택해 주세요.', 404);
  const cursor = readCursor(input.cursor ?? null, known);
  const targets = accounts.filter(account => (!input.accountId || account.id === input.accountId) && (!cursor || cursor[account.id]));
  const pages: AccountPage[] = await Promise.all(targets.map(async (account): Promise<AccountPage> => {
    if (account.status !== 'active') return {accountId: account.id, error: 'expired'};
    try {
      const token = await accountToken(owner, account.id, configured);
      const page = await listMessages(token, {maxResults: '10', labelIds: 'INBOX', ...(cursor?.[account.id] ? {pageToken: cursor[account.id]} : {})});
      return {accountId: account.id, ...page};
    } catch (error) {
      return {accountId: account.id, error: error instanceof GmailFailure ? error.code : 'unreachable'};
    }
  }));
  const merged = mergeInboxes(pages, accounts, input.accountId ?? undefined);
  const view = await inboxAccounts(owner);
  return {
    accounts: view.accounts,
    messages: merged.items.map(({key, id, accountId, from, subject, date, link, snippet}) => ({key, id, accountId, from, subject, date, link, snippet: snippet ?? ''})),
    nextCursor: Object.keys(merged.cursors).length ? Buffer.from(JSON.stringify(merged.cursors)).toString('base64url') : null,
    errors: merged.problems,
    calendarConnected: calendar.connected,
  };
}

// ---------------------------------------------------------------------------------------------
// 변경: disconnect / save-rule
// ---------------------------------------------------------------------------------------------

const senderPattern = /^(?:@[a-z0-9-]+(?:\.[a-z0-9-]+)+|[a-z0-9._%+'-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i;

function ruleInput(input: Record<string, unknown>, prior?: StoredRule): StoredRule {
  if (typeof input.enabled !== 'boolean') throw new MarketError('자동 등록 켜기/끄기를 선택해 주세요.');
  if (input.sender !== undefined && typeof input.sender !== 'string') throw new MarketError('보낸 사람을 확인해 주세요.');
  const senders = [...new Set(String(input.sender ?? '').split(/[,;\s]+/).map(item => item.trim().toLowerCase()).filter(Boolean))];
  if (senders.length > 10 || senders.some(item => item.length > 254 || !senderPattern.test(item))) {
    throw new MarketError('보낸 사람은 name@example.com 또는 @example.com 형식으로 10개까지 입력해 주세요.');
  }
  if (input.enabled && !senders.length) throw new MarketError('자동 등록을 켜려면 보낸 사람을 하나 이상 입력해 주세요.');
  const labelId = input.labelId === undefined || input.labelId === null || input.labelId === '' ? undefined : input.labelId;
  if (labelId !== undefined && (typeof labelId !== 'string' || !/^[\w-]{1,100}$/.test(labelId))) throw new MarketError('Gmail 라벨을 확인해 주세요.');
  const calendarId = input.calendarId ?? 'primary';
  if (calendarId !== 'primary') throw new MarketError('등록할 캘린더는 기본 캘린더만 선택할 수 있습니다.');
  const timeZone = input.timezone ?? 'Asia/Seoul';
  if (!inboxTimeZones.includes(timeZone as StoredRule['timeZone'])) throw new MarketError('시간대를 확인해 주세요.');
  const duration = input.durationMinutes ?? 60;
  if (typeof duration !== 'number' || !Number.isSafeInteger(duration) || duration < 15 || duration > 480) throw new MarketError('일정 길이는 15분에서 480분 사이로 입력해 주세요.');
  // 켠 시각 이후 메일만 처리한다. 껐다가 다시 켜면 새 시각부터 다시 센다(과거 메일 소급 없음).
  const activatedAt = input.enabled ? (prior?.enabled && prior.activatedAt ? prior.activatedAt : new Date().toISOString()) : undefined;
  return {enabled: input.enabled, ...(activatedAt ? {activatedAt} : {}), senders, ...(labelId ? {labelId} : {}), calendarId: 'primary',
    timeZone: timeZone as StoredRule['timeZone'], durationMinutes: duration,
    ...(input.enabled && prior?.enabled && prior.activatedAt === activatedAt && prior.watermark ? {watermark: prior.watermark} : {})};
}

export async function changeInbox(owner: string, input: Record<string, unknown>) {
  const accountId = typeof input.accountId === 'string' && /^g[a-f0-9]{24}$/.test(input.accountId) ? input.accountId : '';
  if (input.action !== 'disconnect' && input.action !== 'save-rule') throw new MarketError('지원하는 작업을 선택해 주세요.');
  if (!accountId) throw new MarketError('Gmail 계정을 선택해 주세요.');
  if (input.action === 'save-rule' && input.enabled === true && !(await calendarConnectionStatus(owner)).connected) {
    throw new MarketError('Google Calendar를 먼저 연결해 주세요. 자동 등록은 기본 캘린더에만 만듭니다.', 412);
  }
  const client = await pool().connect();
  try {
    await client.query('BEGIN');
    const current = (await client.query<{data: Registry}>('SELECT data FROM nh_documents WHERE ' + scope + ' FOR UPDATE', [kind, docId(owner), owner])).rows[0]?.data;
    if (!current?.accounts?.some(account => account.id === accountId)) throw new MarketError('이 계정에 연결된 Gmail을 선택해 주세요.', 404);
    let data: Registry;
    if (input.action === 'disconnect') {
      // 누리원에 저장한 이 계정의 토큰·규칙만 지운다. 같은 Google 앱을 쓰는 다른 연결(발송·커넥터)을 깨뜨리지 않도록 Google 쪽 철회는 하지 않는다.
      const {[accountId]: _secret, ...secrets} = current.secrets ?? {};
      const {[accountId]: _rule, ...rules} = current.rules ?? {};
      data = {...current, accounts: removeAccount({accounts: current.accounts}, accountId).accounts, secrets, rules};
    } else {
      data = {...current, rules: {...current.rules, [accountId]: ruleInput(input, current.rules?.[accountId])}};
    }
    await client.query('UPDATE nh_documents SET data=$4::jsonb,updated=clock_timestamp() WHERE ' + scope, [kind, docId(owner), owner, JSON.stringify(data)]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {client.release();}
  return {ok: true, ...(await inboxAccounts(owner))};
}

// ---------------------------------------------------------------------------------------------
// cron: 켜진 규칙만, 켠 시각 이후, 보낸 사람·라벨이 맞고 시각이 하나로 확실한 메일만 primary 캘린더에 등록
// ---------------------------------------------------------------------------------------------

type RuleRunOptions = {canRun?: typeof canRunPersonalAutomation; now?: () => number; ownerLimit?: number};

function searchQuery(rule: StoredRule) {
  const watermark = rule.watermark ? Date.parse(rule.watermark) - 3_600_000 : 0;
  const after = Math.floor(Math.max(Date.parse(rule.activatedAt!), watermark) / 1000);
  const senders = rule.senders.map(sender => 'from:' + sender.replace(/^@/, ''));
  return 'after:' + after + (senders.length ? ' {' + senders.join(' ') + '}' : '');
}

async function recordReview(owner: string, key: string, row: Record<string, unknown>) {
  const result = await pool().query("INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live',$1,$2,$3) ON CONFLICT DO NOTHING",
    [reviewKind, owner + ':' + key.slice(0, 64), JSON.stringify({...row, ownerId: owner, at: new Date().toISOString()})]);
  return result.rowCount === 1;
}

export async function runPersonalMailRules({canRun = canRunPersonalAutomation, now = Date.now, ownerLimit = 20}: RuleRunOptions = {}) {
  const totals = {owners: 0, accounts: 0, scanned: 0, created: 0, existing: 0, review: 0, failed: 0, skipped: 0};
  const {rows} = await pool().query<{data: Registry}>(
    "SELECT data FROM nh_documents WHERE workspace='live' AND kind=$1 AND id LIKE '%:accounts' " +
    "AND EXISTS (SELECT 1 FROM jsonb_each(coalesce(data->'rules','{}'::jsonb)) r WHERE r.value->>'enabled'='true') ORDER BY updated,id LIMIT $2",
    [kind, ownerLimit]);
  for (const {data: registry} of rows) {
    const owner = registry.ownerId ?? '';
    if (!owner || !registry.ownerEmail || !(await canRun(owner, registry.ownerEmail))) {totals.skipped++; continue;}
    // 캘린더가 연결되지 않았으면 Gmail도 읽지 않는다.
    if (!(await calendarConnectionStatus(owner)).connected) {totals.skipped++; continue;}
    const configured = await googleConnectorApp(owner);
    totals.owners++;
    const active = (registry.accounts ?? []).filter(account => account.status === 'active' && registry.rules?.[account.id]?.enabled && registry.rules[account.id].activatedAt);
    owner: for (const account of active.slice(0, maxAccounts)) {
      const stored = registry.rules![account.id];
      const rule: CalendarRule = {enabled: true, activatedAt: stored.activatedAt, ownerId: owner, accountId: account.id, calendarId: 'primary',
        senders: stored.senders, ...(stored.labelId ? {labels: [stored.labelId]} : {}), timeZone: stored.timeZone, durationMinutes: stored.durationMinutes,
        exclude: ['취소', '연기', 'cancelled', 'canceled', 'postponed']};
      totals.accounts++;
      let newest = stored.watermark ? Date.parse(stored.watermark) : 0;
      try {
        const token = await accountToken(owner, account.id, configured);
        const messages: InboxMessage[] = [];
        let pageToken: string | null = null;
        for (let page = 0; page < 3; page++) {
          const result = await listMessages(token, {maxResults: '10', q: searchQuery(stored), ...(stored.labelId ? {labelIds: stored.labelId} : {}),
            ...(pageToken ? {pageToken} : {})});
          messages.push(...result.messages);
          pageToken = result.nextPageToken;
          if (!pageToken) break;
        }
        for (const message of messages.sort((a, b) => Date.parse(a.date) - Date.parse(b.date))) {
          totals.scanned++;
          const decision = evaluateRule(rule, {accountId: account.id, ownerId: owner, message, body: message.snippet ?? ''}, now());
          const reviewKey = 'mail-rule:' + account.id + ':' + message.id;
          if (decision.action === 'create') {
            const result = await registerMailRuleEvent(owner, {key: decision.key, eventId: decision.eventId, title: decision.title, start: decision.start, end: decision.end,
              source: {label: 'Gmail 자동 등록 · ' + maskEmail(account.email), contact: plain(message.from, 200)}});
            // 캘린더 접근이 안 되면 이 사용자 처리를 멈추고 다음 실행에서 이어간다(워터마크를 올리지 않는다).
            if (result.state === 'no-calendar') {totals.failed++; break owner;}
            if (result.state === 'registered') totals.created++;
            else if (result.state === 'exists') totals.existing++;
            else totals.failed++;
          } else if (decision.action === 'review' || decision.reason === 'excluded') {
            if (await recordReview(owner, reviewKey, {accountId: account.id, messageId: message.id, subject: message.subject.slice(0, 150),
              from: message.from.slice(0, 200), date: message.date, reason: decision.reason})) totals.review++;
          }
          newest = Math.max(newest, Date.parse(message.date));
        }
        if (newest > 0) {
          // 실행 도중 규칙을 껐다 켰으면(activatedAt 변경) 예전 워터마크를 쓰지 않는다.
          await pool().query("UPDATE nh_documents SET data=jsonb_set(data,ARRAY['rules',$4::text,'watermark'],to_jsonb($5::text)),updated=clock_timestamp() WHERE " +
            scope + " AND data->'rules'->$4->>'activatedAt'=$6 AND data->'rules'->$4->>'enabled'='true'",
          [kind, docId(owner), owner, account.id, new Date(newest).toISOString(), stored.activatedAt]);
        }
      } catch {
        totals.failed++;
      }
    }
  }
  return totals;
}
