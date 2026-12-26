import { Inflate, deflate } from 'pako';
import { Exercise, ExerciseSet, RepRange } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { MuscleGroup } from '../../domain/model/MuscleGroup';
import { MAX_SLOT_OPTIONS, Routine, RoutineSlot } from '../../domain/model/Routine';
import { DAYS_PER_WEEK, Schedule } from '../../domain/model/Schedule';
import { ProgressEntry, ScheduleHistory, WorkoutCompletion, WorkoutTimes } from '../../domain/model/Tracking';
import { CompletionStatus, DistanceUnit, ExerciseMetric, WeightUnit } from '../../domain/model/Units';
import { base64UrlDecode, base64UrlEncode, utf8Decode, utf8Encode } from './Bytes';
import { EMPTY_ARRAY, JsonArray, JsonFormatError, JsonObject } from './JsonReader';

/*
 * Encodes routines and schedules as compact text codes (JSON, deflated, base64url) for sharing to another phone, and decodes both this app's codes and the legacy short-key format produced by the earlier Flutter app. Codes are interchangeable with the original Kotlin app in both directions: the optional fields this app adds (uid, repRange, progress, completions) are ignored by readers that do not know them.
 */

const PREFIX : string = 'irontrek:';
const FORMAT_VERSION : number = 2;
const Z_BUF_ERROR : number = -5;
const NOTHING_SHARED : string = 'This share code does not contain a routine or schedule.';

export const SHARE_PREFIX : string = PREFIX;

// One logged session travelling with a shared schedule. Exercises and routines are named by sync id because the recipient's database ids are not known until the import creates them.
export interface SharedProgress
{
    readonly exerciseSyncId : string;
    readonly routineSyncId : string | null;
    readonly entry : ProgressEntry;
}

// One day's outcome for a shared routine, named by sync id for the same reason as SharedProgress.
export interface SharedCompletion
{
    readonly routineSyncId : string;
    readonly completion : WorkoutCompletion;
}

// The sender's logged history for a shared schedule, so the recipient's charts and calendar continue from where the sender is.
export interface SharedHistory
{
    readonly progress : readonly SharedProgress[];
    readonly completions : readonly SharedCompletion[];
}

// Result of decoding a share code: either a routine or a whole schedule (optionally with the sender's history), with all exercises embedded and no database ids. dated is false when the code carried no start date (the Flutter format never does), in which case the schedule's dates are placeholders.
export type SharePayload =
    | { readonly kind : 'routine'; readonly routine : Routine }
    | { readonly kind : 'schedule'; readonly schedule : Schedule; readonly history : SharedHistory | null; readonly dated : boolean };

/*
 * ShareCodecError
 * A user-facing reason a share code could not be read.
 */
export class ShareCodecError extends Error
{
}

export type JsonExercise = {
    name : string;
    description : string;
    metric : string;
    uniformSets : boolean;
    barExercise : boolean;
    weightUnit : string;
    distanceUnit : string;
    restSeconds : number;
    repRange? : { min : number; max : number };
    bodyweight? : boolean;
    muscles? : string[];
    sets : { value : number; weight : number; note : string; warmup? : boolean }[];
    uid? : string;
};

export function encodeRoutine(routine : Routine) : string
{
    const root = { v: FORMAT_VERSION, type: 'routine', routine: routineToJson(routine) };
    return PREFIX + compress(JSON.stringify(root));
}

export function encodeSchedule(schedule : Schedule, history : ScheduleHistory | null = null) : string
{
    const root = { v: FORMAT_VERSION, type: 'schedule', schedule: scheduleToJson(schedule, history) };
    return PREFIX + compress(JSON.stringify(root));
}

// The schedule body of a share code. Also stored by the recipient as the "last received" snapshot that later updates are compared against.
export function scheduleToJson(schedule : Schedule, history : ScheduleHistory | null = null) : object
{
    const routines : Routine[] = [];
    const week = schedule.days.map((day) => day.map((routine) =>
    {
        let index = routines.findIndex((candidate) => sameRoutine(candidate, routine));
        if (index < 0)
        {
            routines.push(routine);
            index = routines.length - 1;
        }
        return index;
    }));
    const body : Record<string, unknown> = {
        name: schedule.name,
        startDate: schedule.startDate.toString(),
        endDate: schedule.endDate?.toString() ?? null,
        routines: routines.map(routineToJson),
        week
    };
    withUid(body, schedule.syncId);
    if (history != null)
    {
        Object.assign(body, historyToJson(routines, history));
    }
    return body;
}

