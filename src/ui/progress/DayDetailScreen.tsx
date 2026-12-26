import { RouteProp, useRoute } from '@react-navigation/native';
import React, { useMemo, useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { Button, Divider, Icon, IconButton, Text } from 'react-native-paper';
import { DayState } from '../../domain/logic/DayStatus';
import * as Formatters from '../../domain/logic/Formatters';
import * as WorkoutTiming from '../../domain/logic/WorkoutTiming';
import { Exercise, setLabel } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { ProgressEntry, WorkoutCompletion } from '../../domain/model/Tracking';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { reportFailure } from '../common/Reporting';
import { AppCard, EmptyState, LoadingBox, SectionLabel, StatusBadge, toDayState } from '../components/Common';
import { ConfirmDialog, TimeOfDayDialog } from '../components/Dialogs';
import { OverflowMenu } from '../components/OverflowMenu';
import { ScreenScaffold, useSnackbar } from '../components/ScreenScaffold';
import { Navigate, RootParamList, useAppNavigation } from '../navigation/Routes';
import { withAlpha } from '../theme/ColorMath';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { canMarkFinished, DayDetailUiState, DayDetailViewModel, initialDayDetailState, LoggedExercise, RoutineSection } from './ProgressViewModels';

const NO_TIMES : readonly number[] = [];

// Why a corrected end time was turned down. The start is named because it is the limit people run into.
export function endProblem(completion : WorkoutCompletion) : string
{
    const started = completion.startedAt == null ? '' : ` (${Formatters.timeOfDay(completion.startedAt)})`;
    return `The end has to be after the start${started} and not in the future.`;
}

// "3 sets" for a session done in full, "2/3 sets" when some were skipped. Warm-ups are not counted: they are listed, but the figure is the work.
export function loggedSetsText(entry : ProgressEntry) : string
{
    const planned = entry.sets.filter((set) => !set.warmup).length;
    const performed = entry.workingSets.length;
    return performed === planned ? `${planned} sets` : `${performed}/${planned} sets`;
}

// One row of the flattened day list; the list is virtualised so each header, label and card is its own item.
type DayRow =
    | { kind : 'header'; key : string; section : RoutineSection; first : boolean }
    | { kind : 'label'; key : string; text : string }
    | { kind : 'logged'; key : string; logged : LoggedExercise }
    | { kind : 'notDone'; key : string; exercise : Exercise };

// Flattens sections into list rows in the same order the original lays out its lazy column.
export function buildDayRows(state : DayDetailUiState) : DayRow[]
{
    const rows : DayRow[] = [];
    state.sections.forEach((section, index) =>
    {
        const routineId = section.routine.id;
        rows.push({ kind: 'header', key: `section-${routineId}`, section, first: index === 0 });
        if (section.logged.length > 0)
        {
            rows.push({ kind: 'label', key: `logged-label-${routineId}`, text: 'Logged' });
            section.logged.forEach((logged) => rows.push({ kind: 'logged', key: `entry-${logged.entry.id}`, logged }));
        }
        if (section.notDone.length > 0)
        {
            const label = section.status != null || state.date.isBefore(state.today) ? 'Skipped' : 'Not done yet';
            rows.push({ kind: 'label', key: `notdone-label-${routineId}`, text: label });
            section.notDone.forEach((exercise) => rows.push({ kind: 'notDone', key: `notdone-${routineId}-${exercise.id}`, exercise }));
        }
    });
    if (state.orphans.length > 0)
    {
        rows.push({ kind: 'label', key: 'orphans-label', text: state.sections.length === 0 ? 'Logged' : 'Also logged' });
        state.orphans.forEach((logged) => rows.push({ kind: 'logged', key: `orphan-${logged.entry.id}`, logged }));
    }
    return rows;
}

// Status shown for a routine that has no completion yet depends on where the day sits relative to today and the plan.
export function sectionDayState(section : RoutineSection, state : DayDetailUiState) : DayState
{
    if (section.status != null)
    {
        return toDayState(section.status);
    }
    if (section.adHoc)
    {
        return DayState.NOT_DONE;
    }
    if (state.date.isAfter(state.today))
    {
        return DayState.UPCOMING;
    }
    if (state.date.isBefore(state.today) && state.inScheduleRange)
    {
        return DayState.SKIPPED;
    }
    return DayState.NOT_DONE;
}

const SECONDS_PER_MINUTE : number = 60;
const SET_LABEL_WIDTH : number = 56;
const WARMUP_LABEL_WIDTH : number = 88;

// When a routine's workout ran, for its header: "6:02 PM – 6:50 PM · 44:10 · paused 3:50". The running time is the workout's own clock, which stops while the workout is closed, so time spent away is named when it adds up to a minute or more. Null for a workout that was not timed.
export function workoutTimesLabel(completion : WorkoutCompletion | null) : string | null
{
    if (completion?.startedAt == null || completion.durationSeconds == null)
    {
        return null;
    }
    const span = `${Formatters.timeOfDay(completion.startedAt)} – ${Formatters.timeOfDay(completion.completedAt)}`;
    const pausedSeconds = Math.round((completion.completedAt - completion.startedAt) / 1000) - completion.durationSeconds;
    const paused = pausedSeconds >= SECONDS_PER_MINUTE ? [`paused ${Formatters.elapsed(pausedSeconds)}`] : [];
    return [span, Formatters.elapsed(completion.durationSeconds), ...paused].join(' · ');
}

// How a logged exercise went on the clock: when it was started, how long it took, and the average rest between its sets. neighbourTimes are when the day's other sets were marked done, which is where the rest runs from in a superset. Null for a session logged before workouts were timed.
export function loggedTimingLabel(entry : ProgressEntry, neighbourTimes : readonly number[] = NO_TIMES) : string | null
{
    const started = entry.startedAt == null ? [] : [Formatters.timeOfDay(entry.startedAt)];
    return Formatters.captionLine([...started, ...Formatters.timingParts(entry.durationSeconds, WorkoutTiming.averageRest(entry.metric, entry.sets, neighbourTimes))]);
}

/*
 * DayDetailScreen
 * One day's results: each scheduled routine with its outcome and when its workout ran, the exercises logged under it with per-set values and the rest taken between sets, exercises not done, and any logged work outside the plan. A timed workout's end can be corrected here, and a workout from an earlier day that was never marked finished can be.
 */
export function DayDetailScreen() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const route = useRoute<RouteProp<RootParamList, 'DayDetail'>>();
    const date = useMemo(() => LocalDate.parse(route.params.date), [route.params.date]);
    const viewModel = useViewModel(() => new DayDetailViewModel(container.repository, container.settings, date));
    const state = useObservable(viewModel.uiState, initialDayDetailState(date));
    const snackbar = useSnackbar();
    const [pendingDelete, setPendingDelete] = useState<LoggedExercise | null>(null);
    const [editingEnd, setEditingEnd] = useState<WorkoutCompletion | null>(null);
    const rows = useMemo(() => buildDayRows(state), [state]);

    // Saves a corrected end, or says why the time cannot be right and leaves the dialog open on it.
    const saveEnd = (completion : WorkoutCompletion, hour : number, minute : number) : string | null =>
    {
        const moved = viewModel.endAt(completion, { hour, minute }, Date.now());
        if (moved == null)
        {
            return endProblem(completion);
        }
        reportFailure(viewModel.moveEnd(completion, moved), snackbar.show, 'The end time could not be changed.');
        setEditingEnd(null);
        return null;
    };

    const renderRow = (row : DayRow) : React.JSX.Element =>
    {
        switch (row.kind)
        {
            case 'header':
                return (
                    <View>
                        {row.first ? null : <Divider style={styles.divider} />}
                        <RoutineHeader
                            section={row.section}
                            state={state}
                            onStart={() => Navigate.workout(navigation, row.section.routine.id, state.scheduleId)}
                            onEditEnd={setEditingEnd}
                            onMarkFinished={() => reportFailure(viewModel.markFinished(row.section, state.scheduleId), snackbar.show, `${row.section.routine.name} could not be marked as finished.`)}
                        />
                    </View>
                );
            case 'label':
                return <SectionLabel text={row.text} />;
            case 'logged':
                return <LoggedExerciseCard logged={row.logged} onDelete={() => setPendingDelete(row.logged)} />;
            case 'notDone':
                return <NotDoneCard exercise={row.exercise} />;
        }
    };

    const body = () : React.JSX.Element =>
    {
        if (state.loading)
        {
            return <LoadingBox />;
        }
        if (rows.length === 0)
        {
            const future = state.date.isAfter(state.today);
            return (
                <EmptyState
                    icon={AppIcons.eventBusy}
                    title={future ? 'Rest day' : 'Nothing logged'}
                    subtitle={future ? 'No routines are planned for this day.' : 'No routines were scheduled and no exercises were logged.'}
                />
            );
        }
        return (
            <FlatList
                data={rows}
                keyExtractor={(row) => row.key}
                renderItem={({ item }) => renderRow(item)}
                contentContainerStyle={styles.list}
                testID="dayDetailList"
            />
        );
    };

    return (
        <ScreenScaffold title={Formatters.longDate(date)} onBack={() => navigation.goBack()} snackbar={snackbar} testID="dayDetailScreen">
            {body()}
            {pendingDelete != null ? (
                <ConfirmDialog
                    title="Delete this log entry?"
                    message={`The ${pendingDelete.exerciseName} session logged on this day will be removed from your history.`}
                    confirmLabel="Delete"
                    destructive
                    onConfirm={() =>
                    {
                        reportFailure(viewModel.deleteEntry(pendingDelete.entry.id), snackbar.show, 'That log entry could not be deleted.');
                        setPendingDelete(null);
                    }}
                    onDismiss={() => setPendingDelete(null)}
                />
            ) : null}
            {editingEnd != null ? (
                <TimeOfDayDialog
                    title="When did it end?"
                    description={`${editingEnd.routineName} is recorded as ending at ${Formatters.timeOfDay(editingEnd.completedAt)}. Set the time it really ended and its length is worked out again.`}
                    initialMillis={editingEnd.completedAt}
                    onConfirm={(time) => saveEnd(editingEnd, time.hour, time.minute)}
                    onDismiss={() => setEditingEnd(null)}
                />
            ) : null}
        </ScreenScaffold>
    );
}

