-- 017_orca_profiles.sql
-- The shop's own OrcaSlicer profile, uploaded per printer and material type. When set, quotes
-- are sliced with it instead of the profile row's speeds, shells and temperatures.
--
-- { "source": {names, uploaded_at}, "machine": {...}, "process": {...}, "filament": {...} }
-- Only settings the geometry service knows are kept: no G-code, scripts, hosts or keys.

ALTER TABLE printer_profiles
  ADD COLUMN IF NOT EXISTS orca_profile jsonb;
