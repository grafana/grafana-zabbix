import { test, expect } from '@grafana/plugin-e2e';
import type { Page } from '@playwright/test';

// Item tag builder and the migration of the free-text item tag filter (query schema 14, issue #1286),
// against the tags in tests/fixtures/tags-item-evaltype.sql:
//   E2E item 0: e2e_a:x, e2e_b:x
//   E2E item 1: e2e_a:x
const DS_UID = 'zabbix-e2e';
const ITEMS = ['E2E item 0', 'E2E item 1'];

const metricsQuery = (overrides: Record<string, unknown>) => ({
  queryType: '0',
  group: { filter: 'E2E' },
  host: { filter: 'e2e-fixture-host' },
  application: { filter: '' },
  itemTag: { filter: '' },
  item: { filter: '/.*/' },
  functions: [],
  options: { showDisabledItems: false, skipEmptyValues: false, disableDataAlignment: false },
  ...overrides,
});

function exploreUrl(query: Record<string, unknown>) {
  const panes = {
    a: {
      datasource: DS_UID,
      queries: [{ refId: 'A', datasource: { type: 'alexanderzobnin-zabbix-datasource', uid: DS_UID }, ...query }],
      range: { from: 'now-6h', to: 'now' },
    },
  };
  return `/explore?schemaVersion=1&orgId=1&panes=${encodeURIComponent(JSON.stringify(panes))}`;
}

const itemsIn = (body: string) => ITEMS.filter((name) => body.includes(name));

// Item names in the next /api/ds/query response.
function nextQueryItems(page: Page) {
  return page
    .waitForResponse((res) => res.url().includes('/api/ds/query') && res.request().method() === 'POST', {
      timeout: 20000,
    })
    .then(async (res) => {
      expect(res.status()).toBe(200);
      return itemsIn(await res.text());
    });
}

const orRadio = (page: Page) => page.getByRole('radio', { name: 'OR', exact: true });
const andOrRadio = (page: Page) => page.getByRole('radio', { name: 'AND/OR' });

test.describe('item tags migrated from the free-text filter', () => {
  test('a tag list becomes Equals rows matched with OR', async ({ page }) => {
    const items = nextQueryItems(page);
    await page.goto(exploreUrl(metricsQuery({ schema: 13, itemTag: { filter: 'e2e_a: x, e2e_b: x' } })));
    expect(await items).toEqual(ITEMS);

    await expect(page.getByLabel('Remove tag filter')).toHaveCount(2);
    await expect(orRadio(page)).toBeChecked();
  });

  test('a single tag keeps matching only that tag', async ({ page }) => {
    const items = nextQueryItems(page);
    await page.goto(exploreUrl(metricsQuery({ schema: 13, itemTag: { filter: 'e2e_b: x' } })));
    expect(await items).toEqual(['E2E item 0']);
    await expect(page.getByLabel('Remove tag filter')).toHaveCount(1);
  });

  test('a regex stays one row, matched with OR, with the AND/OR switch, operator and value disabled', async ({
    page,
  }) => {
    const items = nextQueryItems(page);
    // Matches only e2e_b: x, which only E2E item 0 has, so the check fails if the regex is dropped
    await page.goto(exploreUrl(metricsQuery({ schema: 13, itemTag: { filter: '/^e2e_(b|c): x$/' } })));
    expect(await items).toEqual(['E2E item 0']);

    await expect(page.getByLabel('Remove tag filter')).toHaveCount(1);
    await expect(orRadio(page)).toBeChecked();
    await expect(andOrRadio(page)).toBeDisabled();
    await expect(page.getByPlaceholder('Tag value')).toBeDisabled();
  });

  // Alert rules never go through the frontend migration: the backend converts the legacy filter.
  test('the backend still filters a query that only has the legacy filter', async ({ page, request }) => {
    await page.goto('/');
    const res = await request.post('/api/ds/query', {
      data: {
        from: 'now-6h',
        to: 'now',
        queries: [
          {
            refId: 'A',
            datasource: { type: 'alexanderzobnin-zabbix-datasource', uid: DS_UID },
            ...metricsQuery({ schema: 13, itemTag: { filter: 'e2e_b: x' } }),
          },
        ],
      },
    });
    expect(res.status()).toBe(200);
    expect(itemsIn(await res.text())).toEqual(['E2E item 0']);
  });
});

test('AND/OR on builder rows requires every tag name', async ({ page }) => {
  const orItems = nextQueryItems(page);
  await page.goto(exploreUrl(metricsQuery({ schema: 13, itemTag: { filter: 'e2e_a: x, e2e_b: x' } })));
  expect(await orItems).toEqual(ITEMS);

  const andItems = nextQueryItems(page);
  await andOrRadio(page).click();
  expect(await andItems).toEqual(['E2E item 0']);
});
