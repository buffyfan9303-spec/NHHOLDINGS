import type {NextRequest} from 'next/server';
import {inboxOAuth} from '@/lib/personal-mail-inbox';

export const dynamic = 'force-dynamic';

// 수신 전용 Gmail OAuth. 기존 발송 OAuth(/api/personal/mail/oauth)와 쿠키·문서·콜백이 분리돼 있다.
export async function GET(req: NextRequest) {
  return inboxOAuth(req);
}
