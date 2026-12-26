import { Observable, Unsubscribe, ValueSubject } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import * as Supersets from '../../domain/logic/Supersets';
import { Exercise } from '../../domain/model/Exercise';
import { MAX_SLOT_OPTIONS, Routine, RoutineSlot } from '../../domain/model/Routine';
import { Disposable } from '../common/AppContext';

/*
 * SlotDraft
 * Editable slot: its exercise options, which one is the default, and the superset group it belongs to (0 when it stands alone, see Supersets).
 */
export interface SlotDraft
{
    options : readonly Exercise[];
    preferredIndex : number;
    group : number;
}

// The slots' group numbers in order, which is the form the superset rules work on.
export function slotGroups(slots : readonly SlotDraft[]) : number[]
{
    return slots.map((slot) => slot.group);
}

function withGroups(slots : readonly SlotDraft[], groups : readonly number[]) : SlotDraft[]
{
    return slots.map((slot, index) => ({ ...slot, group: groups[index] ?? 0 }));
}

// Renumbers the groups after slots were added or taken out, so a superset that lost a member down to one slot stops being one.
function tidyGroups(slots : readonly SlotDraft[]) : SlotDraft[]
{
    return withGroups(slots, Supersets.normaliseGroups(slotGroups(slots)));
}

/*
 * RoutineEditorState
 * Form state for the routine editor, including the exercise pool used by the picker.
 */
export interface RoutineEditorState
{
    loading : boolean;
    missing : boolean;
    loadFailed : boolean;
    isEdit : boolean;
    name : string;
    description : string;
    slots : SlotDraft[];
    availableExercises : Exercise[];
    nameError : boolean;
    errorMessage : string | null;
    saving : boolean;
    saved : boolean;
}

export function initialRoutineEditorState() : RoutineEditorState
{
    return {
        loading: true,
        missing: false,
        loadFailed: false,
        isEdit: false,
        name: '',
        description: '',
        slots: [],
        availableExercises: [],
        nameError: false,
        errorMessage: null,
        saving: false,
        saved: false
    };
}

export function usedExerciseIds(state : RoutineEditorState) : ReadonlySet<number>
{
    return new Set(state.slots.flatMap((slot) => slot.options.map((exercise) => exercise.id)));
}

function clamp(value : number, low : number, high : number) : number
{
    return Math.min(high, Math.max(low, value));
}

// A slot after one of its options is taken out. The default stays on the same exercise, or falls back to the first one when the default itself was removed. Null when nothing is left, because an empty slot is never kept.
function withoutOption(slot : SlotDraft, optionIndex : number) : SlotDraft | null
{
    if (optionIndex < 0 || optionIndex >= slot.options.length)
    {
        return slot;
    }
    const options = slot.options.filter((_, index) => index !== optionIndex);
    if (options.length === 0)
    {
        return null;
    }
    let preferred = slot.preferredIndex;
    if (slot.preferredIndex === optionIndex)
    {
        preferred = 0;
    }
    else if (slot.preferredIndex > optionIndex)
    {
        preferred = slot.preferredIndex - 1;
    }
    return { ...slot, options, preferredIndex: clamp(preferred, 0, options.length - 1) };
}

// The ids an alternative picker opened for one slot must refuse (already a choice there) and the ids it moves (used by another slot of the routine).
export function alternativeTargets(state : RoutineEditorState, slotIndex : number) : { inSlot : ReadonlySet<number>; elsewhere : ReadonlySet<number> }
{
    const inSlot = new Set((state.slots[slotIndex]?.options ?? []).map((exercise) => exercise.id));
    const elsewhere = new Set([...usedExerciseIds(state)].filter((id) => !inSlot.has(id)));
    return { inSlot, elsewhere };
}

/*
 * RoutineEditorViewModel
 * Builds a routine as an ordered list of slots. Each slot holds one or more exercise options (alternatives to choose between on the day); the user marks which is the default and can reorder whole slots. Neighbouring slots can be linked into a superset or circuit, and the links follow the slots through reordering and removal. An exercise appears at most once in a routine.
 */
export class RoutineEditorViewModel implements Disposable
{
    private readonly subject : ValueSubject<RoutineEditorState> = new ValueSubject(initialRoutineEditorState());
    private readonly exercisesSubscription : Unsubscribe;
    private disposed : boolean = false;

    constructor(private readonly repository : WorkoutRepository, private readonly routineId : number = 0)
    {
        this.exercisesSubscription = repository.observeExercises().subscribe((exercises) => this.update((state) => ({ ...state, availableExercises: exercises })));
        void this.load();
    }

    get state() : Observable<RoutineEditorState>
    {
        return this.subject;
    }

    get current() : RoutineEditorState
    {
        return this.subject.value;
    }

    dispose() : void
    {
        this.disposed = true;
        this.exercisesSubscription();
    }

    private update(transform : (state : RoutineEditorState) => RoutineEditorState) : void
    {
        if (!this.disposed)
        {
            this.subject.update(transform);
        }
    }

    // A load that fails must end the spinner. The form is not offered in its place: saving a blank one would overwrite the routine that could not be read.
    private async load() : Promise<void>
    {
        try
        {
            await this.loadRoutine();
        }
        catch (error)
        {
            console.warn('Loading the routine failed', error);
            this.update((state) => ({ ...state, loading: false, loadFailed: true }));
        }
    }

