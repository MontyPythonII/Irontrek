/*
 * withNightWindowBackground
 * Config plugin that gives the activity window a night-mode background. expo-system-ui writes only one `activityBackground` colour (the light one from app.json), so in dark mode the window behind the splash screen and the first frame would flash light; this adds the dark value to values-night so Android picks it whenever the app runs in night mode.
 */
const { AndroidConfig, withAndroidColorsNight } = require('expo/config-plugins');

// Must match the colour name expo-system-ui assigns to android:windowBackground.
const WINDOW_BACKGROUND_COLOR = 'activityBackground';

function withNightWindowBackground(config, { color })
{
    return withAndroidColorsNight(config, (colorsConfig) =>
    {
        colorsConfig.modResults = AndroidConfig.Colors.assignColorValue(colorsConfig.modResults, { name: WINDOW_BACKGROUND_COLOR, value: color });
        return colorsConfig;
    });
}

module.exports = withNightWindowBackground;
