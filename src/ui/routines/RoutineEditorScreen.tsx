import { RouteProp, useRoute } from '@react-navigation/native';
import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Button, Chip, Icon, IconButton, RadioButton, Text, TextInput, TouchableRipple } from 'react-native-paper';
import * as Formatters from '../../domain/logic/Formatters';
import * as Supersets from '../../domain/logic/Supersets';
import { MAX_SLOT_OPTIONS } from '../../domain/model/Routine';
import { useAppContainer, useObservable, useSettings, useViewModel } from '../common/AppContext';
import { AppCard, EmptyState, IndexBadge, LoadingBox, SectionLabel } from '../components/Common';
import { OverflowMenu } from '../components/OverflowMenu';
import { ScreenScaffold } from '../components/ScreenScaffold';
import { RootParamList, useAppNavigation } from '../navigation/Routes';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';
import { ExercisePickerSheet } from './ExercisePickerSheet';
import { alternativeTargets, initialRoutineEditorState, RoutineEditorState, RoutineEditorViewModel, SlotDraft, slotGroups, usedExerciseIds } from './RoutineEditorViewModel';

// Why the exercise picker is open: to append new slots or to add an option to one slot.
type PickerTarget = { kind : 'newSlots' } | { kind : 'alternative'; slotIndex : number };

/*
 * PickerRules
 * Which exercises the picker refuses and why, and which ones a pick moves out of another slot.
 */
interface PickerRules
{
    disabledIds : ReadonlySet<number>;
    disabledLabel? : string;
    movableIds? : ReadonlySet<number>;
}

// New slots can only take exercises the routine does not use yet. An alternative can also be one the routine already uses elsewhere, which then moves into the slot, so only that slot's own choices are refused.
function pickerRules(state : RoutineEditorState, picker : PickerTarget) : PickerRules
{
    if (picker.kind === 'newSlots')
    {
        return { disabledIds: usedExerciseIds(state) };
    }
    const targets = alternativeTargets(state, picker.slotIndex);
    return { disabledIds: targets.inSlot, disabledLabel: 'Already a choice here', movableIds: targets.elsewhere };
}

// What the list of a slot's choices says above it. With "Remember exercise choice" on, completing one of them makes it the selected one, so the workout opens on whichever was done last.
export function choicesHint(rememberChoice : boolean) : string
{
    return rememberChoice
        ? 'Choices · the selected one shows first. It changes to whichever you did last.'
        : 'Choices · the selected one shows first when the workout starts.';
}

// What a slot's card says about the superset or circuit it is part of, such as "Superset · 1 of 2". Null when the slot stands alone.
export function blockCaptionOf(groups : readonly number[], slotIndex : number) : string | null
{
    const block = Supersets.blockOf(groups, slotIndex);
    return block.length < 2 ? null : `${Supersets.blockLabel(block.length)} · ${block.indexOf(slotIndex) + 1} of ${block.length}`;
}

/*
 * RoutineEditorScreen
 * Create or edit a routine. Each slot card lists its exercise options; tapping one makes it the default, the × removes it, and "Add an alternative" adds a choice (an exercise already in the routine moves into the slot). Slots reorder with the arrows in their menu, which also links a slot with the one below it into a superset; linked slots are joined by a bar that can unlink them.
 */
