import { CachingProxy } from './cachingProxy';

describe('CachingProxy', () => {
  // Dashboards put a circular scene object in scopedVars, next to fields that change on every request
  const sceneRequest = (requestId: string, options: { consolidateBy: string; intervalMs: number }) => {
    const sceneObject: any = {};
    sceneObject.parent = sceneObject;
    return { requestId, scopedVars: { __sceneObject: { value: sceneObject } }, ...options };
  };
  const items = [{ itemid: '1' }];

  let connector: { getTrends: jest.Mock };
  let getTrends: any;

  beforeEach(() => {
    connector = {
      getTrends: jest.fn((_items, _from, _to, options) =>
        Promise.resolve(`${options.consolidateBy} ${options.intervalMs}`)
      ),
    };
    const proxy = new CachingProxy({ enabled: true, ttl: 60000 });
    getTrends = proxy.proxifyWithCache(connector.getTrends, 'getTrends', connector);
  });

  it('should not share a dashboard request between queries with another function or interval', async () => {
    const results = await Promise.all([
      getTrends(items, 0, 100, sceneRequest('Q1', { consolidateBy: 'min', intervalMs: 1000 })),
      getTrends(items, 0, 100, sceneRequest('Q1', { consolidateBy: 'max', intervalMs: 1000 })),
      getTrends(items, 0, 100, sceneRequest('Q1', { consolidateBy: 'max', intervalMs: 5000 })),
    ]);

    expect(results).toEqual(['min 1000', 'max 1000', 'max 5000']);
  });

  it('should reuse the result of an equal dashboard query', async () => {
    const options = { consolidateBy: 'max', intervalMs: 1000 };
    await Promise.all([
      getTrends(items, 0, 100, sceneRequest('Q1', options)),
      getTrends(items, 0, 100, sceneRequest('Q2', options)),
    ]);
    await getTrends(items, 0, 100, sceneRequest('Q3', options));

    expect(connector.getTrends).toHaveBeenCalledTimes(1);
  });
});
