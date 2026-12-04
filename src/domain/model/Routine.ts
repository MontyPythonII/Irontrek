import { Exercise } from './Exercise';

export const MAX_SLOT_OPTIONS : number = 5;

/*
 * RoutineSlot
 * One position in a routine holding one or more interchangeable exercise options. The preferred option is what previews show and what a workout pre-selects; the user can pick any option when training.
 */
export class RoutineSlot
{
    static readonly MAX_OPTIONS : number = MAX_SLOT_OPTIONS;

    constructor(readonly options : readonly Exercise[], readonly preferredIndex : number = 0)
    {
        if (options.length === 0)
        {
            throw new Error('A routine slot needs at least one exercise.');
        }
        if (options.length > MAX_SLOT_OPTIONS)
        {
            throw new Error(`A routine slot allows at most ${MAX_SLOT_OPTIONS} options.`);
        }
    }

    static single(exercise : Exercise) : RoutineSlot
    {
        return new RoutineSlot([exercise]);
    }

    copy(changes : { options? : readonly Exercise[]; preferredIndex? : number }) : RoutineSlot
    {
        return new RoutineSlot(changes.options ?? this.options, changes.preferredIndex ?? this.preferredIndex);
    }

    get safePreferredIndex() : number
    {
        return Math.min(Math.max(this.preferredIndex, 0), this.options.length - 1);
    }

    get primary() : Exercise
    {
        return this.options[this.safePreferredIndex];
    }

    get hasAlternatives() : boolean
    {
        return this.options.length > 1;
    }

    // Every option except the preferred one, in editor order.
    get alternatives() : Exercise[]
    {
        const preferred = this.safePreferredIndex;
        return this.options.filter((_, index) => index !== preferred);
    }
}

export interface RoutineFields
{
    id : number;
    syncId : string;
    name : string;
    description : string;
    slots : readonly RoutineSlot[];
}

/*
 * Routine
 * Named, ordered list of slots. Aggregates such as set count and volume are computed from each slot's preferred exercise so a routine with alternatives still reads as one workout. The syncId is the identity a share code carries so a later share can update this routine; empty means storage assigns one.
 */
export class Routine implements RoutineFields
{
    readonly id : number;
    readonly syncId : string;
    readonly name : string;
    readonly description : string;
    readonly slots : readonly RoutineSlot[];

    constructor(init : Partial<RoutineFields> & { name : string })
    {
        this.id = init.id ?? 0;
        this.syncId = init.syncId ?? '';
        this.name = init.name;
        this.description = init.description ?? '';
        this.slots = init.slots ?? [];
    }

    copy(changes : Partial<RoutineFields>) : Routine
    {
        return new Routine({ id: this.id, syncId: this.syncId, name: this.name, description: this.description, slots: this.slots, ...changes });
    }

    get primaryExercises() : Exercise[]
    {
        return this.slots.map((slot) => slot.primary);
    }

    get allExercises() : Exercise[]
    {
        return this.slots.flatMap((slot) => slot.options);
    }

    get exerciseCount() : number
    {
        return this.slots.length;
    }

    get totalSets() : number
    {
        return this.primaryExercises.reduce((sum, exercise) => sum + exercise.setCount, 0);
    }

    get totalVolume() : number
    {
        return this.primaryExercises.reduce((sum, exercise) => sum + exercise.totalVolume, 0);
    }

    get isEmpty() : boolean
    {
        return this.slots.length === 0;
    }
}
