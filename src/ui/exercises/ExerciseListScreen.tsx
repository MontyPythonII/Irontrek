import React, { useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { FAB, Text, TextInput } from 'react-native-paper';
import * as Formatters from '../../domain/logic/Formatters';
import { Exercise } from '../../domain/model/Exercise';
import { ExerciseMetric } from '../../domain/model/Units';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { reportFailure } from '../common/Reporting';
import { AppCard, ChipRow, EmptyState, IndexBadge, LoadingBox, SectionLabel, StatChip } from '../components/Common';
import { ConfirmDialog } from '../components/Dialogs';
import { OverflowMenu } from '../components/OverflowMenu';
import { ScreenScaffold, useSnackbar } from '../components/ScreenScaffold';
import { useAppNavigation } from '../navigation/Routes';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { ExerciseListUiState, ExerciseListViewModel, initialExerciseListState } from './ExerciseListViewModel';

/*
 * ExerciseListScreen
 * Searchable exercise library. Each card shows the exercise's set defaults as chips and offers edit, duplicate, progress, clear-history, and delete actions.
 */
export function ExerciseListScreen() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const viewModel = useViewModel(() => new ExerciseListViewModel(container.repository, container.settings));
    const state = useObservable(viewModel.uiState, initialExerciseListState());
    const snackbar = useSnackbar();
    const [pendingDelete, setPendingDelete] = useState<Exercise | null>(null);
    const [pendingClear, setPendingClear] = useState<Exercise | null>(null);
    const onCreate = () : void => navigation.navigate('ExerciseEditor', {});

    return (
        <ScreenScaffold
            title="Exercises"
            fab={<FAB icon={AppIcons.add} label="New exercise" onPress={onCreate} testID="newExerciseFab" />}
            snackbar={snackbar}
            testID="exerciseList"
        >
            {state.loading ? <LoadingBox /> : (
                <FlatList
                    data={state.exercises}
                    keyExtractor={(exercise) => String(exercise.id)}
                    contentContainerStyle={styles.list}
                    keyboardShouldPersistTaps="handled"
                    ListHeaderComponent={<ListHeader state={state} onQuery={(value) => viewModel.setQuery(value)} onCreate={onCreate} />}
                    renderItem={({ item, index }) => (
                        <ExerciseCard
                            index={index + 1}
                            exercise={item}
                            sessionCount={state.summaries.get(item.id)?.sessionCount ?? 0}
                            showDescription={state.showDescriptions}
                            onEdit={() => navigation.navigate('ExerciseEditor', { exerciseId: item.id })}
                            onDuplicate={() => reportFailure(viewModel.duplicate(item), snackbar.show, `${item.name} could not be duplicated.`)}
                            onProgress={() => navigation.navigate('ExerciseProgress', { exerciseId: item.id })}
                            onClearHistory={() => setPendingClear(item)}
                            onDelete={() => setPendingDelete(item)}
                        />
                    )}
                    ItemSeparatorComponent={Separator}
                />
            )}
            {pendingDelete != null ? (
                <ConfirmDialog
                    title={`Delete ${pendingDelete.name}?`}
                    message="It will be removed from every routine that uses it and its workout history will be deleted."
                    confirmLabel="Delete"
                    destructive
                    onConfirm={() =>
                    {
                        reportFailure(viewModel.delete(pendingDelete), snackbar.show, `${pendingDelete.name} could not be deleted.`);
                        setPendingDelete(null);
                    }}
                    onDismiss={() => setPendingDelete(null)}
                />
            ) : null}
            {pendingClear != null ? (
                <ConfirmDialog
                    title={`Clear history for ${pendingClear.name}?`}
                    message="All logged sessions for this exercise will be deleted. The exercise itself stays."
                    confirmLabel="Clear"
                    destructive
                    onConfirm={() =>
                    {
                        reportFailure(viewModel.clearHistory(pendingClear), snackbar.show, `The history for ${pendingClear.name} could not be cleared.`);
                        setPendingClear(null);
                    }}
                    onDismiss={() => setPendingClear(null)}
                />
            ) : null}
        </ScreenScaffold>
    );
}

function Separator() : React.JSX.Element
{
    return <View style={styles.separator} />;
}

