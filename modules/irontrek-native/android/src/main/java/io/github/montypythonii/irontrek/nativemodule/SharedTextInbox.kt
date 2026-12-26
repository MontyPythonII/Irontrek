package io.github.montypythonii.irontrek.nativemodule

import android.app.Activity
import android.content.Context
import android.content.Intent
import java.lang.ref.WeakReference

/*
 * SharedTextInbox
 * Receives text another app hands to this one (a shared code, or an opened irontrek: link) and keeps it until JavaScript can take it. The activity is singleTask, so a share into an existing task arrives through onNewIntent. React Native and Expo drop that call while their context is still loading, which is exactly the case when Android recreates the task after reclaiming the process, so MainActivity reports every new intent here itself (plugins/withSharedTextInbox.js adds the call). Text that arrives before JavaScript has asked for the launch text waits for that request; text that arrives afterwards is delivered at once.
 */
object SharedTextInbox
{
    private const val PREFERENCES = "irontrek_shared_text"
    private const val KEY_HANDLED_LAUNCH = "handledLaunch"
    private const val LINK_PREFIX = "irontrek:"

    private var pending : String? = null
    private var listener : ((String) -> Unit)? = null
    private var lastOffered : WeakReference<Intent>? = null

    // Called for every intent delivered to the running activity. The activity and the module can both report the same intent, so one that was just seen is ignored.
    @JvmStatic
    @Synchronized
    fun offer(intent : Intent?)
    {
        if (intent == null || lastOffered?.get() === intent) return
        lastOffered = WeakReference(intent)
        val text = textOf(intent) ?: return
        val deliver = listener
        if (deliver != null) deliver(text) else pending = text
    }

    // From here on JavaScript is listening, so new text is delivered straight away instead of being held.
    @Synchronized
    fun attach(onText : (String) -> Unit)
    {
        listener = onText
    }

    @Synchronized
    fun detach()
    {
        listener = null
    }

    // The text to open at startup: one that arrived while JavaScript was loading, else the one the activity was launched with. The launch text is marked as handled either way, because the newer one replaces it.
    @Synchronized
    fun takeInitial(activity : Activity?) : String?
    {
        val launch = unhandledLaunchText(activity)
        val waiting = pending
        pending = null
        return waiting ?: launch
    }

    // Android keeps an activity's original intent for as long as its task exists and hands it back on every cold start, so "already handled" has to outlive the process. It is remembered per task and text: the same code shared into a new task is a new request.
    private fun unhandledLaunchText(activity : Activity?) : String?
    {
        if (activity == null) return null
        val text = textOf(activity.intent) ?: return null
        val marker = "${activity.taskId}:${text.length}:${text.hashCode()}"
        val preferences = activity.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
        if (preferences.getString(KEY_HANDLED_LAUNCH, null) == marker) return null
        preferences.edit().putString(KEY_HANDLED_LAUNCH, marker).apply()
        return text
    }

    // Shared text is a share code candidate; the import screen validates it. Sending apps may pass styled text, which is a CharSequence rather than a String. An opened irontrek: link is the code itself; "irontrek://..." addresses belong to the development client and are left alone.
    private fun textOf(intent : Intent?) : String?
    {
        val text = when (intent?.action)
        {
            Intent.ACTION_SEND -> intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
            Intent.ACTION_VIEW -> intent.dataString?.takeIf { it.startsWith(LINK_PREFIX, ignoreCase = true) && !it.startsWith("$LINK_PREFIX//", ignoreCase = true) }
            else -> null
        }
        return text?.trim()?.takeIf { it.isNotEmpty() }
    }
}
