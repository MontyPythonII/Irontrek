import * as UnitConversion from '../../domain/logic/UnitConversion';
import { parseDoubleOrNull, parseIntOrNull, roundToInt } from '../../domain/logic/NumberFormat';
import { Stopwatch } from '../../domain/logic/WorkoutTiming';
import { Exercise, ExerciseSet } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine } from '../../domain/model/Routine';
import { DistanceUnit, ExerciseMetric, WeightUnit } from '../../domain/model/Units';
import { JsonObject } from '../../data/share/JsonReader';

// Lifecycle of one exercise inside a workout. The upper-case names are persisted in session payloads.
export type ExerciseStatus = 'PENDING' | 'ACTIVE' | 'COMPLETED' | 'SKIPPED';

const EXERCISE_STATUSES : readonly ExerciseStatus[] = ['PENDING', 'ACTIVE', 'COMPLETED', 'SKIPPED'];

export interface SetStateFields
{
    defaultValue : number;
    defaultWeight : number;
    note : string;
    valueText : string;
    weightText : string;
    completed : boolean;
    skipped : boolean;
    remainingSeconds : number;
    endTimeMillis : number | null;
    prepEndMillis : number | null;
    completedAt : number | null;
    actualSeconds : number | null;
    warmup : boolean;
}

/*
 * SetState
 * Live state of one set: the stored defaults it started from, what the user typed (in the exercise's current display units), whether it is done or skipped, and the countdown state for time-based sets. completedAt is when it was marked done; it outlives an "Edit" so correcting a number does not move the set in time. actualSeconds is how long a timed set really went, as the user confirmed it, which is what gets logged in place of the target. warmup comes from the exercise's own set list and is logged with the set.
 */
export class SetState implements SetStateFields
{
    readonly defaultValue : number;
    readonly defaultWeight : number;
    readonly note : string;
    readonly valueText : string;
    readonly weightText : string;
    readonly completed : boolean;
    readonly skipped : boolean;
    readonly remainingSeconds : number;
    readonly endTimeMillis : number | null;
    readonly prepEndMillis : number | null;
    readonly completedAt : number | null;
    readonly actualSeconds : number | null;
    readonly warmup : boolean;

    constructor(init : Pick<SetStateFields, 'defaultValue' | 'defaultWeight' | 'note'> & Partial<SetStateFields>)
    {
        this.defaultValue = init.defaultValue;
        this.defaultWeight = init.defaultWeight;
        this.note = init.note;
        this.valueText = init.valueText ?? '';
        this.weightText = init.weightText ?? '';
        this.completed = init.completed ?? false;
        this.skipped = init.skipped ?? false;
        this.remainingSeconds = init.remainingSeconds ?? 0;
        this.endTimeMillis = init.endTimeMillis ?? null;
        this.prepEndMillis = init.prepEndMillis ?? null;
        this.completedAt = init.completedAt ?? null;
        this.actualSeconds = init.actualSeconds ?? null;
        this.warmup = init.warmup ?? false;
    }

    copy(changes : Partial<SetStateFields>) : SetState
    {
        return new SetState({ ...this.fields(), ...changes });
    }

    fields() : SetStateFields
    {
        return {
            defaultValue: this.defaultValue,
            defaultWeight: this.defaultWeight,
            note: this.note,
            valueText: this.valueText,
            weightText: this.weightText,
            completed: this.completed,
            skipped: this.skipped,
            remainingSeconds: this.remainingSeconds,
            endTimeMillis: this.endTimeMillis,
            prepEndMillis: this.prepEndMillis,
            completedAt: this.completedAt,
            actualSeconds: this.actualSeconds,
            warmup: this.warmup
        };
    }

    get resolved() : boolean
    {
        return this.completed || this.skipped;
    }

    get running() : boolean
    {
        return this.endTimeMillis != null;
    }
}

