import { SQLiteStorage } from 'expo-sqlite/kv-store';
import { AppDatabase } from '../data/db/AppDatabase';
import { DATABASE_NAME, ExpoSqlExecutor } from '../data/db/ExpoSqlExecutor';
import { WorkoutRepository } from '../data/repository/WorkoutRepository';
import { SettingsRepository } from '../data/settings/SettingsRepository';
import { runStartupTasks } from '../data/StartupTasks';

const SETTINGS_DATABASE_NAME = 'irontrek-settings.db';

/*
 * AppContainer
 * Manual dependency container. Kept deliberately small so the app has no DI framework to configure; screens reach it through React context.
 */
export class AppContainer
{
    constructor(readonly database : AppDatabase, readonly repository : WorkoutRepository, readonly settings : SettingsRepository)
    {
    }

    // Opens storage and runs the one-time startup housekeeping before the first screen renders, so the sample plan is already there on a fresh install.
    static async create() : Promise<AppContainer>
    {
        const executor = await ExpoSqlExecutor.open(DATABASE_NAME);
        const database = await AppDatabase.open(executor);
        const repository = new WorkoutRepository(database);
        const settings = await SettingsRepository.load(new SQLiteStorage(SETTINGS_DATABASE_NAME));
        await runStartupTasks(repository, settings);
        return new AppContainer(database, repository, settings);
    }
}
