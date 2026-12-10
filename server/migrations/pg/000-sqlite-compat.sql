-- SQLite functions the app's SQL uses, for the Postgres compatibility layer (server/platform/db/pg/translate.ts renames
-- strftime → sqlite_strftime and so on). Applied at every start before the numbered migrations (CREATE OR REPLACE:
-- idempotent, not recorded in schema_migrations). Lives in the app schema, next to the tables.

-- citext (case-insensitive text, SQLite's COLLATE NOCASE) lives in `public`, shared by every schema in the database.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'citext') THEN
    BEGIN
      CREATE EXTENSION citext WITH SCHEMA public;
    EXCEPTION WHEN unique_violation OR duplicate_object THEN NULL; -- created concurrently by another process
    END;
  END IF;
END $$;

-- unaccent, for search: FTS5's unicode61 tokenizer folds diacritics ("café" finds "cafe" and back). In `public` like
-- citext. A trusted extension (CREATE on the database is enough); without it search keeps working, accents unfolded.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'unaccent') THEN
    BEGIN
      CREATE EXTENSION unaccent WITH SCHEMA public;
    EXCEPTION
      WHEN unique_violation OR duplicate_object THEN NULL; -- created concurrently by another process
      WHEN insufficient_privilege OR undefined_file OR feature_not_supported THEN
        RAISE WARNING 'notivelo: extension unaccent not available (%): search will not fold accents like SQLite does', SQLERRM;
    END;
  END IF;
END $$;

-- Search text config, like FTS5's `porter unicode61`: words as in 'simple', accents folded (unaccent), stemmed with
-- the original Porter stemmer (Snowball 'porter', the algorithm FTS5's porter tokenizer implements; Snowball
-- 'english' is Porter2 and stems differently: "news", "has", "keys", "generously"), no stop words dropped (FTS5 drops
-- none), one-letter words kept. Created once per schema; the search columns (generated tsv, 034-baseline.sql) and
-- queries name it. A schema whose config maps to other dictionaries (before v1.5.61: Snowball english, no unaccent)
-- is remapped here and its stored search vectors recomputed (an UPDATE of the same values regenerates `tsv`): no
-- table or column changes.
DO $$
DECLARE
  ua oid;
  stem oid;
  want oid[];
  stale boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_ts_dict WHERE dictname = 'nv_porter_stem' AND dictnamespace = current_schema()::regnamespace) THEN
    CREATE TEXT SEARCH DICTIONARY nv_porter_stem (TEMPLATE = snowball, Language = porter);
  END IF;
  SELECT d.oid INTO stem FROM pg_ts_dict d WHERE d.dictname = 'nv_porter_stem' AND d.dictnamespace = current_schema()::regnamespace;
  SELECT d.oid INTO ua FROM pg_ts_dict d JOIN pg_extension e ON e.extname = 'unaccent' AND d.dictnamespace = e.extnamespace
    WHERE d.dictname = 'unaccent';
  want := CASE WHEN ua IS NULL THEN ARRAY[stem] ELSE ARRAY[ua, stem] END;
  IF NOT EXISTS (SELECT 1 FROM pg_ts_config WHERE cfgname = 'nv_porter' AND cfgnamespace = current_schema()::regnamespace) THEN
    CREATE TEXT SEARCH CONFIGURATION nv_porter (COPY = pg_catalog.simple);
  END IF;
  -- Every word token type must map to exactly `want`, in order.
  SELECT bool_or(coalesce(m.dicts, '{}') IS DISTINCT FROM want) INTO stale
    FROM unnest(ARRAY['asciiword', 'word', 'numword', 'asciihword', 'hword', 'numhword', 'hword_asciipart', 'hword_part', 'hword_numpart']) AS tt(alias)
    JOIN ts_token_type('default') t ON t.alias = tt.alias
    LEFT JOIN LATERAL (
      SELECT array_agg(cm.mapdict ORDER BY cm.mapseqno) AS dicts FROM pg_ts_config_map cm
       WHERE cm.mapcfg = (SELECT c.oid FROM pg_ts_config c WHERE c.cfgname = 'nv_porter' AND c.cfgnamespace = current_schema()::regnamespace)
         AND cm.maptokentype = t.tokid
    ) m ON true;
  IF stale THEN
    EXECUTE format('ALTER TEXT SEARCH CONFIGURATION nv_porter ALTER MAPPING FOR asciiword, word, numword, asciihword, hword, numhword, '
      'hword_asciipart, hword_part, hword_numpart WITH %s',
      (SELECT string_agg(x::regdictionary::text, ', ' ORDER BY i) FROM unnest(want) WITH ORDINALITY AS u(x, i)));
    IF to_regclass('pages_fts') IS NOT NULL THEN UPDATE pages_fts SET title = title; END IF;
    IF to_regclass('tasks_fts') IS NOT NULL THEN UPDATE tasks_fts SET title = title; END IF;
  END IF;
  DROP TEXT SEARCH DICTIONARY IF EXISTS nv_english_stem;
