export type SqlValue = string | number | null;

export type SqlParams = readonly SqlValue[];

export interface RunResult
{
    readonly lastInsertRowId : number;
    readonly changes : number;
}

// The minimal statement surface the repository needs; implemented by expo-sqlite in the app and better-sqlite3 in tests.
export interface SqlExecutor
{
    run(sql : string, params? : SqlParams) : Promise<RunResult>;
    all<T>(sql : string, params? : SqlParams) : Promise<T[]>;
    first<T>(sql : string, params? : SqlParams) : Promise<T | null>;
    exec(sql : string) : Promise<void>;
}

export function toSqlBoolean(value : boolean) : number
{
    return value ? 1 : 0;
}

export function fromSqlBoolean(value : SqlValue | boolean) : boolean
{
    return value === 1 || value === true || value === '1';
}
