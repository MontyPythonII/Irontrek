import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Text, TouchableRipple } from 'react-native-paper';
import { useAppTheme } from '../theme/AppTheme';

interface TabRowProps
{
    tabs : readonly string[];
    selectedIndex : number;
    onSelect : (index : number) => void;
    testIDPrefix? : string;
}

/*
 * TabRow
 * Material 3 primary tabs: equal-width labels with a rounded indicator under the selected one and a divider along the bottom.
 */
export function TabRow({ tabs, selectedIndex, onSelect, testIDPrefix = 'tab' } : TabRowProps) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <View style={[styles.row, { backgroundColor: theme.colors.surface, borderBottomColor: theme.colors.surfaceVariant }]} accessibilityRole="tablist">
            {tabs.map((label, index) =>
            {
                const selected = index === selectedIndex;
                return (
                    <TouchableRipple
                        key={label}
                        style={styles.tab}
                        onPress={() => onSelect(index)}
                        accessibilityRole="tab"
                        accessibilityState={{ selected }}
                        testID={`${testIDPrefix}-${label}`}
                    >
                        <View style={styles.tabContent}>
                            <View style={styles.labelBox}>
                                <Text variant="titleSmall" style={[styles.label, { color: selected ? theme.colors.primary : theme.colors.onSurfaceVariant }]}>{label}</Text>
                                <View style={[styles.indicator, { backgroundColor: selected ? theme.colors.primary : 'transparent' }]} />
                            </View>
                        </View>
                    </TouchableRipple>
                );
            })}
        </View>
    );
}

const styles = StyleSheet.create({
    row: { flexDirection: 'row', borderBottomWidth: 1 },
    tab: { flex: 1, height: 48 },
    tabContent: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
    // The indicator spans the label, as Compose's PrimaryTabRow does.
    labelBox: { alignItems: 'stretch' },
    label: { textAlign: 'center' },
    indicator: { height: 3, borderTopLeftRadius: 3, borderTopRightRadius: 3, marginTop: 12 }
});
