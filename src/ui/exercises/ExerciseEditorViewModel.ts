import { Observable, ValueSubject } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import { SettingsRepository } from '../../data/settings/SettingsRepository';
import { minutesField, secondsField, secondsFromFields } from '../../domain/logic/Durations';
import * as Formatters from '../../domain/logic/Formatters';
import { parseDoubleOrNull, parseIntOrNull, roundToInt } from '../../domain/logic/NumberFormat';
import * as UnitConversion from '../../domain/logic/UnitConversion';
import * as Warmups from '../../domain/logic/Warmups';
import { Exercise, ExerciseSet, RepRange } from '../../domain/model/Exercise';
import { MuscleGroup } from '../../domain/model/MuscleGroup';
import { DistanceUnit, ExerciseMetric, WeightUnit } from '../../domain/model/Units';
import { Disposable } from '../common/AppContext';

export const MAX_SETS = 30;
export const MAX_WARMUPS = 8;

// Three digits covers any realistic set while keeping the range fields narrow.
const MAX_REP_DIGITS = 3;

/*
 * SetDraft
 * Text-field backed draft of one set. Time-metric sets use the minutes and seconds fields instead of value; perSide mirrors weight for barbell lifts.
 */
export interface SetDraft
{
    value : string;
    minutes : string;
    seconds : string;
    weight : string;
    perSide : string;
    note : string;
}

export const EMPTY_DRAFT : SetDraft = { value: '', minutes: '', seconds: '', weight: '', perSide: '', note: '' };

function sameDraft(a : SetDraft, b : SetDraft) : boolean
{
    return a.value === b.value && a.minutes === b.minutes && a.seconds === b.seconds && a.weight === b.weight && a.perSide === b.perSide && a.note === b.note;
}

/*
 * ExerciseEditorState
 * Complete form state for creating or editing an exercise, including validation feedback. The set count, the uniform row and perSet describe the working sets; warm-ups are a list of their own that is saved in front of them. perSet can hold more rows than shownSets: rows hidden by a smaller set count are kept so they return when the count grows again.
 */
export interface ExerciseEditorState
{
    loading : boolean;
    missing : boolean;
    loadFailed : boolean;
    isEdit : boolean;
    name : string;
    description : string;
    metric : ExerciseMetric;
    weightUnit : WeightUnit;
    distanceUnit : DistanceUnit;
    uniformSets : boolean;
    barExercise : boolean;
    bodyweight : boolean;
    muscleGroups : readonly MuscleGroup[];
    setCount : string;
    uniform : SetDraft;
    perSet : SetDraft[];
    shownSets : number;
    warmups : SetDraft[];
    restSeconds : number;
    repRangeMin : string;
    repRangeMax : string;
    repRangeError : boolean;
    nameError : boolean;
    errorMessage : string | null;
    saving : boolean;
    saved : boolean;
}

export function initialEditorState() : ExerciseEditorState
{
    return {
        loading: true,
        missing: false,
        loadFailed: false,
        isEdit: false,
        name: '',
        description: '',
        metric: ExerciseMetric.REPS,
        weightUnit: WeightUnit.LBS,
        distanceUnit: DistanceUnit.METERS,
        uniformSets: true,
        barExercise: false,
        bodyweight: false,
        muscleGroups: [],
        setCount: '3',
        uniform: EMPTY_DRAFT,
        perSet: [EMPTY_DRAFT, EMPTY_DRAFT, EMPTY_DRAFT],
        shownSets: 3,
        warmups: [],
        restSeconds: 0,
        repRangeMin: '',
        repRangeMax: '',
        repRangeError: false,
        nameError: false,
        errorMessage: null,
        saving: false,
        saved: false
    };
}

function perSideText(weight : number, unit : WeightUnit) : string
{
    if (weight < unit.barWeight)
    {
        return '';
    }
    return Formatters.number((weight - unit.barWeight) / 2);
}

