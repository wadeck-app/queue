import { getErrorMessage } from '@wadeck-app/queue-core';
/**
 * `queue push <event> --stdin`: the JSON payload comes from the standard input instead of the command line. It exists for a caller that must not put data in the
 * command text: a `machine run` on a peer allows a command by its exact text (or a typed template) and carries the data on the stdin channel, 512 KiB at most.
 */

/** The most a stdin payload may hold: what `machine run --stdin` can carry; a larger input is refused instead of cut. */
export const STDIN_PAYLOAD_MAX_BYTES = 512 * 1024;

export interface StdinSource {
  isTTY?: boolean;
  setEncoding(encoding: 'utf8'): unknown;
  on(event: 'data', listener: (chunk: string) => void): unknown;
  on(event: 'end', listener: () => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export type StdinPayloadResult = { ok: true; payload: unknown } | { ok: false; message: string };

/** Reads the whole stdin as one JSON document. A terminal, an empty input, an oversized one and invalid JSON are each said with the fix, never read as `null`. */
export function readStdinPayload(stdin: StdinSource, maxBytes: number = STDIN_PAYLOAD_MAX_BYTES): Promise<StdinPayloadResult> {
  if (stdin.isTTY === true) {
    return Promise.resolve({ ok: false, message: '--stdin reads the payload from the standard input, but it is a terminal. Fix: pipe the JSON in (echo \'{"k":1}\' | queue push <event> --stdin) or give it as the second argument.' });
  }
  return new Promise((resolve) => {
    let text = '';
    let size = 0;
    let done = false;
    const finish = (result: StdinPayloadResult): void => {
      if (!done) {
        done = true;
        resolve(result);
      }
    };
    stdin.setEncoding('utf8');
    stdin.on('data', (chunk) => {
      size += Buffer.byteLength(chunk, 'utf8');
      if (size > maxBytes) {
        finish({ ok: false, message: `the payload on stdin is over ${maxBytes} bytes: it was not sent. Fix: send a smaller payload (an id and a reference instead of the whole document).` });
        return;
      }
      text += chunk;
    });
    stdin.on('error', (error) => finish({ ok: false, message: `could not read the payload from stdin: ${getErrorMessage(error)}` }));
    stdin.on('end', () => {
      if (done) {
        return;
      }
      if (text.trim() === '') {
        finish({ ok: false, message: 'the standard input is empty: --stdin needs one JSON document. Fix: pipe the payload in, or give it as the second argument.' });
        return;
      }
      try {
        finish({ ok: true, payload: JSON.parse(text) });
      } catch (error) {
        finish({ ok: false, message: `the payload on stdin is not valid JSON (${getErrorMessage(error)}). Fix: send one JSON document, for example {"key":"value"}.` });
      }
    });
  });
}
