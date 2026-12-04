import { test, expect } from '@grafana/plugin-e2e';

/**
 * End-to-end test for the Problems panel's problem details (#2468), against the
 * real provisioned Zabbix backend.
 *
 * Opening a problem's details fetches its events (event.get) and alerts
 * (alert.get). The panel recreates its fetch callbacks on every render, and the
 * details used to fetch again whenever they changed. So any re-render that
 * brings no new data sent both requests again, and a panel that kept
 * re-rendering kept sending them. Resizing the panel is a re-render the test
 * can drive. A data refresh still has to fetch again, once, so the timeline
 * picks up new acknowledges.
 *
 * Requires the e2e environment (docker-compose.yml) with seeded fixtures.
 */

const PROBLEM = 'E2E problem 0 on e2e-fixture-host';
const RESIZES = [
  { width: 1200, height: 800 },
  { width: 1000, height: 800 },
  { width: 1280, height: 720 },
];

const isZabbixApi = (url: string) => url.includes('/resources/zabbix-api');
const isMethod = (postData: string | null, method: string) => !!postData && postData.includes(`"${method}"`);

test('problem details fetch once per data refresh, not on every re-render', async ({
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
  const nextAlertGet = () =>
    page.waitForRequest((request) => isZabbixApi(request.url()) && isMethod(request.postData(), 'alert.get'), {
      timeout: 20000,
    });

  const panel = page.getByRole('region', { name: 'Problems' });
  const opened = nextAlertGet();
  await panel.getByRole('row').filter({ hasText: PROBLEM }).locator('button:has(i.fa-info-circle)').click();
  await opened;
  await expect(panel.locator('.problem-details-container.show')).toBeVisible();

  for (const size of RESIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(1000);
  }
  expect(counts['alert.get']).toBe(1);
  expect(counts['event.get']).toBe(1);

  const refetched = nextAlertGet();
  await dashboardPage.refreshDashboard();
  await refetched;
  await page.waitForTimeout(2000);
  expect(counts['alert.get']).toBe(2);
  expect(counts['event.get']).toBe(2);
});
