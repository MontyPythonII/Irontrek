import { BottomTabBarProps, createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { CommonActions } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import React from 'react';
import { StyleSheet } from 'react-native';
import { BottomNavigation, Icon, Text } from 'react-native-paper';
import { ExerciseEditorScreen } from '../exercises/ExerciseEditorScreen';
import { ExerciseListScreen } from '../exercises/ExerciseListScreen';
import { HomeScreen } from '../home/HomeScreen';
import { DayDetailScreen } from '../progress/DayDetailScreen';
import { ExerciseProgressScreen } from '../progress/ExerciseProgressScreen';
import { ProgressScreen } from '../progress/ProgressScreen';
import { RoutineEditorScreen } from '../routines/RoutineEditorScreen';
import { RoutineListScreen } from '../routines/RoutineListScreen';
import { ImportScreen } from '../schedules/ImportScreen';
import { ScanScreen } from '../schedules/ScanScreen';
import { ScheduleEditorScreen } from '../schedules/ScheduleEditorScreen';
import { ScheduleListScreen } from '../schedules/ScheduleListScreen';
import { ShareScreen } from '../schedules/ShareScreen';
import { SettingsScreen } from '../settings/SettingsScreen';
import { useAppTheme } from '../theme/AppTheme';
import { ActiveWorkoutScreen } from '../workout/ActiveWorkoutScreen';
import { RootParamList, TabParamList, TOP_LEVEL_DESTINATIONS, TopLevelDestination } from './Routes';

const Stack = createNativeStackNavigator<RootParamList>();
const Tab = createBottomTabNavigator<TabParamList>();

function destinationFor(routeName : string) : TopLevelDestination | undefined
{
    return TOP_LEVEL_DESTINATIONS.find((destination) => destination.route === routeName);
}

// Material 3 navigation bar drawn by Paper, driven by the tab navigator's state so tab presses go through React Navigation's own events.
function AppTabBar({ navigation, state, insets } : BottomTabBarProps) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <BottomNavigation.Bar
            navigationState={state}
            safeAreaInsets={insets}
            style={{ backgroundColor: theme.navigationBar.container }}
            activeIndicatorStyle={{ backgroundColor: theme.navigationBar.indicator }}
            activeColor={theme.colors.onSecondaryContainer}
            inactiveColor={theme.colors.onSurfaceVariant}
            onTabPress={({ route, preventDefault }) =>
            {
                const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
                if (event.defaultPrevented)
                {
                    preventDefault();
                    return;
                }
                navigation.dispatch({ ...CommonActions.navigate(route.name, route.params), target: state.key });
            }}
            renderIcon={({ route, focused, color }) =>
            {
                const destination = destinationFor(route.name);
                const icon = destination == null ? 'circle' : (focused ? destination.selectedIcon : destination.icon);
                return <Icon source={icon} size={24} color={color} />;
            }}
            // Material 3 colours the active label with the secondary role while the icon sits on the secondary container.
            renderLabel={({ route, focused }) => (
                <Text variant="labelMedium" style={[styles.tabLabel, { color: focused ? theme.navigationBar.selectedLabel : theme.colors.onSurfaceVariant }]}>
                    {destinationFor(route.name)?.label ?? route.name}
                </Text>
            )}
            getAccessibilityLabel={({ route }) => destinationFor(route.name)?.label ?? route.name}
            getTestID={({ route }) => `tab-${route.name}`}
        />
    );
}

/*
 * TabsNavigator
 * The five top-level destinations. Back from any tab returns to Home first, matching the original's popUpTo(start) tab switching.
 */
function TabsNavigator() : React.JSX.Element
{
    return (
        <Tab.Navigator
            backBehavior="firstRoute"
            tabBar={(props) => <AppTabBar {...props} />}
            screenOptions={{ headerShown: false, animation: 'shift' }}
        >
            <Tab.Screen name="Home" component={HomeScreen} />
            <Tab.Screen name="Exercises" component={ExerciseListScreen} />
            <Tab.Screen name="Routines" component={RoutineListScreen} />
            <Tab.Screen name="Schedules" component={ScheduleListScreen} />
            <Tab.Screen name="Progress" component={ProgressScreen} />
        </Tab.Navigator>
    );
}

/*
 * AppNavigator
 * Root stack: the tab host plus every full-height screen pushed above it. Pushes and pops cross-fade, as in the original.
 */
export function AppNavigator() : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <Stack.Navigator
            initialRouteName="Tabs"
            screenOptions={{ headerShown: false, animation: 'fade', contentStyle: { backgroundColor: theme.colors.background } }}
        >
            <Stack.Screen name="Tabs" component={TabsNavigator} />
            <Stack.Screen name="ExerciseEditor" component={ExerciseEditorScreen} />
            <Stack.Screen name="ExerciseProgress" component={ExerciseProgressScreen} />
            <Stack.Screen name="RoutineEditor" component={RoutineEditorScreen} />
            <Stack.Screen name="ScheduleEditor" component={ScheduleEditorScreen} />
            <Stack.Screen name="DayDetail" component={DayDetailScreen} />
            <Stack.Screen name="Share" component={ShareScreen} />
            <Stack.Screen name="Import" component={ImportScreen} />
            <Stack.Screen name="Scan" component={ScanScreen} />
            <Stack.Screen name="Workout" component={ActiveWorkoutScreen} />
            <Stack.Screen name="Settings" component={SettingsScreen} />
        </Stack.Navigator>
    );
}

const styles = StyleSheet.create({
    tabLabel: { textAlign: 'center' }
});
