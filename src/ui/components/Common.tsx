import React, { ReactNode } from 'react';
import { ActivityIndicator, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import { Button, Icon, Text, TouchableRipple } from 'react-native-paper';
import { DayState } from '../../domain/logic/DayStatus';
import { CompletionStatus } from '../../domain/model/Units';
import { withAlpha } from '../theme/ColorMath';
import { AppTheme, useAppTheme } from '../theme/AppTheme';

/*
 * Common
 * Small reusable building blocks shared by every screen so spacing, badges, and empty states stay consistent.
 */

interface SectionLabelProps
{
    text : string;
    trailing? : ReactNode;
    style? : StyleProp<ViewStyle>;
}

// Uppercase section label used above card groups.
export function SectionLabel({ text, trailing, style } : SectionLabelProps) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <View style={[styles.sectionLabel, style]}>
            <Text variant="labelMedium" style={[styles.flex, { color: theme.colors.onSurfaceVariant }]}>{text.toUpperCase()}</Text>
            {trailing}
        </View>
    );
}

interface AppCardProps
{
    children : ReactNode;
    onPress? : () => void;
    onLongPress? : () => void;
    containerColor? : string;
    borderColor? : string;
    padding? : number;
    style? : StyleProp<ViewStyle>;
    contentStyle? : StyleProp<ViewStyle>;
    testID? : string;
    accessibilityLabel? : string;
}

// Bordered card on the lowest surface tone; the standard container for list items.
export function AppCard({ children, onPress, onLongPress, containerColor, borderColor, padding = 16, style, contentStyle, testID, accessibilityLabel } : AppCardProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const frame : ViewStyle = {
        backgroundColor: containerColor ?? theme.colors.surfaceContainerLowest,
        borderColor: borderColor ?? theme.colors.outlineVariant,
        borderRadius: theme.shapes.medium
    };
    const body = <View style={[{ padding }, contentStyle]}>{children}</View>;
    if (onPress == null && onLongPress == null)
    {
        return <View style={[styles.card, frame, style]} testID={testID}>{body}</View>;
    }
    return (
        <View style={[styles.card, frame, style]}>
            <TouchableRipple onPress={onPress} onLongPress={onLongPress} testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel} borderless={false}>
                {body}
            </TouchableRipple>
        </View>
    );
}

interface IndexBadgeProps
{
    index : number;
    filled? : boolean;
    size? : number;
}

// Small rounded square showing a list position.
export function IndexBadge({ index, filled = false, size = 36 } : IndexBadgeProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const background = filled ? theme.colors.primary : theme.colors.primaryContainer;
    const foreground = filled ? theme.colors.onPrimary : theme.colors.onPrimaryContainer;
    return (
        <View style={[styles.centered, { width: size, height: size, borderRadius: theme.shapes.small, backgroundColor: background }]}>
            <Text variant="titleSmall" style={{ color: foreground }}>{String(index)}</Text>
        </View>
    );
}

interface StatChipProps
{
    text : string;
    emphasized? : boolean;
    style? : StyleProp<ViewStyle>;
}

// Compact pill for stats such as "3 sets" or "135 lbs".
export function StatChip({ text, emphasized = false, style } : StatChipProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const background = emphasized ? theme.colors.primaryContainer : theme.colors.surfaceContainerHigh;
    const foreground = emphasized ? theme.colors.onPrimaryContainer : theme.colors.onSurfaceVariant;
    return (
        <View style={[styles.pill, { backgroundColor: background }, style]}>
            <Text variant="labelMedium" numberOfLines={1} style={{ color: foreground }}>{text}</Text>
        </View>
    );
}

// Horizontal wrap of chips with consistent spacing.
export function ChipRow({ children, style } : { children : ReactNode; style? : StyleProp<ViewStyle> }) : React.JSX.Element
{
    return <View style={[styles.chipRow, style]}>{children}</View>;
}

// Colour pair (foreground, background) for a day or routine outcome, used for dots and tints. Badge text has its own inks, see statusBadgeColors.
export function statusTint(state : DayState, theme : AppTheme) : [string, string]
{
    switch (state)
    {
        case DayState.COMPLETED:
            return [theme.status.success, theme.status.successContainer];
        case DayState.PARTIAL:
            return [theme.status.warning, theme.status.warningContainer];
        case DayState.SKIPPED:
            return [theme.status.danger, theme.status.dangerContainer];
        case DayState.UPCOMING:
            return [theme.status.info, theme.status.infoContainer];
        default:
            return [theme.colors.onSurfaceVariant, theme.colors.surfaceContainerHigh];
    }
}

