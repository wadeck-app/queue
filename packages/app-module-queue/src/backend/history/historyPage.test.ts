import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import yaml from 'js-yaml';
import { DEFAULT_HISTORY_LIMIT, isRecord } from '@wadeck-app/queue-core';

function asRecord(value: unknown): Record<string, unknown> {
	if (!isRecord(value)) {
		throw new Error(`Expected an object in history-page.yaml, got: ${JSON.stringify(value)}`);
	}
	return value;
}

// The page has two horizontal stacks: the filter bar on top and the pagination row below; the structure tests are about the latter
const isPaginationRow = (section: { $type?: unknown; items?: unknown }): boolean =>
	section.$type === 'HorizontalStack' && Array.isArray(section.items) && section.items.some((item) => asRecord(item).$type === 'Pagination');

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

type YamlDoc = Record<string, unknown>;
type Section = Record<string, unknown>;

describe('history-page.yaml pagination structure', () => {
	const yamlPath = join(__dirname, '../../dsl-views/history-page.yaml');
	const yamlContent = readFileSync(yamlPath, 'utf-8');
	const doc = yaml.load(yamlContent) as YamlDoc;

	it('$sources.history.url resolves to GET endpoint', () => {
		const historySource = asRecord(asRecord(doc.$sources).history);
		expect(historySource.url).toBe('/api/modules/queue/history');
	});

	it('$sources.history.params deep-equals page/limit from urlParam', () => {
		const historySource = asRecord(asRecord(doc.$sources).history);
		const params = asRecord(historySource.params);
		expect(params).toEqual({
			page: '$urlParam.page',
			limit: '$urlParam.size',
			// the filters of `queue history`: --event, --subscriber, --status, --project
			event: '$urlParam.event',
			subscriberId: '$urlParam.subscriber',
			status: '$urlParam.status',
			project: '$urlParam.project',
		});
	});

	it('root $type is PageContent', () => {
		expect(doc.$type).toBe('PageContent');
	});

	it('DataTable section has rows bound to $sources.history.entries', () => {
		const sections = doc.sections as Section[];
		const dataTableSection = sections.find((s) => s.$type === 'DataTable');
		expect(dataTableSection).toBeDefined();
		expect(dataTableSection?.rows).toBe('$sources.history.entries');
	});

	it('DataTable has 6 data columns in order: ts, event, eventId, project, matchedCount, totalCount, then the row actions', () => {
		const sections = doc.sections as Section[];
		const dataTableSection = sections.find(
			(s) => s.$type === 'DataTable'
		) as Section;
		const allColumns = dataTableSection?.columns as Array<Record<string, unknown>>;
		expect(allColumns[allColumns.length - 1]?.type).toBe('actions');
		const columns = allColumns.filter((column) => column.type !== 'actions');

		expect(columns).toHaveLength(6);
		expect(columns[0].key).toBe('ts');
		expect(columns[1].key).toBe('event');
		expect(columns[2].key).toBe('eventId');
		expect(columns[3].key).toBe('project');
		expect(columns[4].key).toBe('matchedCount');
		expect(columns[5].key).toBe('totalCount');
	});

	it('DataTable ts column has format: datetime', () => {
		const sections = doc.sections as Section[];
		const dataTableSection = sections.find(
			(s) => s.$type === 'DataTable'
		) as Section;
		const columns = dataTableSection?.columns as Array<Record<string, unknown>>;
		expect(columns[0].format).toBe('datetime');
	});

	it('DataTable eventId column has mono: true', () => {
		const sections = doc.sections as Section[];
		const dataTableSection = sections.find(
			(s) => s.$type === 'DataTable'
		) as Section;
		const columns = dataTableSection?.columns as Array<Record<string, unknown>>;
		expect(columns[2].mono).toBe(true);
	});

	it('HorizontalStack has items key and no children key', () => {
		const sections = doc.sections as Section[];
		const stackSection = sections.find(
			isPaginationRow
		) as Section;
		expect(stackSection).toBeDefined();
		expect(stackSection?.items).toBeDefined();
		expect(stackSection?.children).toBeUndefined();
	});

	it('HorizontalStack uses Tailwind class for gap, align, justify', () => {
		const sections = doc.sections as Section[];
		const stackSection = sections.find(
			isPaginationRow
		) as Section;
		const gapRegex = /^(gap)-/;
		const alignRegex = /^(items)-/;
		const justifyRegex = /^(justify)-/;

		expect(String(stackSection?.gap)).toMatch(gapRegex);
		expect(String(stackSection?.align)).toMatch(alignRegex);
		expect(String(stackSection?.justify)).toMatch(justifyRegex);
	});

	it('HorizontalStack items contains Pagination with urlParam: page, total: $sources.history.total, size: $sources.history.limit', () => {
		const sections = doc.sections as Section[];
		const stackSection = sections.find(
			isPaginationRow
		) as Section;
		const items = stackSection?.items as Section[];
		const paginationNode = items.find((item) => item.$type === 'Pagination');

		expect(paginationNode).toBeDefined();
		expect(paginationNode?.urlParam).toBe('page');
		expect(paginationNode?.total).toBe('$sources.history.total');
		expect(paginationNode?.size).toBe('$sources.history.limit');
	});

	it('HorizontalStack items contains PageSizeSelect with urlParam: size, options: [20, 50, 100]', () => {
		const sections = doc.sections as Section[];
		const stackSection = sections.find(
			isPaginationRow
		) as Section;
		const items = stackSection?.items as Section[];
		const pageSizeNode = items.find((item) => item.$type === 'PageSizeSelect');

		expect(pageSizeNode).toBeDefined();
		expect(pageSizeNode?.urlParam).toBe('size');
		expect(pageSizeNode?.options).toEqual([20, 50, 100]);
	});

	it('PageSizeSelect options include DEFAULT_HISTORY_LIMIT (20)', () => {
		const sections = doc.sections as Section[];
		const stackSection = sections.find(
			isPaginationRow
		) as Section;
		const items = stackSection?.items as Section[];
		const pageSizeNode = items.find(
			(item) => item.$type === 'PageSizeSelect'
		) as Section;
		const options = pageSizeNode?.options as number[];

		expect(DEFAULT_HISTORY_LIMIT).toBe(20);
		expect(options).toContain(DEFAULT_HISTORY_LIMIT);
	});

	it('HorizontalStack items has Pagination before PageSizeSelect', () => {
		const sections = doc.sections as Section[];
		const stackSection = sections.find(
			isPaginationRow
		) as Section;
		const items = stackSection?.items as Section[];

		const paginationIdx = items.findIndex((item) => item.$type === 'Pagination');
		const pageSizeIdx = items.findIndex(
			(item) => item.$type === 'PageSizeSelect'
		);

		expect(paginationIdx).toBeGreaterThan(-1);
		expect(pageSizeIdx).toBeGreaterThan(-1);
		expect(paginationIdx).toBeLessThan(pageSizeIdx);
	});
});

