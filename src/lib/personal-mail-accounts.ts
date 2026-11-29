import {createHash} from 'node:crypto';

// 다계정 Gmail 받은편지함과 메일→캘린더 자동 등록 규칙의 순수 계산부.
// 저장·OAuth·외부 호출은 기존 personal-connectors/personal-mail-auth가 맡고, 여기서는 네트워크·DB 없이 판정만 한다.
// 메일 본문은 데이터로만 읽는다. 본문 안의 지시문은 어떤 도구 실행으로도 이어지지 않는다.

export type MailAccount = {id: string; subject: string; email: string; label?: string; connectedAt: string; status: 'active' | 'expired' | 'revoked'};
export type AccountRegistry = {accounts: MailAccount[]};

const accountIdOf = (subject: string) => 'g' + createHash('sha256').update('gmail-account:' + subject).digest('hex').slice(0, 24);

export function maskEmail(email: string) {
  const [user = '', domain = ''] = email.split('@');
  if (!domain) return '***';
  const head = [...user].slice(0, 2).join('');
  return head + '***@' + domain;
}

// 같은 실제 Gmail(구글 sub)을 다시 동의하면 기존 연동을 갱신하고, 다른 Gmail이면 새 연동을 더한다.
// 이전 단일 연결(legacy)은 지우지 않고 그대로 첫 계정으로 남긴다.
export function upsertAccount(registry: AccountRegistry, input: {subject: string; email: string; label?: string}, now = new Date().toISOString()) {
  if (!input.subject || !/^[\w.-]{1,255}$/.test(input.subject)) throw new Error('Google 계정 식별값을 확인하지 못했습니다.');
  const id = accountIdOf(input.subject);
  const existing = registry.accounts.find(account => account.id === id);
  const next: MailAccount = {id, subject: input.subject, email: input.email, label: input.label ?? existing?.label,
    connectedAt: existing?.connectedAt ?? now, status: 'active'};
  const accounts = existing ? registry.accounts.map(account => account.id === id ? next : account) : [...registry.accounts, next];
  return {registry: {accounts}, account: next, reconnected: !!existing};
}

export function removeAccount(registry: AccountRegistry, id: string): AccountRegistry {
  return {accounts: registry.accounts.filter(account => account.id !== id)};
}

export const publicAccount = ({subject, email, ...account}: MailAccount) => ({...account, address: maskEmail(email)});

export type InboxMessage = {id: string; threadId?: string; from: string; subject: string; date: string; labelIds?: string[]; snippet?: string};
export type AccountPage = {accountId: string; messages?: InboxMessage[]; nextPageToken?: string | null; error?: 'expired' | 'permission' | 'unreachable'};
export type MergedMessage = InboxMessage & {key: string; accountId: string; link: string};

// 계정별 결과를 날짜 내림차순 하나로 합친다. 서로 다른 사서함의 같은 message ID는 accountId로 구분한다.
// 페이지 경계는 계정마다 따로 유지해 한 계정의 다음 페이지가 다른 계정을 건너뛰지 않게 한다.
export function mergeInboxes(pages: AccountPage[], accounts: MailAccount[], filter?: string) {
  const known = new Map(accounts.map(account => [account.id, account]));
  const items: MergedMessage[] = [];
  const cursors: Record<string, string> = {};
  const problems: {accountId: string; error: string}[] = [];
  for (const page of pages) {
    const account = known.get(page.accountId);
    if (!account || (filter && filter !== page.accountId)) continue;
    if (page.error) { problems.push({accountId: page.accountId, error: page.error}); continue; }
    if (page.nextPageToken) cursors[page.accountId] = page.nextPageToken;
    for (const message of page.messages ?? []) {
      if (!Number.isFinite(Date.parse(message.date))) continue;
      items.push({...message, key: page.accountId + ':' + message.id, accountId: page.accountId,
        link: 'https://mail.google.com/mail/?authuser=' + encodeURIComponent(account.email) + '#all/' + encodeURIComponent(message.id)});
    }
  }
  const seen = new Set<string>();
  const unique = items.filter(item => !seen.has(item.key) && !!seen.add(item.key));
  unique.sort((a, b) => Date.parse(b.date) - Date.parse(a.date) || a.key.localeCompare(b.key));
  return {items: unique, cursors, problems};
}

