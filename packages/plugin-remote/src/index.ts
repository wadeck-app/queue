// violations-suppress: ts/no-barrel-index package entry point (package.json main/types): its exports are the package's public API, deleting it would expose dist internals to every consumer
export { remoteAction, createRemoteAction } from './remoteAction.js';
export type { RemoteManifest, RemoteManifestEntry } from './remoteCommand.js';
export { followRemote } from './followRemote.js';
export type { FollowRemoteOptions, FollowRemoteDeps, FollowRemoteResult, FollowRemoteFailure } from './followRemote.js';
export { createNodeMachineRunner, MACHINE_RUN_CODES } from './machineRunner.js';
export type { MachineRunner, MachineCall, MachineOutcome } from './machineRunner.js';
export { SLICE_SECONDS, REMOTE_EVENT_MAX_CHARS, PUSH_ALLOW_ENTRY, RemoteCommandError, allowLine, manifestPipeline, remoteManifest, waitAllowEntries, waitInputProblem, whenPathOf } from './remoteCommand.js';
