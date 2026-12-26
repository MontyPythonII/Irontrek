import React, { useEffect, useRef } from 'react';
import { Animated, Pressable, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import { HelperText, SegmentedButtons, Text, TextInput, TouchableRipple } from 'react-native-paper';
import { useAppTheme } from '../theme/AppTheme';

/*
 * Forms
 * Input building blocks shared by the editors: a Material 3 switch, labelled toggle rows, numeric fields, and segmented choices.
 */

const TRACK_WIDTH = 52;
const TRACK_HEIGHT = 32;
const SWITCH_ANIMATION_MILLIS = 150;

interface AppSwitchProps
{
    value : boolean;
    onValueChange? : (value : boolean) => void;
    disabled? : boolean;
    testID? : string;
    accessibilityLabel? : string;
}

// Material 3 switch: outlined track with a small thumb when off, filled primary track with a large thumb when on. The platform switch looks like Material 2 on Android.
export function AppSwitch({ value, onValueChange, disabled = false, testID, accessibilityLabel } : AppSwitchProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const progress = useRef(new Animated.Value(value ? 1 : 0)).current;
    useEffect(() =>
    {
        Animated.timing(progress, { toValue: value ? 1 : 0, duration: SWITCH_ANIMATION_MILLIS, useNativeDriver: false }).start();
    }, [value, progress]);
    const thumbSize = progress.interpolate({ inputRange: [0, 1], outputRange: [16, 24] });
    // Positions are inside the 2dp border: the small thumb sits 6dp in, the large one 2dp from the far edge, both vertically centred.
    const thumbLeft = progress.interpolate({ inputRange: [0, 1], outputRange: [6, TRACK_WIDTH - 4 - 26] });
    const thumbTop = progress.interpolate({ inputRange: [0, 1], outputRange: [6, 2] });
    const trackColor = value ? theme.colors.primary : theme.colors.surfaceContainerHighest;
    const thumbColor = value ? theme.colors.onPrimary : theme.colors.outline;
    return (
        <Pressable
            onPress={() => onValueChange?.(!value)}
            disabled={disabled || onValueChange == null}
            accessibilityRole="switch"
            accessibilityState={{ checked: value, disabled }}
            accessibilityLabel={accessibilityLabel}
            testID={testID}
            hitSlop={8}
            style={{ opacity: disabled ? 0.38 : 1 }}
        >
            <View style={[styles.track, { backgroundColor: trackColor, borderColor: value ? theme.colors.primary : theme.colors.outline }]}>
                <Animated.View style={[styles.thumb, { width: thumbSize, height: thumbSize, left: thumbLeft, top: thumbTop, backgroundColor: thumbColor }]} />
            </View>
        </Pressable>
    );
}

interface ToggleRowProps
{
    title : string;
    checked : boolean;
    onCheckedChange : (value : boolean) => void;
    subtitle? : string | null;
    enabled? : boolean;
    testID? : string;
}

// Whole-row tap target with a title, optional explanation and a trailing switch.
export function ToggleRow({ title, checked, onCheckedChange, subtitle, enabled = true, testID } : ToggleRowProps) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <TouchableRipple onPress={() => onCheckedChange(!checked)} disabled={!enabled} testID={testID} accessibilityRole="switch" accessibilityState={{ checked, disabled: !enabled }} accessibilityLabel={title}>
            <View style={[styles.toggleRow, { opacity: enabled ? 1 : 0.38 }]}>
                <View style={styles.flex}>
                    <Text variant="bodyLarge">{title}</Text>
                    {subtitle != null ? <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{subtitle}</Text> : null}
                </View>
                <AppSwitch value={checked} onValueChange={enabled ? onCheckedChange : undefined} disabled={!enabled} />
            </View>
        </TouchableRipple>
    );
}

// Keeps numeric fields to digits and at most one decimal point; a comma is accepted as the decimal separator.
export function sanitizeNumber(text : string, allowDecimal : boolean) : string
{
    let result = '';
    let seenDot = false;
    for (const char of text)
    {
        if (char >= '0' && char <= '9')
        {
            result += char;
        }
        else if (allowDecimal && (char === '.' || char === ',') && !seenDot)
        {
            result += '.';
            seenDot = true;
        }
    }
    return result.slice(0, 8);
}