// Reads back a body written by scheduleToJson; null when it is unreadable so a damaged snapshot only disables merging instead of failing an update.
export function scheduleFromText(text : string, today : LocalDate) : Schedule | null
{
    try
    {
        return scheduleFromJson(JsonObject.parse(text), today);
    }
    catch
    {
        return null;
    }
}

// Accepts this app's prefixed codes, legacy compressed codes, and raw JSON. Throws ShareCodecError on anything unreadable.
export function decode(raw : string, today : LocalDate = LocalDate.now()) : SharePayload
{
    const text = raw.trim();
    if (text.length === 0)
    {
        throw new ShareCodecError('The share code is empty.');
    }
    let json : string;
    if (text.startsWith(PREFIX))
    {
        json = decompress(text.slice(PREFIX.length));
    }
    else if (text.startsWith('{'))
    {
        json = text;
    }
    else
    {
        json = decompress(text);
    }
    try
    {
        const root = JsonObject.parse(json);
        // A backup file is JSON with a top-level "routines" list, which would otherwise read as a legacy schedule with nothing in it.
        if (root.optString('type', '') === 'backup')
        {
            throw new ShareCodecError('This is a backup file, not a share code. Restore it from Settings.');
        }
        if (root.has('routine'))
        {
            return { kind: 'routine', routine: routineFromJson(root.getJSONObject('routine')) };
        }
        if (root.has('schedule'))
        {
            const body = root.getJSONObject('schedule');
            return { kind: 'schedule', schedule: scheduleFromJson(body, today), history: historyFromJson(body), dated: LocalDate.tryParse(body.optString('startDate')) != null };
        }
        if (root.has('r') || root.has('routines'))
        {
            return { kind: 'schedule', schedule: legacyScheduleWithRoutines(root, today), history: null, dated: false };
        }
        if (root.has('e') && root.has('n'))
        {
            return { kind: 'routine', routine: legacyRoutineFromJson(root) };
        }
    }
    catch (error)
    {
        if (error instanceof JsonFormatError)
        {
            throw new ShareCodecError('This is not a valid share code.');
        }
        throw error;
    }
    throw new ShareCodecError(NOTHING_SHARED);
}

// --- JSON writers ---

export function exerciseToJson(exercise : Exercise) : JsonExercise
{
    const json : JsonExercise = {
        name: exercise.name,
        description: exercise.description,
        metric: exercise.metric.storageKey,
        // "Same values for all sets" describes the working sets here, but a reader that does not know warm-ups would take it to cover them too and flatten the exercise to its first warm-up when it is next edited there.
        uniformSets: exercise.uniformSets && exercise.warmupCount === 0,
        barExercise: exercise.barExercise,
        weightUnit: exercise.weightUnit.storageKey,
        distanceUnit: exercise.distanceUnit.storageKey,
        restSeconds: exercise.restSeconds,
        sets: exercise.sets.map((set) => (set.warmup ? { value: set.value, weight: set.weight, note: set.note, warmup: true } : { value: set.value, weight: set.weight, note: set.note }))
    };
    // Written only when set so codes stay as small as possible for QR, and readers that predate the field are unaffected.
    if (exercise.repRange != null)
    {
        json.repRange = { min: exercise.repRange.min, max: exercise.repRange.max };
    }
    if (exercise.bodyweight)
    {
        json.bodyweight = true;
    }
    if (exercise.muscleGroups.length > 0)
    {
        json.muscles = exercise.muscleGroups.map((group) => group.storageKey);
    }
    if (exercise.syncId.length > 0)
    {
        json.uid = exercise.syncId;
    }
    return json;
}

// A slot's superset group is written only when it has one, so a routine without supersets encodes exactly as it did before they existed.
export function slotGroupToJson(slot : RoutineSlot) : { group? : number }
{
    return slot.group !== 0 ? { group: slot.group } : {};
}

export function routineToJson(routine : Routine) : object
{
    const json : Record<string, unknown> = {
        name: routine.name,
        description: routine.description,
        slots: routine.slots.map((slot) => ({ preferred: slot.safePreferredIndex, options: slot.options.map(exerciseToJson), ...slotGroupToJson(slot) }))
    };
    withUid(json, routine.syncId);
    return json;
}