export function RoutineEditorScreen() : React.JSX.Element
{
    const container = useAppContainer();
    const navigation = useAppNavigation();
    const route = useRoute<RouteProp<RootParamList, 'RoutineEditor'>>();
    const viewModel = useViewModel(() => new RoutineEditorViewModel(container.repository, route.params?.routineId ?? 0));
    const state = useObservable(viewModel.state, initialRoutineEditorState());
    const theme = useAppTheme();
    const [picker, setPicker] = useState<PickerTarget | null>(null);
    const groups = slotGroups(state.slots);

    useEffect(() =>
    {
        if (state.saved)
        {
            navigation.goBack();
        }
    }, [state.saved, navigation]);

    const body = () : React.JSX.Element =>
    {
        if (state.loading)
        {
            return <LoadingBox />;
        }
        if (state.loadFailed)
        {
            return <EmptyState icon={AppIcons.repeat} title="Could not open this routine" subtitle="Go back and try again." />;
        }
        if (state.missing)
        {
            return <EmptyState icon={AppIcons.delete} title="Routine not found" subtitle="It may have been deleted." />;
        }
        return (
            <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
                <TextInput mode="outlined" label="Routine name" value={state.name} onChangeText={(text) => viewModel.setName(text)} error={state.nameError} testID="routineName" />
                <TextInput mode="outlined" label="Description (optional)" value={state.description} onChangeText={(text) => viewModel.setDescription(text)} multiline numberOfLines={2} style={styles.multiline} testID="routineDescription" />
                <SectionLabel
                    text="Exercises"
                    trailing={<Button icon={AppIcons.add} compact onPress={() => setPicker({ kind: 'newSlots' })} testID="addExercises">Add</Button>}
                />
                {state.slots.length === 0 ? (
                    <Text variant="bodyMedium" style={[styles.emptyHint, { color: theme.colors.onSurfaceVariant }]}>
                        No exercises added yet. Add exercises, then give any of them alternatives so you can choose between, say, pull-ups and lat pulldowns on the day.
                    </Text>
                ) : null}
                {state.slots.map((slot, slotIndex) =>
                {
                    const linked = Supersets.isLinkedToNext(groups, slotIndex);
                    return (
                        <React.Fragment key={`${slotIndex}-${slot.options.map((option) => option.id).join('.')}`}>
                            <SlotCard
                                index={slotIndex}
                                slot={slot}
                                blockCaption={blockCaptionOf(groups, slotIndex)}
                                isFirst={slotIndex === 0}
                                isLast={slotIndex === state.slots.length - 1}
                                linkedToNext={linked}
                                onSetPreferred={(option) => viewModel.setPreferred(slotIndex, option)}
                                onRemoveOption={(option) => viewModel.removeOption(slotIndex, option)}
                                onAddAlternative={() => setPicker({ kind: 'alternative', slotIndex })}
                                onMoveUp={() => viewModel.moveSlot(slotIndex, slotIndex - 1)}
                                onMoveDown={() => viewModel.moveSlot(slotIndex, slotIndex + 1)}
                                onLinkNext={() => viewModel.linkWithNext(slotIndex)}
                                onUnlinkNext={() => viewModel.unlinkFromNext(slotIndex)}
                                onRemoveSlot={() => viewModel.removeSlot(slotIndex)}
                            />
                            {linked ? <LinkBar index={slotIndex} onUnlink={() => viewModel.unlinkFromNext(slotIndex)} /> : null}
                        </React.Fragment>
                    );
                })}
                {state.slots.length > 1 && !groups.some((group) => group !== 0) ? (
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }} testID="supersetHint">
                        To do two exercises back to back, open the first one&apos;s menu and choose &quot;Superset with next&quot;.
                    </Text>
                ) : null}
                <Button mode="contained" onPress={() => viewModel.save()} disabled={state.saving || state.saved} testID="saveButton">
                    {state.isEdit ? 'Save changes' : 'Create routine'}
                </Button>
            </ScrollView>
        );
    };

    return (
        <ScreenScaffold
            title={state.isEdit ? 'Edit routine' : 'New routine'}
            onBack={() => navigation.goBack()}
            actions={<Button onPress={() => viewModel.save()} disabled={state.loading || state.saving || state.saved || state.missing || state.loadFailed} testID="saveAction">Save</Button>}
            errorMessage={state.errorMessage}
            insetBottom
            testID="routineEditor"
        >
            {body()}
            {picker != null ? (
                <ExercisePickerSheet
                    title={picker.kind === 'newSlots' ? 'Add exercises' : 'Add an alternative'}
                    exercises={state.availableExercises}
                    {...pickerRules(state, picker)}
                    multiSelect={picker.kind === 'newSlots'}
                    onDismiss={() => setPicker(null)}
                    onConfirm={(ids) =>
                    {
                        if (picker.kind === 'newSlots')
                        {
                            viewModel.addSlots(ids);
                        }
                        else if (ids[0] != null)
                        {
                            viewModel.addOption(picker.slotIndex, ids[0]);
                        }
                        setPicker(null);
                    }}
                    onCreateNew={() =>
                    {
                        setPicker(null);
                        navigation.navigate('ExerciseEditor', {});
                    }}
                />
            ) : null}
        </ScreenScaffold>
    );
}

// The bar between two linked slots. It says what the link means and is the quickest way to undo it.
function LinkBar({ index, onUnlink } : { index : number; onUnlink : () => void }) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <View style={[styles.linkBar, { backgroundColor: theme.colors.secondaryContainer, borderRadius: theme.shapes.small }]} testID={`linkBar-${index + 1}`}>
            <Icon source={AppIcons.link} size={18} color={theme.colors.onSecondaryContainer} />
            <Text variant="labelLarge" style={[styles.linkText, { color: theme.colors.onSecondaryContainer }]}>Done back to back</Text>
            <Button compact textColor={theme.colors.onSecondaryContainer} onPress={onUnlink} testID={`unlinkNext-${index + 1}`}>Unlink</Button>
        </View>
    );
}

interface SlotCardProps
{
    index : number;
    slot : SlotDraft;
    blockCaption : string | null;
    isFirst : boolean;
    isLast : boolean;
    linkedToNext : boolean;
    onSetPreferred : (option : number) => void;
    onRemoveOption : (option : number) => void;
    onAddAlternative : () => void;
    onMoveUp : () => void;
    onMoveDown : () => void;
    onLinkNext : () => void;
    onUnlinkNext : () => void;
    onRemoveSlot : () => void;
}