END $$;

-- A SQLite time value (ISO text, 'now', or a number of days / seconds) plus modifiers → timestamp (UTC).
CREATE OR REPLACE FUNCTION sqlite_ts(v text, mods text[]) RETURNS timestamp LANGUAGE plpgsql STABLE AS $$
DECLARE
  t timestamp;
  m text;
  n double precision;
  unit text;
  unixepoch boolean := false;
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  FOREACH m IN ARRAY coalesce(mods, '{}') LOOP
    IF lower(m) = 'unixepoch' THEN unixepoch := true; END IF;
  END LOOP;
  IF lower(v) = 'now' THEN
    t := (statement_timestamp() AT TIME ZONE 'UTC');
  ELSIF v ~ '^-?[0-9]+(\.[0-9]+)?$' THEN
    IF unixepoch THEN t := (to_timestamp(v::double precision) AT TIME ZONE 'UTC');
    ELSE t := timestamp '4714-11-24 12:00:00 BC' + (v::double precision * interval '1 day'); END IF;
  ELSE
    BEGIN
      -- ISO with an offset or Z: convert to UTC; without one: take it as UTC (SQLite does).
      IF v ~ '(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN t := (v::timestamptz AT TIME ZONE 'UTC');
      ELSE t := v::timestamp; END IF;
    EXCEPTION WHEN others THEN RETURN NULL;
    END;
  END IF;
  FOREACH m IN ARRAY coalesce(mods, '{}') LOOP
    m := lower(trim(m));
    IF m IN ('unixepoch', 'utc', 'localtime', 'auto', 'subsec', 'subsecond') THEN CONTINUE;
    ELSIF m = 'start of day' THEN t := date_trunc('day', t);
    ELSIF m = 'start of month' THEN t := date_trunc('month', t);
    ELSIF m = 'start of year' THEN t := date_trunc('year', t);
    ELSIF m ~ '^[+-]?[0-9.]+ +[a-z]+$' THEN
      n := split_part(m, ' ', 1)::double precision;
      unit := rtrim(regexp_replace(m, '^[+-]?[0-9.]+ +', ''), 's');
      IF unit = 'day' THEN t := t + n * interval '1 day';
      ELSIF unit = 'hour' THEN t := t + n * interval '1 hour';
      ELSIF unit = 'minute' THEN t := t + n * interval '1 minute';
      ELSIF unit = 'second' THEN t := t + n * interval '1 second';
      ELSIF unit = 'month' THEN t := t + (n::int) * interval '1 month';
      ELSIF unit = 'year' THEN t := t + (n::int) * interval '1 year';
      ELSE RETURN NULL; END IF;
    ELSE
      RETURN NULL;
    END IF;
  END LOOP;
  RETURN t;
END $$;

CREATE OR REPLACE FUNCTION sqlite_strftime(fmt text, v text DEFAULT 'now', VARIADIC mods text[] DEFAULT '{}') RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
  t timestamp := sqlite_ts(v, mods);
  out text := '';
  i int := 1;
  c text;
