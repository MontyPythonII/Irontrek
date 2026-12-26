import { deflate } from 'pako';
import { Exercise, ExerciseSet, RepRange } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { Schedule } from '../../domain/model/Schedule';
import { ProgressEntry, WorkoutCompletion } from '../../domain/model/Tracking';
import { CompletionStatus, DistanceUnit, ExerciseMetric, WeightUnit } from '../../domain/model/Units';
import * as BackupCodec from '../share/BackupCodec';
import { base64UrlDecode, base64UrlEncode, utf8Decode, utf8Encode } from '../share/Bytes';
import * as ShareCodec from '../share/ShareCodec';
import { SharePayload, ShareCodecError } from '../share/ShareCodec';

const bench = new Exercise({
    name: 'Bench Press',
    description: 'Flat barbell',
    metric: ExerciseMetric.REPS,
    uniformSets: false,
    barExercise: true,
    weightUnit: WeightUnit.KG,
    restSeconds: 90,
    sets: [new ExerciseSet(10, 60, 'warmup'), new ExerciseSet(8, 70)]
});
const pullUps = Exercise.uniform({ name: 'Pull-ups', sets: 4, value: 8, weight: 0 });
const pulldown = Exercise.uniform({ name: 'Lat Pulldown', sets: 4, value: 10, weight: 100 });
const plank = Exercise.uniform({ name: 'Plank', sets: 3, value: 45, weight: 0, metric: ExerciseMetric.TIME });
const push = new Routine({ id: 7, name: 'Push', description: 'Chest', slots: [RoutineSlot.single(bench), RoutineSlot.single(plank)] });
const pull = new Routine({ id: 8, name: 'Pull', slots: [new RoutineSlot([pullUps, pulldown], 1)] });

function asRoutine(payload : SharePayload) : Routine
{
    if (payload.kind !== 'routine')
    {
        throw new Error('Expected a routine payload');
    }
    return payload.routine;
}

function asSchedule(payload : SharePayload) : Schedule
{
    if (payload.kind !== 'schedule')
    {
        throw new Error('Expected a schedule payload');
    }
    return payload.schedule;
}

// Builds a code the way the Kotlin app does (zlib deflate, unpadded base64url) from arbitrary JSON.
function codeFor(json : string) : string
{
    return 'irontrek:' + base64UrlEncode(deflate(utf8Encode(json), { level: 9 }));
}