interface RoutineHeaderProps
{
    section : RoutineSection;
    state : DayDetailUiState;
    onStart : () => void;
    onEditEnd : (completion : WorkoutCompletion) => void;
    onMarkFinished : () => void;
}

function RoutineHeader({ section, state, onStart, onEditEnd, onMarkFinished } : RoutineHeaderProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const dayState = sectionDayState(section, state);
    const canStart = state.date.equals(state.today) && section.status == null && !section.adHoc;
    const completion = section.completion;
    const times = workoutTimesLabel(completion);
    const name = section.routine.name;
    return (
        <View testID={`routineSection-${name}`}>
            <Text variant="headlineSmall">{name}</Text>
            {section.routine.description.trim().length > 0
                ? <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>{section.routine.description}</Text>
                : null}
            {times != null && completion != null ? (
                <View style={styles.timesRow}>
                    <Icon source={AppIcons.schedule} size={16} color={theme.colors.onSurfaceVariant} />
                    <Text variant="bodyMedium" style={[styles.timesText, { color: theme.colors.onSurfaceVariant }]} testID={`routineTimes-${name}`}>{times}</Text>
                    <IconButton icon={AppIcons.edit} size={18} iconColor={theme.colors.onSurfaceVariant} onPress={() => onEditEnd(completion)} accessibilityLabel={`Change when ${name} ended`} style={styles.editEnd} testID={`editEnd-${name}`} />
                </View>
            ) : null}
            <View style={styles.headerRow}>
                {/* The badge pins itself to the start of its parent so that it hugs its label in a column. In this row that would hold it at the top, above the text and buttons beside it, so it gets a parent of its own for the row to centre. */}
                <View>
                    <StatusBadge state={dayState} label={section.adHoc && section.status == null ? 'In progress' : dayState.label} />
                </View>
                {section.adHoc
                    ? <Text variant="labelMedium" style={[styles.offPlan, { color: theme.colors.onSurfaceVariant }]}>Not on the plan</Text>
                    : null}
                <View style={styles.flex} />
                {canStart
                    ? <Button mode="contained-tonal" icon={AppIcons.play} onPress={onStart} testID={`startSection-${name}`}>Start</Button>
                    : null}
                {canMarkFinished(section, state.date, state.today)
                    ? <Button mode="contained-tonal" icon={AppIcons.check} onPress={onMarkFinished} testID={`markFinished-${name}`}>Mark as finished</Button>
                    : null}
            </View>
        </View>
    );
}

