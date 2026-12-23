import {createHash} from 'node:crypto';

// 다계정 Gmail 받은편지함과 메일→캘린더 자동 등록 규칙의 순수 계산부.
// 저장·OAuth·외부 호출은 기존 personal-connectors/personal-mail-auth가 맡고, 여기서는 네트워크·DB 없이 판정만 한다.
// 메일 본문은 데이터로만 읽는다. 본문 안의 지시문은 어떤 도구 실행으로도 이어지지 않는다.

export type MailAccount = {id: string; subject: string; email: string; label?: string; connectedAt: string; status: 'active' | 'expired' | 'revoked'};
export type AccountRegistry = {accounts: MailAccount[]};

// 글자 수로 자르되 이모지 같은 두 칸 글자를 반으로 남기지 않는다. 반쪽 글자는 Postgres jsonb가 받지 않아 저장이 통째로 실패한다.
export const clip = (text: string, max: number) => text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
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

export type InboxMessage = {id: string; threadId?: string; from: string; subject: string; date: string; labelIds?: string[]; snippet?: string; dmarcFailed?: boolean};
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
  | {action: 'review'; reason: 'ambiguous' | 'no-date' | 'invalid-rule' | 'sender-unclear' | 'sender-unverified' | 'cancel-policy'}
  | {action: 'create'; key: string; eventId: string; title: string; start: string; end: string; timeZone: string};

const relative = /(내일|모레|다음\s?주|이번\s?주|오늘|tomorrow|next week|tonight)/i;
// 시각 바로 뒤 시간대 꼬리. 시간대 앞 연속 공백·탭과 괄호 표기((KST), (+09:00)), 소문자 표기를 읽는다.
// 형식이 틀리거나 뒤에 문자·숫자가 이어지면 '!'(검토)로 보낸다. 시간대가 아닌 단어·괄호는 ''(규칙 시간대)이다.
function zoneAfter(rest: string, sep: string): {zone: string; used: number} {
  const bad = {zone: '!', used: 0};
  const end = '(?![A-Za-z0-9_])';
  // 18:000·18:00:000·18:00:5·10자리 이상 소수초처럼 시각 뒤에 숫자가 이어지는 불가능한 시각은 검토로 보낸다.
  if (/^[:.]?\d/.test(rest)) return bad;
  if (/^[Zz]/.test(rest)) return new RegExp(`^[Zz]${end}`).test(rest) ? {zone: 'Z', used: 1} : bad;
  const gap = /^[ \t]*/.exec(rest)![0];
  const paren = rest[gap.length] === '(';
  const tail = rest.slice(gap.length + (paren ? 1 : 0));
  let zone = '', used = 0;
  const word = new RegExp(`^(UTC|GMT|KST|Z)${end}(\\s*[+-]\\d)?`, 'i').exec(tail);
  if (word && (gap || paren || word[1].toUpperCase() !== 'Z')) {
    if (word[2]) return bad;
    [zone, used] = [word[1].toUpperCase() === 'KST' ? '+09:00' : 'Z', word[1].length];
  } else {
    const num = /^([+-])\d/.exec(tail);
    // 공백 구분 시각에 붙은 음수(10:00-11:00)는 기존처럼 시간 범위로 보고 규칙 시간대를 쓴다.
    if (!num || (sep === ' ' && !gap && !paren && num[1] === '-')) return {zone: '', used: 0};
    const off = new RegExp(`^([+-])(\\d{2}):?(\\d{2})${end}`).exec(tail);
    if (!off) return bad;
    [zone, used] = [`${off[1]}${off[2]}:${off[3]}`, off[0].length];
  }
  // 괄호로 연 시간대는 바로 닫혀야 한다((KST, (+09:00x) → 검토).
  return paren && tail[used] !== ')' ? bad : {zone, used: gap.length + (paren ? 2 : 0) + used};
}

