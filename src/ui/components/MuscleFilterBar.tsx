import React from 'react';
import { ScrollView, StyleProp, StyleSheet, ViewStyle } from 'react-native';
import { MuscleGroup } from '../../domain/model/MuscleGroup';
import { ChoiceChip } from './Forms';

interface MuscleFilterBarProps
{
    groups : readonly MuscleGroup[];
    selected : MuscleGroup | null;
    onSelect : (group : MuscleGroup | null) => void;
    testIDPrefix : string;
    style? : StyleProp<ViewStyle>;
}

/*
 * MuscleFilterBar
 * One row of chips that narrows a list of exercises to a muscle group: "All", then each group that is in use. It scrolls sideways so a long list of groups never pushes the exercises down the screen, and it is not drawn at all until some exercise has been tagged. Tapping the chosen group again goes back to all.
 */
export function MuscleFilterBar({ groups, selected, onSelect, testIDPrefix, style } : MuscleFilterBarProps) : React.JSX.Element | null
{
    if (groups.length === 0)
    {
        return null;
    }
    return (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={[styles.bar, style]} contentContainerStyle={styles.chips} testID={`${testIDPrefix}-bar`}>
            <ChoiceChip label="All" selected={selected == null} onPress={() => onSelect(null)} testID={`${testIDPrefix}-all`} />
            {groups.map((group) => (
                <ChoiceChip
                    key={group.storageKey}
                    label={group.displayName}
                    selected={selected === group}
                    onPress={() => onSelect(selected === group ? null : group)}
                    testID={`${testIDPrefix}-${group.storageKey}`}
                />
            ))}
        </ScrollView>
    );
}

const styles = StyleSheet.create({
    bar: { flexGrow: 0 },
    chips: { gap: 8, paddingVertical: 2 }
});