export interface ExerciseStateFields
{
    exercise : Exercise;
    status : ExerciseStatus;
    weightUnit : WeightUnit;
    distanceUnit : DistanceUnit;
    restSeconds : number;
    sets : readonly SetState[];
    perSideEntry : boolean;
    performed : readonly ExerciseSet[] | null;
    progressEntryId : number | null;
    startedAt : number | null;
    clock : Stopwatch;
    finishedAt : number | null;
}

type ExerciseStateDefaults = 'perSideEntry' | 'performed' | 'progressEntryId' | 'startedAt' | 'clock' | 'finishedAt';

/*
 * ExerciseState
 * One exercise option's progress through the workout, including the units it is currently displayed in (toggleable mid-workout), whether barbell loads are typed per side, the final recorded sets once done, and the id of the progress row they were saved under so completing can be undone. startedAt is when it was first begun, clock measures how long it has been the exercise in progress, and finishedAt is when it was first completed, kept when it is reopened so a later correction does not move it in the day's history.
 */
export class ExerciseState implements ExerciseStateFields
{
    readonly exercise : Exercise;
    readonly status : ExerciseStatus;
    readonly weightUnit : WeightUnit;
    readonly distanceUnit : DistanceUnit;
    readonly restSeconds : number;
    readonly sets : readonly SetState[];
    readonly perSideEntry : boolean;
    readonly performed : readonly ExerciseSet[] | null;
    readonly progressEntryId : number | null;
    readonly startedAt : number | null;
    readonly clock : Stopwatch;
    readonly finishedAt : number | null;

    constructor(init : Omit<ExerciseStateFields, ExerciseStateDefaults> & Partial<ExerciseStateFields>)
    {
        this.exercise = init.exercise;
        this.status = init.status;
        this.weightUnit = init.weightUnit;
        this.distanceUnit = init.distanceUnit;
        this.restSeconds = init.restSeconds;
        this.sets = init.sets;
        this.perSideEntry = init.perSideEntry ?? false;
        this.performed = init.performed ?? null;
        this.progressEntryId = init.progressEntryId ?? null;
        this.startedAt = init.startedAt ?? null;
        this.clock = init.clock ?? Stopwatch.ZERO;
        this.finishedAt = init.finishedAt ?? null;
    }

    copy(changes : Partial<ExerciseStateFields>) : ExerciseState
    {
        return new ExerciseState({
            exercise: this.exercise,
            status: this.status,
            weightUnit: this.weightUnit,
            distanceUnit: this.distanceUnit,
            restSeconds: this.restSeconds,
            sets: this.sets,
            perSideEntry: this.perSideEntry,
            performed: this.performed,
            progressEntryId: this.progressEntryId,
            startedAt: this.startedAt,
            clock: this.clock,
            finishedAt: this.finishedAt,
            ...changes
        });
    }

    get allSetsResolved() : boolean
    {
        return this.sets.every((set) => set.resolved);
    }

    get completedSetCount() : number
    {
        return this.sets.filter((set) => set.completed).length;
    }

    // Per-side entry only applies to barbell lifts; the flag is ignored for everything else.
    get entersPerSide() : boolean
    {
        return this.perSideEntry && this.exercise.barExercise;
    }

    // Defaults converted into the current display units; shown as placeholders and used when the user types nothing.
    hintValue(set : SetState) : number
    {
        if (this.exercise.metric !== ExerciseMetric.DISTANCE)
        {
            return set.defaultValue;
        }
        return UnitConversion.convertDistance(set.defaultValue, this.exercise.distanceUnit, this.distanceUnit);
    }

    hintWeight(set : SetState) : number
    {
        return UnitConversion.convertWeight(set.defaultWeight, this.exercise.weightUnit, this.weightUnit);
    }

    hintPerSide(set : SetState) : number
    {
        return this.weightUnit.perSide(this.hintWeight(set));
    }

    // What the set counts as having done. A timed set that asked how long it really went logs that answer; its typed value is only the target it was aiming for.
    resolveValue(set : SetState) : number
    {
        if (this.exercise.metric === ExerciseMetric.TIME && set.actualSeconds != null)
        {
            return set.actualSeconds;
        }
        const typed = parseDoubleOrNull(set.valueText.trim());
        return typed != null && typed >= 0 ? typed : this.hintValue(set);
    }

