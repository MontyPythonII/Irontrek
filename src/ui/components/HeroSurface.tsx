import React, { ReactNode, useId, useState } from 'react';
import { LayoutChangeEvent, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useAppTheme } from '../theme/AppTheme';

/*
 * FrameSize
 * A hero card's measured size, which its gradient is drawn to.
 */
export interface FrameSize
{
    width : number;
    height : number;
}

// Foreground for content placed on a HeroSurface; white in light mode, a dark accent ink where the dark-mode gradient is too light for white.
export function useOnHero() : string
{
    return useAppTheme().onHero;
}

// Keeps the same object when a layout pass reports the size already held, so a pass that changed nothing does not redraw the card.
export function nextFrameSize(previous : FrameSize | null, width : number, height : number) : FrameSize
{
    return previous != null && previous.width === width && previous.height === height ? previous : { width, height };
}

/*
 * HeroSurface
 * Large rounded card painted with the primary-to-tertiary diagonal gradient used for the day's headline content.
 */
export function HeroSurface({ children, style, testID } : { children : ReactNode; style? : StyleProp<ViewStyle>; testID? : string }) : React.JSX.Element
{
    const theme = useAppTheme();
    const gradientId = `hero${useId().replace(/:/g, '')}`;
    const [size, setSize] = useState<FrameSize | null>(null);
    const onLayout = (event : LayoutChangeEvent) : void =>
    {
        const { width, height } = event.nativeEvent.layout;
        setSize((previous) => nextFrameSize(previous, width, height));
    };
    // The gradient is drawn at the card's measured size. Sized by percentage it kept the size it was first drawn at, so a card that grew afterwards (the status line a finished workout adds) was left unpainted at the bottom with its text on the bare page. The plain primary fill covers the one frame before the card has been measured.
    return (
        <View style={[styles.frame, { borderRadius: theme.shapes.large, backgroundColor: theme.colors.primary }, style]} onLayout={onLayout} testID={testID}>
            {size != null ? (
                <Svg style={styles.gradient} width={size.width} height={size.height} testID="heroGradient">
                    <Defs>
                        <LinearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
                            <Stop offset="0" stopColor={theme.colors.primary} />
                            <Stop offset="1" stopColor={theme.colors.tertiary} />
                        </LinearGradient>
                    </Defs>
                    <Rect x="0" y="0" width={size.width} height={size.height} fill={`url(#${gradientId})`} />
                </Svg>
            ) : null}
            <View style={styles.content}>{children}</View>
        </View>
    );
}

const styles = StyleSheet.create({
    frame: { overflow: 'hidden' },
    gradient: { position: 'absolute', left: 0, top: 0 },
    content: { padding: 20 }
});
