import AudioToolbox
import ExpoModulesCore
import UIKit
import UserNotifications

/*
 * IronTrekNativeModule
 * iOS counterpart of the Android module. iOS suspends the app in the background and has no ongoing notification, so a running rest or timed-set countdown is mirrored as a local notification scheduled for its end time; tones use system sounds. Functions without an iOS equivalent are inert so the shared JavaScript stays platform-agnostic.
 */
public final class IronTrekNativeModule: Module
{
    private static let timerRequestId = "irontrek.timer"
    private var permissionRequested = false

    public func definition() -> ModuleDefinition
    {
        Name("IronTrekNative")

        Events("onWake", "onSkipRest", "onSharedText")

        Function("updateWorkoutNotification") { (title : String, body : String, endTimeMillis : Double, showSkip : Bool) in
            self.scheduleTimerAlert(title: title, endTimeMillis: endTimeMillis)
        }

        Function("alertWorkout") { (_ : String, _ : String) in
        }

        Function("stopWorkoutNotification") {
            UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [IronTrekNativeModule.timerRequestId])
        }

        Function("scheduleWake") { (_ : Double) in
        }

        Function("cancelWake") {
        }

        Function("playTone") { (kind : String, _ : Int) in
            switch kind
            {
            case "ack":
                AudioServicesPlaySystemSound(1104)
            case "beep2":
                AudioServicesPlaySystemSound(1057)
            case "alarm":
                AudioServicesPlaySystemSound(1005)
            default:
                break
            }
        }

        Function("areNotificationsEnabled") { () -> Bool in
            return true
        }

        Function("openNotificationSettings") {
            DispatchQueue.main.async
            {
                if let url = URL(string: UIApplication.openSettingsURLString)
                {
                    UIApplication.shared.open(url)
                }
            }
        }

        Function("consumeInitialSharedText") { () -> String? in
            return nil
        }

        Function("getDynamicPalette") { () -> [String : [String : String]]? in
            return nil
        }

        // The iOS launch screen always follows the system appearance; there is no per-app setting to persist.
        Function("setAppNightMode") { (_ : String) in
        }

        AsyncFunction("saveDocument") { (_ : String, _ : String, _ : String) -> Bool in
            return false
        }
    }

    // Replaces the pending end-of-timer notification; a countdown that is no longer running simply removes it.
    private func scheduleTimerAlert(title : String, endTimeMillis : Double)
    {
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [IronTrekNativeModule.timerRequestId])
        let interval = endTimeMillis / 1000.0 - Date().timeIntervalSince1970
        guard endTimeMillis > 0, interval > 0 else
        {
            return
        }
        if !permissionRequested
        {
            permissionRequested = true
            center.requestAuthorization(options: [.alert, .sound]) { _, _ in }
        }
        let content = UNMutableNotificationContent()
        if title == "Rest"
        {
            content.title = "Rest complete"
            content.body = "Time for your next set"
        }
        else
        {
            content.title = "Set complete"
            content.body = title
        }
        content.sound = .default
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: interval, repeats: false)
        center.add(UNNotificationRequest(identifier: IronTrekNativeModule.timerRequestId, content: content, trigger: trigger))
    }
}
