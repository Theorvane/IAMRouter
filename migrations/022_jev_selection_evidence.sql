-- Additive durable evidence for reviewed model price/benchmark metadata and parsed provider quota observations.
CREATE TABLE self_service_jev_prices (
  account_id text NOT NULL CHECK(account_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  canonical_origin text NOT NULL CHECK(length(canonical_origin) BETWEEN 9 AND 253 AND canonical_origin ~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  base_path text NOT NULL CHECK(length(base_path)<=256 AND base_path ~ '^(/[A-Za-z0-9_-]+)*$'),
  upstream_model_id text NOT NULL CHECK(upstream_model_id ~ '^[A-Za-z0-9@][A-Za-z0-9._+:/@-]{0,255}$'),
  source_id text NOT NULL CHECK(source_id ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$'),
  revision text NOT NULL CHECK(revision ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$'),
  currency text NOT NULL CHECK(currency='USD'),
  unit text NOT NULL CHECK(unit='million_tokens'),
  input_rate numeric NOT NULL,
  output_rate numeric NOT NULL,
  CHECK(input_rate>=0 AND input_rate<1000000000 AND scale(input_rate)<=12),
  CHECK(output_rate>=0 AND output_rate<1000000000 AND scale(output_rate)<=12),
  observed_at_ms bigint NOT NULL,
  expires_at_ms bigint NOT NULL,
  CHECK(observed_at_ms BETWEEN 0 AND 9007199254740991 AND expires_at_ms BETWEEN observed_at_ms+1 AND LEAST(9007199254740991,observed_at_ms+2592000000)),
  PRIMARY KEY(account_id,canonical_origin,base_path,upstream_model_id)
);
CREATE TABLE self_service_jev_benchmarks (
  account_id text NOT NULL CHECK(account_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  canonical_origin text NOT NULL CHECK(length(canonical_origin) BETWEEN 9 AND 253 AND canonical_origin ~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  base_path text NOT NULL CHECK(length(base_path)<=256 AND base_path ~ '^(/[A-Za-z0-9_-]+)*$'),
  upstream_model_id text NOT NULL CHECK(upstream_model_id ~ '^[A-Za-z0-9@][A-Za-z0-9._+:/@-]{0,255}$'),
  source_id text NOT NULL CHECK(source_id ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$'),
  revision text NOT NULL CHECK(revision ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$'),
  task text NOT NULL CHECK(task IN ('chat','code','vision','reasoning')),
  tier text NOT NULL CHECK(tier IN ('low','mid','high')),
  reviewed_at_ms bigint NOT NULL,
  expires_at_ms bigint NOT NULL,
  CHECK(reviewed_at_ms BETWEEN 0 AND 9007199254740991 AND expires_at_ms BETWEEN reviewed_at_ms+1 AND LEAST(9007199254740991,reviewed_at_ms+15552000000)),
  PRIMARY KEY(account_id,canonical_origin,base_path,upstream_model_id,task)
);
CREATE TABLE self_service_jev_quota (
  account_id text NOT NULL CHECK(account_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  canonical_origin text NOT NULL CHECK(length(canonical_origin) BETWEEN 9 AND 253 AND canonical_origin ~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  base_path text NOT NULL CHECK(length(base_path)<=256 AND base_path ~ '^(/[A-Za-z0-9_-]+)*$'),
  upstream_model_id text NOT NULL,
  scope text NOT NULL CHECK(scope IN ('account','model')),
  CHECK((scope='account' AND upstream_model_id='') OR (scope='model' AND upstream_model_id ~ '^[A-Za-z0-9@][A-Za-z0-9._+:/@-]{0,255}$')),
  source_header_kind text NOT NULL CHECK(source_header_kind='x-ratelimit'),
  unit text NOT NULL CHECK(unit IN ('requests','tokens')),
  remaining bigint NOT NULL CHECK(remaining BETWEEN 0 AND 9007199254740991),
  limit_units bigint CHECK(limit_units BETWEEN 1 AND 9007199254740991 AND remaining<=limit_units),
  reset_at_ms bigint,
  observed_at_ms bigint NOT NULL CHECK(observed_at_ms BETWEEN 0 AND 9007199254740991),
  expires_at_ms bigint NOT NULL,
  CHECK(reset_at_ms IS NULL OR reset_at_ms BETWEEN observed_at_ms+1 AND observed_at_ms+2678400000),
  CHECK(expires_at_ms=LEAST(observed_at_ms+60000,COALESCE(reset_at_ms,observed_at_ms+60000)) AND expires_at_ms<=9007199254740991),
  PRIMARY KEY(account_id,canonical_origin,base_path,upstream_model_id,unit)
);
REVOKE ALL ON self_service_jev_prices,self_service_jev_benchmarks,self_service_jev_quota FROM PUBLIC;