function toDraft(set : ExerciseSet, metric : ExerciseMetric, weightUnit : WeightUnit) : SetDraft
{
    const seconds = roundToInt(set.value);
    const timed = metric === ExerciseMetric.TIME;
    return {
        value: timed ? '' : Formatters.number(set.value),
        minutes: timed ? minutesField(seconds) : '',
        seconds: timed ? secondsField(seconds) : '',
        weight: set.weight > 0 ? Formatters.number(set.weight) : '',
        perSide: perSideText(set.weight, weightUnit),
        note: set.note
    };
}

// Whichever of weight or per-side changed drives the other.
function syncBarPair(draft : SetDraft, previous : SetDraft, unit : WeightUnit) : SetDraft
{
    if (draft.perSide !== previous.perSide)
    {
        const perSide = parseDoubleOrNull(draft.perSide);
        if (perSide == null)
        {
            return { ...draft, weight: draft.perSide.trim().length === 0 ? '' : draft.weight };
        }
        return { ...draft, weight: Formatters.number(perSide * 2 + unit.barWeight) };
    }
    if (draft.weight !== previous.weight)
    {
        const weight = parseDoubleOrNull(draft.weight);
        return { ...draft, perSide: weight == null ? '' : perSideText(weight, unit) };
    }
    return draft;
}

// Outcome of reading one set's fields: the set, or which field could not be read so the message can name it.
type SetParse = { readonly ok : true; readonly set : ExerciseSet } | { readonly ok : false; readonly field : 'value' | 'weight' };

// The amount a set is measured by: whole reps, a distance, or a time. Null when it is missing, zero or unreadable.
function parseAmount(draft : SetDraft, metric : ExerciseMetric) : number | null
{
    if (metric === ExerciseMetric.REPS)
    {
        const reps = parseIntOrNull(draft.value.trim());
        return reps != null && reps > 0 ? reps : null;
    }
    if (metric === ExerciseMetric.DISTANCE)
    {
        const distance = parseDoubleOrNull(draft.value.trim());
        return distance != null && distance > 0 ? distance : null;
    }
    const total = secondsFromFields(draft.minutes, draft.seconds);
    return total > 0 ? total : null;
}

// A blank weight means bodyweight and is stored as zero.
function parseWeight(text : string) : number | null
{
    const trimmed = text.trim();
    if (trimmed.length === 0)
    {
        return 0;
    }
    const parsed = parseDoubleOrNull(trimmed);
    return parsed != null && parsed >= 0 ? parsed : null;
}

function parseSet(draft : SetDraft, metric : ExerciseMetric, warmup : boolean = false) : SetParse
{
    const amount = parseAmount(draft, metric);
    if (amount == null)
    {
        return { ok: false, field: 'value' };
    }
    const weight = parseWeight(draft.weight);
    if (weight == null)
    {
        return { ok: false, field: 'weight' };
    }
    return { ok: true, set: new ExerciseSet(amount, UnitConversion.snapWeightToHalf(weight), draft.note.trim(), false, null, warmup) };
}

// Outcome of reading a list of set rows: the sets, or the message naming the first row that could not be read.
type SetsParse = { readonly ok : true; readonly sets : ExerciseSet[] } | { readonly ok : false; readonly message : string };

function parseSets(drafts : readonly SetDraft[], metric : ExerciseMetric, warmup : boolean, label : (index : number) => string) : SetsParse
{
    const sets : ExerciseSet[] = [];
    for (const [index, draft] of drafts.entries())
    {
        const parsed = parseSet(draft, metric, warmup);
        if (!parsed.ok)
        {
            const what = parsed.field === 'weight' ? 'weight' : `${metric.displayName.toLowerCase()} value`;
            return { ok: false, message: `Enter a valid ${what} for ${label(index)}.` };
        }
        sets.push(parsed.set);
    }
    return { ok: true, sets };
}

