import materialCommunityGlyphs from '@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/MaterialCommunityIcons.json';
import materialGlyphs from '@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/MaterialIcons.json';
import { AccentPalette, ThemeMode, UserSettings } from '../../../data/settings/SettingsRepository';
import { accentScheme, ColorRoles, dynamicScheme, heroContentColor, navigationBarColors, seedScheme } from '../AppPalette';
import { buildAppTheme, navigationTheme } from '../AppTheme';
import { blendArgb, contrastRatio, darken, desaturate, fromHex, fromHsl, lighten, relativeLuminance, shiftHue, toHex, toHsl, withAlpha } from '../ColorMath';
import { AppIcons, isMaterialIcon, materialName } from '../Icons';
import { TOP_LEVEL_DESTINATIONS } from '../../navigation/Routes';

// Generated with a JDK port of AndroidX ColorUtils (blendARGB, colorToHSL, HSLToColor) applied exactly as the original AppPalette does.
const JAVA_REFERENCE : Record<string, { light : string[]; dark : string[] }> = {"#9B6441":{"light":["#9B6441","#EFE6E0","#452D1D","#C8A996","#795E4C","#EEEAE7","#352921","#A78957","#F1EDE5","#4B3D27"],"dark":["#C19E89","#362316","#603E28","#EDE3DC","#BDACA1","#281F19","#3C2F26","#EDE8E5","#CAB89A","#32291A","#53442B","#F1EDE5"]},"#0F766E":{"light":["#0F766E","#D8E9E7","#063531","#7BB3AF","#225551","#E0E8E7","#0F2523","#2B7886","#DFEAEC","#13363C"],"dark":["#6AAAA5","#052926","#094944","#D3E6E4","#87A7A4","#0B1C1B","#112A28","#DEE7E6","#7FAEB6","#0C2428","#153C43","#DFEAEC"]},"#2563EB":{"light":["#2563EB","#DCE6FB","#102C69","#87A9F4","#4968AB","#E6EBF5","#202E4B","#3F4CED","#E2E4FC","#1C226A"],"dark":["#779EF2","#0C2252","#163D91","#D7E2FB","#9FB2DB","#182239","#243455","#E5EAF5","#8B93F4","#121647","#1F2676","#E2E4FC"]},"#7C3AED":{"light":["#7C3AED","#EADFFC","#371A6A","#B692F5","#7958B1","#EEE9F6","#35274E","#B051EF","#F3E4FC","#4F246B"],"dark":["#AD84F3","#2B1452","#4C2392","#E7DBFB","#BDA8DF","#281D3B","#3C2C58","#EDE7F6","#CF96F5","#341847","#582877","#F3E4FC"]},"#059669":{"light":["#059669","#D7EEE7","#02432F","#75C5AC","#226953","#E0EBE8","#0F2E25","#23A299","#DEF1EF","#0F4844"],"dark":["#64BDA2","#013424","#035D41","#D1ECE4","#87B3A5","#0B231B","#113429","#DEEAE6","#7BC7C1","#0A302D","#11514C","#DEF1EF"]},"#BE123C":{"light":["#BE123C","#F4D9DF","#55081B","#DB7C93","#873348","#F0E3E6","#3C161F","#C52E30","#F6DFDF","#581415"],"dark":["#D66C86","#420615","#750B25","#F3D4DB","#C5929E","#2D1118","#431924","#EFE1E4","#DC8182","#3B0D0E","#621718","#F6DFDF"]},"#475569":{"light":["#475569","#E1E3E7","#1F262F","#99A1AC","#474D57","#E6E7E8","#1F2226","#5D627B","#E6E7EB","#292C37"],"dark":["#8C95A2","#181D24","#2C3441","#DDE0E4","#9EA2A8","#17191D","#23262B","#E4E5E7","#9DA0AF","#1B1D24","#2E313D","#E6E7EB"]}};

