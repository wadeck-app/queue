# actions

The `type: action` subscribers: the plugin contract, its registry and the generic `emit` action.

- `ActionPlugin.ts`: the contract of an action plugin.
- `ActionRegistry.ts`, `createActionRegistry.ts`: the set of plugins a process can run.
- `emit.ts`: the generic `emit` action.
- `renderActionTemplate.ts`: `{{ payload... }}` rendering of `with:` values.
- `findActionCycles.ts`: detects action chains that loop.
- `hopCap.ts`, `EmissionBudget.ts`: depth and width limits of a chain.