function withUid(json : Record<string, unknown>, syncId : string) : void
{
    if (syncId.length > 0)
    {
        json.uid = syncId;
    }
}

// Shared fields of a logged session, used by both share codes and backups so the two stay in step. Workout timing is written only for backups (withTimes): it would lengthen a share code, whose QR form has little room, for something the recipient's charts and calendar do not use.
export function progressBodyToJson(entry : ProgressEntry, withTimes : boolean = false) : Record<string, unknown>
{
    const json : Record<string, unknown> = {
        date: entry.date.toString(),
        completedAt: entry.completedAt,
        metric: entry.metric.storageKey,
        weightUnit: entry.weightUnit.storageKey,
        distanceUnit: entry.distanceUnit.storageKey,
        sets: entry.sets.map((set) =>
        {
            const setJson : Record<string, unknown> = { value: set.value, weight: set.weight, skipped: set.skipped };
            if (set.warmup)
            {
                setJson.warmup = true;
            }
            if (withTimes && set.completedAt != null)
            {
                setJson.completedAt = set.completedAt;
            }
            return setJson;
        })
    };
    return withTimes ? { ...json, ...timesToJson(entry) } : json;
}

// The timing fields are written only when known, so a file without them reads exactly as it did before workouts were timed and older readers see nothing new.
export function timesToJson(times : WorkoutTimes) : Record<string, unknown>
{
    const json : Record<string, unknown> = {};
    if (times.startedAt != null)
    {
        json.startedAt = times.startedAt;
    }
    if (times.durationSeconds != null)
    {
        json.durationSeconds = times.durationSeconds;
    }
    return json;
}

export function timesFromJson(json : JsonObject) : WorkoutTimes
{
    return { startedAt: optionalTime(json, 'startedAt'), durationSeconds: optionalTime(json, 'durationSeconds') };
}

// A missing, null or negative value means the time was never recorded.
function optionalTime(json : JsonObject, key : string) : number | null
{
    const value = json.isNull(key) ? -1 : json.optLong(key, -1);
    return value >= 0 ? value : null;
}

// Null when the date is unreadable, because a session with no day cannot be placed in history.
export function progressBodyFromJson(json : JsonObject, exerciseId : number, routineId : number | null) : ProgressEntry | null
{
    const date = LocalDate.tryParse(json.optString('date'));
    if (date == null)
    {
        return null;
    }
    const sets = (json.optJSONArray('sets') ?? EMPTY_ARRAY).objects()
        .map((set) => new ExerciseSet(set.optDouble('value', 0), set.optDouble('weight', 0), '', set.optBoolean('skipped', false), optionalTime(set, 'completedAt'), set.optBoolean('warmup', false)));
    return new ProgressEntry({
        exerciseId,
        routineId,
        scheduleId: null,
        date,
        completedAt: json.optLong('completedAt', 0),
        metric: ExerciseMetric.fromKey(json.optString('metric')),
        weightUnit: WeightUnit.fromKey(json.optString('weightUnit')),
        distanceUnit: DistanceUnit.fromKey(json.optString('distanceUnit')),
        sets,
        ...timesFromJson(json)
    });
}

// Sessions and day outcomes are kept only when they belong to an exercise or routine in the code, since anything else could not be reattached on the other phone.
function historyToJson(routines : readonly Routine[], history : ScheduleHistory) : { progress : object[]; completions : object[] }
{
    const exerciseUids = new Map<number, string>();
    for (const exercise of routines.flatMap((routine) => routine.allExercises))
    {
        if (exercise.syncId.length > 0)
        {
            exerciseUids.set(exercise.id, exercise.syncId);
        }
    }
    const routineUids = new Map(routines.filter((routine) => routine.syncId.length > 0).map((routine) => [routine.id, routine.syncId]));
    const progress = history.progress.flatMap((entry) =>
    {
        const exercise = exerciseUids.get(entry.exerciseId);
        if (exercise == null)
        {
            return [];
        }
        const routine = entry.routineId == null ? null : (routineUids.get(entry.routineId) ?? null);
        return [{ exercise, routine, ...progressBodyToJson(entry) }];
    });
    const completions = history.completions.flatMap((completion) =>
    {
        const routine = completion.routineId == null ? undefined : routineUids.get(completion.routineId);
        if (routine == null)
        {
            return [];
        }
        return [{ routine, routineName: completion.routineName, date: completion.date.toString(), status: completion.status.storageKey, completedAt: completion.completedAt }];
    });
    return { progress, completions };
}

