package com.openmausbot.companion.browser

import android.app.NotificationManager
import android.app.Service
import android.os.Looper
import android.content.Intent
import androidx.core.app.NotificationManagerCompat
import com.openmausbot.companion.MainActivity
import com.openmausbot.companion.OpenMausApp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Fleet
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.StreamFrame
import com.openmausbot.companion.ui.WiringScene
import com.openmausbot.companion.ui.bot
import kotlinx.coroutines.flow.flow
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = OpenMausApp::class)
@OptIn(ExperimentalCoroutinesApi::class)
class DesktopViewerServiceTest {
    private val app: OpenMausApp get() = RuntimeEnvironment.getApplication() as OpenMausApp

    @Test fun nullOrStaleRestartNeverResurrectsADesktopOrForegroundNotification() {
        val controller = Robolectric.buildService(DesktopViewerService::class.java).create()
        val service = controller.get()
        try {
            assertEquals(Service.START_NOT_STICKY, service.onStartCommand(null, 0, 1))
            assertEquals(Service.START_NOT_STICKY, service.onStartCommand(
                Intent(app, DesktopViewerService::class.java).putExtra(DesktopViewerService.OWNER, "stale"), 0, 2))
            assertNull(service.onBind(null))
            assertNull(shadowOf(service).lastForegroundNotification)
            assertFalse(app.desktopViewers.running)
        } finally { controller.destroy() }
    }

    @Test fun notificationDenialCannotStartAServiceOrDispatchAJoin() = runTest {
        val activity = Robolectric.buildActivity(MainActivity::class.java).setup()
        val manager = app.getSystemService(NotificationManager::class.java)
        shadowOf(manager).setNotificationsEnabled(false)
        try {
            assertFalse(NotificationManagerCompat.from(app).areNotificationsEnabled())
            val result = app.desktopViewers.open(activity.get()) { error("denied notifications must not join") }
            assertEquals(app.getString(R.string.desktop_viewer_notifications_required), result)
            assertFalse(app.desktopViewers.running)
        } finally { activity.pause().stop().destroy() }
    }

    @Test fun foregroundConfirmationPrecedesJoinAndBackgroundCancelsAPendingJoin() = runTest {
        val activity = Robolectric.buildActivity(MainActivity::class.java).setup()
        shadowOf(app.getSystemService(NotificationManager::class.java)).setNotificationsEnabled(true)
        var joined = false
        val pending = launch(start = CoroutineStart.UNDISPATCHED) {
            app.desktopViewers.open(activity.get()) { joined = true; awaitCancellation() }
        }
        val started = generateSequence { shadowOf(app).nextStartedService }
            .first { it.component?.className == DesktopViewerService::class.java.name }
        val owner = assertNotNull(started.getStringExtra(DesktopViewerService.OWNER))
        val controller = Robolectric.buildService(DesktopViewerService::class.java).create()
        try {
            assertFalse(joined)
            assertEquals(Service.START_NOT_STICKY, controller.get().onStartCommand(started, 0, 1))
            val notification = assertNotNull(shadowOf(controller.get()).lastForegroundNotification)
            assertTrue(notification.actions.any { it.title.toString() == app.getString(R.string.desktop_viewer_stop) })
            runCurrent()
            assertTrue(joined)
            app.desktopViewers.onActivityStopped(activity.get())
            runCurrent()
            assertTrue(pending.isCancelled)
            assertFalse(app.desktopViewers.owns(owner))
        } finally {
            pending.cancel()
            controller.destroy()
            activity.pause().stop().destroy()
        }
    }
    @Test fun customTabKeepsItsForegroundOwnerOnDepartureAndReleasesTheCapturedViewerOnReturn() = runTest {
        MockWebServer().use { source ->
            val requests = java.util.concurrent.CopyOnWriteArrayList<okhttp3.mockwebserver.RecordedRequest>()
            source.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
                override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): MockResponse {
                    requests += request
                    return MockResponse().setBody(if (request.path!!.contains("/join"))
                        """{"joinUrl":"https://viewer.example/desktop"}""" else """{"owned":true}""")
                }
            }
            source.start()
            val target = bot(id = "desktop-bot").copy(computer = "vm")
            val scene = WiringScene(
                connection = assertNotNull(Connection.parse(source.url("/").toString())),
                fleet = Fleet(listOf(target), emptyList()),
                events = { flow { emit(StreamFrame(Frame.Hello(cursor = "viewer:1", resumed = false), seq = 1)); awaitCancellation() } },
            )
            scene.session.awaitRestored()
            scene.session.connect()
            awaitCondition { scene.session.state.value.bot(target.id) != null &&
                scene.session.status.value is com.openmausbot.companion.core.Session.Status.Live }
            val handle = scene.session.openDesktopViewer(target)
            val activity = Robolectric.buildActivity(MainActivity::class.java).setup()
            shadowOf(app.getSystemService(NotificationManager::class.java)).setNotificationsEnabled(true)
            val pending = launch(start = CoroutineStart.UNDISPATCHED) {
                assertNull(app.desktopViewers.open(activity.get()) { handle })
            }
            val started = generateSequence { shadowOf(app).nextStartedService }
                .first { it.component?.className == DesktopViewerService::class.java.name }
            val owner = assertNotNull(started.getStringExtra(DesktopViewerService.OWNER))
            val service = Robolectric.buildService(DesktopViewerService::class.java).create()
            try {
                service.get().onStartCommand(started, 0, 1)
                runCurrent()
                assertTrue(pending.isCompleted)
                val launched = assertNotNull(shadowOf(app).nextStartedActivity)
                assertEquals("https://viewer.example/desktop", launched.data.toString())
                assertFalse(launched.extras.toString().contains("device-token"))
                app.desktopViewers.onActivityStopped(activity.get())
                assertTrue(handle.isOpen)
                assertTrue(app.desktopViewers.owns(owner))
                app.desktopViewers.onActivityResumed(activity.get())
                assertFalse(handle.isOpen)
                awaitCondition { !app.desktopViewers.owns(owner) }
                val release = requests.single { it.path!!.contains("/control") && it.body.clone().readUtf8().contains("release") }
                assertEquals("/api/bots/${target.id}/computer/control", release.requestUrl!!.encodedPath)
                assertTrue(release.body.readUtf8().contains(handle.controlLeaseId))
            } finally {
                pending.cancel()
                service.destroy()
                handle.close()
                scene.session.disconnect()
                activity.pause().stop().destroy()
            }
        }
    }

    private fun awaitCondition(condition: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (!condition() && System.nanoTime() < deadline) {
            shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(10))
            Thread.sleep(10)
        }
        assertTrue(condition())
    }

}