function SlotCard({ index, slot, blockCaption, isFirst, isLast, linkedToNext, onSetPreferred, onRemoveOption, onAddAlternative, onMoveUp, onMoveDown, onLinkNext, onUnlinkNext, onRemoveSlot } : SlotCardProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const settings = useSettings();
    const primary = slot.options[slot.preferredIndex] ?? slot.options[0];
    const summary = primary == null ? '' : Formatters.setsSummary(primary);
    const linkAction = linkedToNext
        ? { label: 'Unlink from next', icon: AppIcons.linkOff, onPress: onUnlinkNext, testID: 'menuUnlinkNext' }
        : { label: 'Superset with next', icon: AppIcons.link, onPress: onLinkNext, enabled: !isLast, testID: 'menuLinkNext' };
    return (
        <AppCard testID={`slot-${index + 1}`}>
            <View style={styles.row}>
                <IndexBadge index={index + 1} />
                <View style={[styles.flex, styles.titleBlock]}>
                    {blockCaption != null ? <Text variant="labelMedium" numberOfLines={1} style={{ color: theme.colors.primary }} testID={`slotBlock-${index + 1}`}>{blockCaption}</Text> : null}
                    <Text variant="titleMedium" numberOfLines={1}>{primary?.name ?? ''}</Text>
                    <Text variant="bodySmall" numberOfLines={1} style={{ color: theme.colors.onSurfaceVariant }}>
                        {slot.options.length > 1 ? `${summary} · ${slot.options.length} options` : summary}
                    </Text>
                </View>
                <OverflowMenu
                    accessibilityLabel="Slot actions"
                    testID={`slotMenu-${index + 1}`}
                    actions={[
                        { label: 'Move up', icon: AppIcons.arrowUp, onPress: onMoveUp, enabled: !isFirst, testID: 'menuMoveUp' },
                        { label: 'Move down', icon: AppIcons.arrowDown, onPress: onMoveDown, enabled: !isLast, testID: 'menuMoveDown' },
                        linkAction,
                        { label: 'Remove', icon: AppIcons.delete, onPress: onRemoveSlot, destructive: true, testID: 'menuRemove' }
                    ]}
                />
            </View>
            {slot.options.length > 1 ? (
                <View style={styles.choices}>
                    <Text variant="labelMedium" style={[styles.choicesLabel, { color: theme.colors.onSurfaceVariant }]} testID={`choicesHint-${index + 1}`}>
                        {choicesHint(settings.rememberAlternativeChoice)}
                    </Text>
                    {slot.options.map((option, optionIndex) => (
                        <TouchableRipple key={option.id} onPress={() => onSetPreferred(optionIndex)} testID={`choice-${option.name}`}>
                            <View style={styles.row}>
                                <RadioButton.Android value={String(option.id)} status={optionIndex === slot.preferredIndex ? 'checked' : 'unchecked'} onPress={() => onSetPreferred(optionIndex)} />
                                <View style={styles.flex}>
                                    <Text variant="bodyLarge" numberOfLines={1}>{option.name}</Text>
                                    <Text variant="bodySmall" numberOfLines={1} style={{ color: theme.colors.onSurfaceVariant }}>{Formatters.setsSummary(option)}</Text>
                                </View>
                                <IconButton icon={AppIcons.close} iconColor={theme.colors.onSurfaceVariant} onPress={() => onRemoveOption(optionIndex)} accessibilityLabel={`Remove ${option.name}`} />
                            </View>
                        </TouchableRipple>
                    ))}
                </View>
            ) : null}
            {slot.options.length < MAX_SLOT_OPTIONS ? (
                <Chip mode="outlined" icon={AppIcons.add} onPress={onAddAlternative} style={styles.addChip} testID={`addAlternative-${index + 1}`}>
                    {slot.options.length > 1 ? 'Add another choice' : 'Add an alternative'}
                </Chip>
            ) : null}
        </AppCard>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    row: { flexDirection: 'row', alignItems: 'center' },
    form: { paddingHorizontal: 16, paddingBottom: 32, gap: 12 },
    multiline: { minHeight: 72 },
    emptyHint: { paddingVertical: 12 },
    titleBlock: { marginLeft: 12 },
    // The form's gap would set the bar apart from the two cards it joins, so it pulls them back in.
    linkBar: { flexDirection: 'row', alignItems: 'center', alignSelf: 'center', paddingLeft: 12, paddingRight: 4, marginVertical: -6 },
    // The bar is only as wide as its content, so the label keeps its own width. A flex basis of zero here would squeeze it to nothing.
    linkText: { marginLeft: 8 },
    choices: { marginTop: 10 },
    choicesLabel: { marginBottom: 4 },
    addChip: { alignSelf: 'flex-start', marginTop: 6 }
});