    // Always the total load on the bar: typed per-side plates are expanded through the bar weight before snapping.
    resolveWeight(set : SetState) : number
    {
        const typed = parseDoubleOrNull(set.weightText.trim());
        let total : number;
        if (typed == null || typed < 0)
        {
            total = this.hintWeight(set);
        }
        else if (this.entersPerSide)
        {
            total = this.weightUnit.totalFromPerSide(typed);
        }
        else
        {
            total = typed;
        }
        return UnitConversion.snapWeightToHalf(total);
    }

    // Target duration for a time-based set: the typed override or the stored default.
    targetSeconds(set : SetState) : number
    {
        const typed = parseIntOrNull(set.valueText.trim());
        return typed != null && typed > 0 ? typed : Math.max(roundToInt(set.defaultValue), 1);
    }

    // What "How long did you go?" starts from for a timed set: the time already logged, else however long the clock ran before it was stopped, else the full target.
    suggestedSeconds(set : SetState) : number
    {
        if (set.actualSeconds != null)
        {
            return set.actualSeconds;
        }
        const target = this.targetSeconds(set);
        const ran = set.completed ? 0 : target - set.remainingSeconds;
        return ran > 0 ? ran : target;
    }
}

/*
 * SlotState
 * A routine slot during the workout: its options, the option currently chosen, and the cached state of every option the user has visited so switching back loses nothing.
 */
export class SlotState
{
    constructor(readonly options : readonly Exercise[], readonly selectedIndex : number, readonly entries : ReadonlyMap<number, ExerciseState>)
    {
    }

    copy(changes : { options? : readonly Exercise[]; selectedIndex? : number; entries? : ReadonlyMap<number, ExerciseState> }) : SlotState
    {
        return new SlotState(changes.options ?? this.options, changes.selectedIndex ?? this.selectedIndex, changes.entries ?? this.entries);
    }

    withEntry(index : number, entry : ExerciseState) : SlotState
    {
        const entries = new Map(this.entries);
        entries.set(index, entry);
        return this.copy({ entries });
    }

    get active() : ExerciseState
    {
        const entry = this.entries.get(this.selectedIndex);
        if (entry == null)
        {
            throw new Error(`Slot has no state for option ${this.selectedIndex}`);
        }
        return entry;
    }

    get hasAlternatives() : boolean
    {
        return this.options.length > 1;
    }

    // Switching options is only sensible before any set has been logged on the current one.
    get canSwitch() : boolean
    {
        const active = this.active;
        return this.hasAlternatives && (active.status === 'PENDING' || (active.status === 'ACTIVE' && !active.sets.some((set) => set.resolved)));
    }

    // Starts or stops the chosen option's clock. Only an exercise that is in progress has a running one, and an option that was put away for another never does.
    withClockRunning(running : boolean, now : number) : SlotState
    {
        const active = this.active;
        const clock = running && active.status === 'ACTIVE' ? active.clock.start(now) : active.clock.stop(now);
        return clock === active.clock ? this : this.withEntry(this.selectedIndex, active.copy({ clock }));
    }
}

// A running inter-set rest countdown, driven by a wall-clock end time so backgrounding never freezes it.
export interface RestState
{
    readonly slotIndex : number;
    readonly targetSeconds : number;
    readonly endTimeMillis : number;
    readonly remainingSeconds : number;
}

/*
 * CueKind
 * Brief full-screen cues shown for timer events. A timed set that ends has none: it asks how long the set really went instead (see TimeCheck).
 */
export class CueKind
{
    static readonly REST_DONE : CueKind = new CueKind('Ready', 'Rest complete');
    static readonly GO : CueKind = new CueKind('Go!', 'Set started');

    private constructor(readonly headline : string, readonly subtitle : string)
    {
    }
}

