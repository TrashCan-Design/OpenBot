package com.openmausbot.companion.browser

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import com.openmausbot.companion.core.DesktopViewerRelay
import com.openmausbot.companion.core.ViewerHandle
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

class DesktopViewerLauncher(
    private val app: Application,
    private val scope: CoroutineScope,
) : Application.ActivityLifecycleCallbacks {
    private class Owner(val id: String, val pending: Job?) {
        val foreground = CompletableDeferred<Unit>()
        var handle: ViewerHandle? = null
        var relay: DesktopViewerRelay? = null
        var heartbeat: Job? = null
        var launched = false
        var departed = false
    }
    private class Refusal(val copy: String) : Exception()
    private var active: Owner? = null

    init { app.registerActivityLifecycleCallbacks(this) }

    suspend fun open(activity: Activity, join: suspend () -> ViewerHandle): String? {
        if (!NotificationManagerCompat.from(app).areNotificationsEnabled()) {
            return app.getString(com.openmausbot.companion.R.string.desktop_viewer_notifications_required)
        }
        if ((activity as? LifecycleOwner)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) != true) return null
        val owner = Owner(UUID.randomUUID().toString(), currentCoroutineContext()[Job])
        val previous = active
        active = owner
        var transferred = false
        try {
            previous?.let {
                if (!it.launched && it.pending !== owner.pending) it.pending?.cancel()
                close(it)
            }
            currentCoroutineContext().ensureActive()
            if (active !== owner || (activity as LifecycleOwner).lifecycle.currentState != Lifecycle.State.RESUMED) {
                throw CancellationException("The desktop request changed before launch.")
            }
            ContextCompat.startForegroundService(app, Intent(app, DesktopViewerService::class.java).putExtra(DesktopViewerService.OWNER, owner.id))
            withTimeout(5000) { owner.foreground.await() }
            currentCoroutineContext().ensureActive()
            val handle = join()
            owner.handle = handle
            if (active !== owner || !handle.isOpen) throw CancellationException("Desktop view closed while joining.")
            currentCoroutineContext().ensureActive()
            if (activity.isFinishing || (activity as LifecycleOwner).lifecycle.currentState != Lifecycle.State.RESUMED) {
                throw CancellationException("The app left the screen while joining.")
            }
            val url = handle.externalUrl ?: DesktopViewerRelay(handle, scope).also { owner.relay = it }.start()
            owner.launched = true
            CustomTabsIntent.Builder().setShowTitle(true).setShareState(CustomTabsIntent.SHARE_STATE_OFF).build()
                .launchUrl(activity, Uri.parse(url.toASCIIString()))
            owner.heartbeat = scope.launch {
                val start = System.nanoTime()
                var renewed = start
                while (active === owner) {
                    delay(3000)
                    val now = System.nanoTime()
                    if (!handle.isOpen || now - start > 30L * 60 * 1_000_000_000) { close(owner); break }
                    if (now - renewed >= 20L * 1_000_000_000) {
                        if (!handle.checkLease()) { close(owner); break }
                        renewed = now
                    }
                }
            }
            transferred = true
            return null
        } catch (_: TimeoutCancellationException) { return app.getString(com.openmausbot.companion.R.string.desktop_viewer_failed) }
        catch (error: CancellationException) { throw error }
        catch (error: Refusal) { return error.copy }
        catch (_: Exception) { return app.getString(com.openmausbot.companion.R.string.desktop_viewer_failed) }
        finally { if (!transferred) close(owner) }
    }

    internal val running: Boolean get() = active != null
    internal fun owns(owner: String): Boolean = active?.id == owner
    internal fun foreground(owner: String) { active?.takeIf { it.id == owner }?.foreground?.complete(Unit) }
    internal fun refuse(owner: String, copy: String) {
        val selected = active?.takeIf { it.id == owner } ?: return
        active = null
        selected.foreground.completeExceptionally(Refusal(copy))
    }
    internal fun stop(owner: String) {
        val selected = active?.takeIf { it.id == owner } ?: return
        if (!selected.launched) selected.pending?.cancel()
        scope.launch { close(selected) }
    }
    internal fun serviceLost(owner: String) { stop(owner) }

    private suspend fun close(owner: Owner) = withContext(NonCancellable) {
        owner.heartbeat?.cancel()
        owner.relay?.close()
        runCatching { owner.handle?.close() }
        if (active === owner) {
            active = null
            app.stopService(Intent(app, DesktopViewerService::class.java))
        }
    }

    override fun onActivityResumed(activity: Activity) {
        if (activity !is com.openmausbot.companion.MainActivity) return
        active?.takeIf { it.departed }?.let { owner -> scope.launch { close(owner) } }
    }
    override fun onActivityStopped(activity: Activity) {
        if (activity !is com.openmausbot.companion.MainActivity) return
        active?.let { if (it.launched) it.departed = true else stop(it.id) }
    }
    override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit
}