BEGIN
  IF t IS NULL OR fmt IS NULL THEN RETURN NULL; END IF;
  WHILE i <= length(fmt) LOOP
    c := substr(fmt, i, 1);
    IF c = '%' AND i < length(fmt) THEN
      i := i + 1;
      c := substr(fmt, i, 1);
      out := out || CASE c
        WHEN 'Y' THEN to_char(t, 'YYYY') WHEN 'm' THEN to_char(t, 'MM') WHEN 'd' THEN to_char(t, 'DD')
        WHEN 'H' THEN to_char(t, 'HH24') WHEN 'M' THEN to_char(t, 'MI') WHEN 'S' THEN to_char(t, 'SS')
        WHEN 'f' THEN to_char(t, 'SS.MS') WHEN 's' THEN floor(extract(epoch FROM t))::bigint::text
        WHEN 'j' THEN to_char(t, 'DDD') WHEN 'w' THEN extract(dow FROM t)::int::text
        WHEN 'W' THEN lpad(((extract(doy FROM t)::int + 6 - ((extract(dow FROM t)::int + 6) % 7)) / 7)::text, 2, '0')
        WHEN 'J' THEN (extract(epoch FROM t) / 86400 + 2440587.5)::text
        WHEN '%' THEN '%' ELSE '%' || c END;
    ELSE
      out := out || c;
    END IF;
    i := i + 1;
  END LOOP;
  RETURN out;
END $$;

CREATE OR REPLACE FUNCTION sqlite_datetime(v text DEFAULT 'now', VARIADIC mods text[] DEFAULT '{}') RETURNS text LANGUAGE sql STABLE AS
  $$ SELECT to_char(sqlite_ts(v, mods), 'YYYY-MM-DD HH24:MI:SS') $$;
CREATE OR REPLACE FUNCTION sqlite_date(v text DEFAULT 'now', VARIADIC mods text[] DEFAULT '{}') RETURNS text LANGUAGE sql STABLE AS
  $$ SELECT to_char(sqlite_ts(v, mods), 'YYYY-MM-DD') $$;
CREATE OR REPLACE FUNCTION sqlite_time(v text DEFAULT 'now', VARIADIC mods text[] DEFAULT '{}') RETURNS text LANGUAGE sql STABLE AS
  $$ SELECT to_char(sqlite_ts(v, mods), 'HH24:MI:SS') $$;
CREATE OR REPLACE FUNCTION sqlite_julianday(v text DEFAULT 'now', VARIADIC mods text[] DEFAULT '{}') RETURNS double precision LANGUAGE sql STABLE AS
  $$ SELECT extract(epoch FROM sqlite_ts(v, mods))::double precision / 86400 + 2440587.5 $$;
CREATE OR REPLACE FUNCTION sqlite_unixepoch(v text DEFAULT 'now', VARIADIC mods text[] DEFAULT '{}') RETURNS bigint LANGUAGE sql STABLE AS
  $$ SELECT floor(extract(epoch FROM sqlite_ts(v, mods)))::bigint $$;

-- json_each(text): key, value (strings unquoted, like SQLite), type. Arrays and objects.
CREATE OR REPLACE FUNCTION sqlite_json_each(j text) RETURNS TABLE (key text, value text, type text, atom text, id bigint) LANGUAGE sql IMMUTABLE AS $$
  SELECT (e.ord - 1)::text, CASE WHEN jsonb_typeof(e.v) = 'string' THEN e.v #>> '{}' WHEN jsonb_typeof(e.v) = 'null' THEN NULL ELSE e.v::text END,
         jsonb_typeof(e.v), CASE WHEN jsonb_typeof(e.v) IN ('object', 'array') THEN NULL ELSE e.v #>> '{}' END, e.ord
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(j::jsonb) = 'array' THEN j::jsonb ELSE '[]'::jsonb END) WITH ORDINALITY AS e(v, ord)
  UNION ALL
  SELECT o.k, CASE WHEN jsonb_typeof(o.v) = 'string' THEN o.v #>> '{}' WHEN jsonb_typeof(o.v) = 'null' THEN NULL ELSE o.v::text END,
         jsonb_typeof(o.v), CASE WHEN jsonb_typeof(o.v) IN ('object', 'array') THEN NULL ELSE o.v #>> '{}' END, 0
  FROM jsonb_each(CASE WHEN jsonb_typeof(j::jsonb) = 'object' THEN j::jsonb ELSE '{}'::jsonb END) AS o(k, v)
