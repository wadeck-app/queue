// The seam between the distribute plugin and `machine distribute`: ONE call proposes ONE replicated command (a text of distributeCommand.ts) with the payload on stdin.
// Nothing else in the plugin knows a process. The real runner is NOT written yet: `machine distribute run` does not exist (machine-owner builds it), and its arguments and
// answer must not be guessed here. Tests inject a fake; the action is not registered in builtinActions until a real runner exists.

/** One proposal. `command` was built by pushCommandText (alias, typed values only). */
export interface DistributeCall {
  /** The replicated command text, e.g. `<@queue> push on.thing --stdin --from-machine-log --apply-schema 1 --cli-foreground`. */
  command: string;
  /** The payload as JSON text: the stdin of the command on every node. */
  stdin: string;
  /** How long the caller waits for the proposal to be accepted before it gives up and reports `timeout`. */
  timeoutMs: number;
  /** Aborted: the caller gives this call up. */
  signal?: AbortSignal;
}

export type DistributeOutcome =
  /** The log accepted the command; `proposalId` is the id every node will see as MACHINE_LOG_PROPOSAL_ID. */
  | { kind: 'proposed'; proposalId?: string }
  /** machine refused or failed: its sentence, and its stable code when it printed one. */
  | { kind: 'failed'; message: string; code?: string }
  | { kind: 'timeout' };

export interface DistributeRunner {
  run(call: DistributeCall): Promise<DistributeOutcome>;
}
