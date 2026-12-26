import { Exercise } from '../model/Exercise';
import { Routine } from '../model/Routine';
import { Schedule } from '../model/Schedule';

/*
 * Pairs a shared schedule's items with the recipient's copy before a merge, so a copy that never shared sync ids with the sender (one restored from the original app's backup, or built separately on each phone) is updated instead of duplicated. Items pair by sync id within the copy first, then by name within the copy. A paired item of the recipient's adopts the sender's sync id, so the next update pairs it directly. Codes without sync ids (the original app's) borrow the recipient's ids instead, or the ones they were given last time, so their items do not look new on every update.
 */

const SYNC_ID_LENGTH : number = 16;

// The schedule pair a merge runs on, plus which of the recipient's items took the sender's sync id and so must be stored again even when nothing else about them changed.
export interface SyncIdAlignment
{
    readonly local : Schedule;
    readonly incoming : Schedule;
    readonly adoptedExercises : ReadonlySet<string>;
    readonly adoptedRoutines : ReadonlySet<string>;
    readonly scheduleAdopted : boolean;
}

// Same format as the ids storage generates; uniqueness, not secrecy, is what matters here.
export function randomSyncId() : string
{
    let id = '';
    for (let index = 0; index < SYNC_ID_LENGTH; index++)
    {
        id += Math.floor(Math.random() * 16).toString(16);
    }
    return id;
}

// The id the two copies are linked by after an update: the sender's, or the recipient's own when the code carries none.
export function sharedScheduleSyncId(localSyncId : string, incomingSyncId : string) : string
{
    return incomingSyncId.length > 0 ? incomingSyncId : localSyncId;
}

// A stored base describes this sender's plan only when it carries the id the copies are linked by; anything else makes this the first update from that sender.
export function isFirstUpdate(baseSyncId : string | null, localSyncId : string, incomingSyncId : string) : boolean
{
    return baseSyncId == null || baseSyncId !== sharedScheduleSyncId(localSyncId, incomingSyncId);
}

