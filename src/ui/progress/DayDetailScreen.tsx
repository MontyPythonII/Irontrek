import { RouteProp, useRoute } from '@react-navigation/native';
import React, { useMemo, useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { Button, Divider, Icon, Text } from 'react-native-paper';
import { DayState } from '../../domain/logic/DayStatus';
import * as Formatters from '../../domain/logic/Formatters';
import { Exercise } from '../../domain/model/Exercise';
import { LocalDate } from '../../domain/model/LocalDate';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { reportFailure } from '../common/Reporting';
import { AppCard, EmptyState, LoadingBox, SectionLabel, StatusBadge, toDayState } from '../components/Common';
import { ConfirmDialog } from '../components/Dialogs';
import { OverflowMenu } from '../components/OverflowMenu';
import { ScreenScaffold, useSnackbar } from '../components/ScreenScaffold';
import { Navigate, RootParamList, useAppNavigation } from '../navigation/Routes';
import { withAlpha } from '../theme/ColorMath';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { DayDetailUiState, DayDetailViewModel, initialDayDetailState, LoggedExercise, RoutineSection } from './ProgressViewModels';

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

/*
 * DayDetailScreen
 * One day's results: each scheduled routine with its outcome, the exercises logged under it with per-set values, exercises not done, and any logged work outside the plan.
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
    const rows = useMemo(() => buildDayRows(state), [state]);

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
        </ScreenScaffold>
    );
}

function RoutineHeader({ section, state, onStart } : { section : RoutineSection; state : DayDetailUiState; onStart : () => void }) : React.JSX.Element
{
    const theme = useAppTheme();
    const dayState = sectionDayState(section, state);
    const canStart = state.date.equals(state.today) && section.status == null && !section.adHoc;
    return (
        <View testID={`routineSection-${section.routine.name}`}>
            <Text variant="headlineSmall">{section.routine.name}</Text>
            {section.routine.description.trim().length > 0
                ? <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>{section.routine.description}</Text>
                : null}
            <View style={styles.headerRow}>
                <StatusBadge state={dayState} label={section.adHoc && section.status == null ? 'In progress' : dayState.label} />
                {section.adHoc
                    ? <Text variant="labelMedium" style={[styles.offPlan, { color: theme.colors.onSurfaceVariant }]}>Not on the plan</Text>
                    : null}
                <View style={styles.flex} />
                {canStart
                    ? <Button mode="contained-tonal" icon={AppIcons.play} onPress={onStart} testID={`startSection-${section.routine.name}`}>Start</Button>
                    : null}
            </View>
        </View>
    );
}

function LoggedExerciseCard({ logged, onDelete } : { logged : LoggedExercise; onDelete : () => void }) : React.JSX.Element
{
    const theme = useAppTheme();
    const entry = logged.entry;
    const performed = entry.performedSets.length;
    const setsText = performed === entry.sets.length ? `${entry.sets.length} sets` : `${performed}/${entry.sets.length} sets`;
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
            {entry.sets.map((set, index) => (
                <View key={index} style={styles.setRow}>
                    <Text variant="labelLarge" style={[styles.setLabel, { color: theme.colors.onSurfaceVariant }]}>{`Set ${index + 1}`}</Text>
                    {set.skipped ? (
                        <>
                            <Icon source={AppIcons.skipNext} size={16} color={theme.colors.onSurfaceVariant} />
                            <Text variant="bodyMedium" style={[styles.skippedText, { color: theme.colors.onSurfaceVariant }]}>Skipped</Text>
                        </>
                    ) : (
                        <>
                            <Text variant="bodyLarge">{Formatters.metricValue(entry.metric, set.value, entry.distanceUnit)}</Text>
                            {set.weight > 0 ? <Text variant="bodyLarge" style={styles.weightText}>{`× ${Formatters.weight(set.weight, entry.weightUnit)}`}</Text> : null}
                        </>
                    )}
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
    offPlan: { marginLeft: 8 },
    flex: { flex: 1 },
    cardTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    loggedTitle: { marginBottom: 8 },
    checkBox: { padding: 4 },
    setRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 3 },
    setLabel: { width: 56 },
    skippedText: { marginLeft: 4 },
    weightText: { marginLeft: 16 },
    notDoneContent: { paddingHorizontal: 16, paddingVertical: 12 }
});
