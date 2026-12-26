import React, { useMemo, useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { Button, Checkbox, RadioButton, Text, TextInput, TouchableRipple } from 'react-native-paper';
import * as Formatters from '../../domain/logic/Formatters';
import { Exercise } from '../../domain/model/Exercise';
import { MuscleGroup } from '../../domain/model/MuscleGroup';
import { BottomSheet } from '../components/BottomSheet';
import { MuscleFilterBar } from '../components/MuscleFilterBar';
import { activeFilter, groupsInUse } from '../exercises/ExerciseListViewModel';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';

const MOVES_HERE_LABEL : string = 'In this routine · moves here';

interface ExercisePickerSheetProps
{
    title : string;
    exercises : readonly Exercise[];
    disabledIds : ReadonlySet<number>;
    disabledLabel? : string;
    movableIds? : ReadonlySet<number>;
    multiSelect : boolean;
    onDismiss : () => void;
    onConfirm : (ids : number[]) => void;
    onCreateNew : () => void;
}

// What a picker row says under the exercise's name: why it cannot be picked, that picking it moves it from elsewhere in the routine, or its sets.
export function pickerRowCaption(exercise : Exercise, disabled : boolean, movable : boolean, disabledLabel : string) : string
{
    if (disabled)
    {
        return disabledLabel;
    }
    return movable ? MOVES_HERE_LABEL : Formatters.setsSummary(exercise);
}

// The rows the picker lists: exercises whose name holds the search text, narrowed to one muscle group when a filter is on.
export function pickerMatches(exercises : readonly Exercise[], query : string, group : MuscleGroup | null) : Exercise[]
{
    const trimmed = query.trim().toLowerCase();
    return exercises.filter((exercise) => (group == null || exercise.muscleGroups.includes(group)) && (trimmed.length === 0 || exercise.name.toLowerCase().includes(trimmed)));
}

/*
 * ExercisePickerSheet
 * Bottom sheet for choosing exercises from the library, by name or by muscle group. Multi-select adds several slots at once; single-select adds one option to an existing slot. An exercise appears once in a routine, so the ones that cannot be picked are disabled with the reason, and the ones a pick would move from another slot say so. Changing the search or the filter keeps what is already ticked.
 */
export function ExercisePickerSheet({ title, exercises, disabledIds, disabledLabel = 'Already in this routine', movableIds, multiSelect, onDismiss, onConfirm, onCreateNew } : ExercisePickerSheetProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const [query, setQuery] = useState<string>('');
    const [muscle, setMuscle] = useState<MuscleGroup | null>(null);
    const [selected, setSelected] = useState<number[]>([]);
    const muscleGroups = useMemo(() => groupsInUse(exercises), [exercises]);
    const muscleFilter = activeFilter(muscle, muscleGroups);
    const filtered = useMemo(() => pickerMatches(exercises, query, muscleFilter), [exercises, query, muscleFilter]);

    const toggle = (id : number) : void =>
    {
        if (!multiSelect)
        {
            setSelected([id]);
            return;
        }
        setSelected((previous) => previous.includes(id) ? previous.filter((value) => value !== id) : [...previous, id]);
    };

    return (
        <BottomSheet onDismiss={onDismiss} testID="exercisePicker">
            <View style={styles.content}>
                <Text variant="titleLarge">{title}</Text>
                <TextInput
                    mode="outlined"
                    placeholder="Search"
                    value={query}
                    onChangeText={setQuery}
                    left={<TextInput.Icon icon={AppIcons.search} />}
                    style={styles.search}
                    testID="pickerSearch"
                />
                <MuscleFilterBar groups={muscleGroups} selected={muscleFilter} onSelect={setMuscle} testIDPrefix="pickerMuscle" style={styles.filterBar} />
                {exercises.length === 0 ? (
                    <Text variant="bodyMedium" style={[styles.emptyText, { color: theme.colors.onSurfaceVariant }]}>No exercises in your library yet.</Text>
                ) : filtered.length === 0 ? (
                    <Text variant="bodyMedium" style={[styles.emptyText, { color: theme.colors.onSurfaceVariant }]} testID="pickerNoMatches">No exercises match.</Text>
                ) : (
                    <FlatList
                        style={styles.list}
                        data={filtered}
                        keyExtractor={(exercise) => String(exercise.id)}
                        keyboardShouldPersistTaps="handled"
                        renderItem={({ item }) =>
                        {
                            const disabled = disabledIds.has(item.id);
                            const checked = selected.includes(item.id);
                            const status = checked ? 'checked' : 'unchecked';
                            // The control gets the row's handler too. Paper keeps a radio button touchable even without one, so a tap on the circle itself would otherwise be swallowed and select nothing.
                            return (
                                <TouchableRipple onPress={() => toggle(item.id)} disabled={disabled} testID={`pick-${item.name}`}>
                                    <View style={styles.option}>
                                        {multiSelect
                                            ? <Checkbox.Android status={status} disabled={disabled} onPress={() => toggle(item.id)} testID={`pickBox-${item.name}`} />
                                            : <RadioButton.Android value={String(item.id)} status={status} disabled={disabled} onPress={() => toggle(item.id)} testID={`pickRadio-${item.name}`} />}
                                        <View style={styles.optionText}>
                                            <Text variant="bodyLarge" numberOfLines={1} style={{ color: disabled ? theme.colors.onSurfaceVariant : theme.colors.onSurface }}>{item.name}</Text>
                                            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }} testID={`pickCaption-${item.name}`}>
                                                {pickerRowCaption(item, disabled, movableIds?.has(item.id) === true, disabledLabel)}
                                            </Text>
                                        </View>
                                    </View>
                                </TouchableRipple>
                            );
                        }}
                    />
                )}
                <View style={styles.actions}>
                    <Button onPress={onCreateNew} testID="pickerNewExercise">New exercise</Button>
                    <View style={styles.flex} />
                    <Button onPress={onDismiss}>Cancel</Button>
                    <Button mode="contained" onPress={() => onConfirm(selected)} disabled={selected.length === 0} style={styles.confirm} testID="pickerConfirm">
                        {multiSelect && selected.length > 1 ? `Add ${selected.length}` : 'Add'}
                    </Button>
                </View>
            </View>
        </BottomSheet>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    // The content and its list may shrink, so on a short screen or above the keyboard the list gives up height and the action row stays in view.
    content: { paddingHorizontal: 20, paddingBottom: 24, flexShrink: 1 },
    search: { marginTop: 12, marginBottom: 8 },
    filterBar: { marginBottom: 8 },
    emptyText: { paddingVertical: 24 },
    list: { maxHeight: 420, flexShrink: 1 },
    option: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6 },
    optionText: { flex: 1, marginLeft: 8 },
    actions: { flexDirection: 'row', alignItems: 'center', marginTop: 12 },
    confirm: { marginLeft: 8 }
});
