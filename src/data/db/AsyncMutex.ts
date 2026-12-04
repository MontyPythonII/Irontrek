/*
 * AsyncMutex
 * FIFO lock for async work. A single SQLite connection cannot interleave a transaction with unrelated statements, so every database operation queues here first.
 */
export class AsyncMutex
{
    private tail : Promise<void> = Promise.resolve();

    async runExclusive<T>(work : () => Promise<T>) : Promise<T>
    {
        let release : () => void = () => undefined;
        const previous = this.tail;
        this.tail = new Promise<void>((resolve) =>
        {
            release = resolve;
        });
        await previous;
        try
        {
            return await work();
        }
        finally
        {
            release();
        }
    }
}
