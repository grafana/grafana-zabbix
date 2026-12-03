import { test, expect } from '@grafana/plugin-e2e';

/**
 * End-to-end test for the Problems panel's problem details (#2468), against the
 * real provisioned Zabbix backend.
 *
 * Opening a problem's details fetches its events (event.get) and alerts
 * (alert.get). The panel re-renders while the details are open, and each
 * re-render used to fetch both again, so the requests repeated for as long as
 * the details stayed open. They must be sent once per opened problem.
 *
 * Requires the e2e environment (docker-compose.yml) with seeded fixtures.
 */

const PROBLEM = 'E2E problem 0 on e2e-fixture-host';
// Long enough for a re-render loop to show up as repeated requests.
const OBSERVE_MS = 5000;

const isZabbixApi = (url: string) => url.includes('/resources/zabbix-api');
const isMethod = (postData: string | null, method: string) => !!postData && postData.includes(`"${method}"`);

test('opening problem details fetches its events and alerts once', async ({
  gotoDashboardPage,
  readProvisionedDashboard,
  page,
}) => {
  const dashboard = await readProvisionedDashboard({ fileName: 'problems-enabled.json' });
  const dashboardPage = await gotoDashboardPage(dashboard);
  await dashboardPage.waitForPanelsQueriesToComplete();

  const counts = { 'event.get': 0, 'alert.get': 0 };
  page.on('request', (request) => {
    if (!isZabbixApi(request.url())) {
      return;
    }
    for (const method of Object.keys(counts) as Array<keyof typeof counts>) {
      if (isMethod(request.postData(), method)) {
        counts[method]++;
      }
    }
  });

  const alertGetRequest = page.waitForRequest(
    (request) => isZabbixApi(request.url()) && isMethod(request.postData(), 'alert.get'),
    { timeout: 20000 }
  );
  const panel = page.getByRole('region', { name: 'Problems' });
  await panel.getByRole('row').filter({ hasText: PROBLEM }).locator('button:has(i.fa-info-circle)').click();
  await alertGetRequest;
  await expect(panel.locator('.problem-details-container.show')).toBeVisible();

  await page.waitForTimeout(OBSERVE_MS);

  expect(counts['alert.get']).toBe(1);
  expect(counts['event.get']).toBeLessThanOrEqual(1);
});
