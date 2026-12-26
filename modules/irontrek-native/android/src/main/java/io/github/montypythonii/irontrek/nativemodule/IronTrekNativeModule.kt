package io.github.montypythonii.irontrek.nativemodule

import android.app.Activity
import android.app.UiModeManager
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.concurrent.thread

/*
 * IronTrekNativeModule
 * The platform services the React Native app needs beyond Expo's libraries: the workout foreground service and its alerts, a wake-up at the next timer deadline (JavaScript timers stop while the activity is paused), system tones, text shared into the app, Material You palettes, and saving a backup through the system "create document" picker.
 */
class IronTrekNativeModule : Module()
{
    private val mainHandler = Handler(Looper.getMainLooper())
    private var pendingWake : Runnable? = null
    private var deadlineLock : DeadlineWakeLock? = null

    @Volatile
    private var pendingDocument : PendingDocument? = null

    private val context : Context
        get() = requireNotNull(appContext.reactContext) { "React context is not available" }.applicationContext

    override fun definition() = ModuleDefinition {
        Name("IronTrekNative")

        Events(EVENT_WAKE, EVENT_SKIP_REST, EVENT_SHARED_TEXT)

        OnCreate {
            WorkoutTimerService.skipRestListener = { sendEvent(EVENT_SKIP_REST, mapOf<String, Any?>()) }
        }

        // Runs when JavaScript goes away, which includes a reload that never unmounts the workout screen. The notification would otherwise stay behind with a Skip action that reaches nothing.
        OnDestroy {
            WorkoutTimerService.skipRestListener = null
            SharedTextInbox.detach()
            cancelPendingWake()
            pendingDocument?.promise?.resolve(false)
            pendingDocument = null
            appContext.reactContext?.applicationContext?.let { runCatching { WorkoutTimerService.stop(it) } }
        }

        Function("updateWorkoutNotification") { title : String, body : String, endTimeMillis : Double, showSkip : Boolean ->
            runCatching { WorkoutTimerService.update(context, title, body, endTimeMillis.toLong().takeIf { it > 0L }, showSkip) }
            Unit
        }

        Function("alertWorkout") { title : String, body : String ->
            runCatching { WorkoutTimerService.alert(context, title, body) }
            Unit
        }

        Function("stopWorkoutNotification") {
            runCatching { WorkoutTimerService.stop(context) }
            Unit
        }

        // A main-looper callback keeps firing while the activity is paused, unlike JavaScript timers. Its clock stops when the device sleeps, so the CPU is kept awake until the deadline has been handled. The new hold is taken before the old wake is dropped so the lock is never let go in between.
        Function("scheduleWake") { atMillis : Double ->
            deadlineLock().holdUntil(atMillis.toLong())
            removePendingWake()
            val delay = (atMillis.toLong() - System.currentTimeMillis()).coerceAtLeast(0L)
            val runnable = Runnable {
                pendingWake = null
                sendEvent(EVENT_WAKE, mapOf<String, Any?>())
            }
            pendingWake = runnable
            mainHandler.postDelayed(runnable, delay)
            Unit
        }

        Function("cancelWake") {
            cancelPendingWake()
            Unit
        }

        Function("playTone") { kind : String, durationMillis : Int ->
            TonePlayer.play(kind, durationMillis)
            Unit
        }

        Function("areNotificationsEnabled") {
            NotificationManagerCompat.from(context).areNotificationsEnabled()
        }

        // Opens this app's notification settings so the user can re-enable alerts they turned off.
        Function("openNotificationSettings") {
            val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            (appContext.currentActivity ?: context).startActivity(intent)
        }

        // Text handed to the app before JavaScript could take it: a share that arrived while it was loading, else the one the app was launched with (handed out once per launch, even across process death). Calling this also tells the inbox that JavaScript is listening, so later shares arrive as events.
        Function("consumeInitialSharedText") {
            SharedTextInbox.attach { text -> sendEvent(EVENT_SHARED_TEXT, mapOf("text" to text)) }
            SharedTextInbox.takeInitial(appContext.currentActivity)
        }

        Function("getDynamicPalette") {
            DynamicPalette.read(context)
        }

        // Android 12+ draws the splash screen before any app code runs, using the night mode the system stores for this app, so the in-app theme choice is persisted there for the next launch. Older versions can only follow the system setting.
        Function("setAppNightMode") { mode : String ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
            {
                val nightMode = when (mode)
                {
                    "dark" -> UiModeManager.MODE_NIGHT_YES
                    "light" -> UiModeManager.MODE_NIGHT_NO
                    else -> UiModeManager.MODE_NIGHT_AUTO
                }
                runCatching { context.getSystemService(UiModeManager::class.java)?.setApplicationNightMode(nightMode) }
            }
            Unit
        }

        // One picker at a time. A second request used to abandon the first, whose file the picker had already created, and left it empty; it is now answered "not saved" and the first carries on.
        AsyncFunction("saveDocument") { fileName : String, mimeType : String, content : String, promise : Promise ->
            val activity = appContext.currentActivity
            if (activity == null || pendingDocument != null)
            {
                promise.resolve(false)
                return@AsyncFunction
            }
            pendingDocument = PendingDocument(content, promise)
            val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(mimeType)
                .putExtra(Intent.EXTRA_TITLE, fileName)
            try
            {
                activity.startActivityForResult(intent, REQUEST_CREATE_DOCUMENT)
            }
            catch (e : Exception)
            {
                pendingDocument = null
                promise.reject("ERR_SAVE_DOCUMENT", "No app on this device can save the file", e)
            }
        }

        OnActivityResult { activity, payload ->
            if (payload.requestCode != REQUEST_CREATE_DOCUMENT) return@OnActivityResult
            val pending = pendingDocument ?: return@OnActivityResult
            pendingDocument = null
            val uri = payload.data?.data
            if (payload.resultCode != Activity.RESULT_OK || uri == null)
            {
                pending.promise.resolve(false)
                return@OnActivityResult
            }
            // This callback runs on the main thread, and a slow or cloud-backed location would freeze the app for as long as the write takes.
            val resolver = activity.applicationContext.contentResolver
            thread(name = "irontrek-save-document") { writeDocument(resolver, uri, pending) }
        }

        // Normally the activity has already reported the intent (see SharedTextInbox); this covers a build whose MainActivity lacks that call.
        OnNewIntent { intent ->
            SharedTextInbox.offer(intent)
        }
    }

