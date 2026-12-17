import { test, expect } from '@grafana/plugin-e2e';

/**
 * End-to-end test for the Problems panel list layout (#2516), against the real
 * provisioned Zabbix backend.
 *
 * The fixture seeds a trigger named `E2E list trigger: {ITEM.VALUE}` with one
 * open problem. The event name kept the item value from when the problem started
 * (4200); the item's value is 3900 now. Zabbix expands the trigger description
 * with the current value, so the two texts differ.
 *
 * The table layout shows the event name. The list layout must show the same
 * text, not the trigger description with today's value.
 *
 * Both panels use "history" mode: the "problems" mode already copies the event
 * name into the description, so it would pass without the fix.
 *
 * Requires the e2e environment (docker-compose.yml) with seeded fixtures.
 */

const EVENT_NAME = 'E2E list trigger: 4200';
const CURRENT_DESCRIPTION = 'E2E list trigger: 3900';

test('the list layout shows the event name, like the table layout', async ({
  gotoDashboardPage,
  readProvisionedDashboard,
  page,
}) => {
  const dashboard = await readProvisionedDashboard({ fileName: 'problems-list-layout.json' });
  const dashboardPage = await gotoDashboardPage(dashboard);
  await dashboardPage.waitForPanelsQueriesToComplete();

  const table = page.getByRole('region', { name: 'Problems in table layout' });
  await expect(table.getByRole('row').filter({ hasText: EVENT_NAME })).toBeVisible();

  const list = page.getByRole('region', { name: 'Problems in list layout' });
  await expect(list.locator('.zabbix-trigger-name')).toHaveText(EVENT_NAME);
  await expect(list).not.toContainText(CURRENT_DESCRIPTION);
});
