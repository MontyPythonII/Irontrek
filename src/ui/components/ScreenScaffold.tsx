import React, { ReactNode, useCallback, useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import { Appbar, Snackbar, Text } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Observable } from '../../data/Observable';
import { useAppTheme } from '../theme/AppTheme';
import { AppIcons } from '../theme/Icons';

const SNACKBAR_DURATION_MILLIS = 4000;

/*
 * SnackbarController
 * Queue of transient messages for one screen, shown one at a time like Compose's SnackbarHostState.
 */
export interface SnackbarMessage
{
    id : number;
    text : string;
}

export interface SnackbarController
{
    current : SnackbarMessage | null;
    show : (message : string) => void;
    dismiss : () => void;
}

let nextSnackbarId = 1;

export function useSnackbar(messages? : Observable<string> | null) : SnackbarController
{
    const [queue, setQueue] = useState<SnackbarMessage[]>([]);
    const show = useCallback((text : string) => setQueue((previous) => [...previous, { id: nextSnackbarId++, text }]), []);
    const dismiss = useCallback(() => setQueue((previous) => previous.slice(1)), []);
    useEffect(() => messages?.subscribe(show), [messages, show]);
    return { current: queue[0] ?? null, show, dismiss };
}

interface ScreenScaffoldProps
{
    title? : string;
    titleContent? : ReactNode;
    onBack? : () => void;
    actions? : ReactNode;
    fab? : ReactNode;
    bottomBar? : ReactNode;
    snackbar? : SnackbarController;
    // A form's validation message. It is pinned under the app bar because Save is offered both there and at the foot of the form, and a message inside a long form is off screen for one of the two.
    errorMessage? : string | null;
    children : ReactNode;
    // Pushed screens own the bottom inset; tab screens sit above the navigation bar, which already accounts for it.
    insetBottom? : boolean;
    contentStyle? : StyleProp<ViewStyle>;
    testID? : string;
}

/*
 * ScreenScaffold
 * Standard page frame: a small top app bar, keyboard-aware content, an optional floating action button and bottom bar, and the snackbar host.
 */
export function ScreenScaffold({ title, titleContent, onBack, actions, fab, bottomBar, snackbar, errorMessage, children, insetBottom = false, contentStyle, testID } : ScreenScaffoldProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const insets = useSafeAreaInsets();
    const bottomPadding = insetBottom && bottomBar == null ? insets.bottom : 0;
    return (
        <View style={[styles.flex, { backgroundColor: theme.colors.background }]} testID={testID}>
            <Appbar.Header mode="small" style={{ backgroundColor: theme.colors.surface }} statusBarHeight={insets.top}>
                {onBack != null ? <Appbar.Action icon={AppIcons.back} onPress={onBack} accessibilityLabel="Back" testID="backButton" /> : null}
                {titleContent != null
                    ? <View style={[styles.flex, onBack == null ? styles.titleInset : null]}>{titleContent}</View>
                    : <Appbar.Content title={title ?? ''} titleStyle={theme.fonts.titleLarge} style={onBack == null ? styles.titleInset : null} />}
                {actions}
            </Appbar.Header>
            {errorMessage != null ? <FormErrorBanner message={errorMessage} /> : null}
            <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
                <View style={[styles.flex, { paddingBottom: bottomPadding }, contentStyle]}>
                    {children}
                    {fab != null ? <View style={styles.fab} pointerEvents="box-none">{fab}</View> : null}
                </View>
                {bottomBar != null ? <View style={{ paddingBottom: insetBottom ? insets.bottom : 0, backgroundColor: theme.colors.surfaceContainer }}>{bottomBar}</View> : null}
            </KeyboardAvoidingView>
            {snackbar != null ? <SnackbarHost controller={snackbar} bottomOffset={bottomPadding + (fab != null ? 72 : 0)} /> : null}
        </View>
    );
}

// Stays until the form is edited, and is read out when it appears so a screen-reader user hears why Save did nothing.
function FormErrorBanner({ message } : { message : string }) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <View style={[styles.errorBanner, { backgroundColor: theme.colors.errorContainer }]} accessibilityRole="alert" accessibilityLiveRegion="polite">
            <Text variant="bodyMedium" style={{ color: theme.colors.onErrorContainer }} testID="errorMessage">{message}</Text>
        </View>
    );
}

function SnackbarHost({ controller, bottomOffset } : { controller : SnackbarController; bottomOffset : number }) : React.JSX.Element
{
    const { current, dismiss } = controller;
    // Each queued message gets a fresh mount so the timer restarts even when two identical messages follow each other.
    return (
        <View style={[styles.snackbarHost, { bottom: bottomOffset }]} pointerEvents="box-none">
            <Snackbar key={current?.id ?? 0} visible={current != null} onDismiss={dismiss} duration={SNACKBAR_DURATION_MILLIS} testID="snackbar">
                {current?.text ?? ''}
            </Snackbar>
        </View>
    );
}

// Two-line app bar title used by screens that show context under their name.
export function AppBarTitle({ title, subtitle } : { title : string; subtitle? : string | null }) : React.JSX.Element
{
    const theme = useAppTheme();
    return (
        <View>
            <Text variant="titleLarge" numberOfLines={1}>{title}</Text>
            {subtitle != null && subtitle.length > 0
                ? <Text variant="bodySmall" numberOfLines={1} style={{ color: theme.colors.onSurfaceVariant }}>{subtitle}</Text>
                : null}
        </View>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    titleInset: { marginLeft: 12 },
    fab: { position: 'absolute', right: 16, bottom: 16 },
    errorBanner: { paddingHorizontal: 16, paddingVertical: 10 },
    snackbarHost: { position: 'absolute', left: 0, right: 0 }
});