$$;

-- json_extract(text, '$.a.b' | '$[0]'): scalar as text (strings unquoted), objects/arrays as JSON text.
CREATE OR REPLACE FUNCTION sqlite_json_extract(j text, path text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  p text[];
  v jsonb;
BEGIN
  IF j IS NULL OR path IS NULL THEN RETURN NULL; END IF;
  p := array_remove(regexp_split_to_array(regexp_replace(regexp_replace(path, '^\$\.?', ''), '\[([0-9]+)\]', '.\1', 'g'), '\.'), '');
  v := j::jsonb #> p;
  IF v IS NULL OR jsonb_typeof(v) = 'null' THEN RETURN NULL; END IF;
  IF jsonb_typeof(v) IN ('object', 'array') THEN RETURN v::text; END IF;
  RETURN v #>> '{}';
END $$;

-- instr(haystack, needle), for text and blobs.
CREATE OR REPLACE FUNCTION instr(a text, b text) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT strpos(a, b)::bigint $$;
CREATE OR REPLACE FUNCTION instr(a bytea, b bytea) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT position(b IN a)::bigint $$;

-- round(real, digits)
CREATE OR REPLACE FUNCTION round(x double precision, d integer) RETURNS double precision LANGUAGE sql IMMUTABLE AS
  $$ SELECT round(x::numeric, d)::double precision $$;

-- iif(cond, a, b)
CREATE OR REPLACE FUNCTION iif(c boolean, a anyelement, b anyelement) RETURNS anyelement LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN c THEN a ELSE b END $$;

-- group_concat(x [, sep]) and total(x)
CREATE OR REPLACE FUNCTION sqlite_gc_step(acc text, x anyelement) RETURNS text LANGUAGE sql IMMUTABLE AS
  $$ SELECT CASE WHEN x IS NULL THEN acc WHEN acc IS NULL THEN x::text ELSE acc || ',' || x::text END $$;
CREATE OR REPLACE FUNCTION sqlite_gc_step_sep(acc text, x anyelement, sep text) RETURNS text LANGUAGE sql IMMUTABLE AS
  $$ SELECT CASE WHEN x IS NULL THEN acc WHEN acc IS NULL THEN x::text ELSE acc || sep || x::text END $$;
CREATE OR REPLACE FUNCTION sqlite_total_step(acc double precision, x double precision) RETURNS double precision LANGUAGE sql IMMUTABLE AS
  $$ SELECT acc + coalesce(x, 0) $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.proname = 'group_concat' AND n.nspname = current_schema()) THEN
    CREATE AGGREGATE group_concat(anyelement) (sfunc = sqlite_gc_step, stype = text);
    CREATE AGGREGATE group_concat(anyelement, text) (sfunc = sqlite_gc_step_sep, stype = text);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.proname = 'total' AND n.nspname = current_schema()) THEN
    CREATE AGGREGATE total(double precision) (sfunc = sqlite_total_step, stype = double precision, initcond = '0');
  END IF;
END $$;

-- An FTS5 query as the app writes it (routes/search.ts ftsQuery: "term"* "term"* …, ANDed; bare words too) → tsquery.
-- Each group is split into words like FTS5's unicode61 tokenizer; a trailing * makes the last word a prefix match.
-- Words are stemmed like the index (nv_porter), except two-letter words ending in s: FTS5's porter tokenizer leaves
-- words under 3 letters alone, Porter would turn "is" into "i" (so "is"* would find every i-word); the word's own
-- stem ('i') is matched as well, which also finds a lone "I" where FTS5 would not. Postgres's parser
-- keeps URLs, e-mail addresses, file paths and dotted numbers whole: a word inside one ("bar" in foo@bar.com) is found
-- by FTS5 but not here; the whole token, or its start, is (below).
CREATE OR REPLACE FUNCTION sqlite_fts_query(q text) RETURNS tsquery LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  m text[];
  words text[];
  res tsquery;
  phrase tsquery;
  wq tsquery;
  raw text;
  alt text;
  w text;
  i int;
