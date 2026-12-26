import { Exercise, ExerciseFields, ExerciseSet, RepRange } from '../model/Exercise';
import { LocalDate } from '../model/LocalDate';
import { MuscleGroup } from '../model/MuscleGroup';
import { MAX_SLOT_OPTIONS, Routine, RoutineSlot } from '../model/Routine';
import { Schedule, ScheduleFields } from '../model/Schedule';
import { ExerciseMetric } from '../model/Units';
import * as Supersets from './Supersets';
import { alignSyncIds, isFirstUpdate, nameKey, randomSyncId, SyncIdAlignment } from './SyncIdAlignment';

/*
 * Three-way merge of a re-shared schedule into the recipient's linked copy. "base" is the sender's version as the recipient last received it, "incoming" the sender's current version, and "local" the recipient's copy as it stands. A field takes the sender's value only when the sender changed it since base and the recipient left it alone. Without a base (the first update from this sender) the sender's plan wins instead. Nothing the recipient has is ever removed, and once the recipient has trained an exercise its reps, weights and units stay theirs, because after every workout those hold the recipient's own progression. Items are first paired by sync id and then by name (see SyncIdAlignment), so copies that were never linked still update in place.
 */

// Which of the recipient's items took the sender's sync ids in an update, so storage can take those ids away from any other row still carrying them.
export interface AdoptedSyncIds
{
    readonly schedule : boolean;
    readonly routines : ReadonlySet<string>;
    readonly exercises : ReadonlySet<string>;
}

// What an update changed, for the confirmation message; all zero means the copy was already up to date. newlyLinked reports that the copy, or items in it, now carry the sender's sync ids.
export interface ScheduleUpdateSummary
{
    readonly exercisesChanged : number;
    readonly exercisesAdded : number;
    readonly routinesChanged : number;
    readonly routinesAdded : number;
    readonly assignmentsAdded : number;
    readonly detailsChanged : boolean;
    readonly newlyLinked : boolean;
}

// The merged schedule plus exactly which items storage has to write. Items not yet stored have id 0 and are referenced by object identity until they get one. received is the sender's version under the ids the copies are now linked by, to be stored as the next update's base.
export interface ScheduleUpdatePlan
{
    readonly schedule : Schedule;
    readonly newExercises : readonly Exercise[];
    readonly changedExercises : readonly Exercise[];
    readonly newRoutines : readonly Routine[];
    readonly changedRoutines : readonly Routine[];
    readonly received : Schedule;
    readonly adopted : AdoptedSyncIds;
    readonly summary : ScheduleUpdateSummary;
}

// What the merge knows about the recipient beyond the copy being updated. Library items let a sync id fall back to an item the recipient took out of the plan but kept, so it is reused instead of duplicated. Trained exercises (by row id) keep the recipient's numbers. newSyncId names items from codes that carry no ids. keepLocalDates is set for codes that carry no dates, whose decoded start and end are placeholders.
export interface SyncContext
{
    readonly exercises : readonly Exercise[];
    readonly routines : readonly Routine[];
    readonly trainedExerciseIds? : ReadonlySet<number>;
    readonly newSyncId? : () => string;
    readonly keepLocalDates? : boolean;
}

const EMPTY_CONTEXT : SyncContext = { exercises: [], routines: [] };

export function isUpToDate(summary : ScheduleUpdateSummary) : boolean
{
    return summary.exercisesChanged === 0 && summary.exercisesAdded === 0 && summary.routinesChanged === 0
        && summary.routinesAdded === 0 && summary.assignmentsAdded === 0 && !summary.detailsChanged;
}