// Replaces the tests of the old expansion, which was one JsonViewer on payloadText with the toggle on payloadText. The expansion now holds two viewers (the details of the
// entry, then the payload) and the toggle is `expandable` (payload or details), so an orphan row, which has no payload, can be opened to read why. Every property the old
// tests asserted on the payload viewer is asserted again on it below.
describe('history-page.yaml row expansion (details, then payload)', () => {
	const yamlPath = join(__dirname, '../../dsl-views/history-page.yaml');
	const doc = yaml.load(readFileSync(yamlPath, 'utf-8')) as YamlDoc;
	const dataTable = (doc.sections as Section[]).find((s) => s.$type === 'DataTable') as Section;
	const expansion = dataTable?.expansion as Section;
	const viewers = (expansion?.items as Section[]) ?? [];
	const payloadViewer = viewers.find((viewer) => viewer.field === 'payloadText') as Section;
	const detailsViewer = viewers.find((viewer) => viewer.field === 'detailsText') as Section;

	it('DataTable offers the expand toggle on rows that have a payload or details (expandable), not only a payload', () => {
		expect(dataTable.expansionCondition).toBe('expandable');
	});

	it('the expansion is a HorizontalStack (a layout the page already uses) of two JsonViewers: the details, then the payload', () => {
		expect(expansion?.$type).toBe('HorizontalStack');
		expect(viewers.map((viewer) => [viewer.$type, viewer.field])).toEqual([['JsonViewer', 'detailsText'], ['JsonViewer', 'payloadText']]);
	});

	it('each viewer reads a plain string field (JsonViewer does String(row[field]), a "$"-prefixed value would be resolved as an expression)', () => {
		expect(payloadViewer.field).toBe('payloadText');
		expect(detailsViewer.field).toBe('detailsText');
	});

	it('each viewer passes the row explicitly (JsonViewer gets no row otherwise and renders an empty block)', () => {
		expect(payloadViewer.row).toBe('$ctx.row');
		expect(detailsViewer.row).toBe('$ctx.row');
	});

	it('each viewer is drawn only when its field exists on the row: the toggle opens a row with details but no payload (orphan) without an empty payload block', () => {
		expect(payloadViewer.$if).toBe('$ctx.row.payloadText');
		expect(detailsViewer.$if).toBe('$ctx.row.detailsText');
	});

	it('caps the height of both blocks so a huge webhook payload cannot push the pagination off-screen', () => {
		// JsonViewer `maxHeight` needs @wadeck-app/dsl-ui >= 2026.10.17-095-7b2c28f1; older frontends ignore it.
		expect(payloadViewer.maxHeight).toBe('20rem');
		expect(detailsViewer.maxHeight).toBe('20rem');
	});

	it('shows an explicit empty state that talks about the page, not the whole history', () => {
		// An out-of-range ?page= (e.g. a stale bookmark) returns an empty page while events exist:
		// "No events recorded yet" would be false there.
		expect(dataTable.emptyMessage).toBe('No events on this page');
	});
});

