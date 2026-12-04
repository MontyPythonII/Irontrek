/*
 * Database schema. Version 1 is identical to the Room schema of the original app so data layouts and constraints match; later versions only add to it through MIGRATIONS. Foreign keys cascade or detach dependent rows exactly as Room declared them.
 */

export const SCHEMA_VERSION : number = 2;

/*
 * Migration
 * The statements that upgrade a database from the version before toVersion to toVersion.
 */
export interface Migration
{
    readonly toVersion : number;
    readonly statements : readonly string[];
}

// Applied in order to databases created by an older version so existing data survives an upgrade. CREATE_STATEMENTS must always describe the result of running every migration.
export const MIGRATIONS : readonly Migration[] = [
    {
        toVersion: 2,
        statements: [
            'ALTER TABLE `exercises` ADD COLUMN `repRangeMin` INTEGER',
            'ALTER TABLE `exercises` ADD COLUMN `repRangeMax` INTEGER'
        ]
    }
];

export type TableName =
    | 'exercises'
    | 'exercise_sets'
    | 'routines'
    | 'routine_exercises'
    | 'schedules'
    | 'schedule_routines'
    | 'workout_sessions'
    | 'workout_completions'
    | 'exercise_progress'
    | 'progress_sets';

export const CREATE_STATEMENTS : readonly string[] = [
    'CREATE TABLE IF NOT EXISTS `exercises` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `name` TEXT NOT NULL, `description` TEXT NOT NULL, `metric` TEXT NOT NULL, `uniformSets` INTEGER NOT NULL, `barExercise` INTEGER NOT NULL, `weightUnit` TEXT NOT NULL, `distanceUnit` TEXT NOT NULL, `restSeconds` INTEGER NOT NULL, `createdAt` INTEGER NOT NULL, `repRangeMin` INTEGER, `repRangeMax` INTEGER)',
    'CREATE TABLE IF NOT EXISTS `exercise_sets` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `exerciseId` INTEGER NOT NULL, `setNumber` INTEGER NOT NULL, `value` REAL NOT NULL, `weight` REAL NOT NULL, `note` TEXT NOT NULL, FOREIGN KEY(`exerciseId`) REFERENCES `exercises`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE )',
    'CREATE INDEX IF NOT EXISTS `index_exercise_sets_exerciseId` ON `exercise_sets` (`exerciseId`)',
    'CREATE TABLE IF NOT EXISTS `routines` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `name` TEXT NOT NULL, `description` TEXT NOT NULL, `createdAt` INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS `routine_exercises` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `routineId` INTEGER NOT NULL, `exerciseId` INTEGER NOT NULL, `slotOrder` INTEGER NOT NULL, `altOrder` INTEGER NOT NULL, `preferred` INTEGER NOT NULL, FOREIGN KEY(`routineId`) REFERENCES `routines`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE , FOREIGN KEY(`exerciseId`) REFERENCES `exercises`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE )',
    'CREATE INDEX IF NOT EXISTS `index_routine_exercises_routineId` ON `routine_exercises` (`routineId`)',
    'CREATE INDEX IF NOT EXISTS `index_routine_exercises_exerciseId` ON `routine_exercises` (`exerciseId`)',
    'CREATE TABLE IF NOT EXISTS `schedules` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `name` TEXT NOT NULL, `isActive` INTEGER NOT NULL, `startDate` TEXT NOT NULL, `endDate` TEXT, `createdAt` INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS `schedule_routines` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `scheduleId` INTEGER NOT NULL, `dayOfWeek` INTEGER NOT NULL, `routineId` INTEGER NOT NULL, `sortOrder` INTEGER NOT NULL, FOREIGN KEY(`scheduleId`) REFERENCES `schedules`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE , FOREIGN KEY(`routineId`) REFERENCES `routines`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE )',
    'CREATE INDEX IF NOT EXISTS `index_schedule_routines_scheduleId` ON `schedule_routines` (`scheduleId`)',
    'CREATE INDEX IF NOT EXISTS `index_schedule_routines_routineId` ON `schedule_routines` (`routineId`)',
    'CREATE TABLE IF NOT EXISTS `workout_sessions` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `routineId` INTEGER NOT NULL, `scheduleId` INTEGER, `dateKey` TEXT NOT NULL, `payload` TEXT NOT NULL, `updatedAt` INTEGER NOT NULL, FOREIGN KEY(`routineId`) REFERENCES `routines`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE , FOREIGN KEY(`scheduleId`) REFERENCES `schedules`(`id`) ON UPDATE NO ACTION ON DELETE SET NULL )',
    'CREATE INDEX IF NOT EXISTS `index_workout_sessions_routineId` ON `workout_sessions` (`routineId`)',
    'CREATE INDEX IF NOT EXISTS `index_workout_sessions_scheduleId` ON `workout_sessions` (`scheduleId`)',
    'CREATE INDEX IF NOT EXISTS `index_workout_sessions_dateKey` ON `workout_sessions` (`dateKey`)',
    'CREATE TABLE IF NOT EXISTS `workout_completions` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `dateKey` TEXT NOT NULL, `scheduleId` INTEGER, `routineId` INTEGER, `routineName` TEXT NOT NULL, `status` TEXT NOT NULL, `completedAt` INTEGER NOT NULL, FOREIGN KEY(`scheduleId`) REFERENCES `schedules`(`id`) ON UPDATE NO ACTION ON DELETE SET NULL , FOREIGN KEY(`routineId`) REFERENCES `routines`(`id`) ON UPDATE NO ACTION ON DELETE SET NULL )',
    'CREATE INDEX IF NOT EXISTS `index_workout_completions_dateKey` ON `workout_completions` (`dateKey`)',
    'CREATE INDEX IF NOT EXISTS `index_workout_completions_scheduleId` ON `workout_completions` (`scheduleId`)',
    'CREATE INDEX IF NOT EXISTS `index_workout_completions_routineId` ON `workout_completions` (`routineId`)',
    'CREATE TABLE IF NOT EXISTS `exercise_progress` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `exerciseId` INTEGER NOT NULL, `routineId` INTEGER, `scheduleId` INTEGER, `dateKey` TEXT NOT NULL, `completedAt` INTEGER NOT NULL, `metric` TEXT NOT NULL, `weightUnit` TEXT NOT NULL, `distanceUnit` TEXT NOT NULL, FOREIGN KEY(`exerciseId`) REFERENCES `exercises`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE , FOREIGN KEY(`routineId`) REFERENCES `routines`(`id`) ON UPDATE NO ACTION ON DELETE SET NULL , FOREIGN KEY(`scheduleId`) REFERENCES `schedules`(`id`) ON UPDATE NO ACTION ON DELETE SET NULL )',
    'CREATE INDEX IF NOT EXISTS `index_exercise_progress_exerciseId` ON `exercise_progress` (`exerciseId`)',
    'CREATE INDEX IF NOT EXISTS `index_exercise_progress_routineId` ON `exercise_progress` (`routineId`)',
    'CREATE INDEX IF NOT EXISTS `index_exercise_progress_scheduleId` ON `exercise_progress` (`scheduleId`)',
    'CREATE INDEX IF NOT EXISTS `index_exercise_progress_dateKey` ON `exercise_progress` (`dateKey`)',
    'CREATE TABLE IF NOT EXISTS `progress_sets` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `progressId` INTEGER NOT NULL, `setNumber` INTEGER NOT NULL, `value` REAL NOT NULL, `weight` REAL NOT NULL, `skipped` INTEGER NOT NULL, FOREIGN KEY(`progressId`) REFERENCES `exercise_progress`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE )',
    'CREATE INDEX IF NOT EXISTS `index_progress_sets_progressId` ON `progress_sets` (`progressId`)'
];

// Tables a delete or update on the key table can touch through ON DELETE CASCADE / SET NULL, so observers of dependent rows refresh too.
const FOREIGN_KEY_DEPENDENTS : Readonly<Record<TableName, readonly TableName[]>> = {
    exercises: ['exercise_sets', 'routine_exercises', 'exercise_progress'],
    exercise_sets: [],
    routines: ['routine_exercises', 'schedule_routines', 'workout_sessions', 'workout_completions', 'exercise_progress'],
    routine_exercises: [],
    schedules: ['schedule_routines', 'workout_sessions', 'workout_completions', 'exercise_progress'],
    schedule_routines: [],
    workout_sessions: [],
    workout_completions: [],
    exercise_progress: ['progress_sets'],
    progress_sets: []
};

export function withDependents(tables : readonly TableName[]) : Set<TableName>
{
    const result = new Set<TableName>();
    const pending = [...tables];
    while (pending.length > 0)
    {
        const table = pending.pop() as TableName;
        if (!result.has(table))
        {
            result.add(table);
            pending.push(...FOREIGN_KEY_DEPENDENTS[table]);
        }
    }
    return result;
}
