import { AccentPalette } from '../../data/settings/SettingsRepository';
import { DynamicPaletteMap } from '../../native/IronTrekNative';
import { Argb, blendArgb, contrastRatio, darken, desaturate, fromHex, lighten, shiftHue, toHex } from './ColorMath';

/*
 * ColorRoles
 * Every Material 3 colour role the app uses, including the surface-container tones that React Native Paper does not model.
 */
export interface ColorRoles
{
    primary : string;
    onPrimary : string;
    primaryContainer : string;
    onPrimaryContainer : string;
    inversePrimary : string;
    secondary : string;
    onSecondary : string;
    secondaryContainer : string;
    onSecondaryContainer : string;
    tertiary : string;
    onTertiary : string;
    tertiaryContainer : string;
    onTertiaryContainer : string;
    error : string;
    onError : string;
    errorContainer : string;
    onErrorContainer : string;
    background : string;
    onBackground : string;
    surface : string;
    onSurface : string;
    surfaceVariant : string;
    onSurfaceVariant : string;
    surfaceTint : string;
    inverseSurface : string;
    inverseOnSurface : string;
    outline : string;
    outlineVariant : string;
    scrim : string;
    surfaceBright : string;
    surfaceDim : string;
    surfaceContainerLowest : string;
    surfaceContainerLow : string;
    surfaceContainer : string;
    surfaceContainerHigh : string;
    surfaceContainerHighest : string;
}

/*
 * StatusColors
 * Semantic colours for workout outcomes that sit outside the Material roles. Tuned separately for light and dark so badges keep contrast in both. Each status has a colour for dots and tints, a container, and an "on container" ink for text drawn on that container: the status colour itself is too faint there for small text (3:1 for the light warning), while the inks stay above 4.5:1.
 */
export interface StatusColors
{
    success : string;
    onSuccessContainer : string;
    successContainer : string;
    warning : string;
    onWarningContainer : string;
    warningContainer : string;
    danger : string;
    onDangerContainer : string;
    dangerContainer : string;
    info : string;
    onInfoContainer : string;
    infoContainer : string;
}

export const LIGHT_STATUS : StatusColors = {
    success: '#2E7D32',
    onSuccessContainer: '#1B5E20',
    successContainer: '#DDEFDD',
    warning: '#D9641A',
    onWarningContainer: '#8F3E00',
    warningContainer: '#FFE5CF',
    danger: '#C62828',
    onDangerContainer: '#9B1C1C',
    dangerContainer: '#FFDAD6',
    info: '#1565C0',
    onInfoContainer: '#0D47A1',
    infoContainer: '#DCE9FB'
};

export const DARK_STATUS : StatusColors = {
    success: '#81C784',
    onSuccessContainer: '#C8E6C9',
    successContainer: '#1E3A22',
    warning: '#FFB74D',
    onWarningContainer: '#FFCC80',
    warningContainer: '#4A2E12',
    danger: '#EF9A9A',
    onDangerContainer: '#FFCDD2',
    dangerContainer: '#5C1F1F',
    info: '#90CAF9',
    onInfoContainer: '#BBDEFB',
    infoContainer: '#1C3350'
};

const WHITE : Argb = 0xFFFFFFFF;
const BLACK_HEX : string = '#000000';

// Tertiary stays in the accent's own hue family (slightly lighter and warmer) so hero gradients read as one colour rather than drifting into green.
function tertiaryFor(seed : Argb) : Argb
{
    return shiftHue(lighten(seed, 0.12), 14);
}

/*
 * AppPalette
 * Builds colour schemes from an accent seed on top of a fixed silver-neutral base. The neutrals stay silver-tinted regardless of accent so the app keeps its identity even when the user picks a warm colour. They sit at the same lightness as the original's warm neutrals, so text contrast is unchanged.
 */
export function accentScheme(accent : AccentPalette, dark : boolean) : ColorRoles
{
    return seedScheme(accent.seedArgb, dark);
}

export function seedScheme(seed : Argb, dark : boolean) : ColorRoles
{
    return dark ? darkScheme(seed) : lightScheme(seed);
}

const WHITE_HEX : string = '#FFFFFF';

// WCAG's minimum for large text and icons; hero content is mostly headlines, figures and icons.
const HERO_MIN_CONTRAST : number = 3;

/*
 * heroContentColor
 * Foreground for the primary-to-tertiary hero gradient. White is kept wherever it reads (the light schemes); on the lighter dark-mode gradients, such as bright silver, it falls back to the scheme's dark accent ink.
 */
export function heroContentColor(roles : ColorRoles, dark : boolean) : string
{
    const stops = [roles.primary, roles.tertiary];
    const worstContrast = (foreground : string) : number => Math.min(...stops.map((stop) => contrastRatio(foreground, stop)));
    const whiteContrast = worstContrast(WHITE_HEX);
    if (whiteContrast >= HERO_MIN_CONTRAST)
    {
        return WHITE_HEX;
    }
    const ink = dark ? roles.onPrimary : roles.onPrimaryContainer;
    return worstContrast(ink) > whiteContrast ? ink : WHITE_HEX;
}

