import { Exercise, ExerciseFields, ExerciseSet, RepRange } from '../model/Exercise';
import { LocalDate } from '../model/LocalDate';
import { MAX_SLOT_OPTIONS, Routine, RoutineSlot } from '../model/Routine';
import { Schedule, ScheduleFields } from '../model/Schedule';
import { ExerciseMetric } from '../model/Units';

/*
 * Three-way merge of a re-shared schedule into the recipient's linked copy. "base" is the sender's version as the recipient last received it, "incoming" the sender's current version, and "local" the recipient's copy as it stands. A field takes the sender's value only when the sender changed it since base and the recipient left it alone. Nothing the recipient has is ever removed, and once the recipient has trained an exercise its reps, weights and units stay theirs, because after every workout those hold the recipient's own progression.
 */

// What an update changed, for the confirmation message; all zero means the copy was already up to date.
export interface ScheduleUpdateSummary
{
    readonly exercisesChanged : number;
    readonly exercisesAdded : number;
    readonly routinesChanged : number;
    readonly routinesAdded : number;
    readonly assignmentsAdded : number;
    readonly detailsChanged : boolean;
}

// The merged schedule plus exactly which items storage has to write. Items not yet stored have id 0 and are referenced by object identity until they get one.
export interface ScheduleUpdatePlan
{
    readonly schedule : Schedule;
    readonly newExercises : readonly Exercise[];
    readonly changedExercises : readonly Exercise[];
    readonly newRoutines : readonly Routine[];
    readonly changedRoutines : readonly Routine[];
    readonly summary : ScheduleUpdateSummary;
}

// Everything the recipient owns outside the linked schedule. A sync id falls back to these so an item the recipient took out of the plan, but kept, is reused instead of duplicated.
export interface SyncLibrary
{
    readonly exercises : readonly Exercise[];
    readonly routines : readonly Routine[];
}

const EMPTY_LIBRARY : SyncLibrary = { exercises: [], routines: [] };

export function isUpToDate(summary : ScheduleUpdateSummary) : boolean
{
    return summary.exercisesChanged === 0 && summary.exercisesAdded === 0 && summary.routinesChanged === 0
        && summary.routinesAdded === 0 && summary.assignmentsAdded === 0 && !summary.detailsChanged;
}

export function planScheduleUpdate(local : Schedule, incoming : Schedule, base : Schedule | null, library : SyncLibrary = EMPTY_LIBRARY) : ScheduleUpdatePlan
{
    return new ScheduleMerger(local, incoming, base, library).plan();
}

// The sender's value wins only when the sender changed it and the recipient did not; any change of the recipient's is kept, including when both changed.
export function mergeValue<T>(base : T, incoming : T, local : T, same : (a : T, b : T) => boolean = Object.is) : T
{
    if (same(incoming, base))
    {
        return local;
    }
    return same(local, base) ? incoming : local;
}

// Without a base there is no telling which differences the sender made, so the recipient's exercise is left exactly as it is.
export function mergeExercise(local : Exercise, incoming : Exercise, base : Exercise | null) : Exercise
{
    if (base == null)
    {
        return local;
    }
    const pick = <T>(read : (exercise : Exercise) => T, same? : (a : T, b : T) => boolean) : T => mergeValue(read(base), read(incoming), read(local), same);
    const metric = pick((exercise) => exercise.metric);
    return local.copy({
        name: pick((exercise) => exercise.name),
        description: pick((exercise) => exercise.description),
        metric,
        uniformSets: pick((exercise) => exercise.uniformSets),
        barExercise: pick((exercise) => exercise.barExercise),
        restSeconds: pick((exercise) => exercise.restSeconds),
        repRange: pick((exercise) => exercise.repRange, sameRange),
        ...mergeSets(local, incoming, base, metric)
    });
}

// The sender's numbers are only taken while the recipient's still match what was received (never trained or edited), or when the metric switched and the old numbers no longer mean anything. Otherwise the recipient keeps their numbers and only the set count and set notes follow the sender.
function mergeSets(local : Exercise, incoming : Exercise, base : Exercise, metric : ExerciseMetric) : Pick<ExerciseFields, 'sets' | 'weightUnit' | 'distanceUnit'>
{
    const takeSenders = metric !== local.metric || sameNumbers(local, base);
    const source = takeSenders ? incoming : local;
    const count = takeSenders ? incoming.sets.length : mergeValue(base.sets.length, incoming.sets.length, local.sets.length);
    const sets = resize(source.sets, count).map((set, index) => new ExerciseSet(
        set.value,
        set.weight,
        mergeValue(base.sets[index]?.note ?? '', incoming.sets[index]?.note ?? '', local.sets[index]?.note ?? '')
    ));
    return { sets, weightUnit: source.weightUnit, distanceUnit: source.distanceUnit };
}

function sameNumbers(a : Exercise, b : Exercise) : boolean
{
    return a.weightUnit === b.weightUnit
        && a.distanceUnit === b.distanceUnit
        && a.sets.length === b.sets.length
        && a.sets.every((set, index) => set.value === b.sets[index].value && set.weight === b.sets[index].weight);
}

