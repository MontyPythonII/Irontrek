import React, { useId, useState } from 'react';
import { GestureResponderEvent, LayoutChangeEvent, Pressable, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import { Text } from 'react-native-paper';
import Svg, { Circle, Defs, Line, LinearGradient, Path, Rect, Stop, Text as SvgText } from 'react-native-svg';
import * as Formatters from '../../../domain/logic/Formatters';
import * as ProgressStats from '../../../domain/logic/ProgressStats';
import { withAlpha } from '../../theme/ColorMath';
import { useAppTheme } from '../../theme/AppTheme';

/*
 * ChartSeries
 * One line on a chart: its values in point order, colour, and whether to fill beneath it or draw it dashed.
 */
export interface ChartSeries
{
    values : readonly number[];
    color : string;
    fill? : boolean;
    dashed? : boolean;
    showDots? : boolean;
}

export interface Point
{
    x : number;
    y : number;
}

const LABEL_FONT_SIZE = 11;
const GRID_GUARD = 40;

// Cubic path through the points using horizontal control handles, which keeps the curve from overshooting between sessions.
export function smoothPath(points : readonly Point[]) : string
{
    const first = points[0];
    if (first == null)
    {
        return '';
    }
    let path = `M${first.x} ${first.y}`;
    for (let index = 1; index < points.length; index++)
    {
        const previous = points[index - 1] as Point;
        const current = points[index] as Point;
        const controlX = previous.x + (current.x - previous.x) / 2;
        path += ` C${controlX} ${previous.y} ${controlX} ${current.y} ${current.x} ${current.y}`;
    }
    return path;
}

// Values at which horizontal grid lines are drawn, from the bottom of the axis upwards.
export function gridValues(minY : number, maxY : number, step : number) : number[]
{
    const values : number[] = [];
    let value = minY;
    while (value <= maxY + 1e-9 && values.length < GRID_GUARD && step > 0)
    {
        values.push(value);
        value += step;
    }
    return values;
}

// Nearest point index for a tap at x on a line chart's plot area.
export function nearestIndex(x : number, leftPad : number, plotWidth : number, pointCount : number) : number
{
    if (pointCount <= 1 || plotWidth <= 0)
    {
        return 0;
    }
    return Math.min(pointCount - 1, Math.max(0, Math.round(((x - leftPad) / plotWidth) * (pointCount - 1))));
}

// Rough label width for clamping text inside the chart; system fonts average a little over half the font size per character.
function estimateTextWidth(text : string, fontSize : number) : number
{
    return text.length * fontSize * 0.58;
}

function useWidth() : [number, (event : LayoutChangeEvent) => void]
{
    const [width, setWidth] = useState<number>(0);
    return [width, (event : LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)];
}

interface TooltipProps
{
    text : string;
    anchorX : number;
    chartWidth : number;
    top : number;
}

// Inverse-surface bubble above the selected point; clamped inside the chart, with a dot marking the anchor when clamping moved it.
function Tooltip({ text, anchorX, chartWidth, top } : TooltipProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const [size, setSize] = useState<{ width : number; height : number }>({ width: 0, height: 0 });
    const left = Math.min(Math.max(0, anchorX - size.width / 2), Math.max(0, chartWidth - size.width));
    const offCentre = Math.abs(anchorX - (left + size.width / 2)) > 1;
    return (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <View
                onLayout={(event) => setSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}
                style={[styles.tooltip, { left, top, backgroundColor: theme.colors.inverseSurface, opacity: size.width > 0 ? 1 : 0 }]}
                testID="chartTooltip"
            >
                <Text variant="labelMedium" style={{ color: theme.colors.inverseOnSurface }}>{text}</Text>
            </View>
            {offCentre && size.width > 0
                ? <View style={[styles.tooltipDot, { left: anchorX - 3, top: top + size.height + 1, backgroundColor: theme.colors.inverseSurface }]} />
                : null}
        </View>
    );
}

interface LineChartProps
{
    series : readonly ChartSeries[];
    xLabels : readonly string[];
    height : number;
    tooltip : (pointIndex : number) => string;
    minimumPadding? : number;
    yLabel? : (value : number) => string;
    style? : StyleProp<ViewStyle>;
    testID? : string;
}

/*
 * LineChart
 * Multi-series line chart with grid, axis labels and tap tooltips, drawn with SVG so it stays themeable.
 */
export function LineChart({ series, xLabels, height, tooltip, minimumPadding = 1, yLabel, style, testID } : LineChartProps) : React.JSX.Element | null
{
    const theme = useAppTheme();
    const [width, onLayout] = useWidth();
    const [selected, setSelected] = useState<number | null>(null);
    const gradientPrefix = `line${useId().replace(/:/g, '')}`;
    const pointCount = Math.max(0, ...series.map((line) => line.values.length));
    if (pointCount === 0)
    {
        return null;
    }
    const [minY, maxY] = ProgressStats.axisBounds(series.flatMap((line) => [...line.values]), minimumPadding);
    const step = ProgressStats.niceInterval(maxY - minY);
    const stride = ProgressStats.labelStride(pointCount);
    // Compact "3.7k" labels only when the grid step is coarse enough that neighbouring labels stay distinct.
    const formatAxis = yLabel ?? ((value : number) : string => step >= 500 ? Formatters.compactNumber(value) : Formatters.number(value));
    const leftPad = 44;
    const rightPad = 10;
    const topPad = 10;
    const bottomPad = 24;
    const plotWidth = width - leftPad - rightPad;
    const plotHeight = height - topPad - bottomPad;
    const range = maxY - minY > 0 ? maxY - minY : 1;
    const xAt = (index : number) : number => pointCount <= 1 ? leftPad + plotWidth / 2 : leftPad + (plotWidth * index) / (pointCount - 1);
    const yAt = (value : number) : number => topPad + plotHeight * (1 - (value - minY) / range);
    const onPress = (event : GestureResponderEvent) : void =>
    {
        const index = nearestIndex(event.nativeEvent.locationX, leftPad, plotWidth, pointCount);
        setSelected((current) => current === index ? null : index);
    };

    return (
        <Pressable onPress={onPress} onLayout={onLayout} style={[{ height }, style]} testID={testID}>
            {width > 0 ? (
                <Svg width={width} height={height}>
                    <Defs>
                        {series.map((line, index) => (
                            <LinearGradient key={index} id={`${gradientPrefix}${index}`} x1="0" y1={topPad} x2="0" y2={topPad + plotHeight} gradientUnits="userSpaceOnUse">
                                <Stop offset="0" stopColor={line.color} stopOpacity={0.28} />
                                <Stop offset="1" stopColor={line.color} stopOpacity={0.02} />
                            </LinearGradient>
                        ))}
                    </Defs>
                    {gridValues(minY, maxY, step).map((value) =>
                    {
                        const y = yAt(value);
                        return (
                            <React.Fragment key={`grid-${value}`}>
                                <Line x1={leftPad} y1={y} x2={width - rightPad} y2={y} stroke={theme.colors.outlineVariant} strokeWidth={1} />
                                <SvgText x={leftPad - 6} y={y + LABEL_FONT_SIZE / 3} fontSize={LABEL_FONT_SIZE} fill={theme.colors.onSurfaceVariant} textAnchor="end">{formatAxis(value)}</SvgText>
                            </React.Fragment>
                        );
                    })}
                    {Array.from({ length: pointCount }, (_, index) => index).filter((index) => index % stride === 0).map((index) =>
                    {
                        const label = xLabels[index];
                        if (label == null)
                        {
                            return null;
                        }
                        const half = estimateTextWidth(label, LABEL_FONT_SIZE) / 2;
                        const x = Math.min(Math.max(half, xAt(index)), width - half);
                        return <SvgText key={`x-${index}`} x={x} y={height - bottomPad + 6 + LABEL_FONT_SIZE} fontSize={LABEL_FONT_SIZE} fill={theme.colors.onSurfaceVariant} textAnchor="middle">{label}</SvgText>;
                    })}
                    {series.map((line, seriesIndex) =>
                    {
                        if (line.values.length === 0)
                        {
                            return null;
                        }
                        const points = line.values.map((value, index) : Point => ({ x: xAt(index), y: yAt(value) }));
                        const path = smoothPath(points);
                        const first = points[0] as Point;
                        const last = points[points.length - 1] as Point;
                        return (
                            <React.Fragment key={`series-${seriesIndex}`}>
                                {line.fill === true && points.length > 1
                                    ? <Path d={`${path} L${last.x} ${topPad + plotHeight} L${first.x} ${topPad + plotHeight} Z`} fill={`url(#${gradientPrefix}${seriesIndex})`} />
                                    : null}
                                {points.length > 1
                                    ? <Path d={path} stroke={line.color} strokeWidth={line.dashed === true ? 2 : 3} strokeLinecap="round" strokeDasharray={line.dashed === true ? [4.5, 3.75] : undefined} fill="none" />
                                    : null}
                                {line.showDots !== false ? points.map((point, index) => (
                                    <React.Fragment key={`dot-${seriesIndex}-${index}`}>
                                        <Circle cx={point.x} cy={point.y} r={5} fill="#FFFFFF" />
                                        <Circle cx={point.x} cy={point.y} r={3.5} fill={line.color} />
                                    </React.Fragment>
                                )) : null}
                            </React.Fragment>
                        );
                    })}
                    {selected != null
                        ? <Line x1={xAt(selected)} y1={topPad} x2={xAt(selected)} y2={topPad + plotHeight} stroke={theme.colors.outlineVariant} strokeWidth={2} strokeDasharray={[3, 2.25]} />
                        : null}
                </Svg>
            ) : null}
            {selected != null && width > 0 ? <Tooltip text={tooltip(selected)} anchorX={xAt(selected)} chartWidth={width} top={topPad} /> : null}
        </Pressable>
    );
}

interface BarChartProps
{
    values : readonly number[];
    xLabels : readonly string[];
    height : number;
    tooltip : (pointIndex : number) => string;
    style? : StyleProp<ViewStyle>;
    testID? : string;
}

/*
 * BarChart
 * Rounded bars with a zero-based grid; tapping a bar shows its tooltip.
 */
export function BarChart({ values, xLabels, height, tooltip, style, testID } : BarChartProps) : React.JSX.Element | null
{
    const theme = useAppTheme();
    const [width, onLayout] = useWidth();
    const [selected, setSelected] = useState<number | null>(null);
    if (values.length === 0)
    {
        return null;
    }
    const maxValue = Math.max(1, ...values);
    const stride = ProgressStats.labelStride(values.length);
    const leftPad = 32;
    const rightPad = 10;
    const topPad = 10;
    const bottomPad = 24;
    const plotWidth = width - leftPad - rightPad;
    const plotHeight = height - topPad - bottomPad;
    const slot = plotWidth / values.length;
    const barWidth = Math.min(slot * 0.55, 28);
    const gridStep = maxValue <= 6 ? 1 : ProgressStats.niceInterval(maxValue);
    const centerOf = (index : number) : number => leftPad + slot * index + slot / 2;
    const onPress = (event : GestureResponderEvent) : void =>
    {
        const index = Math.min(values.length - 1, Math.max(0, Math.trunc((event.nativeEvent.locationX - leftPad) / slot)));
        setSelected((current) => current === index ? null : index);
    };

    return (
        <Pressable onPress={onPress} onLayout={onLayout} style={[{ height }, style]} testID={testID}>
            {width > 0 ? (
                <Svg width={width} height={height}>
                    {gridValues(0, maxValue, gridStep).map((value) =>
                    {
                        const y = topPad + plotHeight * (1 - value / maxValue);
                        return (
                            <React.Fragment key={`grid-${value}`}>
                                <Line x1={leftPad} y1={y} x2={width - rightPad} y2={y} stroke={theme.colors.outlineVariant} strokeWidth={1} />
                                <SvgText x={leftPad - 6} y={y + LABEL_FONT_SIZE / 3} fontSize={LABEL_FONT_SIZE} fill={theme.colors.onSurfaceVariant} textAnchor="end">{Formatters.number(value)}</SvgText>
                            </React.Fragment>
                        );
                    })}
                    {values.map((value, index) =>
                    {
                        const centerX = centerOf(index);
                        const barHeight = plotHeight * (value / maxValue);
                        const label = index % stride === 0 ? xLabels[index] : undefined;
                        const half = label != null ? estimateTextWidth(label, LABEL_FONT_SIZE) / 2 : 0;
                        return (
                            <React.Fragment key={`bar-${index}`}>
                                <Rect
                                    x={centerX - barWidth / 2}
                                    y={topPad + plotHeight - barHeight}
                                    width={barWidth}
                                    height={barHeight}
                                    rx={Math.min(6, barWidth / 2, barHeight / 2)}
                                    fill={selected === index ? theme.colors.primary : withAlpha(theme.colors.primary, 0.85)}
                                />
                                {label != null
                                    ? <SvgText x={Math.min(Math.max(half, centerX), width - half)} y={height - bottomPad + 6 + LABEL_FONT_SIZE} fontSize={LABEL_FONT_SIZE} fill={theme.colors.onSurfaceVariant} textAnchor="middle">{label}</SvgText>
                                    : null}
                            </React.Fragment>
                        );
                    })}
                </Svg>
            ) : null}
            {selected != null && width > 0 ? <Tooltip text={tooltip(selected)} anchorX={centerOf(selected)} chartWidth={width} top={topPad} /> : null}
        </Pressable>
    );
}

/*
 * Sparkline
 * Tiny filled trend line for grid cards; needs at least two values.
 */
export function Sparkline({ values, height, color } : { values : readonly number[]; height : number; color? : string }) : React.JSX.Element | null
{
    const theme = useAppTheme();
    const [width, onLayout] = useWidth();
    const gradientId = `spark${useId().replace(/:/g, '')}`;
    if (values.length < 2)
    {
        return null;
    }
    const stroke = color ?? theme.colors.primary;
    const minValue = Math.min(...values);
    const maxValue = Math.max(...values);
    const range = maxValue - minValue > 0 ? maxValue - minValue : 1;
    const inset = 3;
    const points = values.map((value, index) : Point => ({
        x: inset + ((width - inset * 2) * index) / (values.length - 1),
        y: inset + (height - inset * 2) * (1 - (value - minValue) / range)
    }));
    const path = smoothPath(points);
    const first = points[0] as Point;
    const last = points[points.length - 1] as Point;
    return (
        <View style={{ height }} onLayout={onLayout} testID="sparkline">
            {width > 0 ? (
                <Svg width={width} height={height}>
                    <Defs>
                        <LinearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                            <Stop offset="0" stopColor={stroke} stopOpacity={0.25} />
                            <Stop offset="1" stopColor={stroke} stopOpacity={0} />
                        </LinearGradient>
                    </Defs>
                    <Path d={`${path} L${last.x} ${height} L${first.x} ${height} Z`} fill={`url(#${gradientId})`} />
                    <Path d={path} stroke={stroke} strokeWidth={2} strokeLinecap="round" fill="none" />
                </Svg>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    tooltip: { position: 'absolute', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
    tooltipDot: { position: 'absolute', width: 6, height: 6, borderRadius: 3 }
});