interface NumberFieldProps
{
    value : string;
    label? : string;
    placeholder? : string;
    helper? : string | null;
    allowDecimal : boolean;
    onValueChange : (value : string) => void;
    suffix? : string | null;
    style? : StyleProp<ViewStyle>;
    testID? : string;
    error? : boolean;
    disabled? : boolean;
    dense? : boolean;
}

// Numeric entry shared by every set field. Digits only unless allowDecimal, which also switches to a keyboard with a decimal point. The placeholder shows the value used when the field is left empty. The input always sits in a plain view that takes the caller's style: Paper's input grows to any height it is offered, so as the direct child of a row it stretched to match a taller neighbour (a weight field with a helper line under it), whatever the row's alignment said.
export function NumberField({ value, label, placeholder, helper, allowDecimal, onValueChange, suffix, style, testID, error = false, disabled = false, dense = false } : NumberFieldProps) : React.JSX.Element
{
    return (
        <View style={[styles.numberField, style]}>
            <TextInput
                mode="outlined"
                label={label}
                placeholder={placeholder}
                value={value}
                onChangeText={(text) => onValueChange(sanitizeNumber(text, allowDecimal))}
                keyboardType={allowDecimal ? 'decimal-pad' : 'number-pad'}
                right={suffix != null && suffix.length > 0 ? <TextInput.Affix text={suffix} /> : undefined}
                dense={dense}
                error={error}
                disabled={disabled}
                testID={testID}
            />
            {helper != null
                ? <HelperText type="info" style={styles.helper} testID={testID != null ? `${testID}-helper` : undefined}>{helper}</HelperText>
                : null}
        </View>
    );
}

export interface SegmentOption<T>
{
    value : T;
    label : string;
    key : string;
}

interface SegmentedRowProps<T>
{
    options : readonly SegmentOption<T>[];
    selected : T;
    onSelect : (value : T) => void;
    style? : StyleProp<ViewStyle>;
    testIDPrefix? : string;
}

// Single-choice Material 3 segmented buttons over any value type.
export function SegmentedRow<T>({ options, selected, onSelect, style, testIDPrefix } : SegmentedRowProps<T>) : React.JSX.Element
{
    const theme = useAppTheme();
    const selectedKey = options.find((option) => option.value === selected)?.key ?? '';
    return (
        <SegmentedButtons
            value={selectedKey}
            onValueChange={(key) =>
            {
                const option = options.find((candidate) => candidate.key === key);
                if (option != null)
                {
                    onSelect(option.value);
                }
            }}
            buttons={options.map((option) => ({
                value: option.key,
                label: option.label,
                showSelectedCheck: true,
                checkedColor: theme.colors.onSecondaryContainer,
                testID: testIDPrefix != null ? `${testIDPrefix}-${option.key}` : undefined,
                style: styles.segment,
                labelStyle: styles.segmentLabel
            }))}
            style={style}
        />
    );
}

interface ChoiceChipProps
{
    label : string;
    selected : boolean;
    onPress : () => void;
    testID? : string;
}

// Tappable pill for choosing from a short fixed list: filled when chosen, outlined when not. Muscle groups use it as a multi-select and the list filters as a single one. The fill is the accent itself, not a container tone: on the silver palette a container is too close to the page for a chosen chip to stand out among the others, and a check mark would change the chip's width and reflow a wrapped row on every tap.
export function ChoiceChip({ label, selected, onPress, testID } : ChoiceChipProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const background = selected ? theme.colors.primary : 'transparent';
    return (
        <Pressable
            onPress={onPress}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: selected }}
            accessibilityLabel={label}
            testID={testID}
            hitSlop={6}
            style={[styles.choiceChip, { backgroundColor: background, borderColor: selected ? theme.colors.primary : theme.colors.outline }]}
        >
            <Text variant="labelLarge" style={{ color: selected ? theme.colors.onPrimary : theme.colors.onSurfaceVariant }}>{label}</Text>
        </Pressable>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    choiceChip: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, minHeight: 32, justifyContent: 'center' },
    track: { width: TRACK_WIDTH, height: TRACK_HEIGHT, borderRadius: TRACK_HEIGHT / 2, borderWidth: 2 },
    thumb: { position: 'absolute', borderRadius: 12 },
    toggleRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6, gap: 12 },
    numberField: { flex: 1 },
    helper: { paddingHorizontal: 4 },
    segment: { minWidth: 0 },
    segmentLabel: { marginHorizontal: 4 }
});
