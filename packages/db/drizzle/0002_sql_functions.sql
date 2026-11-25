-- Days from today to the next occurrence of a fiscal year end stored as 'MM-DD' (NULL if invalid).
-- Mirrors daysUntilNextFiscalYearEnd() in packages/shared (Feb 29 → last day of February).
CREATE OR REPLACE FUNCTION days_until_mmdd(mmdd text) RETURNS integer
LANGUAGE plpgsql STABLE AS $$
DECLARE
  m int; d int; y int := extract(year FROM current_date)::int; t date;
BEGIN
  IF mmdd IS NULL OR mmdd !~ '^\d{2}-\d{2}$' THEN RETURN NULL; END IF;
  m := substr(mmdd, 1, 2)::int;
  d := substr(mmdd, 4, 2)::int;
  IF m < 1 OR m > 12 OR d < 1 OR d > 31 THEN RETURN NULL; END IF;
  t := make_date(y, m, least(d, extract(day FROM (make_date(y, m, 1) + interval '1 month - 1 day'))::int));
  IF t < current_date THEN
    y := y + 1;
    t := make_date(y, m, least(d, extract(day FROM (make_date(y, m, 1) + interval '1 month - 1 day'))::int));
  END IF;
  RETURN t - current_date;
END $$;
