export type Listener<T> = (value : T) => void;

export type Unsubscribe = () => void;

// A push source of values, the counterpart of a Kotlin Flow: subscribers receive the latest value and every later change.
export interface Observable<T>
{
    subscribe(listener : Listener<T>) : Unsubscribe;
}

/*
 * ValueSubject
 * Holds one current value and replays it to new subscribers, like a StateFlow.
 */
export class ValueSubject<T> implements Observable<T>
{
    private readonly listeners : Set<Listener<T>> = new Set();

    constructor(private current : T)
    {
    }

    get value() : T
    {
        return this.current;
    }

    set(next : T) : void
    {
        if (Object.is(next, this.current))
        {
            return;
        }
        this.current = next;
        for (const listener of [...this.listeners])
        {
            listener(next);
        }
    }

    update(transform : (previous : T) => T) : void
    {
        this.set(transform(this.current));
    }

    subscribe(listener : Listener<T>) : Unsubscribe
    {
        this.listeners.add(listener);
        listener(this.current);
        return () =>
        {
            this.listeners.delete(listener);
        };
    }
}

// Derives a new observable by transforming every value of a source.
export function mapObservable<S, T>(source : Observable<S>, transform : (value : S) => T) : Observable<T>
{
    return {
        subscribe(listener : Listener<T>) : Unsubscribe
        {
            return source.subscribe((value) => listener(transform(value)));
        }
    };
}

type ObservedValues<T extends readonly unknown[]> = { [K in keyof T] : Observable<T[K]> };

// Emits the combination of the latest values once every source has produced one, like Kotlin's combine.
export function combineObservables<T extends readonly unknown[], R>(sources : ObservedValues<T>, combiner : (...values : T) => R) : Observable<R>
{
    return {
        subscribe(listener : Listener<R>) : Unsubscribe
        {
            const latest : unknown[] = new Array(sources.length);
            const seen : boolean[] = new Array(sources.length).fill(false);
            let ready = false;
            const unsubscribers = sources.map((source, index) => source.subscribe((value) =>
            {
                latest[index] = value;
                seen[index] = true;
                ready = ready || seen.every(Boolean);
                if (ready)
                {
                    listener(combiner(...(latest as unknown as T)));
                }
            }));
            return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
        }
    };
}

// Turns a one-shot async load into an observable that emits once.
export function fromPromise<T>(load : () => Promise<T>) : Observable<T>
{
    return {
        subscribe(listener : Listener<T>) : Unsubscribe
        {
            let active = true;
            load().then((value) =>
            {
                if (active)
                {
                    listener(value);
                }
            }).catch((error : unknown) => console.warn('Load failed', error));
            return () =>
            {
                active = false;
            };
        }
    };
}

// Re-derives an inner observable for every source value and follows only the latest one, like Kotlin's flatMapLatest.
export function switchMapObservable<S, T>(source : Observable<S>, project : (value : S) => Observable<T>) : Observable<T>
{
    return {
        subscribe(listener : Listener<T>) : Unsubscribe
        {
            let inner : Unsubscribe | null = null;
            let generation = 0;
            const outer = source.subscribe((value) =>
            {
                inner?.();
                const current = ++generation;
                inner = project(value).subscribe((next) =>
                {
                    if (current === generation)
                    {
                        listener(next);
                    }
                });
            });
            return () =>
            {
                generation++;
                outer();
                inner?.();
                inner = null;
            };
        }
    };
}

// Suppresses consecutive values the comparator considers equal, like Kotlin's distinctUntilChanged.
export function distinctObservable<T>(source : Observable<T>, equals : (a : T, b : T) => boolean) : Observable<T>
{
    return {
        subscribe(listener : Listener<T>) : Unsubscribe
        {
            let hasPrevious = false;
            let previous : T | undefined;
            return source.subscribe((value) =>
            {
                if (hasPrevious && equals(previous as T, value))
                {
                    return;
                }
                hasPrevious = true;
                previous = value;
                listener(value);
            });
        }
    };
}

/*
 * Signal
 * Fire-and-forget events such as snackbar messages or "saved, close the editor": unlike a ValueSubject nothing is replayed to late subscribers.
 */
export class Signal<T>
{
    private readonly listeners : Set<Listener<T>> = new Set();

    emit(value : T) : void
    {
        for (const listener of [...this.listeners])
        {
            listener(value);
        }
    }

    subscribe(listener : Listener<T>) : Unsubscribe
    {
        this.listeners.add(listener);
        return () =>
        {
            this.listeners.delete(listener);
        };
    }
}
