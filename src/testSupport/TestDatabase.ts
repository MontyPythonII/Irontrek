import { AppDatabase } from '../data/db/AppDatabase';
import { Observable } from '../data/Observable';
import { WorkoutRepository } from '../data/repository/WorkoutRepository';
import { MemoryKeyValueStore, SettingsRepository } from '../data/settings/SettingsRepository';
import { NodeSqlExecutor } from './NodeSqlExecutor';

/*
 * TestClock
 * Manually advanced wall clock so timestamps written by the repository are predictable.
 */
export class TestClock
{
    constructor(public millis : number = new Date(2026, 9, 4, 9, 0, 0).getTime())
    {
    }

    readonly now = () : number => this.millis;

    advance(millis : number) : void
    {
        this.millis += millis;
    }
}

export interface TestEnvironment
{
    readonly executor : NodeSqlExecutor;
    readonly database : AppDatabase;
    readonly repository : WorkoutRepository;
    readonly settings : SettingsRepository;
    readonly clock : TestClock;
}

export async function createTestEnvironment() : Promise<TestEnvironment>
{
    const executor = new NodeSqlExecutor();
    const database = await AppDatabase.open(executor);
    const clock = new TestClock();
    const repository = new WorkoutRepository(database, clock.now);
    const settings = await SettingsRepository.load(new MemoryKeyValueStore());
    return { executor, database, repository, settings, clock };
}

// Resolves with the first value an observable emits.
export function firstValue<T>(observable : Observable<T>) : Promise<T>
{
    return new Promise((resolve) =>
    {
        let unsubscribe : (() => void) | null = null;
        let done = false;
        unsubscribe = observable.subscribe((value) =>
        {
            if (!done)
            {
                done = true;
                resolve(value);
                unsubscribe?.();
            }
        });
        if (done)
        {
            unsubscribe();
        }
    });
}

// Lets pending promise chains (live-query refreshes) settle.
export async function flush(times : number = 10) : Promise<void>
{
    for (let index = 0; index < times; index++)
    {
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}
