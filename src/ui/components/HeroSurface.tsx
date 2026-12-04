import React, { ReactNode, useId } from 'react';
import { StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useAppTheme } from '../theme/AppTheme';

// Foreground for content placed on a HeroSurface; white in light mode, a dark accent ink where the dark-mode gradient is too light for white.
export function useOnHero() : string
{
    return useAppTheme().onHero;
}

/*
 * HeroSurface
 * Large rounded card painted with the primary-to-tertiary diagonal gradient used for the day's headline content.
 */
export function HeroSurface({ children, style, testID } : { children : ReactNode; style? : StyleProp<ViewStyle>; testID? : string }) : React.JSX.Element
{
    const theme = useAppTheme();
    const gradientId = `hero${useId().replace(/:/g, '')}`;
    return (
        <View style={[styles.frame, { borderRadius: theme.shapes.large }, style]} testID={testID}>
            <Svg style={StyleSheet.absoluteFill} width="100%" height="100%">
                <Defs>
                    <LinearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
                        <Stop offset="0" stopColor={theme.colors.primary} />
                        <Stop offset="1" stopColor={theme.colors.tertiary} />
                    </LinearGradient>
                </Defs>
                <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradientId})`} />
            </Svg>
            <View style={styles.content}>{children}</View>
        </View>
    );
}

const styles = StyleSheet.create({
    frame: { overflow: 'hidden' },
    content: { padding: 20 }
});