    private async loadRoutine() : Promise<void>
    {
        if (this.routineId === 0)
        {
            this.update((state) => ({ ...state, loading: false }));
            return;
        }
        const routine = await this.repository.getRoutine(this.routineId);
        if (routine == null)
        {
            this.update((state) => ({ ...state, loading: false, missing: true }));
            return;
        }
        this.update((state) => ({
            ...state,
            loading: false,
            isEdit: true,
            name: routine.name,
            description: routine.description,
            slots: routine.slots.map((slot) => ({ options: slot.options, preferredIndex: slot.safePreferredIndex, group: slot.group }))
        }));
    }

    setName(value : string) : void
    {
        this.update((state) => ({ ...state, name: value, nameError: false, errorMessage: null }));
    }

    setDescription(value : string) : void
    {
        this.update((state) => ({ ...state, description: value }));
    }

    // Each picked exercise becomes its own slot at the end of the routine.
    addSlots(exerciseIds : readonly number[]) : void
    {
        this.update((state) =>
        {
            const byId = new Map(state.availableExercises.map((exercise) => [exercise.id, exercise]));
            const used = usedExerciseIds(state);
            const additions = exerciseIds
                .map((id) => byId.get(id))
                .filter((exercise) : exercise is Exercise => exercise != null && !used.has(exercise.id))
                .map((exercise) : SlotDraft => ({ options: [exercise], preferredIndex: 0, group: 0 }));
            return { ...state, slots: [...state.slots, ...additions], errorMessage: null };
        });
    }

    // Adds one more choice to a slot. An exercise that already sits elsewhere in the routine moves here, so two exercises that were added one after the other can be turned into alternatives without removing one first. The slot it leaves keeps its other choices, or goes away when it had none.
    addOption(slotIndex : number, exerciseId : number) : void
    {
        this.update((state) =>
        {
            const exercise = state.availableExercises.find((candidate) => candidate.id === exerciseId);
            const slot = state.slots[slotIndex];
            if (exercise == null || slot == null || slot.options.length >= MAX_SLOT_OPTIONS || slot.options.some((option) => option.id === exerciseId))
            {
                return state;
            }
            const slots = state.slots
                .map((candidate, index) => index === slotIndex
                    ? { ...candidate, options: [...candidate.options, exercise] }
                    : withoutOption(candidate, candidate.options.findIndex((option) => option.id === exerciseId)))
                .filter((candidate) : candidate is SlotDraft => candidate != null);
            return { ...state, slots: tidyGroups(slots) };
        });
    }

    // Removing the last option removes the slot itself so no empty placeholders remain.
    removeOption(slotIndex : number, optionIndex : number) : void
    {
        this.update((state) =>
        {
            const slot = state.slots[slotIndex];
            if (slot == null)
            {
                return state;
            }
            const reduced = withoutOption(slot, optionIndex);
            const slots = [...state.slots];
            if (reduced == null)
            {
                slots.splice(slotIndex, 1);
            }
            else
            {
                slots[slotIndex] = reduced;
            }
            return { ...state, slots: tidyGroups(slots) };
        });
    }

    setPreferred(slotIndex : number, optionIndex : number) : void
    {
        this.update((state) =>
        {
            const slot = state.slots[slotIndex];
            if (slot == null)
            {
                return state;
            }
            const slots = [...state.slots];
            slots[slotIndex] = { ...slot, preferredIndex: clamp(optionIndex, 0, slot.options.length - 1) };
            return { ...state, slots };
        });
    }

    removeSlot(slotIndex : number) : void
    {
        this.update((state) => slotIndex < 0 || slotIndex >= state.slots.length ? state : { ...state, slots: tidyGroups(state.slots.filter((_, index) => index !== slotIndex)) });
    }

    // A slot moved into the middle of a superset joins it, and one moved away from its own leaves it (see Supersets.moveGroup).
    moveSlot(from : number, to : number) : void
    {
        this.update((state) =>
        {
            const count = state.slots.length;
            if (from < 0 || from >= count || to < 0 || to >= count)
            {
                return state;
            }
            const slots = [...state.slots];
            const [item] = slots.splice(from, 1);
            if (item != null)
            {
                slots.splice(to, 0, item);
            }
            return { ...state, slots: withGroups(slots, Supersets.moveGroup(slotGroups(state.slots), from, to)) };
        });
    }

    // Links a slot with the one below it, so the two (and whatever each was already linked with) are done as one superset or circuit.
    linkWithNext(slotIndex : number) : void
    {
        this.update((state) => ({ ...state, slots: withGroups(state.slots, Supersets.linkWithNext(slotGroups(state.slots), slotIndex)) }));
    }

    unlinkFromNext(slotIndex : number) : void
    {
        this.update((state) => ({ ...state, slots: withGroups(state.slots, Supersets.unlinkFromNext(slotGroups(state.slots), slotIndex)) }));
    }

    // Saves once. The screen closes after a save, but its button stays pressable until the transition ends, and a second save of a new routine would insert it again.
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
            this.update((current) => ({ ...current, nameError: true, errorMessage: 'Give the routine a name.' }));
            return;
        }
        if (state.slots.length === 0)
        {
            this.update((current) => ({ ...current, errorMessage: 'Add at least one exercise.' }));
            return;
        }
        const routine = new Routine({
            id: this.routineId,
            name,
            description: state.description.trim(),
            slots: state.slots.map((slot) => new RoutineSlot(slot.options, slot.preferredIndex, slot.group))
        });
        this.update((current) => ({ ...current, saving: true }));
        void this.persist(routine);
    }

    private async persist(routine : Routine) : Promise<void>
    {
        try
        {
            await this.repository.saveRoutine(routine);
            this.update((current) => ({ ...current, saving: false, saved: true }));
        }
        catch (error)
        {
            console.warn('Saving the routine failed', error);
            this.update((current) => ({ ...current, saving: false, errorMessage: 'Could not save the routine.' }));
        }
    }
}