// The open "How long did you go?" question for one timed set, the time it starts from, and when the set ended (the tap on "Done" or the countdown's deadline), which is the time the set is logged at however long the answer takes.
export interface TimeCheck
{
    readonly slotIndex : number;
    readonly setIndex : number;
    readonly suggestedSeconds : number;
    readonly askedAt : number;
}

// The open "When did you finish?" question: asked when the workout is being marked done long after its last set, which was probably when it really ended.
export interface FinishCheck
{
    readonly lastSetAt : number;
}

export interface WorkoutUiStateFields
{
    loading : boolean;
    missing : boolean;
    routine : Routine | null;
    scheduleId : number | null;
    date : LocalDate;
    slots : readonly SlotState[];
    rest : RestState | null;
    cue : CueKind | null;
    keepScreenOn : boolean;
    showDescriptions : boolean;
    finishing : boolean;
    finished : boolean;
    error : string | null;
    startedAt : number | null;
    clock : Stopwatch;
    timeCheck : TimeCheck | null;
    finishCheck : FinishCheck | null;
}

/*
 * WorkoutUiState
 * Everything the active workout screen renders. finishing is true while "Finish workout" is being saved, and error is the message of a save that failed, shown until dismissed. startedAt is when this workout was first opened and clock is how long it has been open since, which is the elapsed time shown at the top. timeCheck is the timed set currently being asked about, and finishCheck the question of when a workout that is being marked done late really ended.
 */
export class WorkoutUiState implements WorkoutUiStateFields
{
    readonly loading : boolean;
    readonly missing : boolean;
    readonly routine : Routine | null;
    readonly scheduleId : number | null;
    readonly date : LocalDate;
    readonly slots : readonly SlotState[];
    readonly rest : RestState | null;
    readonly cue : CueKind | null;
    readonly keepScreenOn : boolean;
    readonly showDescriptions : boolean;
    readonly finishing : boolean;
    readonly finished : boolean;
    readonly error : string | null;
    readonly startedAt : number | null;
    readonly clock : Stopwatch;
    readonly timeCheck : TimeCheck | null;
    readonly finishCheck : FinishCheck | null;

    constructor(init : Partial<WorkoutUiStateFields> = {})
    {
        this.loading = init.loading ?? true;
        this.missing = init.missing ?? false;
        this.routine = init.routine ?? null;
        this.scheduleId = init.scheduleId ?? null;
        this.date = init.date ?? LocalDate.now();
        this.slots = init.slots ?? [];
        this.rest = init.rest ?? null;
        this.cue = init.cue ?? null;
        this.keepScreenOn = init.keepScreenOn ?? true;
        this.showDescriptions = init.showDescriptions ?? true;
        this.finishing = init.finishing ?? false;
        this.finished = init.finished ?? false;
        this.error = init.error ?? null;
        this.startedAt = init.startedAt ?? null;
        this.clock = init.clock ?? Stopwatch.ZERO;
        this.timeCheck = init.timeCheck ?? null;
        this.finishCheck = init.finishCheck ?? null;
    }

    copy(changes : Partial<WorkoutUiStateFields>) : WorkoutUiState
    {
        return new WorkoutUiState({
            loading: this.loading,
            missing: this.missing,
            routine: this.routine,
            scheduleId: this.scheduleId,
            date: this.date,
            slots: this.slots,
            rest: this.rest,
            cue: this.cue,
            keepScreenOn: this.keepScreenOn,
            showDescriptions: this.showDescriptions,
            finishing: this.finishing,
            finished: this.finished,
            error: this.error,
            startedAt: this.startedAt,
            clock: this.clock,
            timeCheck: this.timeCheck,
            finishCheck: this.finishCheck,
            ...changes
        });
    }

    // The slots trained together with the one at this position (a superset or circuit), itself included; just the slot when it stands alone.
    blockOf(slotIndex : number) : number[]
    {
        return this.routine?.blockOf(slotIndex) ?? [slotIndex];
    }

    get resolvedCount() : number
    {
        return this.slots.filter((slot) => slot.active.status === 'COMPLETED' || slot.active.status === 'SKIPPED').length;
    }

