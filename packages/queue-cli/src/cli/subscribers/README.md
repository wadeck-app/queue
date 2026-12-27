# subscribers

`queue sub ...` and `list-subscribers`: reading and editing `subscribers.yml`.

- `subCommand.ts`: the `queue sub` commands.
- `subscribersFile.ts`: which file (global or project) is read and written.
- `subscribersEdit.ts`: edits the YAML.
- `subscriberEntry.ts`: applies `--set key=value` to an entry.
- `subscriberChecks.ts`: checks an entry (schema, actions, cycles).
