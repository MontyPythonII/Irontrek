import { LocalDate } from '../../domain/model/LocalDate';
import { WeightUnit } from '../../domain/model/Units';
import { Observable, ValueSubject } from '../Observable';

/*
 * ThemeMode
 * Whether the app follows the system theme or forces light or dark.
 */
export class ThemeMode
{
    static readonly SYSTEM : ThemeMode = new ThemeMode('system', 'System');
    static readonly LIGHT : ThemeMode = new ThemeMode('light', 'Light');
    static readonly DARK : ThemeMode = new ThemeMode('dark', 'Dark');
    static readonly entries : readonly ThemeMode[] = [ThemeMode.SYSTEM, ThemeMode.LIGHT, ThemeMode.DARK];

    private constructor(readonly storageKey : string, readonly displayName : string)
    {
    }

    static fromKey(key : string | null | undefined) : ThemeMode
    {
        return ThemeMode.entries.find((entry) => entry.storageKey === key) ?? ThemeMode.SYSTEM;
    }
}

/*
 * AccentPalette
 * Brand accent presets. Silver is the default; dynamic colour can override all of them on Android 12+. A stored key that is no longer offered, such as the retired "bronze", falls back to Silver.
 */
export class AccentPalette
{
    // A cool steel-silver: dark enough for white button labels in light mode (4.7:1), and it lightens to a bright silver for dark mode.
    static readonly SILVER : AccentPalette = new AccentPalette('silver', 'Silver', 0xFF6C757E);
    static readonly TEAL : AccentPalette = new AccentPalette('teal', 'Teal', 0xFF0F766E);
    static readonly AZURE : AccentPalette = new AccentPalette('azure', 'Azure', 0xFF2563EB);
    static readonly VIOLET : AccentPalette = new AccentPalette('violet', 'Violet', 0xFF7C3AED);
    static readonly EMERALD : AccentPalette = new AccentPalette('emerald', 'Emerald', 0xFF059669);
    static readonly ROSE : AccentPalette = new AccentPalette('rose', 'Rose', 0xFFBE123C);
    static readonly GRAPHITE : AccentPalette = new AccentPalette('graphite', 'Graphite', 0xFF475569);
    static readonly entries : readonly AccentPalette[] = [
        AccentPalette.SILVER,
        AccentPalette.TEAL,
        AccentPalette.AZURE,
        AccentPalette.VIOLET,
        AccentPalette.EMERALD,
        AccentPalette.ROSE,
        AccentPalette.GRAPHITE
    ];

    private constructor(readonly storageKey : string, readonly displayName : string, readonly seedArgb : number)
    {
    }

    static fromKey(key : string | null | undefined) : AccentPalette
    {
        return AccentPalette.entries.find((entry) => entry.storageKey === key) ?? AccentPalette.SILVER;
    }
}

export interface UserSettingsFields
{
    themeMode : ThemeMode;
    dynamicColor : boolean;
    accent : AccentPalette;
    defaultWeightUnit : WeightUnit;
    showDescriptions : boolean;
    autoStartRestTimer : boolean;
    keepScreenOn : boolean;
    soundCues : boolean;
    hapticCues : boolean;
    rememberAlternativeChoice : boolean;
    backgroundTimerAlerts : boolean;
    barWeightPerSide : boolean;
    lastRestSeconds : number;
    dateOverride : LocalDate | null;
}

const DEFAULT_FIELDS : UserSettingsFields = {
    themeMode: ThemeMode.SYSTEM,
    dynamicColor: false,
    accent: AccentPalette.SILVER,
    defaultWeightUnit: WeightUnit.LBS,
    showDescriptions: true,
    autoStartRestTimer: true,
    keepScreenOn: true,
    soundCues: true,
    hapticCues: true,
    rememberAlternativeChoice: true,
    backgroundTimerAlerts: true,
    barWeightPerSide: false,
    lastRestSeconds: 0,
    dateOverride: null
};

/*
 * UserSettings
 * Immutable snapshot of every user preference. The date override exists so the user can preview or back-fill another day; null means the real date.
 */
export class UserSettings implements UserSettingsFields
{
    readonly themeMode : ThemeMode;
    readonly dynamicColor : boolean;
    readonly accent : AccentPalette;
    readonly defaultWeightUnit : WeightUnit;
    readonly showDescriptions : boolean;
    readonly autoStartRestTimer : boolean;
    readonly keepScreenOn : boolean;
    readonly soundCues : boolean;
    readonly hapticCues : boolean;
    readonly rememberAlternativeChoice : boolean;
    readonly backgroundTimerAlerts : boolean;
    readonly barWeightPerSide : boolean;
    readonly lastRestSeconds : number;
    readonly dateOverride : LocalDate | null;

