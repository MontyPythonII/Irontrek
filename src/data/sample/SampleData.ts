import { Exercise, ExerciseSet } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { MuscleGroup } from '../../domain/model/MuscleGroup';
import { Routine, RoutineSlot } from '../../domain/model/Routine';
import { Schedule } from '../../domain/model/Schedule';
import { ExerciseMetric } from '../../domain/model/Units';
import { WorkoutRepository } from '../repository/WorkoutRepository';

/*
 * A starter hypertrophy plan the user can add from Settings to have something to train with immediately. Every exercise is tagged with its muscle groups, and the plan shows the other building blocks once each: slots with alternatives, bodyweight exercises, warm-up sets (the squat) and a superset (leg curls with calf raises).
 */

const { BACK, BICEPS, CALVES, CHEST, CORE, FOREARMS, GLUTES, HAMSTRINGS, QUADS, SHOULDERS, TRICEPS } = MuscleGroup;

export async function seed(repository : WorkoutRepository, activate : boolean, today : LocalDate = LocalDate.now()) : Promise<void>
{
    await repository.importSchedule(buildSchedule(today), { activate });
}

function lift(name : string, description : string, muscleGroups : readonly MuscleGroup[], sets : number, reps : number, weight : number, barExercise : boolean = false, rest : number = 90) : Exercise
{
    return Exercise.uniform({ name, description, muscleGroups, sets, value: reps, weight, barExercise, restSeconds: rest });
}

function bodyweight(name : string, description : string, muscleGroups : readonly MuscleGroup[], sets : number, reps : number, rest : number = 90) : Exercise
{
    return Exercise.uniform({ name, description, muscleGroups, sets, value: reps, weight: 0, bodyweight: true, restSeconds: rest });
}

function hold(name : string, description : string, muscleGroups : readonly MuscleGroup[], sets : number, seconds : number) : Exercise
{
    return Exercise.uniform({ name, description, muscleGroups, sets, value: seconds, weight: 0, metric: ExerciseMetric.TIME, restSeconds: 60 });
}

// Puts lighter sets in front of an exercise's working sets, each given as [reps, weight].
function withWarmups(exercise : Exercise, ...warmups : readonly (readonly [number, number])[]) : Exercise
{
    return exercise.copy({ sets: [...warmups.map(([reps, weight]) => new ExerciseSet(reps, weight, '', false, null, true)), ...exercise.sets] });
}

function single(exercise : Exercise) : RoutineSlot
{
    return RoutineSlot.single(exercise);
}

function choice(...options : Exercise[]) : RoutineSlot
{
    return new RoutineSlot(options);
}

// Links slots that follow one another into one superset.
function superset(group : number, ...slots : RoutineSlot[]) : RoutineSlot[]
{
    return slots.map((slot) => slot.copy({ group }));
}

export function buildSchedule(today : LocalDate) : Schedule
{
    const push = new Routine({
        name: 'Push Day',
        description: 'Chest, shoulders, triceps',
        slots: [
            single(lift('Barbell Bench Press', 'Flat barbell bench', [CHEST, TRICEPS, SHOULDERS], 4, 8, 135, true, 120)),
            choice(
                lift('Incline Dumbbell Press', '30° incline', [CHEST, SHOULDERS], 3, 10, 50),
                lift('Machine Chest Press', 'Seated press', [CHEST, TRICEPS], 3, 10, 90)
            ),
            single(lift('Seated Overhead Press', 'Dumbbells, neutral grip', [SHOULDERS, TRICEPS], 3, 10, 35)),
            single(lift('Lateral Raises', 'Slow on the way down', [SHOULDERS], 4, 15, 15, false, 60)),
            choice(
                lift('Tricep Pushdowns', 'Rope attachment', [TRICEPS], 3, 15, 40, false, 60),
                lift('Overhead Tricep Extension', 'Cable, rope', [TRICEPS], 3, 12, 35, false, 60)
            )
        ]
    });
    const pull = new Routine({
        name: 'Pull Day',
        description: 'Back, biceps, rear delts',
        slots: [
            single(lift('Barbell Row', 'Bent over, chest up', [BACK, BICEPS], 4, 8, 115, true, 120)),
            choice(
                bodyweight('Pull-ups', 'Full hang at the bottom', [BACK, BICEPS], 4, 8),
                lift('Lat Pulldown', 'Wide grip', [BACK, BICEPS], 4, 10, 100)
            ),
            single(lift('Cable Face Pull', 'Rope, elbows high', [SHOULDERS, BACK], 3, 20, 30, false, 60)),
            single(lift('Hammer Curls', 'Alternate arms', [BICEPS, FOREARMS], 3, 12, 25, false, 60))
        ]
    });
    const legs = new Routine({
        name: 'Leg Day',
        description: 'Quads, hamstrings, glutes',
        slots: [
            single(withWarmups(lift('Barbell Back Squat', 'High bar', [QUADS, GLUTES], 4, 6, 185, true, 150), [5, 95], [3, 135])),
            single(lift('Romanian Deadlift', 'Soft knees, hinge', [HAMSTRINGS, GLUTES], 3, 10, 135, true, 120)),
            choice(
                lift('Leg Press', 'Feet shoulder width', [QUADS, GLUTES], 3, 12, 270),
                lift('Walking Lunges', 'Dumbbells, 12 each leg', [QUADS, GLUTES], 3, 12, 30)
            ),
            ...superset(
                1,
                single(lift('Leg Curl', 'Seated or lying', [HAMSTRINGS], 3, 15, 70, false, 60)),
                single(lift('Standing Calf Raises', 'Pause at the top', [CALVES], 3, 15, 90, false, 60))
            )
        ]
    });
    const upper = new Routine({
        name: 'Upper Body',
        description: 'Chest, back, arms',
        slots: [
            single(lift('Dumbbell Bench Press', 'Flat bench', [CHEST, TRICEPS], 4, 12, 50)),
            single(lift('Seated Cable Row', 'Close grip', [BACK, BICEPS], 4, 12, 100)),
            single(lift('Pec Deck Fly', 'Squeeze at the middle', [CHEST], 3, 15, 50, false, 60)),
            single(lift('EZ-Bar Curl', 'No swinging', [BICEPS], 3, 12, 45, false, 60))
        ]
    });
    const core = new Routine({
        name: 'Core & Mobility',
        description: 'Light session',
        slots: [
            single(hold('Plank', 'Neutral spine', [CORE], 3, 45)),
            single(bodyweight('Hanging Leg Raises', 'Controlled', [CORE], 3, 12, 60)),
            single(hold('Side Plank', 'Each side', [CORE], 2, 30))
        ]
    });
    return new Schedule({
        name: 'Hypertrophy Block A',
        startDate: today,
        days: [[], [push], [pull], [core], [legs], [upper], []]
    });
}
