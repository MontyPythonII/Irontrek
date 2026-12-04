import { NavigationContainerRefWithCurrent, StackActions } from '@react-navigation/native';
import { useCallback, useEffect } from 'react';
import { IronTrekNative } from '../../native/IronTrekNative';
import { RootParamList } from './Routes';

// Text shared from another app is treated as a share code candidate; the import screen validates it. Each share opens its own import page, as the original pushes a new import destination.
export function openSharedText(navigation : NavigationContainerRefWithCurrent<RootParamList>, text : string | null | undefined) : boolean
{
    const code = text?.trim() ?? '';
    if (code.length === 0 || !navigation.isReady())
    {
        return false;
    }
    navigation.dispatch(StackActions.push('Import', { code }));
    return true;
}

/*
 * useSharedTextImport
 * Routes text shared into the app to the import screen: the launch intent once navigation is ready, and later shares delivered while the app is running.
 */
export function useSharedTextImport(navigation : NavigationContainerRefWithCurrent<RootParamList>) : () => void
{
    useEffect(() =>
    {
        const subscription = IronTrekNative?.addListener('onSharedText', (event) => openSharedText(navigation, event.text));
        return () => subscription?.remove();
    }, [navigation]);

    // Called from the container's onReady; the native side hands the launch text out only once.
    return useCallback(() =>
    {
        openSharedText(navigation, IronTrekNative?.consumeInitialSharedText());
    }, [navigation]);
}