// Extra sets repeat the last one, as adding a set in the editor does.
function resize(sets : readonly ExerciseSet[], count : number) : ExerciseSet[]
{
    if (sets.length === 0)
    {
        return [];
    }
    return Array.from({ length: count }, (_, index) => sets[Math.min(index, sets.length - 1)]);
}

function sameRange(a : RepRange | null, b : RepRange | null) : boolean
{
    return a == null || b == null ? a === b : a.min === b.min && a.max === b.max;
}

function sameOptionalDate(a : LocalDate | null, b : LocalDate | null) : boolean
{
    return a?.toString() === b?.toString();
}

function sameExercise(a : Exercise, b : Exercise) : boolean
{
    return JSON.stringify(a.fields()) === JSON.stringify(b.fields());
}

function indexBySyncId<T extends { syncId : string }>(items : readonly T[]) : Map<string, T>
{
    const index = new Map<string, T>();
    for (const item of items)
    {
        if (item.syncId.length > 0 && !index.has(item.syncId))
        {
            index.set(item.syncId, item);
        }
    }
    return index;
}

function uniqueRoutines(schedule : Schedule) : Routine[]
{
    return [...indexBySyncId(schedule.days.flat()).values()];
}

/*
 * ScheduleMerger
 * Working state for one update: lookups by sync id for each version, and the items merged or created so far, so an exercise shared by several routines is merged or created exactly once.
 */
class ScheduleMerger
{
    private readonly localExercises : Map<string, Exercise>;
    private readonly localRoutines : Map<string, Routine>;
    private readonly baseExercises : Map<string, Exercise>;
    private readonly baseRoutines : Map<string, Routine>;
    private readonly mergedExercises : Map<string, Exercise> = new Map();
    private readonly mergedRoutines : Map<string, Routine> = new Map();
    private readonly createdExercises : Map<string, Exercise> = new Map();
    private readonly createdRoutines : Map<string, Routine> = new Map();
    private readonly untrackedExercises : Exercise[] = [];
    private readonly changedExerciseIds : Set<string> = new Set();
    private readonly changedRoutineIds : Set<string> = new Set();
    private assignmentsAdded : number = 0;

    constructor(private readonly local : Schedule, private readonly incoming : Schedule, private readonly base : Schedule | null, library : SyncLibrary)
    {
        // The schedule's own items come first so they win over same-id copies elsewhere in the library.
        const scheduleRoutines = uniqueRoutines(local);
        this.localRoutines = indexBySyncId([...scheduleRoutines, ...library.routines]);
        this.localExercises = indexBySyncId([...scheduleRoutines.flatMap((routine) => routine.allExercises), ...library.exercises]);
        const baseRoutines = base == null ? [] : uniqueRoutines(base);
        this.baseRoutines = indexBySyncId(baseRoutines);
        this.baseExercises = indexBySyncId(baseRoutines.flatMap((routine) => routine.allExercises));
    }

    plan() : ScheduleUpdatePlan
    {
        const incomingRoutines = uniqueRoutines(this.incoming);
        for (const exercise of incomingRoutines.flatMap((routine) => routine.allExercises))
        {
            this.mergeExistingExercise(exercise);
        }
        for (const routine of incomingRoutines)
        {
            this.mergeExistingRoutine(routine);
        }
        const days = this.mergeDays();
        const details = this.mergeDetails();
        const detailsChanged = details.name !== this.local.name
            || details.startDate.toString() !== this.local.startDate.toString()
            || !sameOptionalDate(details.endDate, this.local.endDate);
        const pick = <T>(ids : ReadonlySet<string>, merged : ReadonlyMap<string, T>) : T[] => [...ids].map((id) => merged.get(id) as T);
        return {
            schedule: this.local.copy({ ...details, days }),
            newExercises: [...this.createdExercises.values(), ...this.untrackedExercises],
            changedExercises: pick(this.changedExerciseIds, this.mergedExercises),
            newRoutines: [...this.createdRoutines.values()],
            changedRoutines: pick(this.changedRoutineIds, this.mergedRoutines),
            summary: {
                exercisesChanged: this.changedExerciseIds.size,
                exercisesAdded: this.createdExercises.size + this.untrackedExercises.length,
                routinesChanged: this.changedRoutineIds.size,
                routinesAdded: this.createdRoutines.size,
                assignmentsAdded: this.assignmentsAdded,
                detailsChanged
            }
        };
    }

    private mergeExistingExercise(incoming : Exercise) : void
    {
        const id = incoming.syncId;
        const local = this.localExercises.get(id);
        if (local == null || this.mergedExercises.has(id))
        {
            return;
        }
        const merged = mergeExercise(local, incoming, this.baseExercises.get(id) ?? null);
        this.mergedExercises.set(id, merged);
        if (!sameExercise(merged, local))
        {
            this.changedExerciseIds.add(id);
        }
    }

