import type {NextRequest} from 'next/server';
import {automationActor} from '@/lib/personal-automation-access';
import {changeInbox, inboxAccounts, inboxLabels, inboxMessages} from '@/lib/personal-mail-inbox';
import {body, failure, MarketError, requireOrigin} from '@/lib/security';

export const dynamic = 'force-dynamic';
const headers = {'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer'};
function rejected(error: unknown) {
  const response = failure(error);
  Object.entries(headers).forEach(([key, value]) => response.headers.set(key, value));
  return response;
}

// 여러 Gmail 계정의 받은편지함 조회와 메일→캘린더 규칙 저장. 조회(GET)는 캘린더에 아무것도 쓰지 않는다. 자동 등록은 cron에서만 한다.
export async function GET(req: NextRequest) {
  try {
    const {id} = await automationActor(req);
    const params = req.nextUrl.searchParams;
    const view = params.get('view') ?? 'accounts';
    if (view === 'accounts') return Response.json(await inboxAccounts(id), {headers});
    if (view === 'inbox') return Response.json(await inboxMessages(id, {accountId: params.get('accountId'), cursor: params.get('cursor')}), {headers});
    if (view === 'labels') return Response.json(await inboxLabels(id, params.get('accountId')), {headers});
    return rejected(new MarketError('지원하는 보기를 선택해 주세요.'));
  } catch (error) {return rejected(error);}
}

export async function POST(req: NextRequest) {
  try {
    requireOrigin(req);
    const {id} = await automationActor(req);
    return Response.json(await changeInbox(id, await body(req)), {headers});
  } catch (error) {return rejected(error);}
}