// Rows the per-set list starts with when "Same values for all sets" is switched off. An edited uniform row replaces every set, so what was just typed carries over. One that still equals set 1 was not edited, so rows that already differ are left alone and flipping the switch on and off by accident loses nothing.
function rowsFromUniform(state : ExerciseEditorState) : SetDraft[]
{
    const first = state.perSet[0];
    const untouched = first != null && sameDraft(first, state.uniform);
    const length = Math.max(state.shownSets, state.perSet.length);
    return Array.from({ length }, (_, index) => (untouched ? state.perSet[index] : undefined) ?? state.uniform);
}

function repDigits(text : string) : string
{
    return text.replace(/\D/g, '').slice(0, MAX_REP_DIGITS);
}

// Outcome of reading the rep range fields: the range to store (null when there is none), or why the fields cannot be saved.
type RepRangeParse = { readonly ok : true; readonly range : RepRange | null } | { readonly ok : false; readonly message : string };

// Both fields blank means no suggestion. A half-filled or inverted window is rejected rather than guessed at, because dropping or swapping it silently would show the lifter a target they never chose.
export function parseRepRange(minText : string, maxText : string) : RepRangeParse
{
    const minTrimmed = minText.trim();
    const maxTrimmed = maxText.trim();
    if (minTrimmed.length === 0 && maxTrimmed.length === 0)
    {
        return { ok: true, range: null };
    }
    const min = parseIntOrNull(minTrimmed);
    const max = parseIntOrNull(maxTrimmed);
    if (min == null || max == null)
    {
        return { ok: false, message: 'Enter both a minimum and a maximum for the rep range, or leave both empty.' };
    }
    if (min < 1)
    {
        return { ok: false, message: 'The rep range must start at 1 or more.' };
    }
    if (max < min)
    {
        return { ok: false, message: 'The rep range maximum can\'t be lower than the minimum.' };
    }
    return { ok: true, range: new RepRange(min, max) };
}

/*
 * ExerciseEditorViewModel
 * Owns the exercise form. Weight and distance unit switches convert the typed values so the user never has to retype, and barbell lifts keep the total and per-side fields in sync both ways.
 */
export class ExerciseEditorViewModel implements Disposable
{
    private readonly subject : ValueSubject<ExerciseEditorState> = new ValueSubject(initialEditorState());
    private disposed : boolean = false;

    constructor(private readonly repository : WorkoutRepository, private readonly settings : SettingsRepository, private readonly exerciseId : number = 0)
    {
        void this.load();
    }

    get state() : Observable<ExerciseEditorState>
    {
        return this.subject;
    }

    get current() : ExerciseEditorState
    {
        return this.subject.value;
    }

    dispose() : void
    {
        this.disposed = true;
    }

    private update(transform : (state : ExerciseEditorState) => ExerciseEditorState) : void
    {
        if (!this.disposed)
        {
            this.subject.update(transform);
        }
    }

    // A load that fails must end the spinner. The form is not offered in its place: saving a blank one would overwrite the exercise that could not be read.
    private async load() : Promise<void>
    {
        try
        {
            await this.loadExercise();
        }
        catch (error)
        {
            console.warn('Loading the exercise failed', error);
            this.update(() => ({ ...initialEditorState(), loading: false, loadFailed: true }));
        }
    }

    private async loadExercise() : Promise<void>
    {
        if (this.exerciseId === 0)
        {
            const defaults = this.settings.current();
            this.update(() => ({ ...initialEditorState(), loading: false, weightUnit: defaults.defaultWeightUnit }));
            return;
        }
        const exercise = await this.repository.getExercise(this.exerciseId);
        if (exercise == null)
        {
            this.update(() => ({ ...initialEditorState(), loading: false, missing: true }));
            return;
        }
        this.update(() => this.fromExercise(exercise));
    }