describe('ShareCodec', () =>
{
    it('round-trips a routine with alternatives', () =>
    {
        const routine = asRoutine(ShareCodec.decode(ShareCodec.encodeRoutine(pull)));
        expect(routine.name).toBe('Pull');
        expect(routine.slots).toHaveLength(1);
        expect(routine.slots[0].options).toHaveLength(2);
        expect(routine.slots[0].safePreferredIndex).toBe(1);
        expect(routine.slots[0].primary.name).toBe('Lat Pulldown');
    });

    it('keeps exercise details', () =>
    {
        const routine = asRoutine(ShareCodec.decode(ShareCodec.encodeRoutine(push)));
        const exercise = routine.slots[0].primary;
        expect(exercise.weightUnit).toBe(WeightUnit.KG);
        expect(exercise.barExercise).toBe(true);
        expect(exercise.uniformSets).toBe(false);
        expect(exercise.restSeconds).toBe(90);
        expect(exercise.sets[0].note).toBe('warmup');
        expect(exercise.sets[1].weight).toBe(70);
        expect(routine.slots[1].primary.metric).toBe(ExerciseMetric.TIME);
        expect(routine.description).toBe('Chest');
    });

    it('round-trips a schedule and deduplicates routines', () =>
    {
        const schedule = new Schedule({
            name: 'Block A',
            startDate: LocalDate.of(2026, 10, 5),
            endDate: LocalDate.of(2026, 12, 1),
            days: [[], [push], [pull], [], [push, pull], [], []]
        });
        const code = ShareCodec.encodeSchedule(schedule);
        expect(code.startsWith('irontrek:')).toBe(true);
        const decoded = asSchedule(ShareCodec.decode(code));
        expect(decoded.name).toBe('Block A');
        expect(decoded.startDate.toString()).toBe('2026-10-05');
        expect(decoded.endDate?.toString()).toBe('2026-12-01');
        expect(decoded.days[1].map((routine) => routine.name)).toEqual(['Push']);
        expect(decoded.days[4].map((routine) => routine.name)).toEqual(['Push', 'Pull']);
        expect(decoded.activeDayCount).toBe(3);
        expect(decoded.days[1][0]).toBe(decoded.days[4][0]);
    });

    it('imports the legacy Iron Sync schedule format', () =>
    {
        const legacy = `{"n":"Legacy","r":[{"n":"Push","d":"","e":[{"n":"Bench","d":"","m":"reps","u":1,"k":1,"s":[[5,60],[5,60,"last"]],"alt":[{"n":"DB Press","d":"","m":"reps","u":1,"s":[[10,25]]}]}]}],
             "w":[null,0,null,null,null,null,null],"w2":[[],[0],[],[],[0],[],[]]}`;
        const decoded = asSchedule(ShareCodec.decode(legacy));
        expect(decoded.name).toBe('Legacy');
        expect(decoded.days[1].map((routine) => routine.name)).toEqual(['Push']);
        expect(decoded.days[4].map((routine) => routine.name)).toEqual(['Push']);
        const slot = decoded.days[1][0].slots[0];
        expect(slot.options).toHaveLength(2);
        expect(slot.options[0].weightUnit).toBe(WeightUnit.KG);
        expect(slot.options[0].sets[1].note).toBe('last');
        expect(slot.options[1].name).toBe('DB Press');
    });

    it('imports a legacy routine with object sets and the single-index week', () =>
    {
        const routine = asRoutine(ShareCodec.decode('{"n":"Legs","e":[{"n":"Squat","b":1,"r":120,"du":"yd","setData":[{"reps":5,"w":100,"nt":"heavy"}]}]}'));
        const squat = routine.slots[0].primary;
        expect(squat.barExercise).toBe(true);
        expect(squat.restSeconds).toBe(120);
        expect(squat.sets[0]).toEqual(new ExerciseSet(5, 100, 'heavy'));
        const schedule = asSchedule(ShareCodec.decode('{"n":"Old","r":[{"n":"A","e":[]}],"w":[0,null,0,-1,5,0,0]}'));
        expect(schedule.days.map((day) => day.length)).toEqual([1, 0, 1, 0, 0, 1, 1]);
    });

    it('rejects garbage with user-facing messages', () =>
    {
        expect(() => ShareCodec.decode('definitely not a share code')).toThrow(ShareCodecError);
        expect(() => ShareCodec.decode('   ')).toThrow('The share code is empty.');
        expect(() => ShareCodec.decode('irontrek:abc+/')).toThrow('This is not a valid share code.');
        expect(() => ShareCodec.decode('irontrek:AAAAAAAA')).toThrow('This share code is damaged and cannot be read.');
        expect(() => ShareCodec.decode('{"hello":1}')).toThrow('This share code does not contain a routine or schedule.');
        expect(() => ShareCodec.decode('{not json')).toThrow('This is not a valid share code.');
        const truncated = ShareCodec.encodeRoutine(push).slice(0, -8);
        expect(() => ShareCodec.decode(truncated)).toThrow(ShareCodecError);
    });

    // S5: a backup file has a top-level "routines" list, which used to read as a legacy schedule with nothing in it.
    it('refuses a backup file and anything else that only looks like a legacy schedule', () =>
    {
        const backup = BackupCodec.encode({ exportedAt: 1, exercises: [bench], routines: [push], schedules: [], completions: [], progress: [] });
        expect(() => ShareCodec.decode(backup)).toThrow('This is a backup file, not a share code. Restore it from Settings.');
        expect(() => ShareCodec.decode('{"routines":{"a":1}}')).toThrow('This share code does not contain a routine or schedule.');
        expect(() => ShareCodec.decode('{"n":"Empty","r":[]}')).toThrow('This share code does not contain a routine or schedule.');
    });

    // S7: only a code that carries a start date can tell the recipient when the plan runs.
    it('says whether a schedule code carries dates', () =>
    {
        const dated = ShareCodec.decode(ShareCodec.encodeSchedule(new Schedule({ name: 'Block', startDate: LocalDate.of(2026, 10, 5), days: [[push], [], [], [], [], [], []] })));
        expect(dated).toMatchObject({ kind: 'schedule', dated: true });
        const legacy = ShareCodec.decode('{"n":"Old","r":[{"n":"A","e":[]}],"w":[0]}', LocalDate.of(2026, 10, 9));
        expect(legacy).toMatchObject({ kind: 'schedule', dated: false });
        expect(asSchedule(legacy).startDate.toString()).toBe('2026-10-09');
        const stripped = ShareCodec.decode(codeFor('{"v":2,"type":"schedule","schedule":{"name":"Bare","routines":[],"week":[]}}'));
        expect(stripped).toMatchObject({ kind: 'schedule', dated: false });
    });

    // S8: every routine in a decoded code has id 0, so counting by id saw one routine.
    it('counts the distinct routines of a decoded schedule', () =>
    {
        const code = ShareCodec.encodeSchedule(new Schedule({ name: 'Block', startDate: LocalDate.of(2026, 10, 5), days: [[], [push], [pull], [], [push, pull], [], []] }));
        expect(asSchedule(ShareCodec.decode(code)).allRoutines.map((routine) => routine.name)).toEqual(['Push', 'Pull']);
        const stored = new Schedule({ name: 'Stored', startDate: LocalDate.of(2026, 10, 5), days: [[push], [push.copy({ description: 'Same row, loaded twice' })], [], [], [], [], []] });
        expect(stored.allRoutines).toHaveLength(1);
    });

    it('carries a suggested rep range and leaves it out when there is none', () =>
    {
        const curl = Exercise.uniform({ name: 'Curl', sets: 3, value: 10, weight: 30, repRange: new RepRange(8, 12) });
        const routine = asRoutine(ShareCodec.decode(ShareCodec.encodeRoutine(new Routine({ name: 'Arms', slots: [RoutineSlot.single(curl), RoutineSlot.single(plank)] }))));
        expect(routine.slots[0].primary.repRange).toEqual(new RepRange(8, 12));
        expect(routine.slots[1].primary.repRange).toBeNull();
        expect(ShareCodec.exerciseToJson(curl).repRange).toEqual({ min: 8, max: 12 });
        expect('repRange' in ShareCodec.exerciseToJson(plank)).toBe(false);
    });

    it('ignores an unusable rep range in a code', () =>
    {
        const json = '{"routine":{"name":"Arms","slots":[{"options":[{"name":"Curl","repRange":{"min":12,"max":8}}]},{"options":[{"name":"Row","repRange":"8-12"}]}]}}';
        const routine = asRoutine(ShareCodec.decode(codeFor(json)));
        expect(routine.slots.map((slot) => slot.primary.repRange)).toEqual([null, null]);
    });

    it('keeps the distance unit', () =>
    {
        const run = Exercise.uniform({ name: 'Run', sets: 1, value: 400, weight: 0, metric: ExerciseMetric.DISTANCE, distanceUnit: DistanceUnit.YARDS });
        const routine = asRoutine(ShareCodec.decode(ShareCodec.encodeRoutine(new Routine({ name: 'Cardio', slots: [RoutineSlot.single(run)] }))));
        expect(routine.slots[0].primary.distanceUnit).toBe(DistanceUnit.YARDS);
    });

    it('applies defaults, caps options, and clamps the preferred index', () =>
    {
        const option = '{"name":" ","sets":[{"value":1}]}';
        const json = `{"v":2,"type":"routine","routine":{"name":"","slots":[{"preferred":9,"options":[${Array(7).fill(option).join(',')}]},{"options":[]}]}}`;
        const routine = asRoutine(ShareCodec.decode(codeFor(json)));
        expect(routine.name).toBe('Routine');
        expect(routine.slots).toHaveLength(1);
        expect(routine.slots[0].options).toHaveLength(5);
        expect(routine.slots[0].safePreferredIndex).toBe(4);
        expect(routine.slots[0].primary.name).toBe('Exercise');
        expect(routine.slots[0].primary.sets[0]).toEqual(new ExerciseSet(1, 0, ''));
        const schedule = asSchedule(ShareCodec.decode(codeFor('{"schedule":{"startDate":"bad","endDate":"null","week":[[0,5]]}}'), LocalDate.of(2026, 1, 2)));
        expect(schedule.name).toBe('Schedule');
        expect(schedule.startDate.toString()).toBe('2026-01-02');
        expect(schedule.endDate).toBeNull();
    });

    it('tolerates whitespace and line breaks inside a pasted code', () =>
    {
        const code = ShareCodec.encodeRoutine(pull);
        const wrapped = `  ${code.slice(0, 20)}\n${code.slice(20, 40)} ${code.slice(40)}\n`;
        expect(asRoutine(ShareCodec.decode(wrapped)).name).toBe('Pull');
        expect(asRoutine(ShareCodec.decode(code.slice('irontrek:'.length))).name).toBe('Pull');
    });

    it('decodes a code produced by java.util.zip and Base64 in the original app', () =>
    {
        // Generated by the JDK: Deflater(BEST_COMPRESSION) + Base64.getUrlEncoder().withoutPadding() over a routine payload with a non-ASCII description.
        const javaCode = 'irontrek:eNptj0FKBEEMRa_SZF3IODAgtVZwKQyzEhdldaon2F3VJOlRaQY8hJfwHN7Ek5gaWxGUbCr__zx-zXAAv3agzyOCBy6TUkZwPy8_Qw5D9a4pd9VpUSLTqFSyqTdFFJkKN3EfKDcfL69NDOn9zZLSFxXwtzOMjAmZsQW_clBOx1_OAr_E0PaU9A_fhAGVKdZ2OIrtU6ZUeNhihafQCzq4D3z1hBxJjKY8mfSI1O11l0nt9KGrZBINOeKiDfWbKLrFWHJrrPMLKye4dD6EfjLY5ptk_sr8XLQWhqP7P7I-2_wK3Z3m-AkfvXfs';
        const routine = asRoutine(ShareCodec.decode(javaCode));
        expect(routine.name).toBe('Hinge');
        expect(routine.description).toBe('Posterior chain — café');
        expect(routine.slots[0].primary.name).toBe('Deadlift');
        expect(routine.slots[0].primary.weightUnit).toBe(WeightUnit.KG);
        expect(routine.slots[0].primary.sets.map((set) => set.weight)).toEqual([100, 102.5]);
    });
});

