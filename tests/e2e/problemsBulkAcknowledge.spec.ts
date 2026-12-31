import { expect, test } from '@grafana/plugin-e2e';

/**
 * Bulk acknowledge in the Problems panel against the real Zabbix backend, on
 * the three open problems of tests/fixtures/multiple-problem-events.sql.
 * The acknowledged problems are unacknowledged at the end to restore the fixture.
 */

const EVENT_IDS = ['9000401', '9000402', '9000403'];
const ACTION_ADD_MESSAGE_AND_ACK = 6;
const ACTION_UNACK = 16;

test.afterEach(async ({ request }) => {
  const response = await request.post('/api/datasources/uid/zabbix-e2e/resources/zabbix-api', {
    data: { method: 'event.acknowledge', params: { eventids: EVENT_IDS, action: ACTION_UNACK } },
  });
  expect(response.ok()).toBe(true);
});

test('acknowledges the selected problems in one request', async ({
  gotoDashboardPage,
  readProvisionedDashboard,
  page,
}) => {
  const dashboard = await readProvisionedDashboard({ fileName: 'problems-bulk-acknowledge.json' });
  const dashboardPage = await gotoDashboardPage(dashboard);
  await dashboardPage.waitForPanelsQueriesToComplete();

  const rows = page.getByRole('checkbox', { name: /^Select problem/ });
  await expect(rows).toHaveCount(3);

  // The checkbox inputs are visually hidden, so force the click
  await page.getByRole('checkbox', { name: 'Select all problems on this page' }).click({ force: true });
  await rows.last().click({ force: true });
  await page.getByRole('button', { name: 'Acknowledge selected (2)' }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Update 2 problems')).toBeVisible();
  await dialog.getByPlaceholder('Message').fill('bulk e2e');
  await dialog.getByText('Acknowledge', { exact: true }).click();

  const requestPromise = page.waitForRequest((r) => !!r.postData()?.includes('"event.acknowledge"'));
  await dialog.getByRole('button', { name: 'Update', exact: true }).click();
  const ackRequest = await requestPromise;
  const { params } = JSON.parse(ackRequest.postData()!);
  expect(params.eventids).toHaveLength(2);
  expect(EVENT_IDS).toEqual(expect.arrayContaining(params.eventids));
  expect(params.action).toBe(ACTION_ADD_MESSAGE_AND_ACK);
  expect((await ackRequest.response())?.status()).toBe(200);

  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Acknowledge selected (0)' })).toBeDisabled();

  // Zabbix stored the acknowledgement on the two selected problems only
  const response = await page.request.post('/api/datasources/uid/zabbix-e2e/resources/zabbix-api', {
    data: {
      method: 'event.get',
      params: { eventids: EVENT_IDS, output: ['eventid', 'acknowledged'], filter: { acknowledged: 1 } },
    },
  });
  const { result } = await response.json();
  expect(result.map((e) => e.eventid).sort()).toEqual([...params.eventids].sort());
});
