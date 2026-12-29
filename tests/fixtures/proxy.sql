-- Fixture for the proxy tests (problemsProxy.spec.ts and queryEditor.spec.ts).
--
-- Group "E2E Proxy" holds two hosts:
--   * e2e-proxy-host, monitored by proxy "e2e-proxy", with problems A and B,
--   * e2e-direct-host, monitored by the server, with problem C.
-- A and B have the same severity, the same start time and event IDs of different lengths (1000001, 900001),
-- so the severity and last change sorts show whether event IDs compare as numbers.

BEGIN;

-- Zabbix 7.0 moved proxies from the hosts table (status 5 = active proxy) to the proxy table.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'proxy') THEN
    INSERT INTO proxy (proxyid, name, operating_mode) VALUES (9000501, 'e2e-proxy', 0) ON CONFLICT DO NOTHING;
    INSERT INTO proxy_rtdata (proxyid) VALUES (9000501) ON CONFLICT DO NOTHING;
    INSERT INTO hosts (hostid, host, name, status, monitored_by, proxyid) VALUES
      (9000501, 'e2e-proxy-host', 'e2e-proxy-host', 0, 1, 9000501),
      (9000502, 'e2e-direct-host', 'e2e-direct-host', 0, 0, NULL)
    ON CONFLICT DO NOTHING;
  ELSE
    INSERT INTO hosts (hostid, host, name, status) VALUES (9000503, 'e2e-proxy', 'e2e-proxy', 5) ON CONFLICT DO NOTHING;
    INSERT INTO hosts (hostid, host, name, status, proxy_hostid) VALUES
      (9000501, 'e2e-proxy-host', 'e2e-proxy-host', 0, 9000503),
      (9000502, 'e2e-direct-host', 'e2e-direct-host', 0, NULL)
    ON CONFLICT DO NOTHING;
  END IF;
END $$;

INSERT INTO hstgrp (groupid, name, type) VALUES (9000501, 'E2E Proxy', 0) ON CONFLICT DO NOTHING;
INSERT INTO hosts_groups (hostgroupid, hostid, groupid) VALUES
  (9000501, 9000501, 9000501),
  (9000502, 9000502, 9000501)
ON CONFLICT DO NOTHING;

-- trapper items (type 2), unsigned (value_type 3)
INSERT INTO items (itemid, hostid, type, key_, name, value_type, status, delay) VALUES
  (9000501, 9000501, 2, 'e2e.proxy.a', 'E2E proxy item A', 3, 0, '0'),
  (9000502, 9000501, 2, 'e2e.proxy.b', 'E2E proxy item B', 3, 0, '0'),
  (9000503, 9000502, 2, 'e2e.direct.c', 'E2E direct item C', 3, 0, '0')
ON CONFLICT DO NOTHING;
INSERT INTO item_rtdata (itemid, state) VALUES (9000501, 0), (9000502, 0), (9000503, 0) ON CONFLICT DO NOTHING;

-- enabled triggers (status 0), Average severity (priority 3)
INSERT INTO triggers (triggerid, description, expression, status, priority, flags) VALUES
  (9000501, 'E2E proxy problem A', '{9000501}=1', 0, 3, 0),
  (9000502, 'E2E proxy problem B', '{9000502}=1', 0, 3, 0),
  (9000503, 'E2E direct problem C', '{9000503}=1', 0, 3, 0)
ON CONFLICT DO NOTHING;

-- Zabbix 8.0 moved the trigger value from triggers to trigger_rtdata.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'triggers' AND column_name = 'value'
  ) THEN
    UPDATE triggers SET value = 1 WHERE triggerid IN (9000501, 9000502, 9000503);
  ELSE
    INSERT INTO trigger_rtdata (triggerid, value) VALUES (9000501, 1), (9000502, 1), (9000503, 1)
    ON CONFLICT (triggerid) DO UPDATE SET value = EXCLUDED.value;
  END IF;
END $$;

INSERT INTO functions (functionid, itemid, triggerid, name, parameter) VALUES
  (9000501, 9000501, 9000501, 'last', '$'),
  (9000502, 9000502, 9000502, 'last', '$'),
  (9000503, 9000503, 9000503, 'last', '$')
ON CONFLICT DO NOTHING;

-- open problems (source/object 0 = trigger, value 1 = PROBLEM, r_eventid NULL = still open)
INSERT INTO events (eventid, source, object, objectid, clock, value, acknowledged, ns, name, severity) VALUES
  (1000001, 0, 0, 9000501, EXTRACT(EPOCH FROM now())::int - 600, 1, 0, 0, 'E2E proxy problem A', 3),
  (900001, 0, 0, 9000502, EXTRACT(EPOCH FROM now())::int - 600, 1, 0, 0, 'E2E proxy problem B', 3),
  (9000503, 0, 0, 9000503, EXTRACT(EPOCH FROM now())::int - 600, 1, 0, 0, 'E2E direct problem C', 3)
ON CONFLICT DO NOTHING;
INSERT INTO problem (eventid, source, object, objectid, clock, ns, r_eventid, r_clock, r_ns, name, acknowledged, severity) VALUES
  (1000001, 0, 0, 9000501, EXTRACT(EPOCH FROM now())::int - 600, 0, NULL, 0, 0, 'E2E proxy problem A', 0, 3),
  (900001, 0, 0, 9000502, EXTRACT(EPOCH FROM now())::int - 600, 0, NULL, 0, 0, 'E2E proxy problem B', 0, 3),
  (9000503, 0, 0, 9000503, EXTRACT(EPOCH FROM now())::int - 600, 0, NULL, 0, 0, 'E2E direct problem C', 0, 3)
ON CONFLICT DO NOTHING;

COMMIT;
