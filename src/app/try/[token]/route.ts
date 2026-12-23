import {previewByToken, previewPolicy} from '@/lib/personal-create';
import {safeError} from '@/lib/security';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, {params}: {params: Promise<{token: string}>}) {
  const {token} = await params;
  const common = {'Cache-Control':'private, no-store', 'X-Robots-Tag':'noindex, nofollow', 'Referrer-Policy':'no-referrer'};
  let html: string|null;
  try { html = await previewByToken(token); }
  catch (error) {
    // 받은 사람이 살아 있는 링크를 만료로 알지 않게 한다.
    console.error('[try]', JSON.stringify(safeError(error)));
    return new Response('잠시 열 수 없습니다. 조금 뒤에 다시 열어 주세요.', {status:503, headers:{...common, 'Retry-After':'30', 'Content-Type':'text/plain; charset=utf-8'}});
  }
  if (!html) return new Response('시범 링크가 없거나 만료되었습니다.', {status:404, headers:{...common, 'Content-Type':'text/plain; charset=utf-8'}});
  return new Response(html, {headers:{...common, 'Content-Type':'text/html; charset=utf-8', 'Content-Security-Policy':previewPolicy}});
}