function ListHeader({ state, onQuery, onCreate } : { state : ExerciseListUiState; onQuery : (value : string) => void; onCreate : () => void }) : React.JSX.Element
{
    const theme = useAppTheme();
    let footer : React.JSX.Element;
    if (state.totalCount === 0)
    {
        footer = (
            <EmptyState
                icon={AppIcons.fitness}
                title="No exercises yet"
                subtitle="Add the lifts and movements you train, then combine them into routines."
                actionLabel="Create an exercise"
                onAction={onCreate}
            />
        );
    }
    else if (state.exercises.length === 0)
    {
        footer = <EmptyState icon={AppIcons.search} title="No matches" subtitle="Try a different search term." />;
    }
    else
    {
        const label = state.exercises.length === state.totalCount
            ? Formatters.count(state.totalCount, 'exercise')
            : `${state.exercises.length} of ${Formatters.count(state.totalCount, 'exercise')}`;
        footer = <SectionLabel text={label} style={styles.countLabel} />;
    }
    return (
        <View>
            <TextInput
                mode="outlined"
                placeholder="Search exercises"
                value={state.query}
                onChangeText={onQuery}
                left={<TextInput.Icon icon={AppIcons.search} />}
                right={state.query.length > 0 ? <TextInput.Icon icon={AppIcons.close} onPress={() => onQuery('')} accessibilityLabel="Clear search" /> : undefined}
                outlineStyle={{ borderRadius: theme.shapes.medium }}
                testID="exerciseSearch"
            />
            {footer}
        </View>
    );
}

interface ExerciseCardProps
{
    index : number;
    exercise : Exercise;
    sessionCount : number;
    showDescription : boolean;
    onEdit : () => void;
    onDuplicate : () => void;
    onProgress : () => void;
    onClearHistory : () => void;
    onDelete : () => void;
}

function ExerciseCard({ index, exercise, sessionCount, showDescription, onEdit, onDuplicate, onProgress, onClearHistory, onDelete } : ExerciseCardProps) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <AppCard onPress={onEdit} testID={`exerciseCard-${exercise.name}`}>
            <View style={styles.row}>
                <IndexBadge index={index} />
                <View style={[styles.flex, styles.titleBlock]}>
                    <Text variant="titleMedium" numberOfLines={1}>{exercise.name}</Text>
                    {showDescription && exercise.description.trim().length > 0
                        ? <Text variant="bodySmall" numberOfLines={1} style={{ color: theme.colors.onSurfaceVariant }}>{exercise.description}</Text>
                        : null}
                </View>
                <OverflowMenu
                    testID={`exerciseMenu-${exercise.name}`}
                    actions={[
                        { label: 'Edit', icon: AppIcons.edit, onPress: onEdit },
                        { label: 'Duplicate', icon: AppIcons.copy, onPress: onDuplicate, testID: 'menuDuplicate' },
                        { label: 'View progress', icon: AppIcons.insights, onPress: onProgress, testID: 'menuProgress' },
                        { label: 'Clear history', icon: AppIcons.history, onPress: onClearHistory, testID: 'menuClearHistory' },
                        { label: 'Delete', icon: AppIcons.delete, onPress: onDelete, destructive: true, testID: 'menuDelete' }
                    ]}
                />
            </View>
            <ChipRow style={styles.chips}>
                <StatChip text={Formatters.count(exercise.setCount, 'set')} />
                <StatChip text={valueChip(exercise)} />
                {exercise.hasWeight ? <StatChip text={weightChip(exercise)} /> : null}
                {exercise.barExercise ? <StatChip text="Barbell" /> : null}
                {exercise.restSeconds > 0 ? <StatChip text={`Rest ${Formatters.restLabel(exercise.restSeconds)}`} /> : null}
                {sessionCount > 0 ? <StatChip text={Formatters.count(sessionCount, 'session')} emphasized /> : null}
            </ChipRow>
        </AppCard>
    );
}

export function valueChip(exercise : Exercise) : string
{
    const sets = exercise.sets;
    const first = sets[0];
    if (first == null)
    {
        return 'No sets';
    }
    if (!sets.every((set) => set.value === first.value))
    {
        return 'Varies';
    }
    if (exercise.metric === ExerciseMetric.REPS)
    {
        return `${Formatters.number(first.value)} reps`;
    }
    if (exercise.metric === ExerciseMetric.TIME)
    {
        return Formatters.duration(Math.trunc(first.value));
    }
    return Formatters.metricValue(ExerciseMetric.DISTANCE, first.value, exercise.distanceUnit);
}

export function weightChip(exercise : Exercise) : string
{
    const weights = exercise.sets.map((set) => set.weight);
    const first = weights[0] ?? 0;
    if (!weights.every((weight) => weight === first))
    {
        return `${Formatters.weight(Math.min(...weights))}–${Formatters.weight(Math.max(...weights))} ${exercise.weightUnit.label}`;
    }
    return Formatters.weight(first, exercise.weightUnit);
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    row: { flexDirection: 'row', alignItems: 'center' },
    list: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 96 },
    separator: { height: 10 },
    countLabel: { marginTop: 6 },
    titleBlock: { marginLeft: 12 },
    chips: { marginTop: 10 }
});