const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthName = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)';
// 연-월-일(하이픈·점·빗금), 한국어(연도 생략 가능), 영문 월 이름(연도 생략 가능). 월/일/연 순서가 불확실한 12/30/2026은 읽지 않는다.
const datePattern = new RegExp([
  String.raw`(?<![\d./-])(\d{4})(?:-(\d{1,2})-(\d{1,2})|\.[ \t]?(\d{1,2})\.[ \t]?(\d{1,2})\.?|\/(\d{1,2})\/(\d{1,2}))(?!\d)`,
  String.raw`(?<!\d)(?:(\d{4})년[ \t]*)?(?<!\d)(\d{1,2})월[ \t]*(\d{1,2})일`,
  String.raw`(?<![A-Za-z])${monthName}\.?[ \t]+(\d{1,2})(?:st|nd|rd|th)?(?![\d:])(?:,?[ \t]+(\d{4})(?![\d:]))?`,
  String.raw`(?<![\d:])(\d{1,2})(?:st|nd|rd|th)?[ \t]+${monthName}\.?(?![A-Za-z])(?:,?[ \t]+(\d{4})(?![\d:]))?`,
].join('|'), 'g');
const weekday = /^[ \t]*(?:\(([^)\n]{1,5})\)|([월화수목금토일])요일|,?[ \t]*(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*(?![A-Za-z]))/;
const joiner = /^[ \t]*(?:,|·|\||@|at(?![A-Za-z])|에(?![가-힣]))?[ \t]*/;
const rangeMark = /^[ \t]*(?:~|∼|〜|～|-|–|—|to(?![A-Za-z])|부터)[ \t]*/;
const arrow = /^[ \t]*(?:→|⇒|->|=>)/;
const marker = String.raw`(오전|오후|AM|PM|am|pm)?[ \t]*`;
const tailMarker = String.raw`(?:[ \t]*([AaPp])\.?[Mm]\.?(?![A-Za-z]))`;
const clock = new RegExp(String.raw`^${marker}(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?${tailMarker}?`);
const hours = new RegExp(String.raw`^${marker}(\d{1,2})시(?!간)(?:[ \t]*(\d{1,2})분|[ \t]*(반)(?!드시|[가-힣]*복))?`);
const bareRange = /^(오전|오후)?[ \t]*(\d{1,2})(?=[ \t]*[~∼〜～–-][ \t]*\d{1,2}시(?!간))/;
const plainHour = new RegExp(String.raw`^(\d{1,2})${tailMarker}`);

type DateHit = {year: number | null; month: number; day: number; index: number; used: number; dashed: boolean};
type Clock = {hour: number; minute: number; second: number; half: 'am' | 'pm' | null; digits: number; used: number; colon: boolean};
type Moment = {start: string; zone: string; end: string | null};
const pad = (value: number) => String(value).padStart(2, '0');

function readDate(m: RegExpMatchArray): DateHit {
  const base = {index: m.index!, used: m[0].length, dashed: m[2] !== undefined};
  const year = (value?: string) => value === undefined ? null : Number(value);
  if (m[1]) return {...base, year: Number(m[1]), month: Number(m[2] ?? m[4] ?? m[6]), day: Number(m[3] ?? m[5] ?? m[7])};
  if (m[9]) return {...base, year: year(m[8]), month: Number(m[9]), day: Number(m[10])};
  const name = (m[11] ?? m[15]).slice(0, 3).toLowerCase();
  return {...base, year: year(m[13] ?? m[16]), month: months.indexOf(name) + 1, day: Number(m[12] ?? m[14])};
}

function readClock(text: string): Clock | null {
  const half = (before?: string, after?: string): Clock['half'] => {
    const value = (after ?? before ?? '').toLowerCase();
    return value === '오전' || value.startsWith('a') ? 'am' : value === '오후' || value.startsWith('p') ? 'pm' : null;
  };
  let m = clock.exec(text);
  if (m) return {hour: Number(m[2]), minute: Number(m[3]), second: Number(m[4] ?? 0), half: half(m[1], m[5]), digits: m[2].length, used: m[0].length, colon: true};
  m = hours.exec(text);
  if (m) return {hour: Number(m[2]), minute: m[4] ? 30 : Number(m[3] ?? 0), second: 0, half: half(m[1]), digits: 1, used: m[0].length, colon: false};
  m = bareRange.exec(text);
  if (m) return {hour: Number(m[2]), minute: 0, second: 0, half: half(m[1]), digits: 1, used: m[0].length, colon: false};
  m = plainHour.exec(text);
  if (m) return {hour: Number(m[1]), minute: 0, second: 0, half: half(undefined, m[2]), digits: 1, used: m[0].length, colon: false};
  return null;
}

// 24시간제 시. ‘오후 13시’·25시처럼 맞지 않으면 null(검토)이다.
function hour24(value: Clock, half = value.half) {
  if (value.minute > 59 || value.second > 59 || value.hour > (half ? 12 : 23)) return null;
  if (half === 'pm') return value.hour % 12 + 12;
  return half === 'am' ? value.hour % 12 : value.hour;
}

