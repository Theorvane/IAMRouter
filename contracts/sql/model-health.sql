-- Optional offline storage contract for four-layer model health state and probe history.
-- Deliberately NOT registered in runtime migrations (src/storage/postgres-migrations.ts)
-- so existing migration history digests remain intact and rollback is non-destructive.
-- Stores only closed-set status/reason metadata, never prompts, response bodies, or credentials.
-- Runtime integration is optional: absent/incompatible tables keep legacy routing; read-only
-- roles consume cooldowns only; writable roles learn runtime failures/successes.
-- The LXC 125 inference role remains SELECT-only on model_health_state (never INSERT/UPDATE).

CREATE TABLE IF NOT EXISTS model_health_state (
  account_id text NOT NULL CHECK (length(account_id) BETWEEN 1 AND 256),
  model_id text NOT NULL CHECK (length(model_id) BETWEEN 1 AND 256),
  status text NOT NULL CHECK (
    status IN (
      'ok', 'not_found', 'unauthorized', 'rate_limited', 'non_chat', 'error', 'unverified'
    )
  ),
  cooldown_kind text NOT NULL DEFAULT 'none' CHECK (cooldown_kind IN ('none', 'short', 'long')),
  cooldown_until_ms bigint CHECK (cooldown_until_ms IS NULL OR cooldown_until_ms >= 0),
  http_status integer CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599),
  reason_code text CHECK (
    reason_code IS NULL OR reason_code IN (
      'http_200',
      'http_404',
      'http_403',
      'http_401',
      'modality_mismatch',
      'http_400',
      'http_422',
      'http_429',
      'http_5xx',
      'timeout',
      'network_error',
      'unexpected_http_status',
      'unknown_error',
      'origin_blocked',
      'manual_reset'
    )
  ),
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_checked_at_ms bigint NOT NULL CHECK (last_checked_at_ms >= 0),
  last_ok_at_ms bigint CHECK (last_ok_at_ms IS NULL OR last_ok_at_ms >= 0),
  last_source text NOT NULL DEFAULT 'runtime' CHECK (
    last_source IN ('runtime', 'probe', 'audit_backfill', 'manual_reset')
  ),
  manual_override boolean NOT NULL DEFAULT false,
  latency_ms integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
  updated_at_ms bigint NOT NULL CHECK (updated_at_ms >= 0),
  PRIMARY KEY (account_id, model_id),
  CONSTRAINT model_health_state_cooldown_consistency CHECK (
    (cooldown_kind = 'none' AND cooldown_until_ms IS NULL)
    OR (cooldown_kind IN ('short', 'long') AND cooldown_until_ms IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS model_health_probe_events (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id text NOT NULL CHECK (length(account_id) BETWEEN 1 AND 256),
  model_id text NOT NULL CHECK (length(model_id) BETWEEN 1 AND 256),
  probed_at_ms bigint NOT NULL CHECK (probed_at_ms >= 0),
  status text NOT NULL CHECK (
    status IN (
      'ok', 'not_found', 'unauthorized', 'rate_limited', 'non_chat', 'error', 'unverified'
    )
  ),
  http_status integer CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599),
  reason_code text CHECK (
    reason_code IS NULL OR reason_code IN (
      'http_200',
      'http_404',
      'http_403',
      'http_401',
      'modality_mismatch',
      'http_400',
      'http_422',
      'http_429',
      'http_5xx',
      'timeout',
      'network_error',
      'unexpected_http_status',
      'unknown_error',
      'origin_blocked',
      'manual_reset'
    )
  ),
  latency_ms integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
  cooldown_kind text NOT NULL DEFAULT 'none' CHECK (cooldown_kind IN ('none', 'short', 'long')),
  cooldown_until_ms bigint CHECK (cooldown_until_ms IS NULL OR cooldown_until_ms >= 0),
  CONSTRAINT model_health_probe_events_cooldown_consistency CHECK (
    (cooldown_kind = 'none' AND cooldown_until_ms IS NULL)
    OR (cooldown_kind IN ('short', 'long') AND cooldown_until_ms IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS model_health_state_cooldown_idx
  ON model_health_state (cooldown_until_ms)
  WHERE cooldown_until_ms IS NOT NULL;

CREATE INDEX IF NOT EXISTS model_health_state_account_status_idx
  ON model_health_state (account_id, status);

CREATE INDEX IF NOT EXISTS model_health_probe_events_lookup_idx
  ON model_health_probe_events (account_id, model_id, probed_at_ms DESC, event_id DESC);

REVOKE ALL ON model_health_state FROM PUBLIC;
REVOKE ALL ON model_health_probe_events FROM PUBLIC;
REVOKE ALL ON SEQUENCE model_health_probe_events_event_id_seq FROM PUBLIC;

-- Minimal least-privilege grants for deployments opting into this schema:
--   Read-only surfaces (readers / LXC 125 readback):
--     GRANT SELECT ON model_health_state, model_health_probe_events
--       TO iamrouter_self_service_reader;
--     GRANT SELECT ON model_health_state TO iamrouter_lxc125_inference;
--   Gateway runtime (failure learning + readback, no probe-history delete):
--     GRANT SELECT, INSERT, UPDATE ON model_health_state
--       TO iamrouter_self_service_runtime;
--     GRANT INSERT ON model_health_probe_events
--       TO iamrouter_self_service_runtime;
--     GRANT USAGE ON SEQUENCE model_health_probe_events_event_id_seq
--       TO iamrouter_self_service_runtime;
--   Management console (manual reset, probe recording, maintenance):
--     GRANT SELECT, INSERT, UPDATE, DELETE ON model_health_state
--       TO iamrouter_self_service_management;
--     GRANT SELECT, INSERT ON model_health_probe_events
--       TO iamrouter_self_service_management;
--     GRANT USAGE ON SEQUENCE model_health_probe_events_event_id_seq
--       TO iamrouter_self_service_management;
--
-- Optional performance index for Layer 3 read-only verification over gateway_audit_events.
-- Phase 2 runtime treats a missing/unreadable index as unverified ranking (never as an
-- inference failure); install it to enable bounded indexed verified-200 history.
-- Not created automatically here to avoid changing an existing table:
--   CREATE INDEX IF NOT EXISTS gateway_audit_succeeded_time_idx
--     ON gateway_audit_events (occurred_at_ms DESC, event_id DESC)
--     WHERE kind IN ('attempt', 'delegated-attempt')
--       AND details->>'outcome' = 'succeeded';
--
-- Rollback note:
--   This DDL is optional and unregistered. Removing it cleanly leaves all core
--   IAMRouter tables and the migration history digest untouched:
--     DROP TABLE IF EXISTS model_health_probe_events;
--     DROP TABLE IF EXISTS model_health_state;
