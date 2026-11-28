-- Remove retired account grants, consent records, cached external events and mirror jobs.
-- The studio's own reservations, artist hours and notification jobs use separate key ranges.
DELETE FROM calendar_items
WHERE (k >= 'native:' AND k < 'native;')
   OR (k >= 'native-due:' AND k < 'native-due;');