function lightScheme(seed : Argb) : ColorRoles
{
    const secondarySeed = desaturate(seed, 0.45);
    const tertiarySeed = tertiaryFor(seed);
    return {
        primary: toHex(seed),
        onPrimary: toHex(WHITE),
        primaryContainer: toHex(lighten(seed, 0.84)),
        onPrimaryContainer: toHex(darken(seed, 0.55)),
        inversePrimary: toHex(lighten(seed, 0.45)),
        secondary: toHex(darken(secondarySeed, 0.1)),
        onSecondary: toHex(WHITE),
        secondaryContainer: toHex(lighten(secondarySeed, 0.86)),
        onSecondaryContainer: toHex(darken(secondarySeed, 0.6)),
        tertiary: toHex(tertiarySeed),
        onTertiary: toHex(WHITE),
        tertiaryContainer: toHex(lighten(tertiarySeed, 0.85)),
        onTertiaryContainer: toHex(darken(tertiarySeed, 0.55)),
        error: '#BA1A1A',
        onError: '#FFFFFF',
        errorContainer: '#FFDAD6',
        onErrorContainer: '#410002',
        background: '#F6F7F9',
        onBackground: '#181A1D',
        surface: '#F6F7F9',
        onSurface: '#181A1D',
        surfaceVariant: '#E0E3E7',
        onSurfaceVariant: '#4D5156',
        surfaceTint: toHex(seed),
        inverseSurface: '#2C2E31',
        inverseOnSurface: '#ECEFF3',
        outline: '#7B8086',
        outlineVariant: '#D0D4D9',
        scrim: BLACK_HEX,
        surfaceBright: '#F6F7F9',
        surfaceDim: '#D2D5D8',
        surfaceContainerLowest: '#FFFFFF',
        surfaceContainerLow: '#EEF0F3',
        surfaceContainer: '#E8EAED',
        surfaceContainerHigh: '#E0E3E7',
        surfaceContainerHighest: '#D9DCE0'
    };
}

function darkScheme(seed : Argb) : ColorRoles
{
    const secondarySeed = desaturate(seed, 0.45);
    const tertiarySeed = tertiaryFor(seed);
    return {
        primary: toHex(lighten(seed, 0.38)),
        onPrimary: toHex(darken(seed, 0.65)),
        primaryContainer: toHex(darken(seed, 0.38)),
        onPrimaryContainer: toHex(lighten(seed, 0.82)),
        inversePrimary: toHex(seed),
        secondary: toHex(lighten(secondarySeed, 0.45)),
        onSecondary: toHex(darken(secondarySeed, 0.7)),
        secondaryContainer: toHex(darken(secondarySeed, 0.55)),
        onSecondaryContainer: toHex(lighten(secondarySeed, 0.85)),
        tertiary: toHex(lighten(tertiarySeed, 0.4)),
        onTertiary: toHex(darken(tertiarySeed, 0.7)),
        tertiaryContainer: toHex(darken(tertiarySeed, 0.5)),
        onTertiaryContainer: toHex(lighten(tertiarySeed, 0.85)),
        error: '#FFB4AB',
        onError: '#690005',
        errorContainer: '#93000A',
        onErrorContainer: '#FFDAD6',
        background: '#121315',
        onBackground: '#E1E5E9',
        surface: '#121315',
        onSurface: '#E1E5E9',
        surfaceVariant: '#25272A',
        onSurfaceVariant: '#BABFC4',
        surfaceTint: toHex(lighten(seed, 0.38)),
        inverseSurface: '#E1E5E9',
        inverseOnSurface: '#2C2E31',
        outline: '#80868D',
        outlineVariant: '#3E4145',
        scrim: BLACK_HEX,
        surfaceBright: '#34373A',
        surfaceDim: '#121315',
        surfaceContainerLowest: '#0D0E0F',
        surfaceContainerLow: '#181A1D',
        surfaceContainer: '#1C1E21',
        surfaceContainerHigh: '#25272A',
        surfaceContainerHighest: '#2E3135'
    };
}

/*
 * NavigationBarColors
 * Colours for the bottom tab bar: its container, the active pill, and the label of the selected tab.
 */
export interface NavigationBarColors
{
    container : string;
    indicator : string;
    selectedLabel : string;
}

// Enough separation for the active pill to read as a shape on the bar; light schemes otherwise put a near-white pill on a near-white bar.
const NAV_INDICATOR_MIN_CONTRAST : number = 1.2;
const NAV_INDICATOR_STEP : number = 0.05;
const NAV_INDICATOR_MAX_BLEND : number = 0.6;

/*
 * navigationBarColors
 * The pill is the scheme's secondary container, deepened toward secondary until it stands out from the bar. The selected label keeps the accent's secondary tint unless that would read weaker than the unselected labels (as the grey silver secondary does), in which case it takes the stronger on-secondary-container ink.
 */
