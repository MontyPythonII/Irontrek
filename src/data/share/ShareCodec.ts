import { Inflate, deflate } from 'pako';
import { Exercise, ExerciseSet, RepRange } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { MAX_SLOT_OPTIONS, Routine, RoutineSlot } from '../../domain/model/Routine';
import { DAYS_PER_WEEK, Schedule } from '../../domain/model/Schedule';
import { DistanceUnit, ExerciseMetric, WeightUnit } from '../../domain/model/Units';
import { base64UrlDecode, base64UrlEncode, utf8Decode, utf8Encode } from './Bytes';
import { EMPTY_ARRAY, JsonArray, JsonFormatError, JsonObject } from './JsonReader';

/*
 * Encodes routines and schedules as compact text codes (JSON, deflated, base64url) for sharing to another phone, and decodes both this app's codes and the legacy short-key format produced by the earlier Flutter app. Codes are interchangeable with the original Kotlin app in both directions.
 */

const PREFIX : string = 'irontrek:';
const FORMAT_VERSION : number = 2;
const Z_BUF_ERROR : number = -5;

export const SHARE_PREFIX : string = PREFIX;

// Result of decoding a share code: either a routine or a whole schedule, with all exercises embedded and no database ids.
export type SharePayload =
    | { readonly kind : 'routine'; readonly routine : Routine }
    | { readonly kind : 'schedule'; readonly schedule : Schedule };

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
    sets : { value : number; weight : number; note : string }[];
};

export function encodeRoutine(routine : Routine) : string
{
    const root = { v: FORMAT_VERSION, type: 'routine', routine: routineToJson(routine) };
    return PREFIX + compress(JSON.stringify(root));
}

export function encodeSchedule(schedule : Schedule) : string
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
    const body = {
        name: schedule.name,
        startDate: schedule.startDate.toString(),
        endDate: schedule.endDate?.toString() ?? null,
        routines: routines.map(routineToJson),
        week
    };
    const root = { v: FORMAT_VERSION, type: 'schedule', schedule: body };
    return PREFIX + compress(JSON.stringify(root));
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
        if (root.has('routine'))
        {
            return { kind: 'routine', routine: routineFromJson(root.getJSONObject('routine')) };
        }
        if (root.has('schedule'))
        {
            return { kind: 'schedule', schedule: scheduleFromJson(root.getJSONObject('schedule'), today) };
        }
        if (root.has('r') || root.has('routines'))
        {
            return { kind: 'schedule', schedule: legacyScheduleFromJson(root, today) };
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
    throw new ShareCodecError('This share code does not contain a routine or schedule.');
}

// --- JSON writers ---

export function exerciseToJson(exercise : Exercise) : JsonExercise
{
    const json : JsonExercise = {
        name: exercise.name,
        description: exercise.description,
        metric: exercise.metric.storageKey,
        uniformSets: exercise.uniformSets,
        barExercise: exercise.barExercise,
        weightUnit: exercise.weightUnit.storageKey,
        distanceUnit: exercise.distanceUnit.storageKey,
        restSeconds: exercise.restSeconds,
        sets: exercise.sets.map((set) => ({ value: set.value, weight: set.weight, note: set.note }))
    };
    // Written only when set so codes without a range stay byte-identical to the original app's, which keeps QR codes small and older readers unaffected.
    if (exercise.repRange != null)
    {
        json.repRange = { min: exercise.repRange.min, max: exercise.repRange.max };
    }
    return json;
}

export function routineToJson(routine : Routine) : object
{
    return {
        name: routine.name,
        description: routine.description,
        slots: routine.slots.map((slot) => ({ preferred: slot.safePreferredIndex, options: slot.options.map(exerciseToJson) }))
    };
}

// --- JSON readers for this app's format ---

export function exerciseFromJson(json : JsonObject) : Exercise
{
    const array = json.optJSONArray('sets') ?? EMPTY_ARRAY;
    const sets : ExerciseSet[] = [];
    for (let index = 0; index < array.length(); index++)
    {
        const item = array.getJSONObject(index);
        sets.push(new ExerciseSet(item.optDouble('value', 0), item.optDouble('weight', 0), item.optString('note', '')));
    }
    const range = json.optJSONObject('repRange');
    return new Exercise({
        name: ifBlank(json.optString('name', 'Exercise'), 'Exercise'),
        description: json.optString('description', ''),
        metric: ExerciseMetric.fromKey(json.optString('metric')),
        uniformSets: json.optBoolean('uniformSets', true),
        barExercise: json.optBoolean('barExercise', false),
        weightUnit: WeightUnit.fromKey(json.optString('weightUnit')),
        distanceUnit: DistanceUnit.fromKey(json.optString('distanceUnit')),
        restSeconds: json.optInt('restSeconds', 0),
        repRange: range == null ? null : RepRange.of(range.optInt('min', 0), range.optInt('max', 0)),
        sets
    });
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
            slots.push(new RoutineSlot(options, clamp(slotJson.optInt('preferred', 0), 0, options.length - 1)));
        }
    }
    return new Routine({ name: ifBlank(json.optString('name', 'Routine'), 'Routine'), description: json.optString('description', ''), slots });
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
