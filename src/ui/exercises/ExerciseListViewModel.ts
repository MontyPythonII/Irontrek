import { combineObservables, Observable, ValueSubject } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import { SettingsRepository } from '../../data/settings/SettingsRepository';
import { Exercise } from '../../domain/model/Exercise';
import { MuscleGroup } from '../../domain/model/MuscleGroup';
import { ProgressSummary } from '../../domain/model/Tracking';
import { Disposable } from '../common/AppContext';

/*
 * ExerciseListUiState
 * Exercises filtered by the search query and the chosen muscle group, plus per-exercise session counts for the cards. muscleGroups lists the groups any exercise is tagged with, which are the only ones worth offering as a filter.
 */
export interface ExerciseListUiState
{
    loading : boolean;
    query : string;
    muscleFilter : MuscleGroup | null;
    muscleGroups : MuscleGroup[];
    exercises : Exercise[];
    totalCount : number;
    summaries : ReadonlyMap<number, ProgressSummary>;
    showDescriptions : boolean;
}

export function initialExerciseListState() : ExerciseListUiState
{
    return { loading: true, query: '', muscleFilter: null, muscleGroups: [], exercises: [], totalCount: 0, summaries: new Map(), showDescriptions: true };
}

// The muscle groups at least one of the exercises is tagged with, in the list's own order.
export function groupsInUse(exercises : readonly Exercise[]) : MuscleGroup[]
{
    return MuscleGroup.ordered(exercises.flatMap((exercise) => exercise.muscleGroups));
}

// A filter only applies while some exercise still carries its group. Once the last one is retagged or deleted its chip disappears, and a filter left on would hide the whole list with no way to switch it off.
export function activeFilter(filter : MuscleGroup | null, inUse : readonly MuscleGroup[]) : MuscleGroup | null
{
    return filter != null && inUse.includes(filter) ? filter : null;
}

// Case-insensitive match on name or description, narrowed to one muscle group when given; a blank query keeps everything.
export function filterExercises(exercises : readonly Exercise[], query : string, group : MuscleGroup | null = null) : Exercise[]
{
    const trimmed = query.trim().toLowerCase();
    return exercises.filter((exercise) =>
        (group == null || exercise.muscleGroups.includes(group))
        && (trimmed.length === 0 || exercise.name.toLowerCase().includes(trimmed) || exercise.description.toLowerCase().includes(trimmed)));
}

/*
 * ExerciseListViewModel
 * Reactive exercise library with search, a muscle-group filter and the card actions (duplicate, clear history, delete).
 */
export class ExerciseListViewModel implements Disposable
{
    private readonly query : ValueSubject<string> = new ValueSubject('');
    private readonly muscleFilter : ValueSubject<MuscleGroup | null> = new ValueSubject<MuscleGroup | null>(null);
    readonly uiState : Observable<ExerciseListUiState>;

    constructor(private readonly repository : WorkoutRepository, settings : SettingsRepository)
    {
        this.uiState = combineObservables(
            [repository.observeExercises(), repository.observeProgressSummaries(), settings.settings, this.query, this.muscleFilter] as const,
            (exercises, summaries, userSettings, search, filter) : ExerciseListUiState =>
            {
                const muscleGroups = groupsInUse(exercises);
                const muscleFilter = activeFilter(filter, muscleGroups);
                return {
                    loading: false,
                    query: search,
                    muscleFilter,
                    muscleGroups,
                    exercises: filterExercises(exercises, search, muscleFilter),
                    totalCount: exercises.length,
                    summaries,
                    showDescriptions: userSettings.showDescriptions
                };
            }
        );
    }

    dispose() : void
    {
    }

    setQuery(value : string) : void
    {
        this.query.set(value);
    }

    // Null shows every group again.
    setMuscleFilter(group : MuscleGroup | null) : void
    {
        this.muscleFilter.set(group);
    }

    delete(exercise : Exercise) : Promise<void>
    {
        return this.repository.deleteExercise(exercise.id);
    }

    // A copy is a separate exercise, so it gets its own sync id rather than being updated along with the original by a re-shared plan.
    async duplicate(exercise : Exercise) : Promise<void>
    {
        await this.repository.saveExercise(exercise.copy({ id: 0, syncId: '', name: `${exercise.name} (copy)` }));
    }

    clearHistory(exercise : Exercise) : Promise<void>
    {
        return this.repository.clearProgressForExercise(exercise.id);
    }
}
