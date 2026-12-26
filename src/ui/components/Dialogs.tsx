import React, { ReactNode, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Button, Dialog, Portal, Text, TextInput } from 'react-native-paper';
import { ClockFields, clockFields, ClockTime, clockTime, MINUTES_DIGITS, minutesField, SECONDS_DIGITS, secondsField, secondsFromFields } from '../../domain/logic/Durations';
import { useAppTheme } from '../theme/AppTheme';
import { SegmentedRow, SegmentOption } from './Forms';

/*
 * Dialogs
 * Shared dialogs: destructive confirmations, a minutes/seconds duration picker, a time-of-day picker, and a single-line text prompt. Each is mounted only while open, so its local state starts fresh every time.
 */

interface AppDialogProps
{
    title : string;
    onDismiss : () => void;
    children? : ReactNode;
    actions : ReactNode;
    scrollable? : boolean;
    testID? : string;
}

// The buttons of a dialog as a flat list. Paper's Dialog.Actions styles its direct children (compact, spaced apart), so buttons handed over inside a fragment have to be taken out of it first: the fragment itself would receive those props, which React rejects, and the buttons would get none of them. Empty entries from conditional buttons are dropped so the last button is recognised as the last.
export function dialogActionElements(actions : ReactNode) : ReactNode[]
{
    const inner = React.isValidElement<{ children? : ReactNode }>(actions) && actions.type === React.Fragment ? actions.props.children : actions;
    return React.Children.toArray(inner);
}

// Material 3 alert dialog frame on the high container tone, with the title and action layout Compose uses.
export function AppDialog({ title, onDismiss, children, actions, scrollable = false, testID } : AppDialogProps) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <Portal>
            <Dialog visible onDismiss={onDismiss} style={{ backgroundColor: theme.colors.surfaceContainerHigh, borderRadius: theme.shapes.extraLarge }} testID={testID}>
                <Dialog.Title>{title}</Dialog.Title>
                {children != null ? (
                    scrollable
                        ? <Dialog.ScrollArea style={styles.scrollArea}><ScrollView keyboardShouldPersistTaps="handled">{children}</ScrollView></Dialog.ScrollArea>
                        : <Dialog.Content>{children}</Dialog.Content>
                ) : null}
                <Dialog.Actions>{dialogActionElements(actions)}</Dialog.Actions>
            </Dialog>
        </Portal>
    );
}

interface ConfirmDialogProps
{
    title : string;
    message : string;
    confirmLabel : string;
    onConfirm : () => void;
    onDismiss : () => void;
    destructive? : boolean;
}

export function ConfirmDialog({ title, message, confirmLabel, onConfirm, onDismiss, destructive = false } : ConfirmDialogProps) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <AppDialog
            title={title}
            onDismiss={onDismiss}
            testID="confirmDialog"
            actions={(
                <>
                    <Button onPress={onDismiss}>Cancel</Button>
                    <Button onPress={onConfirm} textColor={destructive ? theme.colors.error : theme.colors.primary} testID="confirmButton">{confirmLabel}</Button>
                </>
            )}
        >
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>{message}</Text>
        </AppDialog>
    );
}

interface DurationPickerDialogProps
{
    title : string;
    description : string;
    initialSeconds : number;
    allowClear : boolean;
    onConfirm : (seconds : number) => void;
    onDismiss : () => void;
    // Replaces "Cancel" with an action of its own, for a dialog whose way out means something other than "change nothing".
    cancelLabel? : string;
    onCancel? : () => void;
}

function digitsOnly(text : string, limit : number) : string
{
    return text.replace(/\D/g, '').slice(0, limit);
}

// Picks a duration as minutes and seconds; returns total seconds. A clear action is offered when zero is a meaningful choice; where it is not, Save waits for a time above zero. The fields are read the same way as the exercise editor's, so a time typed there survives being edited here.
export function DurationPickerDialog({ title, description, initialSeconds, allowClear, onConfirm, onDismiss, cancelLabel = 'Cancel', onCancel } : DurationPickerDialogProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const [minutes, setMinutes] = useState<string>(minutesField(initialSeconds));
    const [seconds, setSeconds] = useState<string>(secondsField(initialSeconds));
    const total = secondsFromFields(minutes, seconds);

    return (
        <AppDialog
            title={title}
            onDismiss={onDismiss}
            testID="durationDialog"
            actions={(
                <>
                    <Button onPress={onCancel ?? onDismiss} testID="durationCancel">{cancelLabel}</Button>
                    {allowClear ? <Button onPress={() => onConfirm(0)}>Clear</Button> : null}
                    <Button onPress={() => onConfirm(total)} disabled={!allowClear && total === 0} testID="durationSave">Save</Button>
                </>
            )}
        >
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>{description}</Text>
            <View style={styles.durationRow}>
                <TextInput
                    mode="outlined"
                    label="Min"
                    value={minutes}
                    onChangeText={(text) => setMinutes(digitsOnly(text, MINUTES_DIGITS))}
                    keyboardType="number-pad"
                    style={styles.flex}
                    testID="durationMinutes"
                />
                <Text variant="headlineSmall" style={styles.durationColon}>:</Text>
                <TextInput
                    mode="outlined"
                    label="Sec"
                    value={seconds}
                    onChangeText={(text) => setSeconds(digitsOnly(text, SECONDS_DIGITS))}
                    keyboardType="number-pad"
                    style={styles.flex}
                    testID="durationSeconds"
                />
            </View>
        </AppDialog>
    );
}

