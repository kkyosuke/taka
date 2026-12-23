-- Keep the existing revision table and all run foreign keys and triggers.
-- Daily is the stored wall-clock cadence; a non-NULL weekday_mask selects 2..6 ISO weekdays (bit 0 = Mon .. bit 6 = Sun).
ALTER TABLE schedule_revision ADD COLUMN weekday_mask integer
  CONSTRAINT revision_weekday_mask CHECK (
    weekday_mask IS NULL OR (
      frequency = 'daily' AND month_day IS NULL AND typeof(weekday_mask) = 'integer'
      AND weekday_mask BETWEEN 1 AND 126 AND (weekday_mask & (weekday_mask - 1)) <> 0
    )
  );