function historyFromJson(json : JsonObject) : SharedHistory | null
{
    const progressArray = json.optJSONArray('progress');
    const completionArray = json.optJSONArray('completions');
    if (progressArray == null && completionArray == null)
    {
        return null;
    }
    const progress = (progressArray ?? EMPTY_ARRAY).objects().flatMap((item) =>
    {
        const exerciseSyncId = item.optString('exercise', '');
        const entry = progressBodyFromJson(item, 0, null);
        if (exerciseSyncId.length === 0 || entry == null)
        {
            return [];
        }
        return [{ exerciseSyncId, routineSyncId: item.isNull('routine') ? null : item.optString('routine'), entry }];
    });
    const completions = (completionArray ?? EMPTY_ARRAY).objects().flatMap((item) =>
    {
        const routineSyncId = item.optString('routine', '');
        const date = LocalDate.tryParse(item.optString('date'));
        const status = CompletionStatus.fromKey(item.optString('status'));
        if (routineSyncId.length === 0 || date == null || status == null)
        {
            return [];
        }
        const completion = new WorkoutCompletion({
            date,
            scheduleId: null,
            routineId: null,
            routineName: item.optString('routineName', ''),
            status,
            completedAt: item.optLong('completedAt', 0),
            ...timesFromJson(item)
        });
        return [{ routineSyncId, completion }];
    });
    return { progress, completions };
}

// --- JSON readers for this app's format ---

export function exerciseFromJson(json : JsonObject) : Exercise
{
    const array = json.optJSONArray('sets') ?? EMPTY_ARRAY;
    const sets : ExerciseSet[] = [];
    for (let index = 0; index < array.length(); index++)
    {
        const item = array.getJSONObject(index);
        sets.push(new ExerciseSet(item.optDouble('value', 0), item.optDouble('weight', 0), item.optString('note', ''), false, null, item.optBoolean('warmup', false)));
    }
    const range = json.optJSONObject('repRange');
    const barExercise = json.optBoolean('barExercise', false);
    return new Exercise({
        syncId: json.optString('uid', ''),
        name: ifBlank(json.optString('name', 'Exercise'), 'Exercise'),
        description: json.optString('description', ''),
        metric: ExerciseMetric.fromKey(json.optString('metric')),
        // An exercise with warm-ups is always written as not uniform (see exerciseToJson), so whether its working sets share their values is read off the sets themselves.
        uniformSets: sets.some((set) => set.warmup) ? sameWorkingValues(sets) : json.optBoolean('uniformSets', true),
        barExercise,
        // A barbell lift is loaded by the bar, so the two cannot both be true; the barbell flag is the older one and wins.
        bodyweight: json.optBoolean('bodyweight', false) && !barExercise,
        weightUnit: WeightUnit.fromKey(json.optString('weightUnit')),
        distanceUnit: DistanceUnit.fromKey(json.optString('distanceUnit')),
        restSeconds: json.optInt('restSeconds', 0),
        repRange: range == null ? null : RepRange.of(range.optInt('min', 0), range.optInt('max', 0)),
        muscleGroups: MuscleGroup.fromKeys(stringsOf(json.optJSONArray('muscles'))),
        sets
    });
}

function sameWorkingValues(sets : readonly ExerciseSet[]) : boolean
{
    const working = sets.filter((set) => !set.warmup);
    return working.every((set) => set.value === working[0].value && set.weight === working[0].weight && set.note === working[0].note);
}

function stringsOf(array : JsonArray | null) : string[]
{
    return array == null ? [] : Array.from({ length: array.length() }, (_, index) => array.optString(index, ''));
}

// Anything but a positive whole number means the slot stands alone, which is also what a code from before supersets says by leaving it out.
export function slotGroupFromJson(json : JsonObject) : number
{
    return Math.max(json.optInt('group', 0), 0);
}