// Colour pair (text, background) for a status badge. The text uses the darker "on container" ink rather than the status colour, which is too faint for small text on its own container tint.
export function statusBadgeColors(state : DayState, theme : AppTheme) : [string, string]
{
    switch (state)
    {
        case DayState.COMPLETED:
            return [theme.status.onSuccessContainer, theme.status.successContainer];
        case DayState.PARTIAL:
            return [theme.status.onWarningContainer, theme.status.warningContainer];
        case DayState.SKIPPED:
            return [theme.status.onDangerContainer, theme.status.dangerContainer];
        case DayState.UPCOMING:
            return [theme.status.onInfoContainer, theme.status.infoContainer];
        default:
            return [theme.colors.onSurfaceVariant, theme.colors.surfaceContainerHigh];
    }
}

export function toDayState(status : CompletionStatus) : DayState
{
    if (status === CompletionStatus.COMPLETED)
    {
        return DayState.COMPLETED;
    }
    return status === CompletionStatus.PARTIAL ? DayState.PARTIAL : DayState.SKIPPED;
}

// Outcome badge such as "Completed" rendered in its semantic colour.
export function StatusBadge({ state, label } : { state : DayState; label? : string }) : React.JSX.Element
{
    const theme = useAppTheme();
    const [foreground, background] = statusBadgeColors(state, theme);
    return (
        <View style={[styles.badge, { backgroundColor: background, borderRadius: theme.shapes.extraSmall }]}>
            <Text variant="labelMedium" style={{ color: foreground }}>{label ?? state.label}</Text>
        </View>
    );
}

interface EmptyStateProps
{
    icon : string;
    title : string;
    subtitle : string;
    actionLabel? : string;
    onAction? : () => void;
}

// Centered empty state with optional call to action.
export function EmptyState({ icon, title, subtitle, actionLabel, onAction } : EmptyStateProps) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <View style={styles.empty}>
            <Icon source={icon} size={56} color={withAlpha(theme.colors.onSurfaceVariant, 0.5)} />
            <Text variant="titleMedium" style={[styles.centerText, styles.emptyTitle]}>{title}</Text>
            <Text variant="bodyMedium" style={[styles.centerText, { color: theme.colors.onSurfaceVariant }]}>{subtitle}</Text>
            {actionLabel != null && onAction != null ? (
                <Button mode="contained" onPress={onAction} style={styles.emptyAction}>{actionLabel}</Button>
            ) : null}
        </View>
    );
}

// Full-size centered spinner for initial loads.
export function LoadingBox() : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <View style={[styles.flex, styles.centered]} testID="loading">
            <ActivityIndicator size="large" color={theme.colors.primary} />
        </View>
    );
}

interface StatColumnProps
{
    value : string;
    caption : string;
    valueColor? : string;
    captionColor? : string;
    style? : StyleProp<ViewStyle>;
}

// Large number with a caption underneath, used in hero cards.
export function StatColumn({ value, caption, valueColor, captionColor, style } : StatColumnProps) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <View style={style}>
            <Text variant="titleLarge" style={{ color: valueColor ?? theme.colors.onSurface, fontWeight: '700' }}>{value}</Text>
            <Text variant="labelSmall" style={{ color: captionColor ?? theme.colors.onSurfaceVariant }}>{caption.toUpperCase()}</Text>
        </View>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    centered: { alignItems: 'center', justifyContent: 'center' },
    centerText: { textAlign: 'center' },
    sectionLabel: { flexDirection: 'row', alignItems: 'center', paddingTop: 8, paddingBottom: 8, minHeight: 32 },
    card: { borderWidth: 1, overflow: 'hidden' },
    pill: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6, maxWidth: '100%' },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    badge: { paddingHorizontal: 8, paddingVertical: 4, alignSelf: 'flex-start' },
    empty: { alignItems: 'center', paddingHorizontal: 32, paddingVertical: 48 },
    emptyTitle: { marginTop: 16, marginBottom: 6 },
    emptyAction: { marginTop: 20 }
});