// A base saved from a different sender's plan says nothing about this one, so it is ignored and the update counts as a first update.
export function planScheduleUpdate(local : Schedule, incoming : Schedule, base : Schedule | null, context : SyncContext = EMPTY_CONTEXT) : ScheduleUpdatePlan
{
    const linkedBase = isFirstUpdate(base?.syncId ?? null, local.syncId, incoming.syncId) ? null : base;
    const aligned = alignSyncIds(local, incoming, linkedBase, context.newSyncId ?? randomSyncId);
    return new ScheduleMerger(aligned, linkedBase, context).plan();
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

// Without a base there is no telling which differences the sender made, so the recipient's copy stands in for the base and every difference counts as the sender's. A trained exercise keeps the recipient's numbers either way: training at exactly the numbers received leaves them equal to the base, which must not make the exercise look untouched.
export function mergeExercise(local : Exercise, incoming : Exercise, base : Exercise | null, trained : boolean = false) : Exercise
{
    const reference = base ?? local;
    const pick = <T>(read : (exercise : Exercise) => T, same? : (a : T, b : T) => boolean) : T => mergeValue(read(reference), read(incoming), read(local), same);
    const metric = pick((exercise) => exercise.metric);
    const untouched = !trained && (base == null || sameNumbers(local, base));
    // Senders that predate rep ranges never write one, so on a first update a missing range says nothing about the sender's plan. The same goes for the bodyweight flag and the muscle groups, which the Kotlin app does not know.
    const rangeUnknown = base == null && incoming.repRange == null;
    const bodyweightUnknown = base == null && !incoming.bodyweight;
    const musclesUnknown = base == null && incoming.muscleGroups.length === 0;
    const sets = mergeSets(local, incoming, reference, metric, untouched, base != null);
    const barExercise = pick((exercise) => exercise.barExercise);
    const bodyweight = bodyweightUnknown ? local.bodyweight : pick((exercise) => exercise.bodyweight);
    // A lift cannot be both loaded by a bar and done against the body. If each phone chose one, the recipient's choice stands, as with any other change both made.
    const clash = barExercise && bodyweight;
    return local.copy({
        name: pick((exercise) => exercise.name),
        description: pick((exercise) => exercise.description),
        metric,
        uniformSets: pick((exercise) => exercise.uniformSets),
        barExercise: clash ? local.barExercise : barExercise,
        bodyweight: clash ? local.bodyweight : bodyweight,
        restSeconds: pick((exercise) => exercise.restSeconds),
        repRange: rangeUnknown ? local.repRange : pick((exercise) => exercise.repRange, sameRange),
        muscleGroups: musclesUnknown ? local.muscleGroups : pick((exercise) => exercise.muscleGroups, MuscleGroup.sameList),
        ...sets
    });
}

// The sender's numbers are only taken while the recipient's are untouched (still what was received, or never trained on a first update), or when the metric switched and the old numbers no longer mean anything; the sender's sets then replace the recipient's as they are, warm-ups included. Otherwise the recipient keeps their numbers and only the number of working sets and the set notes follow the sender. Warm-ups are merged as a list of their own, so a sender adding two warm-ups gives the recipient two warm-ups and not two more working sets.
function mergeSets(local : Exercise, incoming : Exercise, base : Exercise, metric : ExerciseMetric, untouched : boolean, hasBase : boolean) : Pick<ExerciseFields, 'sets' | 'weightUnit' | 'distanceUnit'>
{
    const takeSenders = metric !== local.metric || untouched;
    const source = takeSenders ? incoming : local;
    const notes = (kind : boolean, index : number) : string => mergeValue(noteOf(base, kind, index), noteOf(incoming, kind, index), noteOf(local, kind, index));
    if (takeSenders)
    {
        return { sets: withNotes(incoming.sets, notes), weightUnit: source.weightUnit, distanceUnit: source.distanceUnit };
    }
    const workingCount = mergeValue(base.workingSets.length, incoming.workingSets.length, local.workingSets.length);
    const sets = [...mergeWarmups(local, incoming, base, hasBase), ...resize(local.workingSets, workingCount)];
    return { sets: withNotes(sets, notes), weightUnit: source.weightUnit, distanceUnit: source.distanceUnit };
}

function warmupsOf(exercise : Exercise) : ExerciseSet[]
{
    return exercise.sets.filter((set) => set.warmup);
}

// The recipient's warm-ups stay unless the sender changed theirs and the recipient did not. The sender's are written in the sender's units, so they are only taken when the recipient uses the same ones, and a sender with none on a first update may simply predate warm-ups.
function mergeWarmups(local : Exercise, incoming : Exercise, base : Exercise, hasBase : boolean) : ExerciseSet[]
{
    const sameUnits = incoming.weightUnit === local.weightUnit && incoming.distanceUnit === local.distanceUnit;
    const unknown = !hasBase && warmupsOf(incoming).length === 0;
    return sameUnits && !unknown ? mergeValue(warmupsOf(base), warmupsOf(incoming), warmupsOf(local), sameSetNumbers) : warmupsOf(local);
}

function sameSetNumbers(a : readonly ExerciseSet[], b : readonly ExerciseSet[]) : boolean
{
    return a.length === b.length && a.every((set, index) => set.value === b[index].value && set.weight === b[index].weight && set.warmup === b[index].warmup);
}

// A set's note is matched with the note of the same warm-up or working set in the other versions, counted within its own kind, so warm-ups added in front do not shift every note onto the wrong set.
function noteOf(exercise : Exercise, warmup : boolean, index : number) : string
{
    return (warmup ? warmupsOf(exercise) : exercise.workingSets)[index]?.note ?? '';
}

function withNotes(sets : readonly ExerciseSet[], notes : (warmup : boolean, index : number) => string) : ExerciseSet[]
{
    const seen = { warmup: 0, working: 0 };
    return sets.map((set) =>
    {
        const index = set.warmup ? seen.warmup++ : seen.working++;
        return new ExerciseSet(set.value, set.weight, notes(set.warmup, index), false, null, set.warmup);
    });
}

function sameNumbers(a : Exercise, b : Exercise) : boolean
{
    return a.weightUnit === b.weightUnit && a.distanceUnit === b.distanceUnit && sameSetNumbers(a.sets, b.sets);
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

function sameGroups(a : readonly number[], b : readonly number[]) : boolean
{
    return a.length === b.length && a.every((group, index) => group === b[index]);
}

// The superset a version of the routine has a merged slot in: that of its slot holding any of the merged slot's exercises, or none.
function groupIn(routine : Routine, options : readonly Exercise[]) : number
{
    const ids = new Set(options.map((option) => option.syncId).filter((syncId) => syncId.length > 0));
    return routine.slots.find((slot) => slot.options.some((option) => ids.has(option.syncId)))?.group ?? 0;
}

// How a routine's slots are linked is merged as one value, each version seen through the merged slot order: the sender's linking is taken only when the sender changed it and the recipient did not. Without a base the sender's plan wins, unless it links nothing at all, which is also what a sender that predates supersets sends.
function mergeGroups(own : readonly number[], sender : readonly number[], base : readonly number[] | null) : number[]
{
    const local = Supersets.normaliseGroups(own);
    const incoming = Supersets.normaliseGroups(sender);
    if (base == null)
    {
        return incoming.some((group) => group !== 0) ? incoming : local;
    }
    return mergeValue(Supersets.normaliseGroups(base), incoming, local, sameGroups);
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

// Items whose only change is the sync id they adopted still have to be written, but are not reported as changed.
function itemsToWrite<T>(changed : ReadonlySet<string>, adopted : ReadonlySet<string>, merged : ReadonlyMap<string, T>) : T[]
{
    return [...new Set([...changed, ...adopted])].filter((id) => merged.has(id)).map((id) => merged.get(id) as T);
}

/*
 * ScheduleMerger
 * Working state for one update: lookups by sync id for each version, and the items merged or created so far, so an exercise shared by several routines is merged or created exactly once.
 */
class ScheduleMerger
{
    private readonly local : Schedule;
    private readonly incoming : Schedule;
    private readonly localExercises : Map<string, Exercise>;
    private readonly localRoutines : Map<string, Routine>;
    private readonly baseExercises : Map<string, Exercise>;
    private readonly baseRoutines : Map<string, Routine>;
    private readonly trainedExerciseIds : ReadonlySet<number>;
    private readonly keepLocalDates : boolean;
    private readonly mergedExercises : Map<string, Exercise> = new Map();
    private readonly mergedRoutines : Map<string, Routine> = new Map();
    private readonly createdExercises : Map<string, Exercise> = new Map();
    private readonly createdRoutines : Map<string, Routine> = new Map();
    private readonly untrackedExercises : Exercise[] = [];
    private readonly changedExerciseIds : Set<string> = new Set();
    private readonly changedRoutineIds : Set<string> = new Set();
    private assignmentsAdded : number = 0;

    constructor(private readonly aligned : SyncIdAlignment, private readonly base : Schedule | null, context : SyncContext)
    {
        this.local = aligned.local;
        this.incoming = aligned.incoming;
        // The schedule's own items come first so they win over same-id copies elsewhere in the library.
        const scheduleRoutines = uniqueRoutines(this.local);
        this.localRoutines = indexBySyncId([...scheduleRoutines, ...context.routines]);
        this.localExercises = indexBySyncId([...scheduleRoutines.flatMap((routine) => routine.allExercises), ...context.exercises]);
        const baseRoutines = base == null ? [] : uniqueRoutines(base);
        this.baseRoutines = indexBySyncId(baseRoutines);
        this.baseExercises = indexBySyncId(baseRoutines.flatMap((routine) => routine.allExercises));
        this.trainedExerciseIds = context.trainedExerciseIds ?? new Set();
        this.keepLocalDates = context.keepLocalDates ?? false;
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
        const aligned = this.aligned;
        return {
            schedule: this.local.copy({ ...details, days }),
            newExercises: [...this.createdExercises.values(), ...this.untrackedExercises],
            changedExercises: itemsToWrite(this.changedExerciseIds, aligned.adoptedExercises, this.mergedExercises),
            newRoutines: [...this.createdRoutines.values()],
            changedRoutines: itemsToWrite(this.changedRoutineIds, aligned.adoptedRoutines, this.mergedRoutines),
            received: this.incoming,
            adopted: { schedule: aligned.scheduleAdopted, routines: aligned.adoptedRoutines, exercises: aligned.adoptedExercises },
            summary: {
                exercisesChanged: this.changedExerciseIds.size,
                exercisesAdded: this.createdExercises.size + this.untrackedExercises.length,
                routinesChanged: this.changedRoutineIds.size,
                routinesAdded: this.createdRoutines.size,
                assignmentsAdded: this.assignmentsAdded,
                detailsChanged,
                newlyLinked: aligned.scheduleAdopted || aligned.adoptedExercises.size > 0 || aligned.adoptedRoutines.size > 0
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
        const merged = mergeExercise(local, incoming, this.baseExercises.get(id) ?? null, this.trainedExerciseIds.has(local.id));
        this.mergedExercises.set(id, merged);
        if (!sameExercise(merged, local))
        {
            this.changedExerciseIds.add(id);
        }
    }

    // Without a base for the routine the recipient's copy stands in for it, so the sender's name and description win.
    private mergeExistingRoutine(incoming : Routine) : void
    {
        const id = incoming.syncId;
        const local = this.localRoutines.get(id);
        if (local == null || this.mergedRoutines.has(id))
        {
            return;
        }
        const base = this.baseRoutines.get(id) ?? null;
        const reference = base ?? local;
        const slots = this.mergeSlots(local, incoming, base);
        const merged = local.copy({
            name: mergeValue(reference.name, incoming.name, local.name),
            description: mergeValue(reference.description, incoming.description, local.description),
            slots: slots.slots
        });
        this.mergedRoutines.set(id, merged);
        if (slots.added || merged.name !== local.name || merged.description !== local.description || !sameGroups(merged.groups, slots.ownGroups))
        {
            this.changedRoutineIds.add(id);
        }
    }

    // Keeps every local slot in its order. An incoming option joins the local slot holding one of its siblings; a slot with no local counterpart is inserted after the previous matched slot so it lands where the sender put it. Options the recipient removed since base stay removed. Alongside, it notes for each merged slot which superset the recipient and the sender have it in, so the links can be merged once the slots are settled.
    private mergeSlots(local : Routine, incoming : Routine, base : Routine | null) : { slots : RoutineSlot[]; added : boolean; ownGroups : number[] }
    {
        const known = new Set((base ?? local).allExercises.map((exercise) => exercise.syncId));
        const options = local.slots.map((slot) => slot.options.map((option) => this.currentExercise(option)));
        const preferred = local.slots.map((slot) => slot.safePreferredIndex);
        const ownGroups = local.slots.map((slot) => slot.group);
        const senderGroups = local.slots.map(() => 0);
        const inRoutine = (syncId : string) : boolean => options.some((list) => list.some((option) => option.syncId === syncId));
        const incomingIds = new Set(incoming.allExercises.map((exercise) => exercise.syncId));
        // The two phones can hold one exercise as different rows (one row per routine on one phone, a single shared row on the other), and pairing links only one of them. A same-named exercise that is already in this routine and paired with nothing the sender has here is that exercise, so it stands in for the incoming option instead of gaining a twin.
        const standInSlot = (option : Exercise) : number =>
        {
            const name = nameKey(option.name);
            return options.findIndex((list) => list.some((candidate) => !incomingIds.has(candidate.syncId) && nameKey(candidate.name) === name));
        };
        let cursor = -1;
        let added = false;
        for (const slot of incoming.slots)
        {
            const ids = new Set(slot.options.map((option) => option.syncId).filter((syncId) => syncId.length > 0));
            const fresh = slot.options.filter((option) => ids.has(option.syncId) && !known.has(option.syncId) && !inRoutine(option.syncId) && standInSlot(option) < 0);
            const linkedAt = options.findIndex((list) => list.some((option) => ids.has(option.syncId)));
            const at = linkedAt >= 0 ? linkedAt : slot.options.map(standInSlot).find((index) => index >= 0) ?? -1;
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
                senderGroups[at] = slot.group;
                cursor = at;
            }
            else if (fresh.length > 0)
            {
                cursor += 1;
                const list = fresh.slice(0, MAX_SLOT_OPTIONS);
                options.splice(cursor, 0, list.map((option) => this.resolveExercise(option)));
                preferred.splice(cursor, 0, Math.max(list.indexOf(slot.primary), 0));
                ownGroups.splice(cursor, 0, 0);
                senderGroups.splice(cursor, 0, slot.group);
                added = true;
            }
        }
        const groups = mergeGroups(ownGroups, senderGroups, base == null ? null : options.map((list) => groupIn(base, list)));
        return { slots: options.map((list, index) => new RoutineSlot(list, preferred[index], groups[index])), added, ownGroups: Supersets.normaliseGroups(ownGroups) };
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

    // On a first update the recipient's copy stands in for the base, so the sender's name and dates win. A code that carries no dates decodes with placeholders (today, no end), which must never replace the recipient's real ones.
    private mergeDetails() : Pick<ScheduleFields, 'name' | 'startDate' | 'endDate'>
    {
        const base = this.base ?? this.local;
        const name = mergeValue(base.name, this.incoming.name, this.local.name);
        if (this.keepLocalDates)
        {
            return { name, startDate: this.local.startDate, endDate: this.local.endDate };
        }
        return {
            name,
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
            slots: incoming.slots.map((slot) => slot.copy({ options: slot.options.map((option) => this.resolveExercise(option)), preferredIndex: slot.safePreferredIndex }))
        });
        this.createdRoutines.set(incoming.syncId, created);
        return created;
    }
}
