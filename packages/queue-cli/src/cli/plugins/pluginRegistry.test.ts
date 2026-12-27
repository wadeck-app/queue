import { describe, expect, it } from 'vitest';
import { isQuietRun, pluginEnvironment, QUIET_RUN_ENV } from './pluginRegistry.js';

describe('isQuietRun', () => {
  it('is true for queue plugin, whatever follows', () => expect(isQuietRun(['plugin', 'distribute', 'apply'], {})).toBe(true));
  it('is true for any command started by a plugin (the variable the plugin passes)', () => expect(isQuietRun(['push', 'e'], { [QUIET_RUN_ENV]: '1' })).toBe(true));
  it('is false for an ordinary command', () => expect(isQuietRun(['push', 'e'], {})).toBe(false));
  it('a plugin gets the variable, so the commands it starts are quiet too', () => expect(pluginEnvironment('/pkg', '/cfg', {})[QUIET_RUN_ENV]).toBe('1'));
});
