import {previewByToken, previewPolicy} from '@/lib/personal-create';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, {params}: {params: Promise<{token: string}>}) {
  const {token} = await params;
  const html = await previewByToken(token).catch(() => null);
  const common = {'Cache-Control':'private, no-store', 'X-Robots-Tag':'noindex, nofollow', 'Referrer-Policy':'no-referrer'};
  if (!html) return new Response('시범 링크가 없거나 만료되었습니다.', {status:404, headers:{...common, 'Content-Type':'text/plain; charset=utf-8'}});
  return new Response(html, {headers:{...common, 'Content-Type':'text/html; charset=utf-8', 'Content-Security-Policy':previewPolicy}});
}
