import { test, expect } from '@grafana/plugin-e2e';

// The proxy.sql fixture puts problems A and B behind proxy "e2e-proxy" and problem C on a host without a proxy.
// The dashboard filters by that proxy, shows the Proxy column and keeps the panel's default sort by last change.
const PANEL = 'Problems via proxy';

test('filters problems by proxy and shows the proxy name', async ({
  gotoDashboardPage,
  readProvisionedDashboard,
  page,
}) => {
  const dashboard = await readProvisionedDashboard({ fileName: 'problems-proxy.json' });
  const dashboardPage = await gotoDashboardPage(dashboard);
  await dashboardPage.waitForPanelsQueriesToComplete();

  const panel = page.getByRole('region', { name: PANEL });
  await expect(panel.getByRole('row').filter({ hasText: 'E2E proxy problem A' })).toContainText('e2e-proxy');
  await expect(panel.getByRole('row').filter({ hasText: 'E2E proxy problem B' })).toContainText('e2e-proxy');
  await expect(panel.getByText('E2E direct problem C')).toHaveCount(0);
});

test('orders problems of the same severity and start time by event ID as numbers', async ({
  gotoDashboardPage,
  readProvisionedDashboard,
  page,
}) => {
  const dashboard = await readProvisionedDashboard({ fileName: 'problems-proxy.json' });
  const dashboardPage = await gotoDashboardPage(dashboard);
  await dashboardPage.waitForPanelsQueriesToComplete();

  const rows = page.getByRole('region', { name: PANEL }).getByRole('row').filter({ hasText: 'E2E proxy problem' });
  await expect(rows).toHaveText([/E2E proxy problem A/, /E2E proxy problem B/]);
});
