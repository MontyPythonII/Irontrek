import React, { createContext, ReactNode, useContext, useEffect, useState } from 'react';
import { AppContainer } from '../../app/AppContainer';
import { Observable } from '../../data/Observable';
import { UserSettings } from '../../data/settings/SettingsRepository';

const ContainerContext = createContext<AppContainer | null>(null);

export function AppContainerProvider({ container, children } : { container : AppContainer; children : ReactNode }) : React.JSX.Element
{
    return <ContainerContext.Provider value={container}>{children}</ContainerContext.Provider>;
}

export function useAppContainer() : AppContainer
{
    const container = useContext(ContainerContext);
    if (container == null)
    {
        throw new Error('AppContainerProvider is missing');
    }
    return container;
}

// Follows an observable for the lifetime of the component; the initial value covers the frames before the first emission.
export function useObservable<T>(observable : Observable<T>, initial : T) : T
{
    const [value, setValue] = useState<{ current : T }>({ current: initial });
    useEffect(() => observable.subscribe((next) => setValue({ current: next })), [observable]);
    return value.current;
}

export function useSettings() : UserSettings
{
    const container = useAppContainer();
    return useObservable(container.settings.settings, container.settings.current());
}

/*
 * Disposable
 * Anything holding subscriptions or timers that must be released when its screen leaves.
 */
export interface Disposable
{
    dispose() : void;
}

// Creates a screen's view model once per mount and disposes it on unmount, mirroring a Compose ViewModel scoped to its back stack entry.
export function useViewModel<T extends Disposable>(factory : () => T) : T
{
    const [viewModel] = useState<T>(factory);
    useEffect(() => () => viewModel.dispose(), [viewModel]);
    return viewModel;
}
