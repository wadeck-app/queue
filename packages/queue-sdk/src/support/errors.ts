/** Message of anything that was thrown. Same helper as queue-core's, restated because the SDK has no dependency. */
export function getErrorMessage(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}
