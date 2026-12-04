/*
 * withNdkVersion
 * Config plugin that pins the Android NDK through gradle.properties. Expo's root project plugin only falls back to its default NDK when the root project has no ndkVersion property, so setting it here lets the build use an NDK that is already installed.
 */
const { withGradleProperties } = require('expo/config-plugins');

function withNdkVersion(config, { version })
{
    return withGradleProperties(config, (gradleConfig) =>
    {
        const properties = gradleConfig.modResults.filter((item) => !(item.type === 'property' && item.key === 'ndkVersion'));
        properties.push({ type: 'property', key: 'ndkVersion', value: version });
        gradleConfig.modResults = properties;
        return gradleConfig;
    });
}

module.exports = withNdkVersion;
