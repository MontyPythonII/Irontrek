import { combineObservables, Observable, ValueSubject } from '../../data/Observable';
import { WorkoutRepository } from '../../data/repository/WorkoutRepository';
import { SettingsRepository } from '../../data/settings/SettingsRepository';
import { Exercise } from '../../domain/model/Exercise';
import { ProgressSummary } from '../../domain/model/Tracking';
import { Disposable } from '../common/AppContext';

/*
 * ExerciseListUiState
 * Exercises filtered by the search query plus per-exercise session counts for the cards.
 */
export interface ExerciseListUiState
{
    loading : boolean;
    query : string;
    exercises : Exercise[];
    totalCount : number;
    summaries : ReadonlyMap<number, ProgressSummary>;
    showDescriptions : boolean;
}

export function initialExerciseListState() : ExerciseListUiState
{
    return { loading: true, query: '', exercises: [], totalCount: 0, summaries: new Map(), showDescriptions: true };
}

// Case-insensitive match on name or description; a blank query keeps everything.
export function filterExercises(exercises : readonly Exercise[], query : string) : Exercise[]
{
    const trimmed = query.trim().toLowerCase();
    if (trimmed.length === 0)
    {
        return [...exercises];
    }
    return exercises.filter((exercise) => exercise.name.toLowerCase().includes(trimmed) || exercise.description.toLowerCase().includes(trimmed));
}

/*
 * ExerciseListViewModel
 * Reactive exercise library with search and the card actions (duplicate, clear history, delete).
 */
export class ExerciseListViewModel implements Disposable
{
    private readonly query : ValueSubject<string> = new ValueSubject('');
    readonly uiState : Observable<ExerciseListUiState>;

    constructor(private readonly repository : WorkoutRepository, settings : SettingsRepository)
    {
        this.uiState = combineObservables(
            [repository.observeExercises(), repository.observeProgressSummaries(), settings.settings, this.query] as const,
            (exercises, summaries, userSettings, search) : ExerciseListUiState => ({
                loading: false,
                query: search,
                exercises: filterExercises(exercises, search),
                totalCount: exercises.length,
                summaries,
                showDescriptions: userSettings.showDescriptions
            })
        );
    }

    dispose() : void
    {
    }

    setQuery(value : string) : void
    {
        this.query.set(value);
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