    private mergeExistingRoutine(incoming : Routine) : void
    {
        const id = incoming.syncId;
        const local = this.localRoutines.get(id);
        if (local == null || this.mergedRoutines.has(id))
        {
            return;
        }
        const base = this.baseRoutines.get(id) ?? null;
        const slots = this.mergeSlots(local, incoming, base);
        const merged = local.copy({
            name: base == null ? local.name : mergeValue(base.name, incoming.name, local.name),
            description: base == null ? local.description : mergeValue(base.description, incoming.description, local.description),
            slots: slots.slots
        });
        this.mergedRoutines.set(id, merged);
        if (slots.added || merged.name !== local.name || merged.description !== local.description)
        {
            this.changedRoutineIds.add(id);
        }
    }

    // Keeps every local slot in its order. An incoming option joins the local slot holding one of its siblings; a slot with no local counterpart is inserted after the previous matched slot so it lands where the sender put it. Options the recipient removed since base stay removed.
    private mergeSlots(local : Routine, incoming : Routine, base : Routine | null) : { slots : RoutineSlot[]; added : boolean }
    {
        const known = new Set((base ?? local).allExercises.map((exercise) => exercise.syncId));
        const options = local.slots.map((slot) => slot.options.map((option) => this.currentExercise(option)));
        const preferred = local.slots.map((slot) => slot.safePreferredIndex);
        const inRoutine = (syncId : string) : boolean => options.some((list) => list.some((option) => option.syncId === syncId));
        let cursor = -1;
        let added = false;
        for (const slot of incoming.slots)
        {
            const ids = new Set(slot.options.map((option) => option.syncId).filter((syncId) => syncId.length > 0));
            const fresh = slot.options.filter((option) => ids.has(option.syncId) && !known.has(option.syncId) && !inRoutine(option.syncId));
            const at = options.findIndex((list) => list.some((option) => ids.has(option.syncId)));
            if (at >= 0)
            {
                for (const option of fresh)
                {
                    if (options[at].length < MAX_SLOT_OPTIONS)
                    {
                        options[at].push(this.resolveExercise(option));
                        added = true;
                    }
                }
                cursor = at;
            }
            else if (fresh.length > 0)
            {
                cursor += 1;
                const list = fresh.slice(0, MAX_SLOT_OPTIONS);
                options.splice(cursor, 0, list.map((option) => this.resolveExercise(option)));
                preferred.splice(cursor, 0, Math.max(list.indexOf(slot.primary), 0));
                added = true;
            }
        }
        return { slots: options.map((list, index) => new RoutineSlot(list, preferred[index])), added };
    }

    // A routine the sender put on a day is added there unless the recipient already has it on that day or took it off since base.
    private mergeDays() : Routine[][]
    {
        return this.local.days.map((localDay, dayIndex) =>
        {
            const day = localDay.map((routine) => this.mergedRoutines.get(routine.syncId) ?? routine);
            const present = new Set(day.map((routine) => routine.syncId));
            const known = new Set((this.base?.days[dayIndex] ?? localDay).map((routine) => routine.syncId));
            for (const routine of this.incoming.days[dayIndex])
            {
                if (routine.syncId.length === 0 || present.has(routine.syncId) || known.has(routine.syncId))
                {
                    continue;
                }
                day.push(this.resolveRoutine(routine));
                present.add(routine.syncId);
                this.assignmentsAdded += 1;
            }
            return day;
        });
    }

    private mergeDetails() : Pick<ScheduleFields, 'name' | 'startDate' | 'endDate'>
    {
        const base = this.base;
        if (base == null)
        {
            return { name: this.local.name, startDate: this.local.startDate, endDate: this.local.endDate };
        }
        return {
            name: mergeValue(base.name, this.incoming.name, this.local.name),
            startDate: mergeValue(base.startDate, this.incoming.startDate, this.local.startDate, (a, b) => a.toString() === b.toString()),
            endDate: mergeValue(base.endDate, this.incoming.endDate, this.local.endDate, sameOptionalDate)
        };
    }

    private currentExercise(exercise : Exercise) : Exercise
    {
        return this.mergedExercises.get(exercise.syncId) ?? exercise;
    }

    private resolveExercise(incoming : Exercise) : Exercise
    {
        if (incoming.syncId.length === 0)
        {
            const created = incoming.copy({ id: 0 });
            this.untrackedExercises.push(created);
            return created;
        }
        const existing = this.mergedExercises.get(incoming.syncId) ?? this.createdExercises.get(incoming.syncId);
        if (existing != null)
        {
            return existing;
        }
        const created = incoming.copy({ id: 0 });
        this.createdExercises.set(incoming.syncId, created);
        return created;
    }

    private resolveRoutine(incoming : Routine) : Routine
    {
        const existing = this.mergedRoutines.get(incoming.syncId) ?? this.createdRoutines.get(incoming.syncId);
        if (existing != null)
        {
            return existing;
        }
        const created = incoming.copy({
            id: 0,
            slots: incoming.slots.map((slot) => new RoutineSlot(slot.options.map((option) => this.resolveExercise(option)), slot.safePreferredIndex))
        });
        this.createdRoutines.set(incoming.syncId, created);
        return created;
    }
}
