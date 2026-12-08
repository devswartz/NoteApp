// Table types for the repositories (server/data/<domain>/repo.ts). Added domain by domain as each moves
// behind a repository; the SQL schema itself still lives in server/migrations/.
//
// Column types follow what SQLite returns today: ISO-8601 strings for times, 0/1 integers for flags,
// JSON as text. Repositories convert at their boundary, so callers see the same shapes on Postgres.

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface Schema {}
