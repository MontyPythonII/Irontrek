import React, { useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { Button, FAB, Text } from 'react-native-paper';
import * as Formatters from '../../domain/logic/Formatters';
import * as Supersets from '../../domain/logic/Supersets';
import { Routine } from '../../domain/model/Routine';
import { useAppContainer, useObservable, useViewModel } from '../common/AppContext';
import { reportFailure } from '../common/Reporting';
import { AppCard, ChipRow, EmptyState, IndexBadge, LoadingBox, SectionLabel, StatChip } from '../components/Common';
import { ConfirmDialog } from '../components/Dialogs';
import { OverflowMenu } from '../components/OverflowMenu';
import { ScreenScaffold, useSnackbar } from '../components/ScreenScaffold';
import { Navigate, useAppNavigation } from '../navigation/Routes';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { initialRoutineListState, RoutineListViewModel } from './RoutineListViewModel';

/*
 * RoutineListScreen
 * Routine library. Cards preview every slot, marking slots that offer a choice of exercises and exercises linked into supersets or circuits, and can start, edit, duplicate, share, or delete a routine.
 */
export function RoutineListScreen() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const viewModel = useViewModel(() => new RoutineListViewModel(container.repository, container.settings));
    const state = useObservable(viewModel.uiState, initialRoutineListState());
    const snackbar = useSnackbar();
    const [pendingDelete, setPendingDelete] = useState<Routine | null>(null);
    const onCreate = () : void => navigation.navigate('RoutineEditor', {});

    const body = () : React.JSX.Element =>
    {
        if (state.loading)
        {
            return <LoadingBox />;
        }
        if (state.routines.length === 0)
        {
            return (
                <EmptyState
                    icon={AppIcons.repeat}
                    title="No routines yet"
                    subtitle="Group exercises into a routine such as Push, Pull, or Legs. Add alternatives to any exercise so you can choose on the day."
                    actionLabel="Create a routine"
                    onAction={onCreate}
                />
            );
        }
        return (
            <FlatList
                data={state.routines}
                keyExtractor={(routine) => String(routine.id)}
                contentContainerStyle={styles.list}
                ListHeaderComponent={<SectionLabel text={Formatters.count(state.routines.length, 'routine')} />}
                ItemSeparatorComponent={Separator}
                renderItem={({ item, index }) => (
                    <RoutineCard
                        index={index + 1}
                        routine={item}
                        showDescription={state.showDescriptions}
                        onStart={() => Navigate.workout(navigation, item.id, state.activeSchedule?.id ?? null)}
                        onEdit={() => navigation.navigate('RoutineEditor', { routineId: item.id })}
                        onDuplicate={() => reportFailure(viewModel.duplicate(item), snackbar.show, `${item.name} could not be duplicated.`)}
                        onShare={() => navigation.navigate('Share', { kind: 'routine', id: item.id })}
                        onDelete={() => setPendingDelete(item)}
                    />
                )}
            />
        );
    };

    return (
        <ScreenScaffold title="Routines" fab={<FAB icon={AppIcons.add} label="New routine" onPress={onCreate} testID="newRoutineFab" />} snackbar={snackbar} testID="routineList">
            {body()}
            {pendingDelete != null ? (
                <ConfirmDialog
                    title={`Delete ${pendingDelete.name}?`}
                    message="It will be removed from any schedule that uses it. Exercises and workout history are kept."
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
        </ScreenScaffold>
    );
}

function Separator() : React.JSX.Element
{
    return <View style={styles.separator} />;
}

interface RoutineCardProps
{
    index : number;
    routine : Routine;
    showDescription : boolean;
    onStart : () => void;
    onEdit : () => void;
    onDuplicate : () => void;
    onShare : () => void;
    onDelete : () => void;
}

// The routine's exercises in order. A slot's choices are joined with a slash, and exercises done back to back with a plus, so a superset reads as one step of the routine.
export function slotPreview(routine : Routine) : string
{
    const groups = routine.groups;
    return routine.slots
        .map((slot) => slot.hasAlternatives ? slot.options.map((option) => option.name).join(' / ') : slot.primary.name)
        .map((name, index) => index === 0 ? name : `${Supersets.isLinkedToNext(groups, index - 1) ? ' + ' : ' · '}${name}`)
        .join('');
}

// What a routine's card says about the exercises it links: "1 superset", "2 circuits". One entry per kind, since a routine can have both.
export function blockChips(routine : Routine) : string[]
{
    const kinds = Supersets.blocks(routine.groups).map((block) => Supersets.blockLabel(block.length).toLowerCase());
    return [...new Set(kinds)].map((kind) => Formatters.count(kinds.filter((other) => other === kind).length, kind));
}

function RoutineCard({ index, routine, showDescription, onStart, onEdit, onDuplicate, onShare, onDelete } : RoutineCardProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const choices = routine.slots.filter((slot) => slot.hasAlternatives).length;
    return (
        <AppCard onPress={onEdit} testID={`routineCard-${routine.name}`}>
            <View style={styles.row}>
                <IndexBadge index={index} filled />
                <View style={[styles.flex, styles.titleBlock]}>
                    <Text variant="titleMedium" numberOfLines={1}>{routine.name}</Text>
                    {showDescription && routine.description.trim().length > 0
                        ? <Text variant="bodySmall" numberOfLines={1} style={{ color: theme.colors.onSurfaceVariant }}>{routine.description}</Text>
                        : null}
                </View>
                <OverflowMenu
                    testID={`routineMenu-${routine.name}`}
                    actions={[
                        { label: 'Edit', icon: AppIcons.edit, onPress: onEdit },
                        { label: 'Duplicate', icon: AppIcons.copy, onPress: onDuplicate, testID: 'menuDuplicate' },
                        { label: 'Share', icon: AppIcons.share, onPress: onShare, testID: 'menuShare' },
                        { label: 'Delete', icon: AppIcons.delete, onPress: onDelete, destructive: true, testID: 'menuDelete' }
                    ]}
                />
            </View>
            <ChipRow style={styles.chips}>
                <StatChip text={Formatters.count(routine.exerciseCount, 'exercise')} />
                <StatChip text={Formatters.count(routine.totalSets, 'set')} />
                {routine.totalVolume > 0 ? <StatChip text={`${Formatters.compactNumber(routine.totalVolume)} vol`} /> : null}
                {choices > 0 ? <StatChip text={choices === 1 ? '1 choice' : `${choices} choices`} emphasized /> : null}
                {blockChips(routine).map((text) => <StatChip key={text} text={text} emphasized />)}
            </ChipRow>
            {routine.slots.length > 0
                ? <Text variant="bodySmall" numberOfLines={3} style={[styles.preview, { color: theme.colors.onSurfaceVariant }]}>{slotPreview(routine)}</Text>
                : null}
            <Button mode="contained-tonal" icon={AppIcons.play} onPress={onStart} disabled={routine.isEmpty} style={styles.start} testID={`startRoutine-${routine.name}`}>
                Start workout
            </Button>
        </AppCard>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    row: { flexDirection: 'row', alignItems: 'center' },
    list: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 96 },
    separator: { height: 10 },
    titleBlock: { marginLeft: 12 },
    chips: { marginTop: 10 },
    preview: { marginTop: 8 },
    start: { marginTop: 10 }
});