describe('history-page.yaml filters', () => {
	const sections = (yaml.load(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../dsl-views/history-page.yaml'), 'utf-8')) as { sections: Array<Record<string, unknown>> }).sections;
	// The filter bar is the stack holding the SearchBar inputs (the project header slot comes before it)
	const bar = sections.find((section) => section.$type === 'HorizontalStack' && Array.isArray(section.items) && section.items.some((item) => asRecord(item).$type === 'SearchBar')) as { items: Array<Record<string, unknown>> };

	it('offers event, subscriber and outcome inputs bound to the URL params the source reads', () => {
		expect(bar.items.map((item) => [item.$type, item.urlParam])).toEqual([
			['SearchBar', 'event'],
			['SearchBar', 'subscriber'],
			['CompactSelect', 'status'],
			['CompactSelect', 'project'],
		]);
	});

	it('offers the registered projects, only when there are some, and sends the choice to the history route', () => {
		const select = bar.items.find((item) => item.urlParam === 'project');
		expect(select?.options).toBe('$sources.projects.options');
		expect(select?.$if).toBe('$sources.projects.options.length');
		const doc = yaml.load(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../dsl-views/history-page.yaml'), 'utf-8')) as { $sources: Record<string, { url: string; params?: Record<string, string> }> };
		expect(doc.$sources['projects']?.url).toBe('/api/modules/queue/projects');
		expect(doc.$sources['history']?.params?.['project']).toBe('$urlParam.project');
	});

	// A narrower filter on page 3 would otherwise land on an empty page (needs dsl-ui >= 2026.10.22-124)
	it('sends every filter and the page size back to page 1 when they change', () => {
		const pageSize = sections
			.flatMap((section) => (Array.isArray(section.items) ? (section.items as Array<Record<string, unknown>>) : []))
			.find((item) => item.$type === 'PageSizeSelect');
		for (const control of [...bar.items, pageSize]) {
			expect(control?.resetUrlParams, String(control?.urlParam)).toEqual(['page']);
		}
	});

	it('offers exactly the outcomes the route accepts', () => {
		const select = bar.items.find((item) => item.urlParam === 'status') as { options: Array<{ value: string }> };
		expect(select.options.map((option) => option.value)).toEqual(['success', 'failed', 'dlq', 'filtered']);
	});
});

describe('history-page.yaml project header (slot queue:project-header)', () => {
	const doc = yaml.load(readFileSync(join(__dirname, '../../dsl-views/history-page.yaml'), 'utf-8')) as YamlDoc;
	const sources = asRecord(doc.$sources);

	it('reads the project of the URL through the project-scope route and the contributions through the slot route', () => {
		expect(asRecord(sources.projectScope)).toEqual({ $type: 'http', url: '/api/modules/queue/project-scope', params: { project: '$urlParam.project' } });
		expect(asRecord(sources.projectHeader)).toEqual({ $type: 'http', url: '/api/slots/queue:project-header' });
	});

	it('embeds the ExtensionSlot once, shown only for a known project', () => {
		const slots = (doc.sections as Section[]).filter((section) => section.$type === 'ExtensionSlot');
		expect(slots).toEqual([{ $type: 'ExtensionSlot', $if: '$sources.projectScope.found', items: '$sources.projectHeader' }]);
	});
});
