# dashboard

The counters, series and checks behind the overview, status, activity, outcomes and top-events widgets.

- `status.ts`: the queue's counters, read from its files.
- `activity.ts`: activity over time (`activity`, `activity/series`).
- `outcomes.ts`: outcomes of dispatches.
- `breakdown.ts`: breakdown of events (top events).
- `overviewRange.ts`: time ranges of the overview.
- `health.ts`: health checks.
- `*Widget.test.ts`, `breakdownViews.test.ts`, `timeLabels.test.ts`: the widget views and labels.
