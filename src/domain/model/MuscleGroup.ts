/*
 * MuscleGroup
 * The body areas an exercise can be tagged with. The list is fixed so filters and the weekly sets view mean the same thing on every device. An exercise may carry several, and its sets then count toward each of them.
 */
export class MuscleGroup
{
    static readonly CHEST : MuscleGroup = new MuscleGroup('chest', 'Chest', 0);
    static readonly BACK : MuscleGroup = new MuscleGroup('back', 'Back', 1);
    static readonly SHOULDERS : MuscleGroup = new MuscleGroup('shoulders', 'Shoulders', 2);
    static readonly BICEPS : MuscleGroup = new MuscleGroup('biceps', 'Biceps', 3);
    static readonly TRICEPS : MuscleGroup = new MuscleGroup('triceps', 'Triceps', 4);
    static readonly FOREARMS : MuscleGroup = new MuscleGroup('forearms', 'Forearms', 5);
    static readonly CORE : MuscleGroup = new MuscleGroup('core', 'Core', 6);
    static readonly GLUTES : MuscleGroup = new MuscleGroup('glutes', 'Glutes', 7);
    static readonly QUADS : MuscleGroup = new MuscleGroup('quads', 'Quads', 8);
    static readonly HAMSTRINGS : MuscleGroup = new MuscleGroup('hamstrings', 'Hamstrings', 9);
    static readonly CALVES : MuscleGroup = new MuscleGroup('calves', 'Calves', 10);
    static readonly FULL_BODY : MuscleGroup = new MuscleGroup('fullBody', 'Full body', 11);
    static readonly CARDIO : MuscleGroup = new MuscleGroup('cardio', 'Cardio', 12);
    static readonly entries : readonly MuscleGroup[] = [
        MuscleGroup.CHEST, MuscleGroup.BACK, MuscleGroup.SHOULDERS, MuscleGroup.BICEPS, MuscleGroup.TRICEPS, MuscleGroup.FOREARMS, MuscleGroup.CORE,
        MuscleGroup.GLUTES, MuscleGroup.QUADS, MuscleGroup.HAMSTRINGS, MuscleGroup.CALVES, MuscleGroup.FULL_BODY, MuscleGroup.CARDIO
    ];

    private constructor(readonly storageKey : string, readonly displayName : string, readonly ordinal : number)
    {
    }

    // There is no sensible default group, so a key this version does not know is dropped by the callers instead of being mapped to something else.
    static fromKey(key : string | null | undefined) : MuscleGroup | null
    {
        return MuscleGroup.entries.find((entry) => entry.storageKey === key) ?? null;
    }

    // Known keys only, each once, in the list's own order, so two exercises tagged in a different order compare as equal.
    static fromKeys(keys : readonly string[]) : MuscleGroup[]
    {
        return MuscleGroup.ordered(keys.map((key) => MuscleGroup.fromKey(key)).filter((group) : group is MuscleGroup => group != null));
    }

    static ordered(groups : readonly MuscleGroup[]) : MuscleGroup[]
    {
        return MuscleGroup.entries.filter((entry) => groups.includes(entry));
    }

    // The storage form: keys joined by commas, empty for an untagged exercise.
    static parseList(text : string | null | undefined) : MuscleGroup[]
    {
        return text == null || text.length === 0 ? [] : MuscleGroup.fromKeys(text.split(','));
    }

    static formatList(groups : readonly MuscleGroup[]) : string
    {
        return MuscleGroup.ordered(groups).map((group) => group.storageKey).join(',');
    }

    static sameList(first : readonly MuscleGroup[], second : readonly MuscleGroup[]) : boolean
    {
        return MuscleGroup.formatList(first) === MuscleGroup.formatList(second);
    }

    toJSON() : string
    {
        return this.storageKey;
    }

    toString() : string
    {
        return this.storageKey;
    }
}