    get completedCount() : number
    {
        return this.slots.filter((slot) => slot.active.status === 'COMPLETED').length;
    }

    get allResolved() : boolean
    {
        return this.slots.length > 0 && this.resolvedCount === this.slots.length;
    }
}

// When the workout was first opened and its elapsed clock, as stored with a session so both survive leaving the screen.
export interface SessionTiming
{
    readonly startedAt : number | null;
    readonly clock : Stopwatch;
}

const NO_TIMING : SessionTiming = { startedAt: null, clock: Stopwatch.ZERO };

/*
 * Serialises the resumable part of a workout (choices, statuses, typed values, done flags, recorded sets, and its clocks) to JSON. Running countdowns are deliberately not persisted. The layout is the original app's with the timing fields added; a payload without them reads as a workout that has not been timed yet.
 */
export const SessionCodec =
{
    encode(routineId : number, slots : readonly SlotState[], timing : SessionTiming = NO_TIMING) : string
    {
        return JSON.stringify({
            routineId,
            ...optionalTimes({ startedAt: timing.startedAt }),
            ...encodeClock(timing.clock, 'elapsed', 'runningSince'),
            slots: slots.map((slot) =>
            {
                const entries : Record<string, unknown> = {};
                for (const [index, entry] of slot.entries)
                {
                    entries[String(index)] = encodeEntry(entry);
                }
                return { selected: slot.selectedIndex, entries };
            })
        });
    },

    // The workout's own clock from a saved payload, or null when it carries none (it was saved before workouts were timed, or cannot be read).
    timing(payload : string) : SessionTiming | null
    {
        let root : JsonObject;
        try
        {
            root = JsonObject.parse(payload);
        }
        catch
        {
            return null;
        }
        const startedAt = optionalTime(root, 'startedAt');
        return startedAt == null ? null : { startedAt, clock: decodeClock(root, 'elapsed', 'runningSince') };
    },

    // Applies a saved payload on top of freshly built slots. Options are matched by exercise id so routine edits between sessions degrade gracefully.
    apply(payload : string, slots : readonly SlotState[], buildEntry : (exercise : Exercise) => ExerciseState) : SlotState[]
    {
        let root : JsonObject;
        try
        {
            root = JsonObject.parse(payload);
        }
        catch
        {
            return [...slots];
        }
        const slotArray = root.optJSONArray('slots');
        if (slotArray == null)
        {
            return [...slots];
        }
        return slots.map((slot, slotIndex) =>
        {
            const saved = slotArray.optJSONObject(slotIndex);
            if (saved == null)
            {
                return slot;
            }
            const entries = new Map(slot.entries);
            const restored = new Set<number>();
            const savedEntries = saved.optJSONObject('entries');
            for (const key of savedEntries == null ? [] : savedEntries.keys())
            {
                const optionIndex = parseIntOrNull(key);
                const option = optionIndex == null ? undefined : slot.options[optionIndex];
                const entryJson = savedEntries?.optJSONObject(key);
                if (optionIndex == null || option == null || entryJson == null || entryJson.optLong('exerciseId', -1) !== option.id)
                {
                    continue;
                }
                entries.set(optionIndex, decodeEntry(entryJson, buildEntry(option)));
                restored.add(optionIndex);
            }
            // The saved choice is a position, and it only still means the same exercise when that option's saved state was restored. After the slot's options were edited, the slot keeps its own default instead of landing on whatever now sits at that position.
            const savedChoice = saved.optInt('selected', -1);
            return slot.copy({ selectedIndex: restored.has(savedChoice) ? savedChoice : slot.selectedIndex, entries });
        });
    }
};

// Times are written only when known, which keeps payloads small and lets a missing key mean "never recorded".
function optionalTimes(times : Record<string, number | null>) : Record<string, number>
{
    const json : Record<string, number> = {};
    for (const [key, value] of Object.entries(times))
    {
        if (value != null)
        {
            json[key] = value;
        }
    }
    return json;
}

