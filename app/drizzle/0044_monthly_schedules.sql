-- Keep the existing revision table and all run foreign keys and triggers.
-- Daily is the stored wall-clock cadence; a non-NULL day makes it monthly.
ALTER TABLE schedule_revision ADD COLUMN month_day integer
  CONSTRAINT revision_month_day CHECK (
    month_day IS NULL OR (frequency = 'daily' AND typeof(month_day) = 'integer' AND month_day BETWEEN 0 AND 31)
  );
