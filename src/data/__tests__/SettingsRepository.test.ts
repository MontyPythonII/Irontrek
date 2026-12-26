import { LocalDate } from '../../domain/model/LocalDate';
import { WeightUnit } from '../../domain/model/Units';
import { AccentPalette, MemoryKeyValueStore, SettingsRepository, ThemeMode, UserSettings } from '../settings/SettingsRepository';
import { firstValue } from '../../testSupport/TestDatabase';

describe('SettingsRepository', () =>
{
    it('starts on the silver accent with the documented defaults', async () =>
    {
        const settings = (await SettingsRepository.load(new MemoryKeyValueStore())).current();
        expect(settings.accent).toBe(AccentPalette.SILVER);
        expect(settings.themeMode).toBe(ThemeMode.SYSTEM);
        expect(settings.dynamicColor).toBe(false);
        expect(settings.showDescriptions).toBe(true);
        expect(settings.autoStartRestTimer).toBe(true);
        expect(settings.barWeightPerSide).toBe(false);
        expect(settings.lastRestSeconds).toBe(0);
        expect(settings.dateOverride).toBeNull();
    });

    it('moves anyone who had picked the retired bronze accent onto silver', async () =>
    {
        const store = new MemoryKeyValueStore();
        await store.setItem('accent', 'bronze');
        const settings = (await SettingsRepository.load(store)).current();
        expect(settings.accent).toBe(AccentPalette.SILVER);
    });

    it('persists the chosen accent and theme across a reload', async () =>
    {
        const store = new MemoryKeyValueStore();
        const repository = await SettingsRepository.load(store);
        await repository.setAccent(AccentPalette.ROSE);
        await repository.setThemeMode(ThemeMode.DARK);
        expect(store.values.get('accent')).toBe('rose');
        const reloaded = (await SettingsRepository.load(store)).current();
        expect(reloaded.accent).toBe(AccentPalette.ROSE);
        expect(reloaded.themeMode).toBe(ThemeMode.DARK);
        await repository.setAccent(AccentPalette.SILVER);
        expect(store.values.get('accent')).toBe('silver');
        expect((await SettingsRepository.load(store)).current().accent).toBe(AccentPalette.SILVER);
    });

    it('round-trips every accent through its storage key', async () =>
    {
        const store = new MemoryKeyValueStore();
        const repository = await SettingsRepository.load(store);
        for (const accent of AccentPalette.entries)
        {
            await repository.setAccent(accent);
            expect((await SettingsRepository.load(store)).current().accent).toBe(accent);
        }
        expect(new Set(AccentPalette.entries.map((accent) => accent.storageKey)).size).toBe(AccentPalette.entries.length);
        expect(new Set(AccentPalette.entries.map((accent) => accent.displayName)).size).toBe(AccentPalette.entries.length);
    });

    it('publishes changes to subscribers before storage finishes', async () =>
    {
        const repository = await SettingsRepository.load(new MemoryKeyValueStore());
        const seen : AccentPalette[] = [];
        const unsubscribe = repository.settings.subscribe((value) => seen.push(value.accent));
        const pending = repository.setAccent(AccentPalette.AZURE);
        expect(repository.current().accent).toBe(AccentPalette.AZURE);
        await pending;
        unsubscribe();
        expect(seen).toEqual([AccentPalette.SILVER, AccentPalette.AZURE]);
        expect((await firstValue(repository.settings)).accent).toBe(AccentPalette.AZURE);
    });

    it('persists the remaining preferences', async () =>
    {
        const store = new MemoryKeyValueStore();
        const repository = await SettingsRepository.load(store);
        await repository.setDynamicColor(true);
        await repository.setDefaultWeightUnit(WeightUnit.KG);
        await repository.setShowDescriptions(false);
        await repository.setBarWeightPerSide(true);
        await repository.setLastRestSeconds(-5);
        await repository.setDateOverride(LocalDate.of(2026, 10, 5));
        const reloaded = (await SettingsRepository.load(store)).current();
        expect(reloaded.dynamicColor).toBe(true);
        expect(reloaded.defaultWeightUnit).toBe(WeightUnit.KG);
        expect(reloaded.showDescriptions).toBe(false);
        expect(reloaded.barWeightPerSide).toBe(true);
        expect(reloaded.lastRestSeconds).toBe(0);
        expect(reloaded.dateOverride?.toString()).toBe('2026-10-05');
        await repository.setDateOverride(null);
        expect((await SettingsRepository.load(store)).current().dateOverride).toBeNull();
    });

    it('falls back on unknown stored values', async () =>
    {
        const store = new MemoryKeyValueStore();
        await store.setItem('theme_mode', 'sepia');
        await store.setItem('accent', 'gold');
        await store.setItem('last_rest_seconds', 'abc');
        const settings = (await SettingsRepository.load(store)).current();
        expect(settings.themeMode).toBe(ThemeMode.SYSTEM);
        expect(settings.accent).toBe(AccentPalette.SILVER);
        expect(settings.lastRestSeconds).toBe(0);
        expect(new UserSettings({ accent: AccentPalette.GRAPHITE }).copy({}).accent).toBe(AccentPalette.GRAPHITE);
    });

    // H1: screens read "today" from the snapshot, so it has to be published again once the calendar day changes.
    it('publishes the snapshot again only when the calendar day has changed', async () =>
    {
        const repository = await SettingsRepository.load(new MemoryKeyValueStore());
        const sunday = LocalDate.of(2026, 10, 4);
        repository.refreshToday(sunday);
        let published = 0;
        const unsubscribe = repository.settings.subscribe(() => published++);
        expect(published).toBe(1);
        expect(repository.refreshToday(sunday)).toBe(false);
        expect(published).toBe(1);
        expect(repository.refreshToday(sunday.plusDays(1))).toBe(true);
        expect(published).toBe(2);
        expect(repository.refreshToday(sunday.plusDays(1))).toBe(false);
        unsubscribe();
    });

    // X3: the value on screen has to be the one the next launch will read.
    it('takes a change back when storage refuses it', async () =>
    {
        const store = new MemoryKeyValueStore();
        const repository = await SettingsRepository.load(store);
        jest.spyOn(store, 'setItem').mockRejectedValueOnce(new Error('disk full'));
        const pending = repository.setShowDescriptions(false);
        expect(repository.current().showDescriptions).toBe(false);
        await expect(pending).rejects.toThrow('disk full');
        expect(repository.current().showDescriptions).toBe(true);
        expect(store.values.has('show_descriptions')).toBe(false);
    });

    it('keeps a newer change of the same setting when an older one fails late', async () =>
    {
        const store = new MemoryKeyValueStore();
        const repository = await SettingsRepository.load(store);
        let failFirst : (error : Error) => void = () => undefined;
        jest.spyOn(store, 'setItem').mockImplementationOnce(() => new Promise<void>((_resolve, reject) =>
        {
            failFirst = reject;
        }));
        const first = repository.setAccent(AccentPalette.ROSE);
        await repository.setAccent(AccentPalette.AZURE);
        failFirst(new Error('disk full'));
        await expect(first).rejects.toThrow('disk full');
        expect(repository.current().accent).toBe(AccentPalette.AZURE);
    });
});