describe('ColorMath', () =>
{
    it('round-trips hex colours', () =>
    {
        expect(toHex(fromHex('#9B6441'))).toBe('#9B6441');
        expect(toHex(0xFF0F766E)).toBe('#0F766E');
    });

    it('blends like AndroidX ColorUtils.blendARGB, truncating channels', () =>
    {
        expect(toHex(lighten(0xFF9B6441, 0.84))).toBe('#EFE6E0');
        expect(toHex(darken(0xFF9B6441, 0.55))).toBe('#452D1D');
        expect(toHex(blendArgb(0xFF000000, 0xFFFFFFFF, 0.5))).toBe('#7F7F7F');
    });

    it('converts to and from HSL like AndroidX ColorUtils', () =>
    {
        const [hue, saturation, lightness] = toHsl(0xFF9B6441);
        expect(hue).toBeCloseTo(23.33, 1);
        expect(saturation).toBeCloseTo(0.4091, 3);
        expect(lightness).toBeCloseTo(0.4314, 3);
        expect(toHex(fromHsl([hue, saturation, lightness]))).toBe('#9B6441');
        expect(toHex(fromHsl([0, 1, 0.5]))).toBe('#FF0000');
        expect(toHex(fromHsl([120, 1, 0.5]))).toBe('#00FF00');
        expect(toHex(fromHsl([240, 1, 0.5]))).toBe('#0000FF');
        expect(toHex(fromHsl([359.9, 1, 0.5]))).toBe('#FF0000');
    });

    it('desaturates and shifts hue without touching lightness', () =>
    {
        expect(toHsl(desaturate(0xFF9B6441, 1))[1]).toBe(0);
        const shifted = toHsl(shiftHue(0xFFFF0000, 120));
        expect(shifted[0]).toBeCloseTo(120, 0);
    });

    it('formats translucent colours for styles', () =>
    {
        expect(withAlpha('#FFFFFF', 0.12)).toBe('rgba(255, 255, 255, 0.12)');
    });
});

// Neutral roles that make up the app's base; they must carry the silver tint, never the retired bronze one.
const NEUTRAL_ROLES : readonly (keyof ColorRoles)[] = [
    'background', 'onBackground', 'surface', 'onSurface', 'surfaceVariant', 'onSurfaceVariant', 'inverseSurface', 'inverseOnSurface',
    'outline', 'outlineVariant', 'surfaceBright', 'surfaceDim', 'surfaceContainerLowest', 'surfaceContainerLow', 'surfaceContainer',
    'surfaceContainerHigh', 'surfaceContainerHighest'
];

function worstHeroContrast(roles : ColorRoles, foreground : string) : number
{
    return Math.min(contrastRatio(foreground, roles.primary), contrastRatio(foreground, roles.tertiary));
}