describe('ShareCodec sync and history', () =>
{
    const linkedBench = bench.copy({ id: 1, syncId: '00000000000000a1' });
    const linkedPush = new Routine({ id: 7, syncId: '00000000000000b1', name: 'Push', slots: [RoutineSlot.single(linkedBench)] });
    const linkedBenchDay = new Routine({ id: 8, syncId: '00000000000000b2', name: 'Bench Day', slots: [RoutineSlot.single(linkedBench)] });
    const linkedPlan = new Schedule({ id: 3, syncId: '00000000000000c1', name: 'Block', startDate: LocalDate.of(2026, 10, 5), days: [[linkedPush], [linkedBenchDay], [], [], [], [], []] });
    const logged = new ProgressEntry({
        exerciseId: 1,
        routineId: 7,
        scheduleId: 3,
        date: LocalDate.of(2026, 10, 5),
        completedAt: 1234,
        metric: ExerciseMetric.REPS,
        weightUnit: WeightUnit.KG,
        distanceUnit: DistanceUnit.METERS,
        sets: [new ExerciseSet(8, 70), new ExerciseSet(6, 70, '', true)]
    });
    const finished = new WorkoutCompletion({ date: LocalDate.of(2026, 10, 5), scheduleId: 3, routineId: 7, routineName: 'Push', status: CompletionStatus.COMPLETED, completedAt: 1300 });

    // A schedule code around a hand-made body, for fields this app's own encoder never writes into a code.
    function scheduleCode(body : object) : string
    {
        return codeFor(JSON.stringify({ v: 2, type: 'schedule', schedule: body }));
    }

    function historyOf(payload : SharePayload) : ShareCodec.SharedHistory | null
    {
        if (payload.kind !== 'schedule')
        {
            throw new Error('Expected a schedule payload');
        }
        return payload.history;
    }

    it('carries sync ids so a later share can update the same items', () =>
    {
        const decoded = asSchedule(ShareCodec.decode(ShareCodec.encodeSchedule(linkedPlan)));
        expect(decoded.syncId).toBe('00000000000000c1');
        expect(decoded.days[0][0].syncId).toBe('00000000000000b1');
        expect(decoded.days[0][0].slots[0].primary.syncId).toBe('00000000000000a1');
        expect(decoded.days[1][0].slots[0].primary.syncId).toBe('00000000000000a1');
        expect(asRoutine(ShareCodec.decode(ShareCodec.encodeRoutine(linkedPush))).syncId).toBe('00000000000000b1');
    });

    it('leaves sync ids out for items that have none, so such codes are unchanged', () =>
    {
        expect('uid' in ShareCodec.exerciseToJson(plank)).toBe(false);
        expect('uid' in ShareCodec.routineToJson(push)).toBe(false);
        expect(asSchedule(ShareCodec.decode(ShareCodec.encodeSchedule(new Schedule({ name: 'Old', days: [[push], [], [], [], [], [], []] })))).syncId).toBe('');
    });

    it('includes history only when asked, keyed by sync id', () =>
    {
        expect(historyOf(ShareCodec.decode(ShareCodec.encodeSchedule(linkedPlan)))).toBeNull();
        const stray = logged.copy({ exerciseId: 99 });
        const history = historyOf(ShareCodec.decode(ShareCodec.encodeSchedule(linkedPlan, { progress: [logged, stray], completions: [finished] }))) as ShareCodec.SharedHistory;
        expect(history.progress).toHaveLength(1);
        const [shared] = history.progress;
        expect(shared.exerciseSyncId).toBe('00000000000000a1');
        expect(shared.routineSyncId).toBe('00000000000000b1');
        expect(shared.entry.date.toString()).toBe('2026-10-05');
        expect(shared.entry.completedAt).toBe(1234);
        expect(shared.entry.weightUnit).toBe(WeightUnit.KG);
        expect(shared.entry.sets).toEqual(logged.sets);
        expect(history.completions).toHaveLength(1);
        expect(history.completions[0].routineSyncId).toBe('00000000000000b1');
        expect(history.completions[0].completion.status).toBe(CompletionStatus.COMPLETED);
        expect(history.completions[0].completion.completedAt).toBe(1300);
    });

    // Timing lengthens a code for something the recipient's charts do not use, so only backups write it. A code that does carry it is still read.
    it('leaves workout times out of share codes and reads them from a code that carries them', () =>
    {
        const timedEntry = logged.copy({ startedAt: 1000, durationSeconds: 200, sets: [new ExerciseSet(8, 70, '', false, 1100), new ExerciseSet(6, 70, '', true)] });
        const timedFinish = finished.copy({ startedAt: 900, durationSeconds: 400 });
        const body = ShareCodec.scheduleToJson(linkedPlan, { progress: [timedEntry], completions: [timedFinish] }) as { progress : Record<string, unknown>[]; completions : Record<string, unknown>[] };
        expect(JSON.stringify(body)).not.toMatch(/startedAt|durationSeconds/);
        expect(JSON.stringify(body.progress[0].sets)).not.toContain('completedAt');
        const plain = historyOf(ShareCodec.decode(ShareCodec.encodeSchedule(linkedPlan, { progress: [timedEntry], completions: [timedFinish] }))) as ShareCodec.SharedHistory;
        expect([plain.progress[0].entry.startedAt, plain.progress[0].entry.durationSeconds, plain.progress[0].entry.sets[0].completedAt]).toEqual([null, null, null]);
        expect([plain.completions[0].completion.startedAt, plain.completions[0].completion.durationSeconds]).toEqual([null, null]);

        body.progress[0] = { ...body.progress[0], ...ShareCodec.progressBodyToJson(timedEntry, true) };
        body.completions[0] = { ...body.completions[0], ...ShareCodec.timesToJson(timedFinish) };
        const timed = historyOf(ShareCodec.decode(scheduleCode(body))) as ShareCodec.SharedHistory;
        expect([timed.progress[0].entry.startedAt, timed.progress[0].entry.durationSeconds]).toEqual([1000, 200]);
        expect(timed.progress[0].entry.sets.map((set) => set.completedAt)).toEqual([1100, null]);
        expect([timed.completions[0].completion.startedAt, timed.completions[0].completion.durationSeconds]).toEqual([900, 400]);
    });

    it('writes times only when they are known and reads anything else as unrecorded', () =>
    {
        expect(ShareCodec.timesToJson({ startedAt: null, durationSeconds: null })).toEqual({});
        expect(ShareCodec.timesToJson({ startedAt: 5, durationSeconds: 0 })).toEqual({ startedAt: 5, durationSeconds: 0 });
        const untimed = ShareCodec.progressBodyToJson(logged, true) as { sets : object[] };
        expect('startedAt' in untimed).toBe(false);
        expect(untimed.sets).toEqual([{ value: 8, weight: 70, skipped: false }, { value: 6, weight: 70, skipped: true }]);
        const unreadable = historyOf(ShareCodec.decode(scheduleCode({
            ...ShareCodec.scheduleToJson(linkedPlan, { progress: [], completions: [finished] }),
            completions: [{ routine: '00000000000000b1', routineName: 'Push', date: '2026-10-05', status: 'completed', completedAt: 1300, startedAt: null, durationSeconds: -4 }]
        }))) as ShareCodec.SharedHistory;
        expect([unreadable.completions[0].completion.startedAt, unreadable.completions[0].completion.durationSeconds]).toEqual([null, null]);
    });

    it('keeps a session logged outside any routine', () =>
    {
        const history = historyOf(ShareCodec.decode(ShareCodec.encodeSchedule(linkedPlan, { progress: [logged.copy({ routineId: null, scheduleId: null })], completions: [] }))) as ShareCodec.SharedHistory;
        expect(history.progress[0].routineSyncId).toBeNull();
    });
});

describe('Bytes', () =>
{
    it('round-trips UTF-8 including astral symbols', () =>
    {
        const text = 'Press — 30° 💪 café';
        expect(utf8Decode(utf8Encode(text))).toBe(text);
        expect(Array.from(utf8Encode('é'))).toEqual([0xC3, 0xA9]);
        expect(utf8Decode(Uint8Array.from([0x61, 0xFF, 0x62]))).toBe('a�b');
    });

    it('matches java.util.Base64 URL encoding without padding', () =>
    {
        const bytes = Uint8Array.from([0xFB, 0xFF, 0xBF, 0x00, 0x10]);
        expect(base64UrlEncode(bytes)).toBe('-_-_ABA');
        expect(Array.from(base64UrlDecode('-_-_ABA'))).toEqual(Array.from(bytes));
        expect(Array.from(base64UrlDecode('-_-_ABA='))).toEqual(Array.from(bytes));
        expect(() => base64UrlDecode('abcde')).toThrow();
        expect(() => base64UrlDecode('ab+/')).toThrow();
    });
});
