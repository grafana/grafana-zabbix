-- Deterministic e2e fixture: one Zabbix proxy (#2412).
--
-- The Triggers query editor lists proxies when counting triggers by problems.
-- Zabbix 7.0 moved proxies from `hosts` into their own `proxy` table, and
-- proxy.get returns `name` instead of `host`. The e2e stack has no real proxy,
-- so this seeds one for the query editor test.
--
-- Self-contained and independent of seed.sql, in a separate 9_000_30x id range.
-- Fixtures load in lexicographic order, so this file must not depend on any other.
--
-- ON CONFLICT DO NOTHING keeps it idempotent.

BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_name = 'proxy'
  ) THEN
    -- Zabbix 7.0+: operating_mode 0 = active proxy
    INSERT INTO proxy (proxyid, name, operating_mode) VALUES (9000301, 'e2e-proxy', 0)
    ON CONFLICT DO NOTHING;
    INSERT INTO proxy_rtdata (proxyid) VALUES (9000301) ON CONFLICT DO NOTHING;
  ELSE
    -- Before 7.0 a proxy is a host with status 5 (active proxy).
    INSERT INTO hosts (hostid, host, name, status) VALUES (9000301, 'e2e-proxy', 'e2e-proxy', 5)
    ON CONFLICT DO NOTHING;
  END IF;
END $$;

COMMIT;