function LoggedExerciseCard({ logged, onDelete } : { logged : LoggedExercise; onDelete : () => void }) : React.JSX.Element
{
    const theme = useAppTheme();
    const entry = logged.entry;
    const setsText = loggedSetsText(entry);
    const timing = loggedTimingLabel(entry, logged.neighbourTimes);
    const rests = WorkoutTiming.restsBefore(entry.metric, entry.sets, logged.neighbourTimes);
    // "Warm-up 1" needs more room than "Set 1", and one width for the whole card keeps the values in a column.
    const labelWidth = entry.sets.some((set) => set.warmup) ? WARMUP_LABEL_WIDTH : SET_LABEL_WIDTH;
    return (
        <AppCard borderColor={withAlpha(theme.colors.primary, 0.3)} testID={`loggedEntry-${logged.exerciseName}`}>
            <View style={[styles.cardTitleRow, styles.loggedTitle]}>
                <View style={[styles.checkBox, { backgroundColor: theme.colors.primary, borderRadius: theme.shapes.extraSmall }]}>
                    <Icon source={AppIcons.check} size={16} color={theme.colors.onPrimary} />
                </View>
                <Text variant="titleMedium" numberOfLines={1} style={styles.flex}>{logged.exerciseName}</Text>
                <Text variant="labelLarge" style={{ color: theme.colors.primary }}>{setsText}</Text>
                <OverflowMenu
                    accessibilityLabel="Entry actions"
                    testID={`entryMenu-${logged.exerciseName}`}
                    actions={[{ label: 'Delete entry', icon: AppIcons.delete, onPress: onDelete, destructive: true, testID: 'menuDeleteEntry' }]}
                />
            </View>
            {timing != null
                ? <Text variant="bodySmall" style={[styles.timing, { color: theme.colors.onSurfaceVariant }]} testID={`loggedTiming-${logged.exerciseName}`}>{timing}</Text>
                : null}
            {entry.sets.map((set, index) => (
                <View key={index} style={styles.setRow}>
                    <Text variant="labelLarge" style={{ width: labelWidth, color: theme.colors.onSurfaceVariant }}>{setLabel(entry.sets, index)}</Text>
                    {set.skipped ? (
                        <>
                            <Icon source={AppIcons.skipNext} size={16} color={theme.colors.onSurfaceVariant} />
                            <Text variant="bodyMedium" style={[styles.skippedText, { color: theme.colors.onSurfaceVariant }]}>Skipped</Text>
                        </>
                    ) : (
                        <>
                            <Text variant="bodyLarge">{Formatters.metricValue(entry.metric, set.value, entry.distanceUnit)}</Text>
                            {set.weight > 0 ? <Text variant="bodyLarge" style={styles.weightText}>{`× ${Formatters.load(set.weight, entry.weightUnit, logged.bodyweight)}`}</Text> : null}
                        </>
                    )}
                    {rests[index] != null ? (
                        <Text variant="labelMedium" style={[styles.restText, { color: theme.colors.onSurfaceVariant }]}>
                            {`rest ${Formatters.elapsed(rests[index] as number)}`}
                        </Text>
                    ) : null}
                </View>
            ))}
        </AppCard>
    );
}

