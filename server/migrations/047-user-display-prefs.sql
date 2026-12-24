-- Language and display preferences that follow the account across devices (docs/design/i18n.md, phase P0).
-- All three are NULL until the user chooses: NULL means "follow the device language/region".
--   locale          BCP 47 tag of a supported catalogue language (shared/locales.ts), e.g. 'en'
--   first_day_of_week  0 = Sunday … 6 = Saturday
--   time_format     '12' or '24'
ALTER TABLE users ADD COLUMN locale TEXT;
ALTER TABLE users ADD COLUMN first_day_of_week INTEGER CHECK (first_day_of_week IS NULL OR first_day_of_week BETWEEN 0 AND 6);
ALTER TABLE users ADD COLUMN time_format TEXT CHECK (time_format IS NULL OR time_format IN ('12', '24'));
