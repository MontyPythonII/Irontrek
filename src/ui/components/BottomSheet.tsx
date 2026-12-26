import React, { ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { withAlpha } from '../theme/ColorMath';
import { useAppTheme } from '../theme/AppTheme';

interface BottomSheetProps
{
    onDismiss : () => void;
    children : ReactNode;
    testID? : string;
}

/*
 * BottomSheet
 * Modal Material 3 bottom sheet: scrim, rounded top corners, drag handle, and the system back gesture or a scrim tap dismisses it. It is mounted only while open, like Compose's ModalBottomSheet.
 */
export function BottomSheet({ onDismiss, children, testID } : BottomSheetProps) : React.JSX.Element
{
    const theme = useAppTheme();
    const insets = useSafeAreaInsets();
    return (
        <Modal visible transparent animationType="slide" onRequestClose={onDismiss} statusBarTranslucent navigationBarTranslucent>
            <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
                <Pressable style={[styles.scrim, { backgroundColor: withAlpha(theme.colors.scrim, 0.32) }]} onPress={onDismiss} accessibilityLabel="Close sheet" testID="sheetScrim" />
                <View
                    style={[styles.sheet, {
                        backgroundColor: theme.colors.surfaceContainerLow,
                        borderTopLeftRadius: theme.shapes.extraLarge,
                        borderTopRightRadius: theme.shapes.extraLarge,
                        paddingBottom: insets.bottom,
                        maxHeight: '92%'
                    }]}
                    testID={testID}
                >
                    <View style={[styles.handle, { backgroundColor: theme.colors.onSurfaceVariant }]} />
                    <View style={styles.body}>{children}</View>
                </View>
            </KeyboardAvoidingView>
        </Modal>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1, justifyContent: 'flex-end' },
    scrim: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
    // The sheet is capped at 92% of the height left above the keyboard. Its body may shrink to fit that cap (content that scrolls gives up the height), and anything that still cannot fit is clipped rather than drawn past the sheet's edge.
    sheet: { paddingTop: 0, overflow: 'hidden' },
    body: { flexShrink: 1 },
    handle: { alignSelf: 'center', width: 32, height: 4, borderRadius: 2, marginTop: 22, marginBottom: 22, opacity: 0.4 }
});
