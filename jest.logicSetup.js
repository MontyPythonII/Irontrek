/*
 * Logic test setup
 * Pins the process time zone so local-date conversions are deterministic regardless of where the suite runs.
 */
process.env.TZ = 'America/Chicago';
