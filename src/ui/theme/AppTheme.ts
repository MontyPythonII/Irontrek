import { DarkTheme as NavigationDark, DefaultTheme as NavigationLight, Theme as NavigationTheme } from '@react-navigation/native';
import { configureFonts, MD3DarkTheme, MD3LightTheme, MD3Theme, useTheme } from 'react-native-paper';
import { ThemeMode, UserSettings } from '../../data/settings/SettingsRepository';
import { DynamicPaletteMap } from '../../native/IronTrekNative';
import { accentScheme, ColorRoles, DARK_STATUS, dynamicScheme, heroContentColor, LIGHT_STATUS, NavigationBarColors, navigationBarColors, StatusColors } from './AppPalette';
import { withAlpha } from './ColorMath';

/*
 * AppShapes
 * Corner radius scale: small for chips and inputs, medium for cards, large for hero surfaces and sheets.
 */
export interface AppShapes
{
    extraSmall : number;
    small : number;
    medium : number;
    large : number;
    extraLarge : number;
}

export const APP_SHAPES : AppShapes = { extraSmall: 6, small: 10, medium: 14, large: 20, extraLarge: 28 };

export type AppColors = MD3Theme['colors'] & ColorRoles;

/*
 * AppTheme
 * Paper's Material 3 theme extended with the surface-container roles, the semantic status colours, the hero foreground and the corner scale.
 */
export interface AppTheme extends MD3Theme
{
    colors : AppColors;
    status : StatusColors;
    shapes : AppShapes;
    // Text and icon colour on HeroSurface's primary-to-tertiary gradient.
    onHero : string;
    navigationBar : NavigationBarColors;
}

// Heavier headline and title weights so screen headers read as confident labels rather than body copy.
const APP_FONTS = configureFonts({
    config: {
        headlineMedium: { fontWeight: '700', letterSpacing: -0.3 },
        headlineSmall: { fontWeight: '700', letterSpacing: -0.2 },
        titleLarge: { fontWeight: '600' },
        titleMedium: { fontWeight: '600' },
        titleSmall: { fontWeight: '600' },
        labelLarge: { fontWeight: '600' },
        labelMedium: { fontWeight: '600', letterSpacing: 0.6 },
        labelSmall: { fontWeight: '600', letterSpacing: 0.8 }
    }
});

export function isDarkMode(mode : ThemeMode, systemDark : boolean) : boolean
{
    if (mode === ThemeMode.DARK)
    {
        return true;
    }
    if (mode === ThemeMode.LIGHT)
    {
        return false;
    }
    return systemDark;
}

// Dynamic colour wins when the user asked for it and the platform supplies a wallpaper palette; otherwise the chosen accent seeds the scheme.
export function buildAppTheme(settings : UserSettings, systemDark : boolean, palette : DynamicPaletteMap | null) : AppTheme
{
    const dark = isDarkMode(settings.themeMode, systemDark);
    const dynamic = settings.dynamicColor && palette != null ? dynamicScheme(palette, dark) : null;
    const roles = dynamic ?? accentScheme(settings.accent, dark);
    const base = dark ? MD3DarkTheme : MD3LightTheme;
    return {
        ...base,
        dark,
        fonts: APP_FONTS,
        colors: {
            ...base.colors,
            ...roles,
            shadow: '#000000',
            surfaceDisabled: withAlpha(roles.onSurface, 0.12),
            onSurfaceDisabled: withAlpha(roles.onSurface, 0.38),
            backdrop: withAlpha(roles.scrim, 0.32),
            // Paper paints dialogs, menus and the navigation bar from elevation tones; mapping them to the container roles keeps them on the silver neutrals like Compose does.
            elevation: {
                level0: 'transparent',
                level1: roles.surfaceContainerLow,
                level2: roles.surfaceContainer,
                level3: roles.surfaceContainerHigh,
                level4: roles.surfaceContainerHigh,
                level5: roles.surfaceContainerHighest
            }
        },
        status: dark ? DARK_STATUS : LIGHT_STATUS,
        shapes: APP_SHAPES,
        onHero: heroContentColor(roles, dark),
        navigationBar: navigationBarColors(roles)
    };
}

export function navigationTheme(theme : AppTheme) : NavigationTheme
{
    const base = theme.dark ? NavigationDark : NavigationLight;
    return {
        ...base,
        dark: theme.dark,
        colors: {
            ...base.colors,
            primary: theme.colors.primary,
            background: theme.colors.background,
            card: theme.colors.surface,
            text: theme.colors.onSurface,
            border: theme.colors.outlineVariant,
            notification: theme.colors.error
        }
    };
}

export function useAppTheme() : AppTheme
{
    return useTheme<AppTheme>();
}