    // The stored "same values" flag is only trusted while the working sets really are the same. Post-workout defaults can make them differ, and opening such an exercise as uniform would show set 1 alone and flatten the rest on save.
    private fromExercise(exercise : Exercise) : ExerciseEditorState
    {
        const draftOf = (set : ExerciseSet) : SetDraft => toDraft(set, exercise.metric, exercise.weightUnit);
        const drafts = exercise.workingSets.map(draftOf);
        const perSet = drafts.length === 0 ? [EMPTY_DRAFT] : drafts;
        const first = perSet[0] ?? EMPTY_DRAFT;
        return {
            ...initialEditorState(),
            loading: false,
            isEdit: true,
            name: exercise.name,
            description: exercise.description,
            metric: exercise.metric,
            weightUnit: exercise.weightUnit,
            distanceUnit: exercise.distanceUnit,
            uniformSets: exercise.uniformSets && perSet.every((draft) => sameDraft(draft, first)),
            barExercise: exercise.barExercise,
            bodyweight: exercise.bodyweight && !exercise.barExercise,
            muscleGroups: exercise.muscleGroups,
            setCount: String(perSet.length),
            uniform: first,
            perSet,
            shownSets: perSet.length,
            warmups: exercise.sets.filter((set) => set.warmup).map(draftOf),
            restSeconds: exercise.restSeconds,
            repRangeMin: exercise.repRange != null ? String(exercise.repRange.min) : '',
            repRangeMax: exercise.repRange != null ? String(exercise.repRange.max) : ''
        };
    }

    setName(value : string) : void
    {
        this.update((state) => ({ ...state, name: value, nameError: false, errorMessage: null }));
    }

    setDescription(value : string) : void
    {
        this.update((state) => ({ ...state, description: value }));
    }

    setMetric(metric : ExerciseMetric) : void
    {
        this.update((state) => ({ ...state, metric, errorMessage: null }));
    }

    setRest(seconds : number) : void
    {
        this.update((state) => ({ ...state, restSeconds: Math.max(0, seconds) }));
    }

    setRepRangeMin(value : string) : void
    {
        this.update((state) => ({ ...state, repRangeMin: repDigits(value), repRangeError: false, errorMessage: null }));
    }

    setRepRangeMax(value : string) : void
    {
        this.update((state) => ({ ...state, repRangeMax: repDigits(value), repRangeError: false, errorMessage: null }));
    }

    // Values follow the switch both ways so nothing typed is lost: the uniform row is carried into the sets when it is turned off, and set 1 becomes the uniform row when it is turned on.
    setUniform(uniform : boolean) : void
    {
        this.update((state) =>
        {
            if (uniform === state.uniformSets)
            {
                return state;
            }
            if (uniform)
            {
                return { ...state, uniformSets: true, uniform: state.perSet[0] ?? state.uniform, errorMessage: null };
            }
            return { ...state, uniformSets: false, perSet: rowsFromUniform(state), errorMessage: null };
        });
    }

    // A lift is loaded by a bar or done against the body, never both, so switching one on switches the other off.
    setBarExercise(enabled : boolean) : void
    {
        this.update((state) =>
        {
            const withPerSide = (draft : SetDraft) : SetDraft => ({ ...draft, perSide: perSideText(parseDoubleOrNull(draft.weight) ?? 0, state.weightUnit) });
            return {
                ...state,
                barExercise: enabled,
                bodyweight: enabled ? false : state.bodyweight,
                uniform: withPerSide(state.uniform),
                perSet: state.perSet.map(withPerSide),
                warmups: state.warmups.map(withPerSide)
            };
        });
    }

    setBodyweight(enabled : boolean) : void
    {
        this.update((state) => ({ ...state, bodyweight: enabled, barExercise: enabled ? false : state.barExercise }));
    }

    toggleMuscleGroup(group : MuscleGroup) : void
    {
        this.update((state) => ({
            ...state,
            muscleGroups: MuscleGroup.ordered(state.muscleGroups.includes(group) ? state.muscleGroups.filter((other) => other !== group) : [...state.muscleGroups, group])
        }));
    }

    // --- Warm-up sets ---

