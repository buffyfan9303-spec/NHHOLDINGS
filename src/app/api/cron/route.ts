import {NextRequest} from 'next/server';
import {controller} from '@/server/dashboard.cjs';
import {probeWebsite} from '@/server/operator-desk.cjs';
import {collect} from '@/lib/dashboard';
import {alertStreaks, type Streaks} from '@/lib/cron-health';
import {equal, purgeLimits, safeError} from '@/lib/security';
import {getDB} from '@/lib/db';
import {runMaintenance} from '@/lib/commerce';
import {runPersonalMail} from '@/lib/personal-mail';
import {runPersonalMailRules} from '@/lib/personal-mail-inbox';
import {runPersonalRecurringTasks} from '@/lib/personal-project-planning';
import {runPersonalSocial} from '@/lib/personal-social';

export const dynamic = 'force-dynamic';
export const maxDuration = 180;

type State = {runningSince?: string | null; streaks?: Streaks};
// Logs carry the stage, error kind and a redacted message only: never secrets, tokens or mail content.
const log = (stage: string, error: unknown) => console.error('[cron]', JSON.stringify({stage, ...safeError(error)}));

async function saveState(payload: object) {
  await (await getDB()).query(
    "INSERT INTO nh_documents(workspace,kind,id,data) VALUES('live','system','cron',$1) ON CONFLICT(workspace,kind,id) DO UPDATE SET data=nh_documents.data||excluded.data,updated=now() WHERE nh_documents.data->>'startedAt' IS NULL OR nh_documents.data->>'startedAt' <= excluded.data->>'startedAt'",
    [JSON.stringify(payload)],
  );
}

// Records the start so that a run killed by the platform is visible to the next one.
async function begin(startedAt: string): Promise<Streaks | null> {
  try {
    const previous = (await (await getDB()).query<{data: State}>("SELECT data FROM nh_documents WHERE workspace='live' AND kind='system' AND id='cron'")).rows[0]?.data ?? {};
    const streaks: Streaks = {...previous.streaks};
    const killed = typeof previous.runningSince === 'string' && Date.parse(startedAt) - Date.parse(previous.runningSince) > maxDuration * 1000;
    if (killed) {
      streaks.execution = {...streaks.execution, count: (streaks.execution?.count ?? 0) + 1};
      log('execution', new Error('previous run did not finish'));
      await alertStreaks(streaks).catch(error => log('alert', error));
    }
    await saveState({startedAt, runningSince: startedAt, streaks,
      ...(killed ? {ok: false, error: '이전 예약 실행이 끝나기 전에 끊겼습니다.', interruptedAt: previous.runningSince} : {})});
    return streaks;
  } catch (error) {
    log('state', error);
    return null;
  }
}

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !equal(req.headers.get('authorization') ?? '', 'Bearer ' + secret)) {
    return Response.json({error: 'Unauthorized'}, {status: 401});
  }

  const startedAt = new Date().toISOString();
  const streaks = await begin(startedAt);
  try {
    const publishJob = controller({collect}).then(app => app.tick());
    const followupJob = publishJob.catch(() => undefined).then(async () => (await controller({collect})).followup());
    const names = ['sources', 'publishing', 'maintenance', 'followup', 'personalMail', 'personalSocial', 'recurringTasks', 'mailRules'] as const;
    const results = await Promise.allSettled([
      controller({collect,probe:probeWebsite}).then(app => app.refresh()),
      publishJob,
      getDB().then(runMaintenance),
      followupJob,
      runPersonalMail(),
      runPersonalSocial(),
      runPersonalRecurringTasks(),
      runPersonalMailRules(),
    ]);
    await purgeLimits().catch(error => log('limit-cleanup', error));
    // A rejected stage is a failure; a finished stage that reports failed items is only partial.
    const stages: Record<string, boolean> = {}, values: Record<string, unknown> = {};
    const failures: Record<string, ReturnType<typeof safeError>> = {}, partial: Record<string, number> = {};
    results.forEach((result, index) => {
      const name = names[index];
      stages[name] = result.status === 'fulfilled';
      if (result.status === 'rejected') {
        values[name] = null;
        failures[name] = safeError(result.reason);
        log(name, result.reason);
        if (streaks) streaks[name] = {...streaks[name], count: (streaks[name]?.count ?? 0) + 1};
        return;
      }
      values[name] = result.value ?? null;
      const failed = Number((result.value as {failed?: unknown} | null | undefined)?.failed) || 0;
      if (failed > 0) {
        partial[name] = failed;
        console.warn('[cron]', JSON.stringify({stage: name, failed}));
      }
      // Recurring tasks touch only our own database, so a failed item is our fault: keep it a stage failure as before.
      if (name === 'recurringTasks' && failed > 0) {
        stages[name] = false;
        if (streaks) streaks[name] = {...streaks[name], count: (streaks[name]?.count ?? 0) + 1};
      } else if (streaks) delete streaks[name];
    });
    if (streaks) {
      delete streaks.execution;
      await alertStreaks(streaks).catch(error => log('alert', error));
    }
    const {publishing, maintenance, followup, personalMail, personalSocial, recurringTasks, mailRules} = values;
    const ok = Object.values(stages).every(Boolean);
    const finishedAt = new Date().toISOString();
    const error = ok ? null : '예약 실행의 일부 단계가 실패했습니다.';
    const summary = {publishing, maintenance, followup, personalMail, personalSocial, recurringTasks, mailRules};
    await saveState({startedAt, finishedAt, ...(ok ? {lastSuccessAt: finishedAt} : {}), ok, error, stages,
      failures, partial, runningSince: null, ...(streaks ? {streaks} : {}), ...summary});
    return Response.json({ok, error, stages, failures, partial, ...summary}, {status: ok ? 200 : 500});
  } catch (error) {
    log('execution', error);
    return Response.json({error: '예약 실행 상태를 확인해주세요.'}, {status: 500});
  }
}
