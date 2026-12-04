import * as SQLite from 'expo-sqlite';
import { RunResult, SqlExecutor, SqlParams, SqlValue } from './SqlDriver';

export const DATABASE_NAME : string = 'irontrek.db';

/*
 * ExpoSqlExecutor
 * SqlExecutor backed by expo-sqlite's async API on the device.
 */
export class ExpoSqlExecutor implements SqlExecutor
{
    private constructor(private readonly database : SQLite.SQLiteDatabase)
    {
    }

    static async open(name : string = DATABASE_NAME) : Promise<ExpoSqlExecutor>
    {
        return new ExpoSqlExecutor(await SQLite.openDatabaseAsync(name));
    }

    async run(sql : string, params : SqlParams = []) : Promise<RunResult>
    {
        const result = await this.database.runAsync(sql, params as SqlValue[]);
        return { lastInsertRowId: result.lastInsertRowId, changes: result.changes };
    }

    all<T>(sql : string, params : SqlParams = []) : Promise<T[]>
    {
        return this.database.getAllAsync<T>(sql, params as SqlValue[]);
    }

    first<T>(sql : string, params : SqlParams = []) : Promise<T | null>
    {
        return this.database.getFirstAsync<T>(sql, params as SqlValue[]);
    }

    exec(sql : string) : Promise<void>
    {
        return this.database.execAsync(sql);
    }
}
