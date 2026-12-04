import { NavigatorScreenParams, useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { AppIcons } from '../theme/Icons';

/*
 * Routes
 * Typed parameter lists for the five bottom-bar tabs and the full-height screens pushed above them. Dates travel as ISO strings and optional ids as undefined, so params stay serialisable.
 */
export type TabParamList = {
    Home : undefined;
    Exercises : undefined;
    Routines : undefined;
    Schedules : undefined;
    Progress : undefined;
};

export type ShareKind = 'routine' | 'schedule';

export type RootParamList = {
    Tabs : NavigatorScreenParams<TabParamList> | undefined;
    ExerciseEditor : { exerciseId? : number };
    ExerciseProgress : { exerciseId : number };
    RoutineEditor : { routineId? : number };
    ScheduleEditor : { scheduleId? : number };
    DayDetail : { date : string };
    Share : { kind : ShareKind; id : number };
    Import : { code? : string; scanned? : string };
    Scan : undefined;
    Workout : { routineId : number; scheduleId? : number };
    Settings : undefined;
};

export type AppNavigation = NativeStackNavigationProp<RootParamList>;

/*
 * TopLevelDestination
 * The five bottom-bar tabs with their icons and labels.
 */
export interface TopLevelDestination
{
    route : keyof TabParamList;
    label : string;
    icon : string;
    selectedIcon : string;
}

export const TOP_LEVEL_DESTINATIONS : readonly TopLevelDestination[] = [
    { route: 'Home', label: 'Home', icon: AppIcons.homeOutline, selectedIcon: AppIcons.home },
    { route: 'Exercises', label: 'Exercises', icon: AppIcons.fitness, selectedIcon: AppIcons.fitness },
    { route: 'Routines', label: 'Routines', icon: AppIcons.repeat, selectedIcon: AppIcons.repeat },
    { route: 'Schedules', label: 'Schedules', icon: AppIcons.calendarOutline, selectedIcon: AppIcons.calendar },
    { route: 'Progress', label: 'Progress', icon: AppIcons.insights, selectedIcon: AppIcons.insights }
];

export function useAppNavigation() : AppNavigation
{
    return useNavigation<AppNavigation>();
}

// Builders exist so no screen ever hand-assembles navigation targets; tabs are reached through the nested Tabs navigator.
export const Navigate = {
    tab(navigation : AppNavigation, route : keyof TabParamList) : void
    {
        navigation.navigate('Tabs', { screen: route });
    },
    workout(navigation : AppNavigation, routineId : number, scheduleId : number | null) : void
    {
        navigation.navigate('Workout', { routineId, scheduleId: scheduleId ?? undefined });
    },
    dayDetail(navigation : AppNavigation, isoDate : string) : void
    {
        navigation.navigate('DayDetail', { date: isoDate });
    }
};
