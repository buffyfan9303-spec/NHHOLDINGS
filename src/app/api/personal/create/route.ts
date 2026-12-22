import type {NextRequest} from 'next/server';
import {automationActor} from '@/lib/personal-automation-access';
import {changeCreation, createCreation, listCreations, refineBrief} from '@/lib/personal-create';
import {changeJev, jevStatus} from '@/lib/personal-jev';
import {body, failure, sharedLimit, requireOrigin} from '@/lib/security';

export const dynamic = 'force-dynamic';
// AI 내용 생성(최대 3회 요청)과 제공자 전환까지 한 요청 안에서 끝낸다. 안쪽 제한 시간(270초)이 먼저 끝나 결과나 실패를 저장한다. 고쳐 만들기(parentId)도 같은 create 요청이다.
export const maxDuration = 300;
const headers = {'Cache-Control': 'private, no-store'};

function rejected(error: unknown) {
  const response = failure(error);
  response.headers.set('Cache-Control', headers['Cache-Control']);
  return response;
}

export async function GET(req: NextRequest) {
  try {
    const actor = await automationActor(req);
    const [list, jev] = await Promise.all([listCreations(actor.id), jevStatus(actor.id)]);
    return Response.json({...list, jev}, {headers});
  } catch (error) {
    return rejected(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    requireOrigin(req);
    const actor = await automationActor(req);
    const input = await body(req);
    if (input.action === 'create') {
      await sharedLimit('personal-create:' + actor.id, 6);
      return Response.json(await createCreation(actor, input, req.signal), {headers});
    }
    // 요청 다듬기는 저장하지 않는 제안이라 만들기와 따로 센다(분당 10회).
    if (input.action === 'refine') {
      await sharedLimit('personal-refine:' + actor.id, 10);
      return Response.json(await refineBrief(actor, input, req.signal), {headers});
    }
    if (input.action === 'jev-save' || input.action === 'jev-remove') return Response.json(await changeJev(actor.id, input), {headers});
    return Response.json(await changeCreation(actor, input), {headers});
  } catch (error) {
    return rejected(error);
  }
}
