import type {NextRequest} from 'next/server';
import {accessStatus,canUsePersonalWorkspace,identity} from '@/lib/auth';
import {connectorRedirect,finishConnector} from '@/lib/personal-connectors';
import {inboxOAuth,isInboxCallback} from '@/lib/personal-mail-inbox';

export const dynamic='force-dynamic';
export async function GET(req:NextRequest) {
  // 받은편지함 다계정 연결도 이 등록된 리디렉션 URI로 돌아온다. state가 그 흐름의 쿠키와 맞을 때만 넘긴다.
  if(isInboxCallback(req)) return inboxOAuth(req);
  try {
    const user=await identity(req);
    if(user&&canUsePersonalWorkspace(await accessStatus(user))) {
      return connectorRedirect(req,await finishConnector(req,user.id));
    }
  } catch {}
  return connectorRedirect(req);
}