export type CalendarRule = {
  enabled: boolean; activatedAt?: string; ownerId: string; accountId: string; calendarId: 'primary';
  senders: string[]; labels?: string[]; timeZone: string; exclude?: string[]; durationMinutes?: number;
};
export type RuleDecision =
  | {action: 'skip'; reason: 'disabled' | 'other-account' | 'before-activation' | 'not-matched' | 'excluded' | 'past'}
  | {action: 'review'; reason: 'ambiguous' | 'no-date' | 'invalid-rule'}
  | {action: 'create'; key: string; eventId: string; title: string; start: string; end: string; timeZone: string};

const relative = /(내일|모레|다음\s?주|이번\s?주|오늘|tomorrow|next week|tonight)/i;
const iso = /(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/g;
const korean = /(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일\s*(?:\([^)]{1,3}\)\s*)?(오전|오후)?\s*(\d{1,2})시(?:\s*(\d{1,2})분)?/g;

function offsetOf(timeZone: string) {
  if (timeZone === 'Asia/Seoul') return '+09:00';
  if (timeZone === 'UTC') return 'Z';
  return null;
}

function explicitTimes(text: string) {
  const found = new Set<string>();
  for (const m of text.matchAll(iso)) found.add(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`);
  for (const m of text.matchAll(korean)) {
    let hour = Number(m[5]);
    if (m[4] === '오후' && hour < 12) hour += 12;
    if (m[4] === '오전' && hour === 12) hour = 0;
    const pad = (v: string | number) => String(v).padStart(2, '0');
    found.add(`${m[1]}-${pad(m[2])}-${pad(m[3])}T${pad(hour)}:${pad(m[6] ?? 0)}`);
  }
  return [...found];
}

// 계정 ID와 message ID로 정해지는 결정적 키. Google Calendar event ID 규칙(base32hex 소문자 5~1024자)에 맞는 hex를 쓴다.
// 재시도·409·서버 재시작 뒤에도 같은 메일은 같은 이벤트 ID라 중복 등록되지 않는다.
export function ruleEventKey(ownerId: string, accountId: string, messageId: string) {
  const key = createHash('sha256').update(['mail-rule', ownerId, accountId, messageId].join('\0')).digest('hex');
  return {key, eventId: 'nm' + key.slice(0, 40).replace(/[^0-9a-f]/g, '')};
}

export function evaluateRule(rule: CalendarRule | undefined, mail: {accountId: string; ownerId: string; message: InboxMessage; body: string}, now = Date.now()): RuleDecision {
  if (!rule || !rule.enabled || !rule.activatedAt) return {action: 'skip', reason: 'disabled'};
  if (rule.ownerId !== mail.ownerId || rule.accountId !== mail.accountId) return {action: 'skip', reason: 'other-account'};
  const offset = offsetOf(rule.timeZone);
  if (!offset || rule.calendarId !== 'primary' || !rule.senders.length) return {action: 'review', reason: 'invalid-rule'};
  if (Date.parse(mail.message.date) < Date.parse(rule.activatedAt)) return {action: 'skip', reason: 'before-activation'};
  const sender = (mail.message.from.match(/<([^>]+)>/)?.[1] ?? mail.message.from).trim().toLowerCase();
  const senderOk = rule.senders.some(s => s.toLowerCase() === sender || (s.startsWith('@') && sender.endsWith(s.toLowerCase())));
  const labelOk = !rule.labels?.length || rule.labels.some(label => mail.message.labelIds?.includes(label));
  if (!senderOk || !labelOk) return {action: 'skip', reason: 'not-matched'};
  const text = mail.message.subject + '\n' + mail.body.slice(0, 20_000);
  if (rule.exclude?.some(word => word && text.includes(word))) return {action: 'skip', reason: 'excluded'};
  const times = explicitTimes(text);
  if (!times.length) return {action: 'review', reason: relative.test(text) ? 'ambiguous' : 'no-date'};
  if (times.length > 1) return {action: 'review', reason: 'ambiguous'};
  const start = new Date(times[0] + ':00' + offset);
  if (!Number.isFinite(start.getTime())) return {action: 'review', reason: 'ambiguous'};
  if (start.getTime() <= now) return {action: 'skip', reason: 'past'};
  const minutes = Math.min(Math.max(rule.durationMinutes ?? 60, 15), 480);
  const end = new Date(start.getTime() + minutes * 60_000);
  const title = mail.message.subject.replace(/[\r\n\0]/g, ' ').trim().slice(0, 120) || '메일 일정';
  return {action: 'create', ...ruleEventKey(mail.ownerId, mail.accountId, mail.message.id), title,
    start: start.toISOString(), end: end.toISOString(), timeZone: rule.timeZone};
}
