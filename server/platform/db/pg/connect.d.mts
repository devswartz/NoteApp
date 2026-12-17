import type pg from 'pg';

export declare const types: pg.CustomTypesConfig;
export declare function connectionConfig(urlText: string): { connectionString: string; ssl: false | import('node:tls').ConnectionOptions };
export declare function sessionSetup(opts?: { searchPath?: string; statementTimeoutMs?: number; readOnly?: boolean }): string[];
