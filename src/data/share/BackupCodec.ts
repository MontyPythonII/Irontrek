import { Exercise } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { MAX_SLOT_OPTIONS, Routine, RoutineSlot } from '../../domain/model/Routine';
import { DAYS_PER_WEEK, Schedule } from '../../domain/model/Schedule';
import { ProgressEntry, WorkoutCompletion } from '../../domain/model/Tracking';
import { CompletionStatus } from '../../domain/model/Units';
import { EMPTY_ARRAY, JsonArray, JsonObject } from './JsonReader';
import { exerciseFromJson, exerciseToJson, parseOptionalDate, progressBodyFromJson, progressBodyToJson, slotGroupFromJson, slotGroupToJson, timesFromJson, timesToJson } from './ShareCodec';

/*
 * Serialises the whole database to readable JSON for backup files and reads it back. Routines and schedules reference exercises and routines by id rather than embedding copies, keeping files small and relationships exact. The format matches the original app's so backups move freely between the two; the optional fields this app adds (uid, which keeps shared plans linked across a restore, and the workout times) are ignored by the original.
 */

const FORMAT_VERSION : number = 1;
const NOT_A_BACKUP : string = 'This file is not an IronTrek backup.';

// Full snapshot of the database with original ids preserved so references between tables can be remapped on restore.
export interface BackupData
{
    readonly exportedAt : number;
    readonly exercises : readonly Exercise[];
    readonly routines : readonly Routine[];
    readonly schedules : readonly Schedule[];
    readonly completions : readonly WorkoutCompletion[];
    readonly progress : readonly ProgressEntry[];
}

/*
 * BackupFormatError
 * The chosen file is not a readable backup.
 */
export class BackupFormatError extends Error
{
}

export function encode(data : BackupData) : string
{
    const root = {
        app: 'irontrek',
        type: 'backup',
        v: FORMAT_VERSION,
        exportedAt: data.exportedAt,
        exercises: data.exercises.map((exercise) => ({ ...exerciseToJson(exercise), id: exercise.id })),
        routines: data.routines.map(routineToJson),
        schedules: data.schedules.map(scheduleToJson),
        completions: data.completions.map(completionToJson),
        progress: data.progress.map(progressToJson)
    };
    return JSON.stringify(root, null, 2);
}

export function decode(text : string, today : LocalDate = LocalDate.now()) : BackupData
{
    let root : JsonObject;
    try
    {
        root = JsonObject.parse(text);
    }
    catch
    {
        throw new BackupFormatError(NOT_A_BACKUP);
    }
    if (root.optString('type') !== 'backup')
    {
        throw new BackupFormatError(NOT_A_BACKUP);
    }
    const exercises = objectsOf(root.optJSONArray('exercises')).map((json) => exerciseFromJson(json).copy({ id: json.optLong('id', 0) }));
    const exerciseById = new Map(exercises.map((exercise) => [exercise.id, exercise]));
    const routines = objectsOf(root.optJSONArray('routines')).map((json) => routineFromJson(json, exerciseById));
    const routineById = new Map(routines.map((routine) => [routine.id, routine]));
    const schedules = objectsOf(root.optJSONArray('schedules')).map((json) => scheduleFromJson(json, routineById, today));
    const completions = objectsOf(root.optJSONArray('completions'))
        .map(completionFromJson)
        .filter((completion) : completion is WorkoutCompletion => completion != null);
    const progress = objectsOf(root.optJSONArray('progress'))
        .map(progressFromJson)
        .filter((entry) : entry is ProgressEntry => entry != null);
    return { exportedAt: root.optLong('exportedAt', 0), exercises, routines, schedules, completions, progress };
}

function routineToJson(routine : Routine) : object
{
    return withUid({
        id: routine.id,
        name: routine.name,
        description: routine.description,
        slots: routine.slots.map((slot) => ({ preferred: slot.safePreferredIndex, exerciseIds: slot.options.map((option) => option.id), ...slotGroupToJson(slot) }))
    }, routine.syncId);
}