export function routineFromJson(json : JsonObject) : Routine
{
    const slots : RoutineSlot[] = [];
    const array = json.optJSONArray('slots') ?? EMPTY_ARRAY;
    for (let index = 0; index < array.length(); index++)
    {
        const slotJson = array.getJSONObject(index);
        const optionArray = slotJson.optJSONArray('options') ?? EMPTY_ARRAY;
        const options : Exercise[] = [];
        for (let option = 0; option < Math.min(optionArray.length(), MAX_SLOT_OPTIONS); option++)
        {
            options.push(exerciseFromJson(optionArray.getJSONObject(option)));
        }
        if (options.length > 0)
        {
            slots.push(new RoutineSlot(options, clamp(slotJson.optInt('preferred', 0), 0, options.length - 1), slotGroupFromJson(slotJson)));
        }
    }
    return new Routine({ syncId: json.optString('uid', ''), name: ifBlank(json.optString('name', 'Routine'), 'Routine'), description: json.optString('description', ''), slots });
}

function scheduleFromJson(json : JsonObject, today : LocalDate) : Schedule
{
    const routineArray = json.optJSONArray('routines') ?? EMPTY_ARRAY;
    const routines : Routine[] = [];
    for (let index = 0; index < routineArray.length(); index++)
    {
        routines.push(routineFromJson(routineArray.getJSONObject(index)));
    }
    const week = json.optJSONArray('week') ?? EMPTY_ARRAY;
    const days = Array.from({ length: DAYS_PER_WEEK }, (_, dayIndex) => pickRoutines(routines, week.optJSONArray(dayIndex) ?? EMPTY_ARRAY));
    return new Schedule({
        syncId: json.optString('uid', ''),
        name: ifBlank(json.optString('name', 'Schedule'), 'Schedule'),
        startDate: LocalDate.tryParse(json.optString('startDate')) ?? today,
        endDate: parseOptionalDate(json.optString('endDate', '')),
        days
    });
}

// --- Legacy readers (previous Flutter app) ---

function legacyExerciseFromJson(json : JsonObject) : Exercise
{
    const sets : ExerciseSet[] = [];
    const raw = json.optJSONArray('s') ?? json.optJSONArray('setData') ?? EMPTY_ARRAY;
    for (let index = 0; index < raw.length(); index++)
    {
        const item = raw.element(index);
        if (item instanceof JsonArray)
        {
            sets.push(new ExerciseSet(item.optDouble(0, 0), item.optDouble(1, 0), item.length() > 2 ? item.optString(2, '') : ''));
        }
        else if (item instanceof JsonObject)
        {
            sets.push(new ExerciseSet(
                firstDouble(item, 'value', 'v', 'reps', 'r'),
                firstDouble(item, 'weight', 'w'),
                item.optString('note', item.optString('nt', ''))
            ));
        }
    }
    const isKg = json.optInt('k', json.optInt('isKg', 0)) === 1;
    return new Exercise({
        name: json.optString('n', json.optString('name', 'Exercise')),
        description: json.optString('d', json.optString('description', '')),
        metric: ExerciseMetric.fromKey(json.optString('m', json.optString('metric', 'reps'))),
        uniformSets: json.optInt('u', json.optInt('uniformSets', 1)) === 1,
        barExercise: json.optInt('b', json.optInt('barExercise', 0)) === 1,
        weightUnit: isKg ? WeightUnit.KG : WeightUnit.LBS,
        distanceUnit: DistanceUnit.fromKey(json.optString('du', json.optString('distanceUnit', 'm'))),
        restSeconds: json.optInt('r', json.optInt('restSeconds', 0)),
        sets
    });
}

function legacySlotFromJson(json : JsonObject) : RoutineSlot
{
    const options = [legacyExerciseFromJson(json)];
    const alternatives = json.optJSONArray('alt');
    if (alternatives != null)
    {
        for (let index = 0; index < alternatives.length() && options.length < MAX_SLOT_OPTIONS; index++)
        {
            options.push(legacyExerciseFromJson(alternatives.getJSONObject(index)));
        }
    }
    return new RoutineSlot(options);
}

function legacyRoutineFromJson(json : JsonObject) : Routine
{
    const entries = json.optJSONArray('e') ?? json.optJSONArray('exercises') ?? EMPTY_ARRAY;
    const slots : RoutineSlot[] = [];
    for (let index = 0; index < entries.length(); index++)
    {
        slots.push(legacySlotFromJson(entries.getJSONObject(index)));
    }
    return new Routine({ name: json.optString('n', json.optString('name', 'Routine')), description: json.optString('d', json.optString('description', '')), slots });
}

