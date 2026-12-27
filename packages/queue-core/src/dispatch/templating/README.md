# templating

Deciding whether a subscriber matches and filling in its command.

- `EventMatcher.ts`: event-name patterns (`*`, `>`).
- `PayloadFilter.ts`: `when:` payload filters.
- `commandTemplate.ts`: `{{ path }}` rendering of `cli` commands, quoted for the shell (`*Hardening`, `*Tables` tests cover injection cases).
- `refResolver.ts`: lazy `$eventRef` payload references.
