-- Deterministic e2e fixture reproducing the support escalation where a trigger
-- with "PROBLEM event generation mode = Multiple" opens several problems within
-- the same second. Each problem's Description macro must resolve to the item
-- value that generated THAT problem, not the trigger's single most recent value.
--
-- Three trapper values land in the same clock second (9, 2, 6), 1 ns apart, as
-- when Zabbix receives them in one request (zabbix_sender -T, history.push).
-- Each problem/event has the same clock and ns as the value that generated it.
-- `ns` at full precision is what disambiguates them.
--
-- Self-contained and independent of seed.sql / description-macros.sql: its own
-- host group, host, item and trigger, in a separate 9_000_40x id range.
-- Fixtures load in lexicographic order, so this file must not depend on any other.
--
-- ON CONFLICT DO NOTHING keeps it idempotent.

BEGIN;

-- host group + host + membership
INSERT INTO hstgrp (groupid, name, type) VALUES (9000401, 'E2E Multi', 0) ON CONFLICT DO NOTHING;
INSERT INTO hosts (hostid, host, name, status) VALUES (9000401, 'e2e-multi-host', 'e2e-multi-host', 0) ON CONFLICT DO NOTHING;
INSERT INTO hosts_groups (hostgroupid, hostid, groupid) VALUES (9000401, 9000401, 9000401) ON CONFLICT DO NOTHING;

-- trapper item (type 2), unsigned (value_type 3) -> history_uint
INSERT INTO items (itemid, hostid, type, key_, name, value_type, status, delay) VALUES
  (9000401, 9000401, 2, 'e2e.multi.item', 'E2E multi item', 3, 0, '0')
ON CONFLICT DO NOTHING;
INSERT INTO item_rtdata (itemid, state) VALUES (9000401, 0) ON CONFLICT DO NOTHING;

-- Trigger enabled (status 0), High severity (priority 4), "Multiple PROBLEM events"
-- generation mode (type 1). `comments` is the field the Problems panel shows as
-- "Description", matching the customer's own trigger config.
INSERT INTO triggers (triggerid, description, expression, status, priority, flags, type, comments) VALUES
  (9000401, 'E2E multi-event trigger', '{9000401}=1', 0, 4, 0, 1,
   'Value received: {ITEM.VALUE} / Last value received: {ITEM.LASTVALUE}')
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

-- Three trapper values in the same second, 1 ns apart.
INSERT INTO history_uint (itemid, clock, value, ns) VALUES
  (9000401, EXTRACT(EPOCH FROM now())::int - 300, 9, 500000000),
  (9000401, EXTRACT(EPOCH FROM now())::int - 300, 2, 500000001),
  (9000401, EXTRACT(EPOCH FROM now())::int - 300, 6, 500000002)
ON CONFLICT DO NOTHING;

-- Three OPEN problems from the same trigger (source/object 0 = trigger, value 1 =
-- PROBLEM), one per trapper value above, with the same clock/ns as that value.
INSERT INTO events (eventid, source, object, objectid, clock, value, acknowledged, ns, name, severity) VALUES
  (9000401, 0, 0, 9000401, EXTRACT(EPOCH FROM now())::int - 300, 1, 0, 500000000, 'E2E multi-event trigger', 4),
  (9000402, 0, 0, 9000401, EXTRACT(EPOCH FROM now())::int - 300, 1, 0, 500000001, 'E2E multi-event trigger', 4),
  (9000403, 0, 0, 9000401, EXTRACT(EPOCH FROM now())::int - 300, 1, 0, 500000002, 'E2E multi-event trigger', 4)
ON CONFLICT DO NOTHING;

-- r_eventid NULL => still open
INSERT INTO problem (eventid, source, object, objectid, clock, ns, r_eventid, r_clock, r_ns, name, acknowledged, severity) VALUES
  (9000401, 0, 0, 9000401, EXTRACT(EPOCH FROM now())::int - 300, 500000000, NULL, 0, 0, 'E2E multi-event trigger', 0, 4),
  (9000402, 0, 0, 9000401, EXTRACT(EPOCH FROM now())::int - 300, 500000001, NULL, 0, 0, 'E2E multi-event trigger', 0, 4),
  (9000403, 0, 0, 9000401, EXTRACT(EPOCH FROM now())::int - 300, 500000002, NULL, 0, 0, 'E2E multi-event trigger', 0, 4)
ON CONFLICT DO NOTHING;

COMMIT;
