-- Disposable offline synthetic fixture only. Never part of production001–019.
CREATE TABLE offline_broker_state (
  id integer PRIMARY KEY CHECK(id = 1),
  policy jsonb
);
INSERT INTO offline_broker_state VALUES(1, NULL);
CREATE TABLE offline_broker_nonces (
  nonce text PRIMARY KEY,
  correlation uuid NOT NULL UNIQUE,
  state text NOT NULL CHECK(state IN ('admitted','started','completed'))
);
CREATE TABLE offline_broker_counters (
  scope text PRIMARY KEY,
  requests bigint NOT NULL CHECK(requests >= 0),
  tokens bigint NOT NULL CHECK(tokens >= 0),
  bytes bigint NOT NULL CHECK(bytes >= 0),
  liability bigint NOT NULL CHECK(liability >= 0),
  active bigint NOT NULL CHECK(active >= 0)
);
CREATE TABLE offline_broker_audit (
  sequence bigserial PRIMARY KEY,
  correlation uuid NOT NULL,
  action text NOT NULL CHECK(action IN ('admitted','contact-intent','completed','denied')),
  epoch text NOT NULL,
  principal text,
  route_version text,
  at_seconds bigint NOT NULL
);