    constructor(fields : Partial<UserSettingsFields> = {})
    {
        const merged = { ...DEFAULT_FIELDS, ...fields };
        this.themeMode = merged.themeMode;
        this.dynamicColor = merged.dynamicColor;
        this.accent = merged.accent;
        this.defaultWeightUnit = merged.defaultWeightUnit;
        this.showDescriptions = merged.showDescriptions;
        this.autoStartRestTimer = merged.autoStartRestTimer;
        this.keepScreenOn = merged.keepScreenOn;
        this.soundCues = merged.soundCues;
        this.hapticCues = merged.hapticCues;
        this.rememberAlternativeChoice = merged.rememberAlternativeChoice;
        this.backgroundTimerAlerts = merged.backgroundTimerAlerts;
        this.barWeightPerSide = merged.barWeightPerSide;
        this.lastRestSeconds = merged.lastRestSeconds;
        this.dateOverride = merged.dateOverride;
    }

    copy(changes : Partial<UserSettingsFields>) : UserSettings
    {
        return new UserSettings({ ...this.fields(), ...changes });
    }

    fields() : UserSettingsFields
    {
        return {
            themeMode: this.themeMode,
            dynamicColor: this.dynamicColor,
            accent: this.accent,
            defaultWeightUnit: this.defaultWeightUnit,
            showDescriptions: this.showDescriptions,
            autoStartRestTimer: this.autoStartRestTimer,
            keepScreenOn: this.keepScreenOn,
            soundCues: this.soundCues,
            hapticCues: this.hapticCues,
            rememberAlternativeChoice: this.rememberAlternativeChoice,
            backgroundTimerAlerts: this.backgroundTimerAlerts,
            barWeightPerSide: this.barWeightPerSide,
            lastRestSeconds: this.lastRestSeconds,
            dateOverride: this.dateOverride
        };
    }

    get effectiveDate() : LocalDate
    {
        return this.dateOverride ?? LocalDate.now();
    }
}

// Async string store the settings persist into; expo-sqlite's kv-store on device, a Map in tests.
export interface KeyValueStore
{
    getItem(key : string) : Promise<string | null>;
    setItem(key : string, value : string) : Promise<void>;
}

/*
 * MemoryKeyValueStore
 * Volatile KeyValueStore for tests and previews.
 */
export class MemoryKeyValueStore implements KeyValueStore
{
    readonly values : Map<string, string> = new Map();

    async getItem(key : string) : Promise<string | null>
    {
        return this.values.get(key) ?? null;
    }

    async setItem(key : string, value : string) : Promise<void>
    {
        this.values.set(key, value);
    }
}

const Keys =
{
    themeMode: 'theme_mode',
    dynamicColor: 'dynamic_color',
    accent: 'accent',
    defaultWeightUnit: 'default_weight_unit',
    showDescriptions: 'show_descriptions',
    autoStartRestTimer: 'auto_start_rest_timer',
    keepScreenOn: 'keep_screen_on',
    soundCues: 'sound_cues',
    hapticCues: 'haptic_cues',
    rememberAlternativeChoice: 'remember_alternative_choice',
    backgroundTimerAlerts: 'background_timer_alerts',
    barWeightPerSide: 'bar_weight_per_side',
    lastRestSeconds: 'last_rest_seconds',
    dateOverride: 'date_override'
} as const;

type BooleanSettingKey = 'dynamicColor' | 'showDescriptions' | 'autoStartRestTimer' | 'keepScreenOn' | 'soundCues' | 'hapticCues' | 'rememberAlternativeChoice' | 'backgroundTimerAlerts' | 'barWeightPerSide';

/*
 * SettingsRepository
 * Key-value backed preferences exposed as one observable snapshot so screens re-render on any change. Kept apart from the workout database so wiping or restoring data never resets preferences.
 */
export class SettingsRepository
{
    private readonly subject : ValueSubject<UserSettings>;
    private publishedDay : LocalDate = LocalDate.now();

    private constructor(private readonly store : KeyValueStore, initial : UserSettings)
    {
        this.subject = new ValueSubject(initial);
    }

    static async load(store : KeyValueStore) : Promise<SettingsRepository>
    {
        const read = (key : string) : Promise<string | null> => store.getItem(key);
        const readBoolean = async (key : string, fallback : boolean) : Promise<boolean> =>
        {
            const raw = await read(key);
            return raw == null ? fallback : raw === 'true';
        };
        const overrideRaw = (await read(Keys.dateOverride)) ?? '';
        const lastRestRaw = await read(Keys.lastRestSeconds);
        const lastRest = lastRestRaw == null ? 0 : Number.parseInt(lastRestRaw, 10);
        const settings = new UserSettings({
            themeMode: ThemeMode.fromKey(await read(Keys.themeMode)),
            dynamicColor: await readBoolean(Keys.dynamicColor, false),
            accent: AccentPalette.fromKey(await read(Keys.accent)),
            defaultWeightUnit: WeightUnit.fromKey(await read(Keys.defaultWeightUnit)),
            showDescriptions: await readBoolean(Keys.showDescriptions, true),
            autoStartRestTimer: await readBoolean(Keys.autoStartRestTimer, true),
            keepScreenOn: await readBoolean(Keys.keepScreenOn, true),
            soundCues: await readBoolean(Keys.soundCues, true),
            hapticCues: await readBoolean(Keys.hapticCues, true),
            rememberAlternativeChoice: await readBoolean(Keys.rememberAlternativeChoice, true),
            backgroundTimerAlerts: await readBoolean(Keys.backgroundTimerAlerts, true),
            barWeightPerSide: await readBoolean(Keys.barWeightPerSide, false),
            lastRestSeconds: Number.isFinite(lastRest) ? lastRest : 0,
            dateOverride: overrideRaw.trim().length === 0 ? null : LocalDate.tryParse(overrideRaw)
        });
        return new SettingsRepository(store, settings);
    }

