import {isIP} from 'node:net';
import {MarketError} from './security';
import {publish as publishYouTube} from '@/server/youtube.cjs';
import type {SocialIdentity, SocialToken} from '@/server/social.cjs';

export const personalProviders = ['instagram', 'threads', 'youtube', 'x'] as const;
export type PersonalProvider = typeof personalProviders[number];
export type SocialDraft = {
  accountId: string;
  provider: PersonalProvider;
  title: string;
  body: string;
  mediaUrl: string;
  videoId: string;
  madeForKids: boolean;
  synthetic: boolean;
  altText?: string;
};

// The existing business workflow may still use legacy Threads origins. These
// translations apply only to the personal workspace and its official API calls.
export function personalAuthorization(id: PersonalProvider, href: string) {
  if (id !== 'threads') return href;
  const url = new URL(href);
  url.hostname = 'threads.com';
  return url.href;
}

export const personalProviderFetch: typeof fetch = (input, init) => {
  if (typeof input === 'string' && input.startsWith('https://graph.threads.net/')) {
    input = 'https://graph.threads.com/' + input.slice('https://graph.threads.net/'.length);
  }
  return fetch(input, init);
};

const threadSegments = new Intl.Segmenter(undefined, {granularity: 'grapheme'});
export function threadLength(value: string) {
  let length = 0;
  for (const {segment} of threadSegments.segment(value)) {
    length += /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(segment)
      ? Buffer.byteLength(segment, 'utf8') : Array.from(segment).length;
  }
  return length;
}

export function imageUrl(input: string) {
  if (!input) return '';
  let url: URL;
  try { url = new URL(input); }
  catch { throw new MarketError('공개 HTTPS 이미지 주소를 확인해 주세요.'); }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!/^https:\/\/[^/?#\s]/u.test(input) || url.protocol !== 'https:' || url.port || url.username || url.password ||
      url.hash || /[\u0000-\u0020\u007f\\]/u.test(input) || !host.includes('.') || isIP(host.replace(/^\[|\]$/g, '')) ||
      /\.(?:localhost|local|internal|home|lan|test|invalid)$/i.test(host)) {
    throw new MarketError('공개 HTTPS 이미지 주소를 확인해 주세요.');
  }
  return url.href;
}

function permalink(provider: PersonalProvider, input: unknown) {
  if (typeof input !== 'string') return '';
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
    if (provider === 'instagram' && ['instagram.com','www.instagram.com'].includes(url.hostname) && /^\/p\/[\w-]+\/?$/.test(url.pathname)) {
      return 'https://www.instagram.com' + url.pathname;
    }
    if (provider === 'threads' && ['threads.net','www.threads.net','threads.com','www.threads.com'].includes(url.hostname) && /^\/@[\w.]+\/post\/[\w-]+\/?$/.test(url.pathname)) {
      return 'https://www.threads.com' + url.pathname;
    }
  } catch {}
  return '';
}

// 플랫폼이 마지막 게시 요청을 분명히 거절해 게시물이 생기지 않은 경우. 이 오류만 다시 승인할 수 있다.
export class SocialPublishRefused extends MarketError {}
const refusals: Record<number, string> = {
  400: '채널이 게시 내용을 받지 않아 게시하지 않았습니다. 내용을 확인한 뒤 다시 승인해 주세요.',
  401: '채널 연결이 만료되어 게시하지 않았습니다. 다시 연결한 뒤 승인해 주세요.',
  403: '채널이 게시를 허용하지 않아 게시하지 않았습니다. 권한과 사용 한도, 같은 글이 이미 있는지 확인한 뒤 다시 승인해 주세요.',
  429: '채널의 게시 한도를 넘어 게시하지 않았습니다. 잠시 뒤 다시 승인해 주세요.',
};

// 게시 요청 자체의 응답에만 쓴다. 상태 코드뿐 아니라 플랫폼의 오류 형식까지 맞아야 거절로 본다.
// 404·408·409·5xx, 중간 서버의 HTML 응답, 일시 오류는 게시 여부를 단정할 수 없어 ‘확인 필요’로 남긴다.
async function assertNotRefused(response: Response, provider: PersonalProvider) {
  if (!Object.hasOwn(refusals, response.status)) return;
  const data = await response.clone().json().catch(() => null);
  if (!data || typeof data !== 'object' || Array.isArray(data)) return;
  if (provider !== 'x') {
    // Google은 code가 HTTP 상태와 같다. Meta는 처리 도중의 알 수 없는 오류(-1·1·2, is_transient)도 400으로 답할 수 있다.
    const error = data.error;
    if (!error || !Number.isInteger(error.code) || error.code <= 2 || error.is_transient === true) return;
  }
  throw new SocialPublishRefused(refusals[response.status], 502);
}