// Names pair regardless of case and spacing, since the same plan typed on two phones rarely matches exactly.
export function nameKey(name : string) : string
{
    return name.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

export function alignSyncIds(local : Schedule, incoming : Schedule, base : Schedule | null, newSyncId : () => string = randomSyncId) : SyncIdAlignment
{
    return new SyncIdAligner(local, incoming, base, newSyncId).align();
}

// An item without a sync id is identified by its content, which is how codes without ids repeat the same exercise or routine.
function itemKey(item : Exercise | Routine) : string
{
    return item.syncId.length > 0 ? item.syncId : `content:${JSON.stringify(item)}`;
}

function uniqueBy<T>(items : readonly T[], key : (item : T) => string) : T[]
{
    const seen = new Map<string, T>();
    for (const item of items)
    {
        const itemId = key(item);
        if (!seen.has(itemId))
        {
            seen.set(itemId, item);
        }
    }
    return [...seen.values()];
}

/*
 * SyncIdAligner
 * Working state for one alignment: which of the recipient's items are already paired, the sender's id each paired item adopts, and the id each id-less incoming item borrows.
 */
class SyncIdAligner
{
    private readonly localRoutines : Routine[];
    private readonly localExercises : Exercise[];
    private readonly localRoutineIds : Set<string>;
    private readonly localExerciseIds : Set<string>;
    private readonly baseRoutines : Routine[];
    private readonly baseExercises : Exercise[];
    private readonly baseIds : Set<string>;
    private readonly incomingRoutines : Routine[];
    private readonly incomingIds : Set<string>;
    // Local sync id to the incoming key it is paired with.
    private readonly claimedRoutines : Map<string, string> = new Map();
    private readonly claimedExercises : Map<string, string> = new Map();
    // Incoming key to the local item it is paired with.
    private readonly routinePairs : Map<string, Routine> = new Map();
    private readonly exercisePairs : Map<string, Exercise> = new Map();
    // Incoming key to the id an id-less incoming item ends up with.
    private readonly borrowedIds : Map<string, string> = new Map();
    private readonly usedIds : Set<string> = new Set();

    constructor(private readonly local : Schedule, private readonly incoming : Schedule, base : Schedule | null, private readonly newSyncId : () => string)
    {
        this.localRoutines = uniqueBy(local.days.flat(), (routine) => routine.syncId);
        this.localExercises = uniqueBy(this.localRoutines.flatMap((routine) => routine.allExercises), (exercise) => exercise.syncId);
        this.localRoutineIds = new Set(this.localRoutines.map((routine) => routine.syncId));
        this.localExerciseIds = new Set(this.localExercises.map((exercise) => exercise.syncId));
        this.baseRoutines = base == null ? [] : uniqueBy(base.days.flat(), itemKey);
        this.baseExercises = uniqueBy(this.baseRoutines.flatMap((routine) => routine.allExercises), itemKey);
        this.baseIds = new Set([...this.baseRoutines, ...this.baseExercises].map((item) => item.syncId));
        this.incomingRoutines = uniqueBy(incoming.days.flat(), itemKey);
        const incomingItems = [...this.incomingRoutines, ...this.incomingRoutines.flatMap((routine) => routine.allExercises)];
        this.incomingIds = new Set(incomingItems.map((item) => item.syncId).filter((syncId) => syncId.length > 0));
    }

    align() : SyncIdAlignment
    {
        const exercises = this.incomingExercises();
        // Sync ids the copy already holds pair first, so a name can never take an item that is already linked.
        for (const routine of this.incomingRoutines)
        {
            this.pairById(routine, this.localRoutineIds, this.localRoutines, this.claimedRoutines, this.routinePairs);
        }
        for (const { exercise } of exercises)
        {
            this.pairById(exercise, this.localExerciseIds, this.localExercises, this.claimedExercises, this.exercisePairs);
        }
        for (const routine of this.incomingRoutines)
        {
            this.pairRoutineByName(routine);
        }
        for (const { exercise, routine } of exercises)
        {
            this.pairExerciseByName(exercise, routine);
        }
        for (const item of [...this.incomingRoutines, ...exercises.map((entry) => entry.exercise)])
        {
            this.borrowId(item);
        }
        return this.build();
    }

    // Every distinct incoming exercise with the first routine that uses it, which decides where a name match is looked for first.
    private incomingExercises() : { exercise : Exercise; routine : Routine }[]
    {
        const entries = this.incomingRoutines.flatMap((routine) => routine.allExercises.map((exercise) => ({ exercise, routine })));
        return uniqueBy(entries, (entry) => itemKey(entry.exercise));
    }

    private pairById<T extends Exercise | Routine>(item : T, localIds : ReadonlySet<string>, locals : readonly T[], claimed : Map<string, string>, pairs : Map<string, T>) : void
    {
        if (item.syncId.length === 0 || !localIds.has(item.syncId))
        {
            return;
        }
        claimed.set(item.syncId, item.syncId);
        pairs.set(item.syncId, locals.find((candidate) => candidate.syncId === item.syncId) as T);
    }

    // An item the base already knows but the copy lacks was taken out by the recipient, so it is not paired again under another name.
    private mayPairByName(item : Exercise | Routine, pairs : ReadonlyMap<string, unknown>) : boolean
    {
        return !pairs.has(itemKey(item)) && (item.syncId.length === 0 || !this.baseIds.has(item.syncId));
    }

    private pairRoutineByName(routine : Routine) : void
    {
        if (!this.mayPairByName(routine, this.routinePairs))
        {
            return;
        }
        const name = nameKey(routine.name);
        const match = this.localRoutines.find((candidate) => !this.claimedRoutines.has(candidate.syncId) && nameKey(candidate.name) === name);
        if (match != null)
        {
            this.claimedRoutines.set(match.syncId, itemKey(routine));
            this.routinePairs.set(itemKey(routine), match);
        }
    }

    // The routine paired with the exercise's own routine is searched first, so two same-named exercises in different routines pair with their counterparts.
    private pairExerciseByName(exercise : Exercise, routine : Routine) : void
    {
        if (!this.mayPairByName(exercise, this.exercisePairs))
        {
            return;
        }
        const name = nameKey(exercise.name);
        const free = (candidate : Exercise) : boolean => !this.claimedExercises.has(candidate.syncId) && nameKey(candidate.name) === name;
        const preferred = this.routinePairs.get(itemKey(routine))?.allExercises.find(free);
        const match = preferred ?? this.localExercises.find(free);
        if (match != null)
        {
            this.claimedExercises.set(match.syncId, itemKey(exercise));
            this.exercisePairs.set(itemKey(exercise), match);
        }
    }

    // An id-less item takes its local partner's id, else the id a same-named item had in the last version received (which still finds an item the recipient renamed, and keeps one they removed removed), else a new one.
    private borrowId(item : Exercise | Routine) : void
    {
        const key = itemKey(item);
        if (item.syncId.length > 0 || this.borrowedIds.has(key))
        {
            return;
        }
        const isRoutine = item instanceof Routine;
        const claimed = isRoutine ? this.claimedRoutines : this.claimedExercises;
        const partner = (isRoutine ? this.routinePairs : this.exercisePairs).get(key);
        const name = nameKey(item.name);
        const previous = partner != null ? undefined : (isRoutine ? this.baseRoutines : this.baseExercises)
            .find((candidate) => nameKey(candidate.name) === name && this.isFree(candidate.syncId, claimed));
        const id = partner?.syncId ?? previous?.syncId ?? this.newSyncId();
        this.borrowedIds.set(key, id);
        this.usedIds.add(id);
    }

    // An id no other incoming item has, or will have, after this alignment.
    private isFree(syncId : string, claimed : ReadonlyMap<string, string>) : boolean
    {
        return syncId.length > 0 && !this.usedIds.has(syncId) && !claimed.has(syncId) && !this.incomingIds.has(syncId);
    }

    private build() : SyncIdAlignment
    {
        const adoptedRoutines = this.adoptions(this.claimedRoutines);
        const adoptedExercises = this.adoptions(this.claimedExercises);
        const scheduleId = sharedScheduleSyncId(this.local.syncId, this.incoming.syncId);
        const relabel = (item : Exercise | Routine, adopted : ReadonlyMap<string, string>) : string => adopted.get(item.syncId) ?? item.syncId;
        const localDays = this.local.days.map((day) => day.map((routine) => routine.copy({
            syncId: relabel(routine, adoptedRoutines),
            slots: routine.slots.map((slot) => slot.copy({ options: slot.options.map((option) => option.copy({ syncId: relabel(option, adoptedExercises) })), preferredIndex: slot.safePreferredIndex }))
        })));
        const incomingDays = this.incoming.days.map((day) => day.map((routine) => routine.copy({
            syncId: this.idOf(routine),
            slots: routine.slots.map((slot) => slot.copy({ options: slot.options.map((option) => option.copy({ syncId: this.idOf(option) })), preferredIndex: slot.safePreferredIndex }))
        })));
        return {
            local: this.local.copy({ syncId: scheduleId, days: localDays }),
            incoming: this.incoming.copy({ syncId: scheduleId, days: incomingDays }),
            adoptedExercises: new Set(adoptedExercises.values()),
            adoptedRoutines: new Set(adoptedRoutines.values()),
            scheduleAdopted: scheduleId !== this.local.syncId
        };
    }

    // Local sync id to the sender's id it adopts, for pairs whose ids differ and whose incoming side carries an id.
    private adoptions(claimed : ReadonlyMap<string, string>) : Map<string, string>
    {
        const adopted = new Map<string, string>();
        for (const [localId, incomingKey] of claimed)
        {
            if (localId !== incomingKey && !incomingKey.startsWith('content:'))
            {
                adopted.set(localId, incomingKey);
            }
        }
        return adopted;
    }

    private idOf(item : Exercise | Routine) : string
    {
        return item.syncId.length > 0 ? item.syncId : (this.borrowedIds.get(itemKey(item)) ?? item.syncId);
    }
}