// 메일 받은 날(규칙 시간대) 기준으로 가장 가까운 앞날의 연도를 고른다. 반년보다 먼 날은 지난 날짜 언급일 수 있어 정하지 않는다.
function inferYear(hit: DateHit, received: number, offset: string) {
  const local = new Date(received + (offset === 'Z' ? 0 : 9 * 3_600_000));
  const today = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  for (const year of [local.getUTCFullYear(), local.getUTCFullYear() + 1]) {
    const days = (Date.UTC(year, hit.month - 1, hit.day) - today) / 86_400_000;
    if (days >= 0) return days <= 183 ? year : null;
  }
  return null;
}

// 달력에 있는 날짜만 YYYY-MM-DD로 돌려준다. 2/30·평년 2/29는 Date가 다음 달로 굴리므로 왕복 비교로 거른다.
function calendarDay(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 2000 && year <= 2100 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? `${year}-${pad(month)}-${pad(day)}` : null;
}

const weekdays: Record<string, number> = {일: 0, 월: 1, 화: 2, 수: 3, 목: 4, 금: 5, 토: 6, sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6};

// 날짜와 바로 이어지는 시각(과 범위의 끝)을 읽는다. 하나라도 확실하지 않으면 null(검토)이다.
function explicitTimes(text: string, received: number, offset: string): Moment[] | null {
  const found = new Map<string, Moment>();
  // 연도 없는 12/30 15:00은 월·일 순서를 확신할 수 없다. 다른 날짜가 함께 있어도 하나로 단정하지 않는다.
  if (/(?<![\d./-])\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?(?:[ \t]*\([^)\n]{1,5}\))?[ \t]*(?:오전|오후)?[ \t]*\d{1,2}(?::\d{2}|시(?!간))/.test(text)) return null;
  const dayOf = (hit: DateHit, after: string) => {
    const year = hit.year ?? inferYear(hit, received, offset);
    const day = year === null ? null : calendarDay(year, hit.month, hit.day);
    if (!day || hit.year !== null) return day;
    // 연도를 추정했는데 적힌 요일과 다르면 다른 해일 수 있다.
    const named = weekday.exec(after);
    const expected = named ? weekdays[(named[1]?.replace(/요일$/, '') ?? named[2] ?? named[3]).trim().slice(0, 3).toLowerCase()] : undefined;
    return expected !== undefined && expected !== new Date(day + 'T00:00:00Z').getUTCDay() ? null : day;
  };
  let consumed = 0;
  for (const m of text.matchAll(datePattern)) {
    if (m.index < consumed) continue;
    const hit = readDate(m);
    const after = text.slice(hit.index + hit.used);
    let at = weekday.exec(after)?.[0].length ?? 0;
    const tee = hit.dashed && /^T\d/.test(after);
    const gap = tee ? 1 : joiner.exec(after.slice(at))![0].length;
    const time = readClock(after.slice(at + gap));
    if (!time) {
      // 날짜만의 범위(12/30 ~ 12/31 10:00)는 뒤 날짜 하나로 등록하지 않는다.
      const span = rangeMark.exec(after.slice(at));
      if (span && /^\d/.test(after.slice(at + span[0].length))) return null;
      continue;
    }
    at += gap + time.used;
    const day = dayOf(hit, after);
    if (!day) return null;
    // 콜론 시각은 시간대 꼬리를 먼저 보고(18:00 -05:00), ‘3시 -5시’는 범위를 먼저 본다.
    let zone = '';
    const readZone = (sep: string) => {
      const tail = zoneAfter(after.slice(at), sep);
      at += tail.used;
      return tail.zone;
    };
    if (time.colon || !rangeMark.test(after.slice(at))) zone = readZone(tee ? 'T' : ' ');
    if (zone === '!' || arrow.test(after.slice(at))) return null;
    let end: {day: string; time: Clock} | null = null;
    const span = rangeMark.exec(after.slice(at));
    if (span) {
      const rest = after.slice(at + span[0].length);
      const second = [...rest.matchAll(datePattern)][0];
      const other = second?.index === 0 ? readDate(second) : null;
      let skip = 0, endDay: string | null = day;
      if (other) {
        skip = other.used;
        endDay = dayOf(other, rest.slice(skip));
        skip += weekday.exec(rest.slice(skip))?.[0].length ?? 0;
        skip += /^T\d/.test(rest.slice(skip)) ? 1 : joiner.exec(rest.slice(skip))![0].length;
      }
      const until = readClock(rest.slice(skip));
      if (other && (!until || !endDay)) return null;
      if (until) {
        end = {day: endDay!, time: until};
        at += span[0].length + skip + until.used;
        const tail = readZone(' ');
        if (tail === '!' || (tail && zone && tail !== zone) || rangeMark.test(after.slice(at)) && /^[ \t]*[^ \t\w가-힣]*[ \t]*\d{1,2}(?::\d{2}|시)/.test(after.slice(at))) return null;
        zone = zone || tail;
      }
    }
    // ‘3:00 - 5:00 PM’처럼 끝에만 오전/오후가 있으면 같은 쪽으로 읽되, 순서가 뒤집히면 검토로 보낸다.
    const half = time.half ?? (end && end.time.half && time.hour <= 12 ? end.time.half : null);
    const hour = hour24(time, half);
    // 오전/오후 표시 없는 ‘3시’·‘3:00’은 새벽인지 오후인지 알 수 없다.
    if (hour === null || (!half && time.digits === 1 && time.hour >= 1 && time.hour <= 7)) return null;
    let endAt: string | null = null;
    if (end) {
      let endHour = hour24(end.time);
      if (endHour === null) return null;
      const minutes = (h: number, m: number) => h * 60 + m;
      const from = minutes(hour, time.minute);
      if (end.day === day && !end.time.half && half && end.time.hour <= 12 && minutes(endHour, end.time.minute) <= from) endHour = end.time.hour % 12 + 12;
      if (end.day < day || (end.day === day && minutes(endHour, end.time.minute) <= from)) return null;
      endAt = `${end.day}T${pad(endHour)}:${pad(end.time.minute)}:${pad(end.time.second)}`;
    }
    const start = `${day}T${pad(hour)}:${pad(time.minute)}:${pad(time.second)}`;
    const prior = found.get(start + zone);
    if (prior?.end && endAt && prior.end !== endAt) return null;
    found.set(start + zone, {start, zone, end: endAt ?? prior?.end ?? null});
    consumed = hit.index + hit.used + at;
  }
  return [...found.values()];
}