export function navigationBarColors(roles : ColorRoles) : NavigationBarColors
{
    const container = roles.surfaceContainer;
    let indicator = roles.secondaryContainer;
    for (let blend = NAV_INDICATOR_STEP; contrastRatio(indicator, container) < NAV_INDICATOR_MIN_CONTRAST && blend <= NAV_INDICATOR_MAX_BLEND; blend += NAV_INDICATOR_STEP)
    {
        indicator = toHex(blendArgb(fromHex(roles.secondaryContainer), fromHex(roles.secondary), blend));
    }
    const secondaryReadsWeaker = contrastRatio(roles.secondary, container) < contrastRatio(roles.onSurfaceVariant, container);
    return { container, indicator, selectedLabel: secondaryReadsWeaker ? roles.onSecondaryContainer : roles.secondary };
}

/*
 * DynamicScheme
 * Material You colours from the wallpaper-derived system palettes (Android 12+). Shades follow the Material 3 tonal mapping; tones between published shades are interpolated.
 */
export function dynamicScheme(palette : DynamicPaletteMap, dark : boolean) : ColorRoles | null
{
    const shade = (name : keyof DynamicPaletteMap, level : number) : Argb | null =>
    {
        const value = palette[name]?.[String(level)];
        return value ? fromHex(value) : null;
    };
    const required : (keyof DynamicPaletteMap)[] = ['accent1', 'accent2', 'accent3', 'neutral1', 'neutral2'];
    if (required.some((name) => shade(name, 500) == null))
    {
        return null;
    }
    const tone = (name : keyof DynamicPaletteMap, level : number) : Argb => shade(name, level) ?? 0xFF808080;
    const between = (name : keyof DynamicPaletteMap, from : number, to : number, ratio : number) : string => toHex(blendArgb(tone(name, from), tone(name, to), ratio));
    const hex = (name : keyof DynamicPaletteMap, level : number) : string => toHex(tone(name, level));
    const accentRoles = (name : keyof DynamicPaletteMap) : [string, string, string, string] => dark
        ? [hex(name, 200), hex(name, 800), hex(name, 700), hex(name, 100)]
        : [hex(name, 600), hex(name, 0), hex(name, 100), hex(name, 900)];
    const [primary, onPrimary, primaryContainer, onPrimaryContainer] = accentRoles('accent1');
    const [secondary, onSecondary, secondaryContainer, onSecondaryContainer] = accentRoles('accent2');
    const [tertiary, onTertiary, tertiaryContainer, onTertiaryContainer] = accentRoles('accent3');
    const shared = {
        primary, onPrimary, primaryContainer, onPrimaryContainer,
        secondary, onSecondary, secondaryContainer, onSecondaryContainer,
        tertiary, onTertiary, tertiaryContainer, onTertiaryContainer,
        surfaceTint: primary,
        scrim: BLACK_HEX
    };
    if (dark)
    {
        const surface = between('neutral1', 900, 1000, 0.4);
        return {
            ...shared,
            inversePrimary: hex('accent1', 600),
            error: '#FFB4AB',
            onError: '#690005',
            errorContainer: '#93000A',
            onErrorContainer: '#FFDAD6',
            background: surface,
            onBackground: hex('neutral1', 100),
            surface,
            onSurface: hex('neutral1', 100),
            surfaceVariant: hex('neutral2', 700),
            onSurfaceVariant: hex('neutral2', 200),
            inverseSurface: hex('neutral1', 100),
            inverseOnSurface: hex('neutral1', 800),
            outline: hex('neutral2', 400),
            outlineVariant: hex('neutral2', 700),
            surfaceBright: between('neutral1', 800, 700, 0.4),
            surfaceDim: surface,
            surfaceContainerLowest: between('neutral1', 900, 1000, 0.6),
            surfaceContainerLow: hex('neutral1', 900),
            surfaceContainer: between('neutral1', 900, 800, 0.2),
            surfaceContainerHigh: between('neutral1', 900, 800, 0.7),
            surfaceContainerHighest: between('neutral1', 800, 700, 0.2)
        };
    }
    return {
        ...shared,
        inversePrimary: hex('accent1', 200),
        error: '#BA1A1A',
        onError: '#FFFFFF',
        errorContainer: '#FFDAD6',
        onErrorContainer: '#410002',
        background: hex('neutral1', 10),
        onBackground: hex('neutral1', 900),
        surface: hex('neutral1', 10),
        onSurface: hex('neutral1', 900),
        surfaceVariant: hex('neutral2', 100),
        onSurfaceVariant: hex('neutral2', 700),
        inverseSurface: hex('neutral1', 800),
        inverseOnSurface: hex('neutral1', 50),
        outline: hex('neutral2', 500),
        outlineVariant: hex('neutral2', 200),
        surfaceBright: hex('neutral1', 10),
        surfaceDim: between('neutral1', 100, 200, 0.3),
        surfaceContainerLowest: hex('neutral1', 0),
        surfaceContainerLow: between('neutral1', 10, 50, 0.75),
        surfaceContainer: between('neutral1', 50, 100, 0.2),
        surfaceContainerHigh: between('neutral1', 50, 100, 0.6),
        surfaceContainerHighest: hex('neutral1', 100)
    };
}