    get settings() : Observable<UserSettings>
    {
        return this.subject;
    }

    current() : UserSettings
    {
        return this.subject.value;
    }

    setThemeMode(mode : ThemeMode) : Promise<void>
    {
        return this.edit({ themeMode: mode }, Keys.themeMode, mode.storageKey);
    }

    setDynamicColor(enabled : boolean) : Promise<void>
    {
        return this.editBoolean('dynamicColor', enabled);
    }

    setAccent(accent : AccentPalette) : Promise<void>
    {
        return this.edit({ accent }, Keys.accent, accent.storageKey);
    }

    setDefaultWeightUnit(unit : WeightUnit) : Promise<void>
    {
        return this.edit({ defaultWeightUnit: unit }, Keys.defaultWeightUnit, unit.storageKey);
    }

    setShowDescriptions(enabled : boolean) : Promise<void>
    {
        return this.editBoolean('showDescriptions', enabled);
    }

    setAutoStartRestTimer(enabled : boolean) : Promise<void>
    {
        return this.editBoolean('autoStartRestTimer', enabled);
    }

    setKeepScreenOn(enabled : boolean) : Promise<void>
    {
        return this.editBoolean('keepScreenOn', enabled);
    }

    setSoundCues(enabled : boolean) : Promise<void>
    {
        return this.editBoolean('soundCues', enabled);
    }

    setHapticCues(enabled : boolean) : Promise<void>
    {
        return this.editBoolean('hapticCues', enabled);
    }

    setRememberAlternativeChoice(enabled : boolean) : Promise<void>
    {
        return this.editBoolean('rememberAlternativeChoice', enabled);
    }

    setBackgroundTimerAlerts(enabled : boolean) : Promise<void>
    {
        return this.editBoolean('backgroundTimerAlerts', enabled);
    }

    setBarWeightPerSide(enabled : boolean) : Promise<void>
    {
        return this.editBoolean('barWeightPerSide', enabled);
    }

    setLastRestSeconds(seconds : number) : Promise<void>
    {
        const safe = Math.max(Math.trunc(seconds), 0);
        return this.edit({ lastRestSeconds: safe }, Keys.lastRestSeconds, String(safe));
    }

    setDateOverride(date : LocalDate | null) : Promise<void>
    {
        return this.edit({ dateOverride: date }, Keys.dateOverride, date?.toString() ?? '');
    }

    // Screens derive "today" from this snapshot, and nothing else publishes it again when midnight passes while the app stays open. Publishing it once the calendar day has changed moves every observer on to the new day. Returns whether the day had changed.
    refreshToday(today : LocalDate = LocalDate.now()) : boolean
    {
        if (today.equals(this.publishedDay))
        {
            return false;
        }
        this.publishedDay = today;
        this.subject.set(this.subject.value.copy({}));
        return true;
    }

    private editBoolean(field : BooleanSettingKey, enabled : boolean) : Promise<void>
    {
        return this.edit({ [field]: enabled }, Keys[field], String(enabled));
    }

    // Publishes the change immediately so the UI never waits on storage, then persists it. If storage refuses, the change is taken back and the failure passed on: what is on screen has to be what the next launch will read.
    private async edit(changes : Partial<UserSettingsFields>, key : string, value : string) : Promise<void>
    {
        const before = this.subject.value;
        this.subject.set(before.copy(changes));
        try
        {
            await this.store.setItem(key, value);
        }
        catch (error)
        {
            this.subject.set(withoutFailedEdit(this.subject.value, changes, before));
            throw error;
        }
    }
}

// Restores only the fields that still hold what the failed edit set, so a newer edit of the same setting is not undone with it.
function withoutFailedEdit(current : UserSettings, changes : Partial<UserSettingsFields>, before : UserSettings) : UserSettings
{
    const now : Record<string, unknown> = { ...current.fields() };
    const previous : Record<string, unknown> = { ...before.fields() };
    const restored : Record<string, unknown> = {};
    for (const [field, value] of Object.entries(changes))
    {
        if (Object.is(now[field], value))
        {
            restored[field] = previous[field];
        }
    }
    return current.copy(restored as Partial<UserSettingsFields>);
}