async function meta(path: string, token: string, fields?: Record<string, string>, publishing?: PersonalProvider) {
  const response = await fetch(path, {
    headers: {Authorization: 'Bearer ' + token},
    ...(fields ? {method: 'POST', body: new URLSearchParams(fields)} : {}),
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12_000),
  });
  if (publishing) await assertNotRefused(response, publishing);
  if (!response.ok) throw new MarketError('SNS API 응답을 확인하지 못했습니다. 채널 연결과 게시 상태를 확인해 주세요.', 502);
  const data = await response.json();
  if (!data || typeof data !== 'object' || data.error) throw new MarketError('SNS 응답 형식을 확인할 수 없습니다.', 502);
  return data;
}

function mediaId(value: unknown) {
  if (typeof value !== 'string' || !/^\d{1,40}$/.test(value)) throw new MarketError('SNS 게시 결과를 확인하지 못했습니다.', 502);
  return value;
}

export async function publishPersonalPost(
  post: SocialDraft,
  account: SocialIdentity,
  config: SocialToken,
  container: string,
  beforeWrite: () => Promise<void>,
) {
  if (post.provider === 'youtube') {
    // 공개 전환(PUT) 응답만 살핀다. 그 앞의 영상 조회 실패는 아직 아무것도 바꾸지 않은 단계다.
    // youtube.cjs는 요청 오류를 일반 오류로 바꾸므로 거절은 따로 기억했다가 던진다.
    let refusal: unknown = null;
    const request: typeof fetch = async (input, init) => {
      const response = await fetch(input, init);
      if (init?.method === 'PUT') await assertNotRefused(response, 'youtube').catch(error => {refusal = error;});
      return response;
    };
    return publishYouTube({
      youtubeVideoId: post.videoId, title: post.title, body: post.body,
      youtubeMadeForKids: post.madeForKids, youtubeSynthetic: post.synthetic,
    }, account, config, request, beforeWrite).catch(error => {throw refusal ?? error;});
  }
  if (!/^\d{1,40}$/.test(account.userId)) throw new MarketError('확인된 게시 계정이 필요합니다.', 409);
  if (post.provider === 'x') {
    await beforeWrite();
    const response = await fetch('https://api.x.com/2/tweets', {
      method:'POST', headers:{Authorization:'Bearer ' + config.token, 'Content-Type':'application/json'},
      body:JSON.stringify({text:post.body}), cache:'no-store', redirect:'error', signal:AbortSignal.timeout(12_000),
    });
    await assertNotRefused(response, 'x');
    if (!response.ok) throw new MarketError('X API 프로젝트의 게시 권한과 실제 게시 상태를 확인해 주세요.', 502);
    const externalId = mediaId((await response.json()).data?.id);
    return {externalId, link:'https://x.com/i/web/status/' + externalId};
  }
  const threads = post.provider === 'threads';
  const version = config.version ?? 'v25.0';
  if (!/^v\d{1,3}\.0$/.test(version)) throw new MarketError('Instagram API 버전을 확인해 주세요.', 409);
  const base = threads ? 'https://graph.threads.com/v1.0' : 'https://graph.instagram.com/' + version;
  const accountUrl = base + '/' + account.userId;
  if (!container) {
    const fields: Record<string, string> = threads
      ? {media_type: post.mediaUrl ? 'IMAGE' : 'TEXT', text: post.body, ...(post.mediaUrl ? {image_url: post.mediaUrl} : {})}
      : {image_url: post.mediaUrl, caption: post.body};
    if (post.altText) fields.alt_text = post.altText;
    container = mediaId((await meta(accountUrl + (threads ? '/threads' : '/media'), config.token, fields)).id);
  }
  const field = threads ? 'status' : 'status_code';
  const state = (await meta(base + '/' + mediaId(container) + '?fields=' + field, config.token))[field];
  if (state === 'IN_PROGRESS') return {pending: container};
  if (state !== 'FINISHED') throw new MarketError('SNS 미디어 처리 상태를 확인해 주세요.', 409);
  await beforeWrite();
  const result = await meta(accountUrl + (threads ? '/threads_publish' : '/media_publish'), config.token, {creation_id: container}, post.provider);
  const externalId = mediaId(result.id);
  const info = await meta(base + '/' + externalId + '?fields=permalink', config.token).catch(() => null);
  return {externalId, link: permalink(post.provider, info?.permalink)};
}
