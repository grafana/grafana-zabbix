-- Deterministic e2e fixture for the Problems panel list layout (#2516).
--
-- The trigger name holds a {ITEM.VALUE} macro. Zabbix stored the event name
-- when the problem started, with the item value at that time (4200). The item
-- has a different value now (3900), which is what Zabbix puts into the trigger
-- description when it expands it. The table layout shows the event name, and
-- the list layout must show the same text.
--
-- Self-contained and independent of seed.sql: its own host group, host, item
-- and trigger, in a separate 9_000_40x id range. Fixtures load in lexicographic
-- order, so this file must not depend on any other.
--
-- ON CONFLICT DO NOTHING keeps it idempotent.

BEGIN;

-- host group + host + membership
INSERT INTO hstgrp (groupid, name, type) VALUES (9000401, 'E2E List Layout', 0) ON CONFLICT DO NOTHING;
INSERT INTO hosts (hostid, host, name, status) VALUES (9000401, 'e2e-list-host', 'e2e-list-host', 0) ON CONFLICT DO NOTHING;
INSERT INTO hosts_groups (hostgroupid, hostid, groupid) VALUES (9000401, 9000401, 9000401) ON CONFLICT DO NOTHING;

-- trapper item (type 2), unsigned (value_type 3) -> history_uint
INSERT INTO items (itemid, hostid, type, key_, name, value_type, status, delay) VALUES
  (9000401, 9000401, 2, 'e2e.list.item', 'E2E list item', 3, 0, '0')
ON CONFLICT DO NOTHING;
INSERT INTO item_rtdata (itemid, state) VALUES (9000401, 0) ON CONFLICT DO NOTHING;

-- Trigger (PROBLEM state is set below), enabled (status 0), High severity (priority 4).
INSERT INTO triggers (triggerid, description, expression, status, priority, flags, comments) VALUES
  (9000401, 'E2E list trigger: {ITEM.VALUE}', '{9000401}>0', 0, 4, 0, '')
ON CONFLICT DO NOTHING;

-- Trigger state (value 1 = PROBLEM). Up to Zabbix 7.4 it is the triggers.value
-- column; Zabbix 8.0 moved it to the trigger_rtdata table.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'triggers' AND column_name = 'value'
  ) THEN
    UPDATE triggers SET value = 1 WHERE triggerid IN (9000401);
  ELSE
    INSERT INTO trigger_rtdata (triggerid, value) VALUES (9000401, 1)
    ON CONFLICT (triggerid) DO UPDATE SET value = EXCLUDED.value;
  END IF;
END $$;

INSERT INTO functions (functionid, itemid, triggerid, name, parameter) VALUES
  (9000401, 9000401, 9000401, 'last', '$')
ON CONFLICT DO NOTHING;

-- One open problem. Its name keeps the item value from when it started.
INSERT INTO events (eventid, source, object, objectid, clock, value, acknowledged, ns, name, severity) VALUES
  (9000401, 0, 0, 9000401, EXTRACT(EPOCH FROM now())::int - 3600, 1, 0, 0, 'E2E list trigger: 4200', 4)
ON CONFLICT DO NOTHING;

-- r_eventid NULL => still open
INSERT INTO problem (eventid, source, object, objectid, clock, ns, r_eventid, r_clock, r_ns, name, acknowledged, severity) VALUES
  (9000401, 0, 0, 9000401, EXTRACT(EPOCH FROM now())::int - 3600, 0, NULL, 0, 0, 'E2E list trigger: 4200', 0, 4)
ON CONFLICT DO NOTHING;

-- The item's value since then, which the expanded trigger description shows.
INSERT INTO history_uint (itemid, clock, value, ns)
SELECT 9000401, gs, 3900, 0
FROM generate_series(EXTRACT(EPOCH FROM now())::int - 3000, EXTRACT(EPOCH FROM now())::int, 300) AS gs
ON CONFLICT DO NOTHING;

COMMIT;
