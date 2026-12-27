export function getErrorMessage(e: unknown): string {
  if (e instanceof Error) {
    const { message } = e;
    return message;
  }
  return String(e);
}
