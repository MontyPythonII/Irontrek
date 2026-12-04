import BetterSqlite3 from 'better-sqlite3';
import { RunResult, SqlExecutor, SqlParams } from '../data/db/SqlDriver';

/*
 * NodeSqlExecutor
 * SqlExecutor over an in-memory better-sqlite3 database so repository logic runs against real SQLite (foreign keys, cascades, collation) in Node tests.
 */
export class NodeSqlExecutor implements SqlExecutor
{
    readonly database : BetterSqlite3.Database;

    constructor(path : string = ':memory:')
    {
        this.database = new BetterSqlite3(path);
    }

    async run(sql : string, params : SqlParams = []) : Promise<RunResult>
    {
        const info = this.database.prepare(sql).run(...params);
        return { lastInsertRowId: Number(info.lastInsertRowid), changes: info.changes };
    }

    async all<T>(sql : string, params : SqlParams = []) : Promise<T[]>
    {
        return this.database.prepare(sql).all(...params) as T[];
    }

    async first<T>(sql : string, params : SqlParams = []) : Promise<T | null>
    {
        const statement = this.database.prepare(sql);
        if (!statement.reader)
        {
            statement.run(...params);
            return null;
        }
        return (statement.get(...params) as T | undefined) ?? null;
    }

    async exec(sql : string) : Promise<void>
    {
        this.database.exec(sql);
    }

    close() : void
    {
        this.database.close();
    }
}
