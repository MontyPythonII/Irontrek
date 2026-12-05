import { NativeModule, requireOptionalNativeModule } from 'expo-modules-core';

type IronTrekNativeEvents = {
    onWake : () => void;
    onSkipRest : () => void;
    onSharedText : (event : { text : string }) => void;
};

export type ToneKind = 'ack' | 'beep2' | 'alarm';

export type DynamicPaletteMap = Record<'accent1' | 'accent2' | 'accent3' | 'neutral1' | 'neutral2', Record<string, string>>;

export type AppNightMode = 'system' | 'light' | 'dark';

/*
 * IronTrekNativeModule
 * Type of the local Expo module in modules/irontrek-native (Kotlin on Android, Swift on iOS).
 */
declare class IronTrekNativeModule extends NativeModule<IronTrekNativeEvents>
{
    updateWorkoutNotification(title : string, body : string, endTimeMillis : number, showSkip : boolean) : void;
    alertWorkout(title : string, body : string) : void;
    stopWorkoutNotification() : void;
    scheduleWake(atMillis : number) : void;
    cancelWake() : void;
    playTone(kind : ToneKind, durationMillis : number) : void;
    areNotificationsEnabled() : boolean;
    openNotificationSettings() : void;
    consumeInitialSharedText() : string | null;
    getDynamicPalette() : DynamicPaletteMap | null;
    setAppNightMode(mode : AppNightMode) : void;
    saveDocument(fileName : string, mimeType : string, content : string) : Promise<boolean>;
}

// Null when running without the native build (tests, Expo Go); every caller degrades gracefully.
export const IronTrekNative : IronTrekNativeModule | null = requireOptionalNativeModule<IronTrekNativeModule>('IronTrekNative');