function withUid(json : Record<string, unknown>, syncId : string) : Record<string, unknown>
{
    return syncId.length > 0 ? { ...json, uid: syncId } : json;
}

function routineFromJson(json : JsonObject, exerciseById : ReadonlyMap<number, Exercise>) : Routine
{
    const slots = objectsOf(json.optJSONArray('slots'))
        .map((slotJson) =>
        {
            const ids = slotJson.optJSONArray('exerciseIds') ?? EMPTY_ARRAY;
            const options : Exercise[] = [];
            for (let index = 0; index < ids.length(); index++)
            {
                const exercise = exerciseById.get(ids.optLong(index, -1));
                if (exercise != null)
                {
                    options.push(exercise);
                }
            }
            if (options.length === 0)
            {
                return null;
            }
            const limit = Math.min(options.length, MAX_SLOT_OPTIONS) - 1;
            return new RoutineSlot(options.slice(0, MAX_SLOT_OPTIONS), Math.min(Math.max(slotJson.optInt('preferred', 0), 0), limit), slotGroupFromJson(slotJson));
        })
        .filter((slot) : slot is RoutineSlot => slot != null);
    return new Routine({ id: json.optLong('id', 0), syncId: json.optString('uid', ''), name: json.optString('name', 'Routine'), description: json.optString('description', ''), slots });
}

function scheduleToJson(schedule : Schedule) : object
{
    return withUid({
        id: schedule.id,
        name: schedule.name,
        isActive: schedule.isActive,
        startDate: schedule.startDate.toString(),
        endDate: schedule.endDate?.toString() ?? null,
        week: schedule.days.map((day) => day.map((routine) => routine.id))
    }, schedule.syncId);
}

function scheduleFromJson(json : JsonObject, routineById : ReadonlyMap<number, Routine>, today : LocalDate) : Schedule
{
    const week = json.optJSONArray('week') ?? EMPTY_ARRAY;
    const days = Array.from({ length: DAYS_PER_WEEK }, (_, dayIndex) =>
    {
        const ids = week.optJSONArray(dayIndex) ?? EMPTY_ARRAY;
        const routines : Routine[] = [];
        for (let index = 0; index < ids.length(); index++)
        {
            const routine = routineById.get(ids.optLong(index, -1));
            if (routine != null)
            {
                routines.push(routine);
            }
        }
        return routines;
    });
    return new Schedule({
        id: json.optLong('id', 0),
        syncId: json.optString('uid', ''),
        name: json.optString('name', 'Schedule'),
        isActive: json.optBoolean('isActive', false),
        startDate: LocalDate.tryParse(json.optString('startDate')) ?? today,
        endDate: parseOptionalDate(json.optString('endDate', '')),
        days
    });
}

function completionToJson(completion : WorkoutCompletion) : object
{
    return {
        date: completion.date.toString(),
        routineId: completion.routineId,
        routineName: completion.routineName,
        status: completion.status.storageKey,
        completedAt: completion.completedAt,
        ...timesToJson(completion)
    };
}

function completionFromJson(json : JsonObject) : WorkoutCompletion | null
{
    const date = LocalDate.tryParse(json.optString('date'));
    const status = CompletionStatus.fromKey(json.optString('status'));
    if (date == null || status == null)
    {
        return null;
    }
    return new WorkoutCompletion({
        date,
        scheduleId: null,
        routineId: json.isNull('routineId') ? null : json.optLong('routineId'),
        routineName: json.optString('routineName', ''),
        status,
        completedAt: json.optLong('completedAt', 0),
        ...timesFromJson(json)
    });
}

function progressToJson(entry : ProgressEntry) : object
{
    return { exerciseId: entry.exerciseId, routineId: entry.routineId, ...progressBodyToJson(entry, true) };
}

function progressFromJson(json : JsonObject) : ProgressEntry | null
{
    return progressBodyFromJson(json, json.optLong('exerciseId', 0), json.isNull('routineId') ? null : json.optLong('routineId'));
}

function objectsOf(array : JsonArray | null) : JsonObject[]
{
    return array == null ? [] : array.objects();
}