    private fun deadlineLock() : DeadlineWakeLock
    {
        return deadlineLock ?: DeadlineWakeLock(context).also { deadlineLock = it }
    }

    private fun removePendingWake()
    {
        pendingWake?.let { mainHandler.removeCallbacks(it) }
        pendingWake = null
    }

    private fun cancelPendingWake()
    {
        removePendingWake()
        deadlineLock?.release()
    }

    private fun writeDocument(resolver : ContentResolver, uri : Uri, pending : PendingDocument)
    {
        try
        {
            resolver.openOutputStream(uri, "wt")?.use { stream -> stream.write(pending.content.toByteArray(Charsets.UTF_8)) }
                ?: throw IllegalStateException("Could not open the chosen file")
            pending.promise.resolve(true)
        }
        catch (e : Exception)
        {
            pending.promise.reject("ERR_SAVE_DOCUMENT", e.message ?: "Could not write the file", e)
        }
    }

    /*
     * PendingDocument
     * A backup waiting for the user to choose where to save it.
     */
    private class PendingDocument(val content : String, val promise : Promise)

    companion object
    {
        private const val EVENT_WAKE = "onWake"
        private const val EVENT_SKIP_REST = "onSkipRest"
        private const val EVENT_SHARED_TEXT = "onSharedText"
        private const val REQUEST_CREATE_DOCUMENT = 0x1A7E
    }
}