BEGIN
  IF q IS NULL THEN RETURN NULL; END IF;
  FOR m IN SELECT regexp_matches(q, '"([^"]*)"(\*?)|(\S+)', 'g') LOOP
    IF m[3] IS NOT NULL THEN
      IF upper(m[3]) IN ('AND', 'OR', 'NOT') THEN CONTINUE; END IF;
      words := regexp_split_to_array(lower(rtrim(m[3], '*')), '[^[:alnum:]]+');
      IF right(m[3], 1) = '*' THEN m[2] := '*'; END IF;
    ELSE
      words := regexp_split_to_array(lower(m[1]), '[^[:alnum:]]+');
    END IF;
    words := array_remove(words, '');
    IF coalesce(array_length(words, 1), 0) = 0 THEN CONTINUE; END IF;
    phrase := NULL;
    FOR i IN 1 .. array_length(words, 1) LOOP
      w := quote_literal(words[i]);
      IF i = array_length(words, 1) AND m[2] = '*' THEN w := w || ':*'; END IF;
      IF length(words[i]) = 2 AND right(words[i], 1) = 's' AND words[i] <> 'ss' THEN
        -- The word itself is in the index stemmed ("is" as 'i'), so that lexeme matches too.
        wq := to_tsquery('simple', w) || to_tsquery('nv_porter', quote_literal(words[i]));
      ELSE wq := to_tsquery('nv_porter', w); END IF;
      phrase := CASE WHEN phrase IS NULL THEN wq ELSE tsquery_phrase(phrase, wq) END;
    END LOOP;
    -- A term with punctuation ("1.5.59", "foo@bar.com", a URL or path): the index holds it the way Postgres's parser
    -- reads it (often one token where FTS5 has several), so the term read that way matches too.
    raw := CASE WHEN m[3] IS NOT NULL THEN rtrim(m[3], '*') ELSE m[1] END;
    IF raw ~ '[^[:alnum:][:space:]]' THEN
      alt := phraseto_tsquery('nv_porter', raw)::text;
      IF alt <> '' THEN
        IF m[2] = '*' AND right(alt, 1) = '''' THEN alt := alt || ':*'; END IF;
        phrase := phrase || alt::tsquery;
      END IF;
    END IF;
    res := CASE WHEN res IS NULL THEN phrase ELSE res && phrase END;
  END LOOP;
  RETURN res;
END $$;

-- SUM(a < b): SQLite comparisons are 0/1 integers.
CREATE OR REPLACE FUNCTION sqlite_bool_sum_step(acc bigint, x boolean) RETURNS bigint LANGUAGE sql IMMUTABLE AS
  $$ SELECT CASE WHEN x IS NULL THEN acc ELSE coalesce(acc, 0) + CASE WHEN x THEN 1 ELSE 0 END END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE p.proname = 'sum' AND n.nspname = current_schema() AND p.proargtypes = '16'::oidvector) THEN
    CREATE AGGREGATE sum(boolean) (sfunc = sqlite_bool_sum_step, stype = bigint);
  END IF;
END $$;

-- sqlite_master, for code and tests that look at the schema: tables, indexes, views, triggers of this schema.
CREATE OR REPLACE VIEW sqlite_master AS
  SELECT 'table'::text AS type, c.relname::text AS name, c.relname::text AS tbl_name, NULL::text AS sql
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p')
  UNION ALL
  SELECT 'view', c.relname, c.relname, NULL FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relkind = 'v' AND c.relname <> 'sqlite_master'
  UNION ALL
  SELECT 'index', i.indexname, i.tablename, i.indexdef FROM pg_indexes i WHERE i.schemaname = current_schema()
  UNION ALL
  SELECT 'trigger', t.tgname, c.relname, NULL FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND NOT t.tgisinternal;