    // A new warm-up starts as a copy of the one before it, since the next step up is usually a small change to that.
    addWarmup() : void
    {
        this.update((state) => state.warmups.length >= MAX_WARMUPS
            ? state
            : { ...state, warmups: [...state.warmups, state.warmups[state.warmups.length - 1] ?? EMPTY_DRAFT], errorMessage: null });
    }

    removeWarmup(index : number) : void
    {
        this.update((state) => ({ ...state, warmups: state.warmups.filter((_, position) => position !== index), errorMessage: null }));
    }

    updateWarmup(index : number, transform : (draft : SetDraft) => SetDraft) : void
    {
        this.update((state) =>
        {
            const previous = state.warmups[index];
            if (previous == null)
            {
                return state;
            }
            const warmups = [...state.warmups];
            warmups[index] = syncBarPair(transform(previous), previous, state.weightUnit);
            return { ...state, warmups, errorMessage: null };
        });
    }

    // Replaces the warm-ups with ones worked out from the first working set. It needs that set's reps and weight, and says so when they are missing.
    suggestWarmups() : void
    {
        this.update((state) =>
        {
            const first = (state.uniformSets ? state.uniform : state.perSet[0]) ?? EMPTY_DRAFT;
            const reps = state.metric === ExerciseMetric.REPS ? parseAmount(first, state.metric) : null;
            const weight = parseWeight(first.weight);
            if (reps == null || weight == null || weight <= 0)
            {
                return { ...state, errorMessage: 'Enter the reps and weight of your first working set, then suggest the warm-ups.' };
            }
            const suggested = Warmups.generate(reps, weight, state.weightUnit, state.barExercise);
            if (suggested.length === 0)
            {
                return { ...state, errorMessage: 'That weight is too light to need warm-up sets.' };
            }
            return { ...state, warmups: suggested.map((set) => toDraft(set, state.metric, state.weightUnit)), errorMessage: null };
        });
    }

    // Typing a count only ever adds rows. Retyping "12" as "13" passes through "1", and cutting the list there would leave thirteen copies of set 1; rows hidden by a smaller count come back once the count covers them again.
    setSetCount(value : string) : void
    {
        this.update((state) =>
        {
            const digits = value.replace(/\D/g, '').slice(0, 2);
            const count = parseIntOrNull(digits);
            if (count == null || count < 1 || count > MAX_SETS)
            {
                return { ...state, setCount: digits, errorMessage: null };
            }
            const filler = state.perSet[state.perSet.length - 1] ?? EMPTY_DRAFT;
            const added = Array.from({ length: Math.max(0, count - state.perSet.length) }, () => filler);
            return { ...state, setCount: digits, perSet: [...state.perSet, ...added], shownSets: count, errorMessage: null };
        });
    }

    // Converts every typed weight so the numbers stay equivalent after the unit flips.
    setWeightUnit(unit : WeightUnit) : void
    {
        this.update((state) =>
        {
            if (state.weightUnit === unit)
            {
                return state;
            }
            const convert = (draft : SetDraft) : SetDraft =>
            {
                const weight = parseDoubleOrNull(draft.weight);
                if (weight == null)
                {
                    return { ...draft, perSide: '' };
                }
                const converted = UnitConversion.convertWeight(weight, state.weightUnit, unit);
                return { ...draft, weight: Formatters.number(converted), perSide: perSideText(converted, unit) };
            };
            return { ...state, weightUnit: unit, uniform: convert(state.uniform), perSet: state.perSet.map(convert), warmups: state.warmups.map(convert) };
        });
    }

    setDistanceUnit(unit : DistanceUnit) : void
    {
        this.update((state) =>
        {
            if (state.distanceUnit === unit)
            {
                return state;
            }
            const convert = (draft : SetDraft) : SetDraft =>
            {
                if (state.metric !== ExerciseMetric.DISTANCE)
                {
                    return draft;
                }
                const value = parseDoubleOrNull(draft.value);
                return value == null ? draft : { ...draft, value: Formatters.number(UnitConversion.convertDistance(value, state.distanceUnit, unit)) };
            };
            return { ...state, distanceUnit: unit, uniform: convert(state.uniform), perSet: state.perSet.map(convert), warmups: state.warmups.map(convert) };
        });
    }