function offsetOf(timeZone: string) {
  if (timeZone === 'Asia/Seoul') return '+09:00';
  if (timeZone === 'UTC') return 'Z';
  return null;
}

// 보낸 사람 표시 이름은 누구나 마음대로 쓸 수 있다. 따옴표·주석·이스케이프를 걷어 내고 실제 주소가 정확히 하나일 때만 돌려준다.
const addressPattern = /^[^\s<>"(),:;@\\[\]]{1,64}@[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;
export function senderAddress(from: string): string | null {
  let outside = '', angle: string | null = null, inAngle = false, quoted = false, comment = 0, quotedText = false;
  for (let i = 0; i < from.length; i++) {
    const char = from[i];
    if ((quoted || comment) && char === '\\') {if (++i >= from.length) return null; continue;}
    if (quoted) {if (char === '"') quoted = false; continue;}
    if (comment) {if (char === '(') comment++; else if (char === ')') comment--; continue;}
    if (inAngle) {
      if (char === '>') inAngle = false;
      else if (char === '<') return null;
      else angle += char;
      continue;
    }
    if (char === '"') {
      // 주소 뒤나 이름 없는 주소에 붙은 따옴표("a"@b)는 정상적인 표시 이름이 아니다.
      if (angle !== null) return null;
      quoted = quotedText = true;
    } else if (char === '(') comment++;
    else if (char === '<') {if (angle !== null) return null; angle = ''; inAngle = true;}
    else if (char === '>' || char === ')') return null;
    else {if (angle !== null && char.trim()) return null; outside += char;}
  }
  if (quoted || comment || inAngle) return null;
  const name = outside.trim().toLowerCase();
  // 쉼표·세미콜론·콜론은 여러 주소나 그룹이다.
  if (/[,;:]/.test(name)) return null;
  const address = (angle ?? name).trim().toLowerCase();
  if (!addressPattern.test(address) || (angle === null && quotedText)) return null;
  return angle !== null && name.includes('@') && name !== address ? null : address;
}

const senderAllowed = (senders: string[], address: string) => senders.some(s => s.toLowerCase() === address || (s.startsWith('@') && address.endsWith(s.toLowerCase())));
// 주소를 하나로 읽지 못한 From에 허용한 주소·도메인이 보이는지. 보이면 버리지 않고 사용자가 확인하게 한다.
const senderMentioned = (senders: string[], from: string) => senders.some(s => from.toLowerCase().includes(s.toLowerCase()));

// 취소·환불 ‘규정’ 안내는 취소 통보가 아니다. 이 표현을 걷어 낸 뒤에도 취소 단어가 남아야 취소 메일로 본다.
const policy = /(?:무료|예약|일정|행사|참가|주문|결제)?[ \t]*(?:취소|연기|변경|환불)(?:[ \t]*(?:[·/,&]|및|또는|나|이나)[ \t]*(?:취소|연기|변경|환불))*[ \t]*(?:[·/]?[ \t]*(?:규정|정책|약관|수수료|위약금|기한|방법|문의|가능|불가)|(?:를|을)?[ \t]*(?:원하|희망|하시려|하려|하실)|(?:은|는)[^.\n]{0,30}(?:까지|전까지|가능|불가)|[ \t]*시(?:에는|엔)?(?=[ \t,]))|(?:free[ \t]+)?cancell?ations?[ \t]*(?:policy|policies|fees?|terms|charges?)|(?:non-?|free[ \t]+)?cancell?able|(?:can(?:not)?|may|to)[ \t]+be[ \t]+(?:cancell?ed|postponed)[ \t]+(?:up[ \t]+to|until|before|within)/gi;
const cancelWords = /취소|연기|cancell?ed|cancell?ation|postponed/i;
const changeWords = /변경|조정|앞당|미뤄|옮겨|reschedul|changed|moved to|updated|new time/i;

// 메일이 기존 일정의 취소·변경을 알리는지. 규정 안내 문구는 뺀다.
export function noticeKind(text: string): 'cancelled' | 'changed' | null {
  const rest = text.replace(policy, ' ');
  return cancelWords.test(rest) ? 'cancelled' : changeWords.test(rest) ? 'changed' : null;
}

const titleNoise = /예약|일정|시간|날짜|장소|확정|변경|취소|연기|안내|알림|공지|재안내|확인|완료|조정|되었습니다|됐습니다|합니다|드립니다|booking|reservation|schedule[d]?|rescheduled|confirmed|confirmation|cancell?ed|cancell?ation|postponed|changed|updated?|notice|reminder/gi;
// 회신 표시·안내 단어를 뺀 제목. 숫자는 서로 다른 예약을 구분하므로 남기고, loose일 때만 날짜·시각과 함께 뺀다.
export function normalizedTitle(subject: string, loose = false) {
  let value = subject.normalize('NFKC').toLowerCase().replace(/^(?:\s*(?:re|fw|fwd|회신|답장|전달)\s*[:：])+/i, ' ').replace(titleNoise, ' ');
  if (loose) value = value.replace(/\d+\s*(?:년|월|일|시|분)?(?:으로|로|에)?|오전|오후|\b(?:am|pm)\b/g, ' ');
  return value.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export type MailOrigin = {accountId: string; messageId: string; threadId?: string; from: string; subject: string};
// 새 메일이 이미 등록한 일정을 가리키는지. 같은 대화면 'thread', 변경·취소 문구(notice)가 있고 보낸 주소와 제목이 같으면 'title'.
// 문구 없이 제목만 같은 메일은 ‘예약이 확정되었습니다’처럼 매번 같은 제목을 쓰는 별개 일정일 수 있어 묶지 않는다.
export function sameMailTopic(prior: Pick<MailOrigin, 'from' | 'subject' | 'threadId'>, mail: Pick<MailOrigin, 'from' | 'subject' | 'threadId'>, notice: boolean): 'thread' | 'title' | null {
  if (prior.threadId && mail.threadId && prior.threadId === mail.threadId) return 'thread';
  if (!notice) return null;
  const sender = senderAddress(mail.from);
  if (!sender || senderAddress(prior.from) !== sender) return null;
  const title = normalizedTitle(mail.subject);
  if (title && title === normalizedTitle(prior.subject)) return 'title';
  return normalizedTitle(mail.subject, true) === normalizedTitle(prior.subject, true) ? 'title' : null;
}

// 계정 ID와 message ID로 정해지는 결정적 키. Google Calendar event ID 규칙(base32hex 소문자 5~1024자)에 맞는 hex를 쓴다.
// 재시도·409·서버 재시작 뒤에도 같은 메일은 같은 이벤트 ID라 중복 등록되지 않는다.
export function ruleEventKey(ownerId: string, accountId: string, messageId: string) {
  const key = createHash('sha256').update(['mail-rule', ownerId, accountId, messageId].join('\0')).digest('hex');
  return {key, eventId: 'nm' + key.slice(0, 40).replace(/[^0-9a-f]/g, '')};
}

// Gmail이 받은 메일에 적은 DMARC 결과가 실패인지 본다. 받은 서버는 자기 결과를 맨 위에 붙이므로 첫 헤더만, 그것도 mx.google.com 것만 믿는다.
// 그 아래의 결과나 다른 서버 이름은 보낸 쪽이 미리 써 넣을 수 있다. 결과가 없거나 none이면 실패로 보지 않는다.
export function dmarcFailed(results: string[]) {
  const [top = ''] = results;
  return /^\s*mx\.google\.com(?:\s+\d+)?\s*;/i.test(top) && /[;\s]dmarc\s*=\s*fail\b/i.test(top);
}

export function evaluateRule(rule: CalendarRule | undefined, mail: {accountId: string; ownerId: string; message: InboxMessage; body: string}, now = Date.now()): RuleDecision {
  if (!rule || !rule.enabled || !rule.activatedAt) return {action: 'skip', reason: 'disabled'};
  if (rule.ownerId !== mail.ownerId || rule.accountId !== mail.accountId) return {action: 'skip', reason: 'other-account'};
  const offset = offsetOf(rule.timeZone);
  if (!offset || rule.calendarId !== 'primary' || !rule.senders.length) return {action: 'review', reason: 'invalid-rule'};
  // 없거나 잘못된 메일 날짜(NaN)는 활성화 이후를 증명하지 못하므로 등록하지 않는다.
  if (!(Date.parse(mail.message.date) >= Date.parse(rule.activatedAt))) return {action: 'skip', reason: 'before-activation'};
  const labelOk = !rule.labels?.length || rule.labels.some(label => mail.message.labelIds?.includes(label));
  const sender = senderAddress(mail.message.from);
  if (!labelOk || !(sender ? senderAllowed(rule.senders, sender) : senderMentioned(rule.senders, mail.message.from))) return {action: 'skip', reason: 'not-matched'};
  if (!sender) return {action: 'review', reason: 'sender-unclear'};
  if (mail.message.dmarcFailed) return {action: 'review', reason: 'sender-unverified'};
  const text = mail.message.subject + '\n' + mail.body.slice(0, 20_000);
  const excludes = (value: string) => rule.exclude?.some(word => word && value.toLowerCase().includes(word.toLowerCase()));
  if (excludes(text)) return excludes(text.replace(policy, ' ')) ? {action: 'skip', reason: 'excluded'} : {action: 'review', reason: 'cancel-policy'};
  const times = explicitTimes(text, Date.parse(mail.message.date), offset);
  if (!times) return {action: 'review', reason: 'ambiguous'};
  if (!times.length) return {action: 'review', reason: relative.test(text) ? 'ambiguous' : 'no-date'};
  if (times.length > 1) return {action: 'review', reason: 'ambiguous'};
  // 명시 시간대가 있으면 그것을, 없으면 규칙 시간대를 쓴다. 형식이 틀린 오프셋(+9, +09:0, +15:00)은 오등록 대신 검토로 보낸다.
  const [moment] = times, zone = moment.zone || offset;
  const parts = /^[+-](\d{2}):(\d{2})$/.exec(zone);
  if (parts && (Number(parts[2]) > 59 || Number(parts[1]) * 60 + Number(parts[2]) > 840)) return {action: 'review', reason: 'ambiguous'};
  const start = new Date(moment.start + zone);
  if (!Number.isFinite(start.getTime())) return {action: 'review', reason: 'ambiguous'};
  if (start.getTime() <= now) return {action: 'skip', reason: 'past'};
  const minutes = Math.min(Math.max(rule.durationMinutes ?? 60, 15), 480);
  const end = moment.end ? new Date(moment.end + zone) : new Date(start.getTime() + minutes * 60_000);
  // 하루를 넘는 범위는 한 회의가 아니라 기간 안내일 가능성이 크다.
  if (!(end.getTime() > start.getTime()) || end.getTime() - start.getTime() > 86_400_000) return {action: 'review', reason: 'ambiguous'};
  const title = clip(mail.message.subject.replace(/[\r\n\0]/g, ' ').trim(), 120) || '메일 일정';
  return {action: 'create', ...ruleEventKey(mail.ownerId, mail.accountId, mail.message.id), title,
    start: start.toISOString(), end: end.toISOString(), timeZone: rule.timeZone};
}
