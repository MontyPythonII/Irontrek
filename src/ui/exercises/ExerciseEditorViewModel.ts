import { Observable, ValueSubject } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import { SettingsRepository } from '../../data/settings/SettingsRepository';
import * as Formatters from '../../domain/logic/Formatters';
import { parseDoubleOrNull, parseIntOrNull, roundToInt } from '../../domain/logic/NumberFormat';
import * as UnitConversion from '../../domain/logic/UnitConversion';
import { Exercise, ExerciseSet, RepRange } from '../../domain/model/Exercise';
import { DistanceUnit, ExerciseMetric, WeightUnit } from '../../domain/model/Units';
import { Disposable } from '../common/AppContext';

export const MAX_SETS = 30;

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
 * Complete form state for creating or editing an exercise, including validation feedback.
 */
export interface ExerciseEditorState
{
    loading : boolean;
    missing : boolean;
    isEdit : boolean;
    name : string;
    description : string;
    metric : ExerciseMetric;
    weightUnit : WeightUnit;
    distanceUnit : DistanceUnit;
    uniformSets : boolean;
    barExercise : boolean;
    setCount : string;
    uniform : SetDraft;
    perSet : SetDraft[];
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
        isEdit: false,
        name: '',
        description: '',
        metric: ExerciseMetric.REPS,
        weightUnit: WeightUnit.LBS,
        distanceUnit: DistanceUnit.METERS,
        uniformSets: true,
        barExercise: false,
        setCount: '3',
        uniform: EMPTY_DRAFT,
        perSet: [EMPTY_DRAFT, EMPTY_DRAFT, EMPTY_DRAFT],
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
        minutes: timed && Math.trunc(seconds / 60) > 0 ? String(Math.trunc(seconds / 60)) : '',
        seconds: timed && seconds % 60 > 0 ? String(seconds % 60) : '',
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

function parseSet(draft : SetDraft, metric : ExerciseMetric) : ExerciseSet | null
{
    let value : number;
    if (metric === ExerciseMetric.REPS)
    {
        const reps = parseIntOrNull(draft.value.trim());
        if (reps == null || reps <= 0)
        {
            return null;
        }
        value = reps;
    }
    else if (metric === ExerciseMetric.DISTANCE)
    {
        const distance = parseDoubleOrNull(draft.value.trim());
        if (distance == null || distance <= 0)
        {
            return null;
        }
        value = distance;
    }
    else
    {
        const minutes = parseIntOrNull(draft.minutes.trim()) ?? 0;
        const seconds = parseIntOrNull(draft.seconds.trim()) ?? 0;
        const total = minutes * 60 + seconds;
        if (total <= 0 || seconds > 59)
        {
            return null;
        }
        value = total;
    }
    const weightText = draft.weight.trim();
    let weight = 0;
    if (weightText.length > 0)
    {
        const parsed = parseDoubleOrNull(weightText);
        if (parsed == null || parsed < 0)
        {
            return null;
        }
        weight = parsed;
    }
    return new ExerciseSet(value, UnitConversion.snapWeightToHalf(weight), draft.note.trim());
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

    private async load() : Promise<void>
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

    private fromExercise(exercise : Exercise) : ExerciseEditorState
    {
        const drafts = exercise.sets.map((set) => toDraft(set, exercise.metric, exercise.weightUnit));
        return {
            ...initialEditorState(),
            loading: false,
            isEdit: true,
            name: exercise.name,
            description: exercise.description,
            metric: exercise.metric,
            weightUnit: exercise.weightUnit,
            distanceUnit: exercise.distanceUnit,
            uniformSets: exercise.uniformSets,
            barExercise: exercise.barExercise,
            setCount: String(Math.max(1, exercise.sets.length)),
            uniform: drafts[0] ?? EMPTY_DRAFT,
            perSet: drafts.length === 0 ? [EMPTY_DRAFT] : drafts,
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

    // Switching to per-set copies the uniform row into every set so nothing typed is lost.
    setUniform(uniform : boolean) : void
    {
        this.update((state) =>
        {
            if (!uniform && state.uniformSets)
            {
                const parsed = parseIntOrNull(state.setCount);
                const count = parsed == null ? state.perSet.length : Math.min(MAX_SETS, Math.max(1, parsed));
                const perSet = Array.from({ length: count }, (_, index) =>
                {
                    const existing = state.perSet[index];
                    return existing != null && !sameDraft(existing, EMPTY_DRAFT) ? existing : state.uniform;
                });
                return { ...state, uniformSets: false, perSet };
            }
            return { ...state, uniformSets: uniform };
        });
    }

    setBarExercise(enabled : boolean) : void
    {
        this.update((state) => ({
            ...state,
            barExercise: enabled,
            uniform: { ...state.uniform, perSide: perSideText(parseDoubleOrNull(state.uniform.weight) ?? 0, state.weightUnit) },
            perSet: state.perSet.map((draft) => ({ ...draft, perSide: perSideText(parseDoubleOrNull(draft.weight) ?? 0, state.weightUnit) }))
        }));
    }

    setSetCount(value : string) : void
    {
        this.update((state) =>
        {
            const digits = value.replace(/\D/g, '').slice(0, 2);
            const count = parseIntOrNull(digits);
            const perSet = count != null && count >= 1 && count <= MAX_SETS
                ? Array.from({ length: count }, (_, index) => state.perSet[index] ?? state.perSet[state.perSet.length - 1] ?? EMPTY_DRAFT)
                : state.perSet;
            return { ...state, setCount: digits, perSet, errorMessage: null };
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
            return { ...state, weightUnit: unit, uniform: convert(state.uniform), perSet: state.perSet.map(convert) };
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
            return { ...state, distanceUnit: unit, uniform: convert(state.uniform), perSet: state.perSet.map(convert) };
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

    save() : void
    {
        const state = this.current;
        if (state.saving)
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
        const drafts = state.uniformSets ? Array.from({ length: count }, () => state.uniform) : state.perSet.slice(0, count);
        const sets : ExerciseSet[] = [];
        for (let index = 0; index < drafts.length; index++)
        {
            const parsed = parseSet(drafts[index] ?? EMPTY_DRAFT, state.metric);
            if (parsed == null)
            {
                const label = state.uniformSets ? 'each set' : `set ${index + 1}`;
                this.update((current) => ({ ...current, errorMessage: `Enter a valid ${state.metric.displayName.toLowerCase()} value for ${label}.` }));
                return;
            }
            sets.push(parsed);
        }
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
            weightUnit: state.weightUnit,
            distanceUnit: state.distanceUnit,
            restSeconds: state.restSeconds,
            repRange: repRange.range,
            sets
        });
        this.update((current) => ({ ...current, saving: true }));
        void this.persist(exercise);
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