const HALF_DAY_OPTIONS : SegmentOption<boolean>[] = [{ value: false, label: 'AM', key: 'am' }, { value: true, label: 'PM', key: 'pm' }];
const CLOCK_DIGITS : number = 2;

interface TimeOfDayDialogProps
{
    title : string;
    description : string;
    initialMillis : number;
    // Says whether a time can be used, by returning why not; null accepts it and should close the dialog.
    onConfirm : (time : ClockTime) => string | null;
    onDismiss : () => void;
}

// Picks a time of day as hour, minute and AM or PM. The caller decides whether the time fits and its reason for refusing one is shown under the fields, so the dialog stays open with what was typed.
export function TimeOfDayDialog({ title, description, initialMillis, onConfirm, onDismiss } : TimeOfDayDialogProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const [fields, setFields] = useState<ClockFields>(() => clockFields(initialMillis));
    const [problem, setProblem] = useState<string | null>(null);
    const change = (changes : Partial<ClockFields>) : void =>
    {
        setFields((current) => ({ ...current, ...changes }));
        setProblem(null);
    };
    const save = () : void =>
    {
        const time = clockTime(fields);
        setProblem(time == null ? 'Enter a time such as 6:45.' : onConfirm(time));
    };

    return (
        <AppDialog
            title={title}
            onDismiss={onDismiss}
            testID="timeDialog"
            actions={(
                <>
                    <Button onPress={onDismiss} testID="timeCancel">Cancel</Button>
                    <Button onPress={save} testID="timeSave">Save</Button>
                </>
            )}
        >
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>{description}</Text>
            <View style={styles.durationRow}>
                <TextInput
                    mode="outlined"
                    label="Hour"
                    value={fields.hour}
                    onChangeText={(text) => change({ hour: digitsOnly(text, CLOCK_DIGITS) })}
                    keyboardType="number-pad"
                    style={styles.flex}
                    testID="timeHour"
                />
                <Text variant="headlineSmall" style={styles.durationColon}>:</Text>
                <TextInput
                    mode="outlined"
                    label="Min"
                    value={fields.minute}
                    onChangeText={(text) => change({ minute: digitsOnly(text, CLOCK_DIGITS) })}
                    keyboardType="number-pad"
                    style={styles.flex}
                    testID="timeMinute"
                />
            </View>
            <SegmentedRow options={HALF_DAY_OPTIONS} selected={fields.pm} onSelect={(pm) => change({ pm })} style={styles.halfDay} testIDPrefix="timeHalf" />
            {problem != null ? <Text variant="bodySmall" style={[styles.problem, { color: theme.colors.error }]} testID="timeProblem">{problem}</Text> : null}
        </AppDialog>
    );
}

interface TextPromptDialogProps
{
    title : string;
    label : string;
    initialValue : string;
    onConfirm : (value : string) => void;
    onDismiss : () => void;
    confirmLabel? : string;
    allowClear? : boolean;
    singleLine? : boolean;
}

export function TextPromptDialog({ title, label, initialValue, onConfirm, onDismiss, confirmLabel = 'Save', allowClear = false, singleLine = true } : TextPromptDialogProps) : React.JSX.Element
{
    const [text, setText] = useState<string>(initialValue);
    return (
        <AppDialog
            title={title}
            onDismiss={onDismiss}
            testID="textPromptDialog"
            actions={(
                <>
                    <Button onPress={onDismiss}>Cancel</Button>
                    {allowClear && initialValue.length > 0 ? <Button onPress={() => onConfirm('')}>Clear</Button> : null}
                    <Button onPress={() => onConfirm(text.trim())} testID="textPromptConfirm">{confirmLabel}</Button>
                </>
            )}
        >
            <TextInput
                mode="outlined"
                label={label}
                value={text}
                onChangeText={setText}
                multiline={!singleLine}
                numberOfLines={singleLine ? 1 : 3}
                autoFocus
                testID="textPromptInput"
            />
        </AppDialog>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    scrollArea: { paddingHorizontal: 0, maxHeight: 420 },
    durationRow: { flexDirection: 'row', alignItems: 'center', marginTop: 16 },
    durationColon: { width: 24, textAlign: 'center' },
    halfDay: { marginTop: 12 },
    problem: { marginTop: 10 }
});
