// What `queue push --from-machine-log` pushes: the id of the replicated command as the origin id, and whether the entry is a replay.
import { getErrorMessage } from '@wadeck-app/queue-core';
import { DistributeConfigError, loadDistributeConfig } from '../command/distributeConfig.js';
import { readMachineLogContext, replayVerdict } from './machineLogContext.js';

export type MachineLogPush = { ok: true; originId: string; replayed: boolean; audit: string } | { ok: false; message: string };

export function resolveMachineLogPush(env: NodeJS.ProcessEnv, configDir: string, nowMs: number): MachineLogPush {
  const read = readMachineLogContext(env);
  if (!read.ok) {
    return read;
  }
  let config;
  try {
    config = loadDistributeConfig(configDir);
  } catch (error) {
    if (error instanceof DistributeConfigError) {
      return { ok: false, message: getErrorMessage(error) };
    }
    throw error;
  }
  const verdict = replayVerdict(read.context, nowMs, { maxAgeMs: config.replayMaxAgeMs, futureToleranceMs: config.futureToleranceMs });
  if (verdict.kind === 'refused') {
    return { ok: false, message: verdict.message };
  }
  return { ok: true, originId: read.context.proposalId, replayed: verdict.replayed, audit: verdict.audit };
}
