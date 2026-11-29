import {NextRequest} from 'next/server';
import {controller} from '@/server/dashboard.cjs';
import {probeWebsite} from '@/server/operator-desk.cjs';
import {collect} from '@/lib/dashboard';
import {equal} from '@/lib/security';
import {getDB} from '@/lib/db';
import {runMaintenance} from '@/lib/commerce';
import {runPersonalMail} from '@/lib/personal-mail';
import {runPersonalMailRules} from '@/lib/personal-mail-inbox';
import {runPersonalRecurringTasks} from '@/lib/personal-project-planning';
import {runPersonalSocial} from '@/lib/personal-social';

export const dynamic = 'force-dynamic';
export const maxDuration = 180;

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !equal(req.headers.get('authorization') ?? '', 'Bearer ' + secret)) {
    return Response.json({error: 'Unauthorized'}, {status: 401});
  }

  const startedAt = new Date().toISOString();
  try {
    const publishJob = controller({collect}).then(app => app.tick());
    const followupJob = publishJob.catch(() => undefined).then(async () => (await controller({collect})).followup());
    const [sources, publishing, maintenance, followup, personalMail, personalSocial, recurringTasks, mailRules] = await Promise.allSettled([
      controller({collect,probe:probeWebsite}).then(app => app.refresh()),
      publishJob,
      getDB().then(runMaintenance),
      followupJob,
      runPersonalMail(),
      runPersonalSocial(),
      runPersonalRecurringTasks(),
      runPersonalMailRules(),
    ]);
    const stages = {
      sources: sources.status === 'fulfilled',
      publishing: publishing.status === 'fulfilled',
      maintenance: maintenance.status === 'fulfilled',
      followup: followup.status === 'fulfilled',
      personalMail: personalMail.status === 'fulfilled',
      personalSocial: personalSocial.status === 'fulfilled',
      recurringTasks: recurringTasks.status === 'fulfilled' && recurringTasks.value.failed===0,
      mailRules: mailRules.status === 'fulfilled',
    };
    const ok = Object.values(stages).every(Boolean);
    const finishedAt = new Date().toISOString();
    const error = ok ? null : '예약 실행의 일부 단계가 실패했습니다.';
    const payload = {
      startedAt, finishedAt, ...(ok ? {lastSuccessAt: finishedAt} : {}), ok, error, stages,
      publishing: publishing.status === 'fulfilled' ? publishing.value ?? null : null,
      maintenance: maintenance.status === 'fulfilled' ? maintenance.value : null,
      followup: followup.status === 'fulfilled' ? followup.value : null,
      personalMail: personalMail.status === 'fulfilled' ? personalMail.value : null,
      personalSocial: personalSocial.status === 'fulfilled' ? personalSocial.value : null,
      recurringTasks: recurringTasks.status === 'fulfilled' ? recurringTasks.value : null,
      mailRules: mailRules.status === 'fulfilled' ? mailRules.value : null,
    };
    await (await getDB()).query(
      "INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','system','cron',$1) ON CONFLICT(workspace,kind,id) DO UPDATE SET data=nh_documents.data||excluded.data,updated=now() WHERE nh_documents.data->>'startedAt' IS NULL OR nh_documents.data->>'startedAt' <= excluded.data->>'startedAt'",
      [JSON.stringify(payload)],
    );
    return Response.json({ok, error, stages, publishing: payload.publishing, maintenance: payload.maintenance, followup: payload.followup,
      personalMail:payload.personalMail,personalSocial:payload.personalSocial,recurringTasks:payload.recurringTasks,mailRules:payload.mailRules}, {status: ok ? 200 : 500});
  } catch {
    return Response.json({error: '예약 실행 상태를 확인해주세요.'}, {status: 500});
  }
}