function optionalTime(json : JsonObject, key : string) : number | null
{
    const value = json.isNull(key) ? -1 : json.optLong(key, -1);
    return value >= 0 ? value : null;
}

function encodeClock(clock : Stopwatch, elapsedKey : string, sinceKey : string) : Record<string, number>
{
    return optionalTimes({ [elapsedKey]: clock.elapsedMillis > 0 ? clock.elapsedMillis : null, [sinceKey]: clock.runningSince });
}

function decodeClock(json : JsonObject, elapsedKey : string, sinceKey : string) : Stopwatch
{
    return new Stopwatch(optionalTime(json, elapsedKey) ?? 0, optionalTime(json, sinceKey));
}

function encodeEntry(entry : ExerciseState) : Record<string, unknown>
{
    const json : Record<string, unknown> = {
        exerciseId: entry.exercise.id,
        status: entry.status,
        weightUnit: entry.weightUnit.storageKey,
        distanceUnit: entry.distanceUnit.storageKey,
        rest: entry.restSeconds,
        perSide: entry.perSideEntry,
        ...optionalTimes({ startedAt: entry.startedAt, finishedAt: entry.finishedAt }),
        ...encodeClock(entry.clock, 'activeMillis', 'activeSince'),
        sets: entry.sets.map((set) => ({
            value: set.valueText,
            weight: set.weightText,
            completed: set.completed,
            skipped: set.skipped,
            remaining: set.remainingSeconds,
            ...optionalTimes({ completedAt: set.completedAt, actual: set.actualSeconds })
        }))
    };
    if (entry.progressEntryId != null)
    {
        json.progressEntryId = entry.progressEntryId;
    }
    if (entry.performed != null)
    {
        json.performed = entry.performed.map((set) => ({
            value: set.value,
            weight: set.weight,
            skipped: set.skipped,
            ...(set.warmup ? { warmup: true } : {}),
            ...optionalTimes({ completedAt: set.completedAt })
        }));
    }
    return json;
}

function decodeEntry(json : JsonObject, fresh : ExerciseState) : ExerciseState
{
    const savedSets = json.optJSONArray('sets');
    const sets = fresh.sets.map((set, index) =>
    {
        const saved = savedSets?.optJSONObject(index);
        if (saved == null)
        {
            return set;
        }
        return set.copy({
            valueText: saved.optString('value', ''),
            weightText: saved.optString('weight', ''),
            completed: saved.optBoolean('completed', false),
            skipped: saved.optBoolean('skipped', false),
            remainingSeconds: saved.optInt('remaining', set.remainingSeconds),
            completedAt: optionalTime(saved, 'completedAt'),
            actualSeconds: optionalTime(saved, 'actual')
        });
    });
    const performedArray = json.optJSONArray('performed');
    const performed = performedArray == null
        ? null
        : performedArray.objects().map((item) => new ExerciseSet(
            item.optDouble('value', 0),
            item.optDouble('weight', 0),
            '',
            item.optBoolean('skipped', false),
            optionalTime(item, 'completedAt'),
            item.optBoolean('warmup', false)
        ));
    const statusText = json.optString('status', 'PENDING');
    const progressEntryId = json.has('progressEntryId') ? json.optLong('progressEntryId') : 0;
    return fresh.copy({
        status: EXERCISE_STATUSES.includes(statusText as ExerciseStatus) ? statusText as ExerciseStatus : 'PENDING',
        weightUnit: WeightUnit.fromKey(json.optString('weightUnit', fresh.weightUnit.storageKey)),
        distanceUnit: DistanceUnit.fromKey(json.optString('distanceUnit', fresh.distanceUnit.storageKey)),
        restSeconds: json.optInt('rest', fresh.restSeconds),
        perSideEntry: json.optBoolean('perSide', fresh.perSideEntry),
        sets,
        performed,
        progressEntryId: progressEntryId > 0 ? progressEntryId : null,
        startedAt: optionalTime(json, 'startedAt'),
        finishedAt: optionalTime(json, 'finishedAt'),
        clock: decodeClock(json, 'activeMillis', 'activeSince')
    });
}
