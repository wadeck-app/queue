import { describe, expect, it } from 'vitest';
import { BUILTIN_ACTION_PLUGINS, createBuiltinActionRegistry } from './builtinActions.js';

describe('built-in action plugins', () => {
  it('ships emit (core), agent-wake, remote and distribute', () => {
    expect(BUILTIN_ACTION_PLUGINS.map((plugin) => plugin.name).sort()).toEqual(['agent-wake', 'distribute', 'remote']);
    expect(createBuiltinActionRegistry().get('distribute')).toBeDefined();
  });
  it('distribute refuses a templated event name at validation, naming the fix', () => {
    const plugin = BUILTIN_ACTION_PLUGINS.find((candidate) => candidate.name === 'distribute')!;
    expect(plugin.validate({ event: '{{ payload.x }}' }, { event: 'on.x' })).toContain('literal event name');
  });
});