describe('AppPalette', () =>
{
    it('makes silver the first and default accent and retires bronze', () =>
    {
        expect(AccentPalette.entries[0]).toBe(AccentPalette.SILVER);
        expect(AccentPalette.SILVER.storageKey).toBe('silver');
        expect(AccentPalette.SILVER.displayName).toBe('Silver');
        expect(new UserSettings().accent).toBe(AccentPalette.SILVER);
        expect(AccentPalette.entries.map((accent) => accent.storageKey)).not.toContain('bronze');
        expect(AccentPalette.fromKey('bronze')).toBe(AccentPalette.SILVER);
        expect(AccentPalette.fromKey(null)).toBe(AccentPalette.SILVER);
        expect(AccentPalette.fromKey('teal')).toBe(AccentPalette.TEAL);
    });

    it('builds the silver light scheme: steel buttons, silver containers, silver neutrals', () =>
    {
        const scheme = accentScheme(AccentPalette.SILVER, false);
        expect(scheme.primary).toBe('#6C757E');
        expect(scheme.onPrimary).toBe('#FFFFFF');
        expect(scheme.primaryContainer).toBe(toHex(lighten(0xFF6C757E, 0.84)));
        expect(scheme.background).toBe('#F6F7F9');
        expect(scheme.surface).toBe('#F6F7F9');
        expect(scheme.onSurface).toBe('#181A1D');
        expect(scheme.surfaceContainer).toBe('#E8EAED');
        expect(scheme.surfaceContainerLowest).toBe('#FFFFFF');
    });

    it('brightens silver for dark mode over near-black silver neutrals', () =>
    {
        const scheme = accentScheme(AccentPalette.SILVER, true);
        expect(scheme.primary).toBe('#A3A9AF');
        expect(scheme.inversePrimary).toBe('#6C757E');
        expect(scheme.background).toBe('#121315');
        expect(scheme.onSurface).toBe('#E1E5E9');
        expect(toHsl(fromHex(scheme.primary))[2]).toBeGreaterThan(0.6);
    });

    it('tints every neutral cool and nearly grey, with no warm cast left', () =>
    {
        for (const dark of [false, true])
        {
            const scheme = accentScheme(AccentPalette.TEAL, dark);
            for (const role of NEUTRAL_ROLES)
            {
                const color = fromHex(scheme[role]);
                const [hue, saturation] = toHsl(color);
                const red = Math.floor(color / 0x10000) % 256;
                const blue = color % 256;
                expect({ role, dark, coolOrGrey: blue >= red }).toEqual({ role, dark, coolOrGrey: true });
                expect({ role, dark, nearlyGrey: saturation <= 0.3 }).toEqual({ role, dark, nearlyGrey: true });
                if (saturation > 0)
                {
                    expect({ role, dark, silverHue: hue >= 200 && hue <= 225 }).toEqual({ role, dark, silverHue: true });
                }
            }
        }
    });

    it('lightens the accent for dark mode', () =>
    {
        const scheme = accentScheme(AccentPalette.TEAL, true);
        expect(scheme.inversePrimary).toBe('#0F766E');
        expect(scheme.background).toBe('#121315');
        expect(scheme.primary).not.toBe('#0F766E');
    });

    it('derives accents with the original AndroidX float arithmetic', () =>
    {
        for (const accent of AccentPalette.entries.filter((entry) => entry !== AccentPalette.SILVER))
        {
            expect({ accent: accent.storageKey, hasReference: JAVA_REFERENCE[toHex(accent.seedArgb)] != null }).toEqual({ accent: accent.storageKey, hasReference: true });
        }
        // The retired bronze seed stays in the reference set so the shared derivation is still checked against Java's output.
        for (const [seed, expected] of Object.entries(JAVA_REFERENCE))
        {
            const light = seedScheme(fromHex(seed), false);
            const dark = seedScheme(fromHex(seed), true);
            expect([light.primary, light.primaryContainer, light.onPrimaryContainer, light.inversePrimary, light.secondary, light.secondaryContainer, light.onSecondaryContainer, light.tertiary, light.tertiaryContainer, light.onTertiaryContainer]).toEqual(expected.light);
            expect([dark.primary, dark.onPrimary, dark.primaryContainer, dark.onPrimaryContainer, dark.secondary, dark.onSecondary, dark.secondaryContainer, dark.onSecondaryContainer, dark.tertiary, dark.onTertiary, dark.tertiaryContainer, dark.onTertiaryContainer]).toEqual(expected.dark);
        }
    });

    it('builds every accent in both modes with valid hex colours', () =>
    {
        for (const accent of AccentPalette.entries)
        {
            for (const dark of [false, true])
            {
                const scheme = accentScheme(accent, dark);
                for (const value of Object.values(scheme))
                {
                    expect(value).toMatch(/^#[0-9A-F]{6}$/);
                }
            }
        }
    });

    it('keeps text readable on the silver neutrals for every accent and mode', () =>
    {
        for (const accent of AccentPalette.entries)
        {
            for (const dark of [false, true])
            {
                const scheme = accentScheme(accent, dark);
                const label = `${accent.storageKey}-${dark ? 'dark' : 'light'}`;
                const ratios = {
                    label,
                    body: contrastRatio(scheme.onSurface, scheme.surface) >= 7,
                    secondaryText: contrastRatio(scheme.onSurfaceVariant, scheme.surface) >= 4.5,
                    secondaryOnContainer: contrastRatio(scheme.onSurfaceVariant, scheme.surfaceContainerHighest) >= 4.5,
                    outline: contrastRatio(scheme.outline, scheme.surface) >= 3,
                    accentIcons: contrastRatio(scheme.primary, scheme.surface) >= 3,
                    buttonLabels: contrastRatio(scheme.onPrimary, scheme.primary) >= 3,
                    chips: contrastRatio(scheme.onPrimaryContainer, scheme.primaryContainer) >= 4.5,
                    navIndicator: contrastRatio(scheme.onSecondaryContainer, scheme.secondaryContainer) >= 4.5,
                    inverse: contrastRatio(scheme.inverseOnSurface, scheme.inverseSurface) >= 7
                };
                expect(ratios).toEqual({ label, body: true, secondaryText: true, secondaryOnContainer: true, outline: true, accentIcons: true, buttonLabels: true, chips: true, navIndicator: true, inverse: true });
            }
        }
    });

    it('gives silver button labels full AA contrast in both modes', () =>
    {
        for (const dark of [false, true])
        {
            const scheme = accentScheme(AccentPalette.SILVER, dark);
            expect(contrastRatio(scheme.onPrimary, scheme.primary)).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(scheme.onSecondaryContainer, scheme.secondaryContainer)).toBeGreaterThanOrEqual(4.5);
        }
    });

    it('maps wallpaper palettes and rejects incomplete ones', () =>
    {
        const shades = [0, 10, 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
        const ramp = (base : number) : Record<string, string> => Object.fromEntries(shades.map((shade) => [String(shade), toHex(darken(lighten(base, 1 - shade / 1000), 0))]));
        const palette = { accent1: ramp(0xFF3366CC), accent2: ramp(0xFF557799), accent3: ramp(0xFF995577), neutral1: ramp(0xFF777777), neutral2: ramp(0xFF887766) };
        const light = dynamicScheme(palette, false);
        expect(light?.primary).toBe(palette.accent1['600']);
        expect(light?.surfaceContainerLowest).toBe(palette.neutral1['0']);
        const dark = dynamicScheme(palette, true);
        expect(dark?.primary).toBe(palette.accent1['200']);
        expect(dynamicScheme({ ...palette, accent1: {} }, false)).toBeNull();
    });
});

describe('Hero content colour', () =>
{
    it('stays white on every light gradient', () =>
    {
        for (const accent of AccentPalette.entries)
        {
            expect({ accent: accent.storageKey, hero: heroContentColor(accentScheme(accent, false), false) }).toEqual({ accent: accent.storageKey, hero: '#FFFFFF' });
        }
    });

    it('switches to the dark accent ink on the bright silver dark-mode gradient', () =>
    {
        const scheme = accentScheme(AccentPalette.SILVER, true);
        const hero = heroContentColor(scheme, true);
        expect(hero).toBe(scheme.onPrimary);
        expect(contrastRatio('#FFFFFF', scheme.primary)).toBeLessThan(3);
        expect(worstHeroContrast(scheme, hero)).toBeGreaterThanOrEqual(4.5);
    });

    it('reads at 3:1 or better on both gradient stops for every accent and mode', () =>
    {
        for (const accent of AccentPalette.entries)
        {
            for (const dark of [false, true])
            {
                const scheme = accentScheme(accent, dark);
                const label = `${accent.storageKey}-${dark ? 'dark' : 'light'}`;
                expect({ label, readable: worstHeroContrast(scheme, heroContentColor(scheme, dark)) >= 3 }).toEqual({ label, readable: true });
            }
        }
    });

    it('keeps white when neither candidate improves on it', () =>
    {
        const scheme = { ...accentScheme(AccentPalette.SILVER, true), primary: '#808080', tertiary: '#808080', onPrimary: '#7A7A7A' };
        expect(heroContentColor(scheme, true)).toBe('#FFFFFF');
    });
});

describe('Navigation bar colours', () =>
{
    it('makes the active pill visible and the selected label the strongest on the bar for every accent and mode', () =>
    {
        for (const accent of AccentPalette.entries)
        {
            for (const dark of [false, true])
            {
                const scheme = accentScheme(accent, dark);
                const nav = navigationBarColors(scheme);
                const label = `${accent.storageKey}-${dark ? 'dark' : 'light'}`;
                const checks = {
                    label,
                    barIsContainer: nav.container === scheme.surfaceContainer,
                    pillVisible: contrastRatio(nav.indicator, nav.container) >= 1.2,
                    iconOnPill: contrastRatio(scheme.onSecondaryContainer, nav.indicator) >= 4.5,
                    selectedLabelStronger: contrastRatio(nav.selectedLabel, nav.container) >= contrastRatio(scheme.onSurfaceVariant, nav.container)
                };
                expect(checks).toEqual({ label, barIsContainer: true, pillVisible: true, iconOnPill: true, selectedLabelStronger: true });
            }
        }
    });

    it('darkens the silver pill and label in light mode, where silver would vanish into the bar', () =>
    {
        const scheme = accentScheme(AccentPalette.SILVER, false);
        const nav = navigationBarColors(scheme);
        expect(contrastRatio(scheme.secondaryContainer, scheme.surfaceContainer)).toBeLessThan(1.2);
        expect(nav.indicator).not.toBe(scheme.secondaryContainer);
        expect(nav.selectedLabel).toBe(scheme.onSecondaryContainer);
    });

    it('keeps the accent-tinted secondary label where it already stands out', () =>
    {
        const teal = accentScheme(AccentPalette.TEAL, false);
        expect(navigationBarColors(teal).selectedLabel).toBe(teal.secondary);
        const darkSilver = accentScheme(AccentPalette.SILVER, true);
        expect(navigationBarColors(darkSilver).indicator).toBe(darkSilver.secondaryContainer);
    });
});

describe('ColorMath contrast', () =>
{
    it('computes WCAG contrast ratios', () =>
    {
        expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
        expect(contrastRatio('#FFFFFF', '#FFFFFF')).toBeCloseTo(1, 5);
        expect(contrastRatio('#777777', '#FFFFFF')).toBeCloseTo(4.48, 2);
        expect(contrastRatio('#FFFFFF', '#6C757E')).toBeCloseTo(contrastRatio('#6C757E', '#FFFFFF'), 10);
        expect(relativeLuminance(0xFFFFFFFF)).toBeCloseTo(1, 5);
        expect(relativeLuminance(0xFF000000)).toBe(0);
    });
});

describe('AppTheme', () =>
{
    it('builds the default theme from silver in light mode', () =>
    {
        const theme = buildAppTheme(new UserSettings(), false, null);
        expect(theme.dark).toBe(false);
        expect(theme.colors.primary).toBe('#6C757E');
        expect(theme.colors.background).toBe('#F6F7F9');
        expect(theme.colors.elevation.level2).toBe('#E8EAED');
        expect(theme.onHero).toBe('#FFFFFF');
    });

    it('follows the system or forced theme mode', () =>
    {
        const system = new UserSettings({ themeMode: ThemeMode.SYSTEM });
        expect(buildAppTheme(system, true, null).colors.background).toBe('#121315');
        expect(buildAppTheme(system, false, null).colors.background).toBe('#F6F7F9');
        expect(buildAppTheme(new UserSettings({ themeMode: ThemeMode.LIGHT }), true, null).dark).toBe(false);
        const dark = buildAppTheme(new UserSettings({ themeMode: ThemeMode.DARK }), false, null);
        expect(dark.dark).toBe(true);
        expect(dark.colors.primary).toBe('#A3A9AF');
        expect(dark.onHero).toBe(dark.colors.onPrimary);
    });

    it('applies a chosen accent and lets dynamic colour override it only when enabled', () =>
    {
        const shades = [0, 10, 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
        const ramp = (base : number) : Record<string, string> => Object.fromEntries(shades.map((shade) => [String(shade), toHex(lighten(base, 1 - shade / 1000))]));
        const palette = { accent1: ramp(0xFF3366CC), accent2: ramp(0xFF557799), accent3: ramp(0xFF995577), neutral1: ramp(0xFF777777), neutral2: ramp(0xFF887766) };
        const teal = new UserSettings({ accent: AccentPalette.TEAL });
        expect(buildAppTheme(teal, false, palette).colors.primary).toBe('#0F766E');
        expect(buildAppTheme(new UserSettings({ accent: AccentPalette.TEAL, dynamicColor: true }), false, palette).colors.primary).toBe(palette.accent1['600']);
        expect(buildAppTheme(new UserSettings({ dynamicColor: true }), false, null).colors.primary).toBe('#6C757E');
    });

    it('feeds the silver colours to the navigation theme', () =>
    {
        const theme = buildAppTheme(new UserSettings(), false, null);
        const navigation = navigationTheme(theme);
        expect(navigation.colors.primary).toBe('#6C757E');
        expect(navigation.colors.background).toBe('#F6F7F9');
        expect(navigation.colors.border).toBe('#D0D4D9');
    });
});

describe('Icons', () =>
{
    it('only names glyphs that exist in their fonts', () =>
    {
        const names = [...Object.values(AppIcons), ...TOP_LEVEL_DESTINATIONS.flatMap((destination) => [destination.icon, destination.selectedIcon])];
        for (const name of names)
        {
            const exists = isMaterialIcon(name) ? materialName(name) in materialGlyphs : name in materialCommunityGlyphs;
            expect({ name, exists }).toEqual({ name, exists: true });
        }
    });
});
