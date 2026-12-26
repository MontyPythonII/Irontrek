import { Listener, Observable, Unsubscribe } from '../Observable';
import { AsyncMutex } from './AsyncMutex';
import { CREATE_STATEMENTS, MIGRATIONS, SCHEMA_VERSION, TableName, withDependents } from './Schema';
import { SqlExecutor } from './SqlDriver';

interface ChangeListener
{
    readonly tables : ReadonlySet<TableName>;
    readonly onChange : () => void;
}

/*
 * AppDatabase
 * Owns the single SQLite connection. Every read and write is serialised through one lock so a multi-table transaction can never interleave with another statement, and committed writes notify observers of the tables they touched (including rows changed by foreign-key cascades), which is what Room's invalidation tracker did for the original app.
 */
export class AppDatabase
{
    private readonly mutex : AsyncMutex = new AsyncMutex();
    private readonly changeListeners : Set<ChangeListener> = new Set();

    private constructor(private readonly executor : SqlExecutor)
    {
    }

    static async open(executor : SqlExecutor) : Promise<AppDatabase>
    {
        await executor.exec('PRAGMA foreign_keys = ON');
        await executor.exec('PRAGMA journal_mode = WAL');
        const database = new AppDatabase(executor);
        await database.migrate();
        return database;
    }

    // Runs read-only work with the connection to itself.
    read<T>(work : (sql : SqlExecutor) => Promise<T>) : Promise<T>
    {
        return this.mutex.runExclusive(() => work(this.executor));
    }

    // Runs work inside one transaction, rolls back on any error, and notifies observers once the commit succeeds.
    async write<T>(tables : readonly TableName[], work : (sql : SqlExecutor) => Promise<T>) : Promise<T>
    {
        const result = await this.mutex.runExclusive(async () =>
        {
            await this.executor.exec('BEGIN IMMEDIATE');
            try
            {
                const value = await work(this.executor);
                await this.executor.exec('COMMIT');
                return value;
            }
            catch (error)
            {
                // The caller needs the failure that aborted the work. SQLite may already have rolled the transaction back (a full disk does), in which case the rollback fails too and must not replace it.
                await this.executor.exec('ROLLBACK').catch((rollbackError : unknown) => console.warn('Rolling back a failed write also failed', rollbackError));
                throw error;
            }
        });
        this.notify(withDependents(tables));
        return result;
    }

    // A live query: runs on subscribe and again after every committed write to any of its tables, dropping results that a newer run has superseded.
    observe<T>(tables : readonly TableName[], query : (sql : SqlExecutor) => Promise<T>) : Observable<T>
    {
        const watched = new Set(tables);
        return {
            subscribe: (listener : Listener<T>) : Unsubscribe =>
            {
                let generation = 0;
                let active = true;
                const refresh = () : void =>
                {
                    generation += 1;
                    const current = generation;
                    this.read(query)
                        .then((value) =>
                        {
                            if (active && current === generation)
                            {
                                listener(value);
                            }
                        })
                        .catch((error : unknown) => console.warn('Live query failed', error));
                };
                const registration : ChangeListener = { tables: watched, onChange: refresh };
                this.changeListeners.add(registration);
                refresh();
                return () =>
                {
                    active = false;
                    this.changeListeners.delete(registration);
                };
            }
        };
    }

    private notify(changed : ReadonlySet<TableName>) : void
    {
        for (const listener of [...this.changeListeners])
        {
            if ([...changed].some((table) => listener.tables.has(table)))
            {
                listener.onChange();
            }
        }
    }

    private async migrate() : Promise<void>
    {
        const row = await this.executor.first<{ user_version : number }>('PRAGMA user_version');
        const version = row?.user_version ?? 0;
        if (version >= SCHEMA_VERSION)
        {
            return;
        }
        const statements = AppDatabase.upgradeStatements(version);
        await this.write([], async (sql) =>
        {
            for (const statement of statements)
            {
                await sql.exec(statement);
            }
            await sql.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
        });
    }

    // A brand-new database is created at the current schema in one go; an existing one replays only the migrations it has not seen, since re-adding a column would fail.
    private static upgradeStatements(fromVersion : number) : readonly string[]
    {
        if (fromVersion === 0)
        {
            return CREATE_STATEMENTS;
        }
        return MIGRATIONS
            .filter((migration) => migration.toVersion > fromVersion && migration.toVersion <= SCHEMA_VERSION)
            .flatMap((migration) => migration.statements);
    }
}