    updateUniform(transform : (draft : SetDraft) => SetDraft) : void
    {
        this.update((state) => ({ ...state, uniform: syncBarPair(transform(state.uniform), state.uniform, state.weightUnit), errorMessage: null }));
    }

    updateSet(index : number, transform : (draft : SetDraft) => SetDraft) : void
    {
        this.update((state) =>
        {
            const previous = state.perSet[index];
            if (previous == null)
            {
                return state;
            }
            const perSet = [...state.perSet];
            perSet[index] = syncBarPair(transform(previous), previous, state.weightUnit);
            return { ...state, perSet, errorMessage: null };
        });
    }

    // Saves once. The screen closes after a save, but its button stays pressable until the transition ends, and a second save of a new exercise would insert it again.
    save() : void
    {
        const state = this.current;
        if (state.saving || state.saved || state.loading || state.missing || state.loadFailed || this.disposed)
        {
            return;
        }
        const name = state.name.trim();
        if (name.length === 0)
        {
            this.update((current) => ({ ...current, nameError: true, errorMessage: 'Give the exercise a name.' }));
            return;
        }
        const count = parseIntOrNull(state.setCount);
        if (count == null || count < 1 || count > MAX_SETS)
        {
            this.update((current) => ({ ...current, errorMessage: `Enter between 1 and ${MAX_SETS} sets.` }));
            return;
        }
        const drafts = Array.from({ length: count }, (_, index) => (state.uniformSets ? state.uniform : state.perSet[index]) ?? EMPTY_DRAFT);
        const working = parseSets(drafts, state.metric, false, (index) => (state.uniformSets ? 'each set' : `set ${index + 1}`));
        if (!working.ok)
        {
            this.reject(working.message);
            return;
        }
        const warmups = parseSets(state.warmups, state.metric, true, (index) => `warm-up ${index + 1}`);
        if (!warmups.ok)
        {
            this.reject(warmups.message);
            return;
        }
        // Warm-ups are done first, so they are stored first.
        const sets = [...warmups.sets, ...working.sets];
        const repRange = this.resolveRepRange(state);
        if (!repRange.ok)
        {
            const message = repRange.message;
            this.update((current) => ({ ...current, repRangeError: true, errorMessage: message }));
            return;
        }
        const exercise = new Exercise({
            id: this.exerciseId,
            name,
            description: state.description.trim(),
            metric: state.metric,
            uniformSets: state.uniformSets,
            barExercise: state.barExercise,
            bodyweight: state.bodyweight && !state.barExercise,
            weightUnit: state.weightUnit,
            distanceUnit: state.distanceUnit,
            restSeconds: state.restSeconds,
            repRange: repRange.range,
            muscleGroups: state.muscleGroups,
            sets
        });
        this.update((current) => ({ ...current, saving: true }));
        void this.persist(exercise);
    }

    private reject(message : string) : void
    {
        this.update((current) => ({ ...current, errorMessage: message }));
    }

    // The range fields are hidden for time and distance work, so whatever they still hold from before a metric switch is discarded rather than validated or stored.
    private resolveRepRange(state : ExerciseEditorState) : RepRangeParse
    {
        if (state.metric !== ExerciseMetric.REPS)
        {
            return { ok: true, range: null };
        }
        return parseRepRange(state.repRangeMin, state.repRangeMax);
    }

    private async persist(exercise : Exercise) : Promise<void>
    {
        try
        {
            await this.repository.saveExercise(exercise);
            this.update((current) => ({ ...current, saving: false, saved: true }));
        }
        catch (error)
        {
            console.warn('Saving the exercise failed', error);
            this.update((current) => ({ ...current, saving: false, errorMessage: 'Could not save the exercise.' }));
        }
    }
}