function NotDoneCard({ exercise } : { exercise : Exercise }) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <AppCard containerColor={theme.colors.surfaceContainerLow} contentStyle={styles.notDoneContent} testID={`notDone-${exercise.name}`}>
            <View style={styles.cardTitleRow}>
                <Icon source={AppIcons.skipNext} size={24} color={theme.colors.onSurfaceVariant} />
                <View style={styles.flex}>
                    <Text variant="bodyLarge" style={{ color: theme.colors.onSurfaceVariant }}>{exercise.name}</Text>
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{Formatters.setsSummary(exercise)}</Text>
                </View>
            </View>
        </AppCard>
    );
}

const styles = StyleSheet.create({
    list: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 32, gap: 10 },
    divider: { marginVertical: 12 },
    headerRow: { flexDirection: 'row', alignItems: 'center', marginTop: 8, minHeight: 40 },
    timesRow: { flexDirection: 'row', alignItems: 'center', marginTop: 4 },
    timesText: { marginLeft: 6, flexShrink: 1 },
    editEnd: { margin: 0, marginLeft: 2 },
    timing: { marginTop: -4, marginBottom: 6 },
    restText: { flex: 1, textAlign: 'right' },
    offPlan: { marginLeft: 8 },
    flex: { flex: 1 },
    cardTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    loggedTitle: { marginBottom: 8 },
    checkBox: { padding: 4 },
    setRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 3 },
    skippedText: { marginLeft: 4 },
    weightText: { marginLeft: 16 },
    notDoneContent: { paddingHorizontal: 16, paddingVertical: 12 }
});