function legacyScheduleFromJson(json : JsonObject, today : LocalDate) : Schedule
{
    const routineArray = json.optJSONArray('r') ?? json.optJSONArray('routines') ?? EMPTY_ARRAY;
    const routines : Routine[] = [];
    for (let index = 0; index < routineArray.length(); index++)
    {
        routines.push(legacyRoutineFromJson(routineArray.getJSONObject(index)));
    }
    const weekLists = json.optJSONArray('w2') ?? json.optJSONArray('week2');
    const weekSingle = json.optJSONArray('w') ?? json.optJSONArray('week') ?? EMPTY_ARRAY;
    const days = Array.from({ length: DAYS_PER_WEEK }, (_, dayIndex) =>
    {
        if (weekLists != null)
        {
            return pickRoutines(routines, weekLists.optJSONArray(dayIndex) ?? EMPTY_ARRAY);
        }
        const routine = routines[weekSingle.optInt(dayIndex, -1)];
        return routine == null ? [] : [routine];
    });
    return new Schedule({ name: json.optString('n', json.optString('name', 'Schedule')), startDate: today, days });
}

// The legacy format is recognised by a key as common as "routines", so unrelated JSON can land here. Something that yields no routine is not a schedule anyone shared.
function legacyScheduleWithRoutines(json : JsonObject, today : LocalDate) : Schedule
{
    const schedule = legacyScheduleFromJson(json, today);
    if ((json.optJSONArray('r') ?? json.optJSONArray('routines') ?? EMPTY_ARRAY).length() === 0)
    {
        throw new ShareCodecError(NOTHING_SHARED);
    }
    return schedule;
}

function pickRoutines(routines : readonly Routine[], indices : JsonArray) : Routine[]
{
    const picked : Routine[] = [];
    for (let index = 0; index < indices.length(); index++)
    {
        const routine = routines[indices.optInt(index, -1)];
        if (routine != null)
        {
            picked.push(routine);
        }
    }
    return picked;
}

function firstDouble(json : JsonObject, ...keys : string[]) : number
{
    for (const key of keys)
    {
        if (json.has(key))
        {
            return json.optDouble(key, 0);
        }
    }
    return 0;
}

// Routines inside one schedule payload are deduplicated by id when persisted, otherwise by structural equality.
function sameRoutine(a : Routine, b : Routine) : boolean
{
    if (a.id !== 0 && b.id !== 0)
    {
        return a.id === b.id;
    }
    return JSON.stringify(a) === JSON.stringify(b);
}

export function parseOptionalDate(raw : string) : LocalDate | null
{
    return raw.trim().length > 0 && raw !== 'null' ? LocalDate.tryParse(raw) : null;
}

function ifBlank(value : string, fallback : string) : string
{
    return value.trim().length === 0 ? fallback : value;
}

function clamp(value : number, low : number, high : number) : number
{
    return Math.min(Math.max(value, low), high);
}

// --- Compression ---

function compress(text : string) : string
{
    return base64UrlEncode(deflate(utf8Encode(text), { level: 9 }));
}

// Mirrors java.util.zip.Inflater: a truncated stream yields whatever was decoded (which then fails JSON parsing), while corrupt data is reported as damaged.
function decompress(encoded : string) : string
{
    let bytes : Uint8Array;
    try
    {
        bytes = base64UrlDecode(encoded.replace(/\s/g, ''));
    }
    catch
    {
        throw new ShareCodecError('This is not a valid share code.');
    }
    const chunks : Uint8Array[] = [];
    const inflator = new Inflate({ windowBits: 15 });
    inflator.onData = (chunk : Uint8Array) : void =>
    {
        chunks.push(chunk);
    };
    inflator.onEnd = () : void => undefined;
    inflator.push(bytes, true);
    if (inflator.err !== 0 && inflator.err !== Z_BUF_ERROR)
    {
        throw new ShareCodecError('This share code is damaged and cannot be read.');
    }
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks)
    {
        output.set(chunk, offset);
        offset += chunk.length;
    }
    return utf8Decode(output);
}
