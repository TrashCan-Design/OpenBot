package com.openmausbot.companion

import android.app.NotificationManager
import android.os.Build
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.CompanionClient
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.ConnectionStore
import com.openmausbot.companion.core.Fleet
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.InMemoryOnboardingStore
import com.openmausbot.companion.core.ModelSelection
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.StreamFrame
import com.openmausbot.companion.core.TokenStore
import com.openmausbot.companion.core.ViewerHandle
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import okio.ByteString
import okio.ByteString.Companion.encodeUtf8
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DesktopViewerInstrumentationTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test fun foregroundCustomTabLoadsScopedAssetsAndBinaryFramesThenReleasesOnReturn() {
        val app = compose.activity.application as OpenMausApp
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        if (Build.VERSION.SDK_INT >= 33) {
            android.os.ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(
                "pm grant ${app.packageName} android.permission.POST_NOTIFICATIONS")).use { it.readBytes() }
        }
        val device = UiDevice.getInstance(instrumentation)
        val certificate = HeldCertificate.Builder().addSubjectAlternativeName("localhost").build()
        val serverCertificates = HandshakeCertificates.Builder().heldCertificate(certificate).build()
        val clientCertificates = HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate).build()
        val source = MockWebServer()
        source.useHttps(serverCertificates.sslSocketFactory(), false)
        val id = "c".repeat(32)
        val requests = CopyOnWriteArrayList<RecordedRequest>()
        val inputReceived = CountDownLatch(1)
        val released = CountDownLatch(1)
        source.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                val path = request.requestUrl!!.encodedPath
                if (path.endsWith("/control")) {
                    if (request.body.clone().readUtf8().contains("release")) released.countDown()
                    return MockResponse().setBody("""{"owned":true}""")
                }
                if (path.endsWith("/join")) return MockResponse().setBody("""{"joinUrl":"/vps-viewer/$id/vnc.html","viewer":{"id":"$id","basePath":"/vps-viewer/$id/","metadataPath":"/vps-viewer/$id/metadata","socketPath":"/vps-viewer/$id/websockify"}}""")
                if (path.endsWith("/metadata")) return MockResponse().setBody("""{"password":"fixture-vnc-password"}""")
                if (path.endsWith("/core/fixture.js")) return MockResponse().setBody("export const ready = true;")
                if (path.endsWith("/vnc.html")) return MockResponse().setBody("""<!doctype html><body>viewer-fixture-loading<script type="module">
                    const module = await import('./core/fixture.js');
                    const info = await (await fetch('./metadata')).json();
                    const target = new URL('./websockify', location.href); target.protocol = 'ws:';
                    const socket = new WebSocket(target); socket.binaryType = 'arraybuffer';
                    socket.onopen = () => socket.send(new Uint8Array([1, 2, 3]));
                    socket.onmessage = event => { if (module.ready && info.password === 'fixture-vnc-password' && event.data instanceof ArrayBuffer) document.body.textContent = 'viewer-fixture-connected'; };
                    </script></body>""")
                if (path.endsWith("/websockify")) return MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: Response) { webSocket.send("RFB fixture".encodeUtf8()) }
                    override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                        if (bytes.toByteArray().contentEquals(byteArrayOf(1, 2, 3))) inputReceived.countDown()
                    }
                })
                return MockResponse().setBody("{}")
            }
        }
        source.start()
        val http = OkHttpClient.Builder().sslSocketFactory(clientCertificates.sslSocketFactory(), clientCertificates.trustManager).build()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        var saved = requireNotNull(Connection.parse(source.url("/").toString()))
        val bot = Bot("viewer-bot", "viewer-thread", "Fixture", "", "", true, "green", false, ModelSelection("i", "m"), 1.0, computer = "vm")
        val session = Session(scope, object : ConnectionStore {
            override suspend fun load() = saved
            override suspend fun save(connection: Connection) { saved = connection }
            override suspend fun clear() = Unit
        }, object : TokenStore {
            override suspend fun read(connectionId: String) = TokenStore.ReadResult.Found("fixture-device-bearer")
            override suspend fun save(connectionId: String, token: String) = Unit
            override suspend fun remove(connectionId: String) = Unit
        }, InMemoryOnboardingStore(), { "Fixture" }, clientFactory = { connection, token -> CompanionClient(connection, token, http) },
            eventsFn = { _, _, _ -> flow { emit(StreamFrame(Frame.Hello(cursor = "viewer:1", resumed = false), seq = 1)); awaitCancellation() } },
            hydrateFn = { _, _ -> Fleet(listOf(bot), emptyList()) }, instancesFn = { emptyList() }, liveCallFn = { null }, metadataFn = { throw com.openmausbot.companion.core.APIError.Status(404) })
        val handle = AtomicReference<ViewerHandle?>()
        try {
            runBlocking { session.awaitRestored() }
            session.connect()
            compose.waitUntil(5000) { session.state.value.bot(bot.id) != null && session.status.value is Session.Status.Live }
            compose.runOnUiThread {
                scope.launch { app.desktopViewers.open(compose.activity) { session.openDesktopViewer(bot).also(handle::set) } }
            }
            assertTrue(device.wait(Until.hasObject(By.text("viewer-fixture-connected")), 15_000) == true)
            assertTrue(inputReceived.await(5, TimeUnit.SECONDS))
            assertTrue(app.getSystemService(NotificationManager::class.java).activeNotifications.any {
                it.notification.actions?.any { action -> action.title.toString() == app.getString(R.string.desktop_viewer_stop) } == true
            })
            assertTrue(handle.get()!!.isOpen)
            val viewerRequests = requests.filter { it.requestUrl!!.encodedPath.startsWith("/vps-viewer/") }
            assertTrue(viewerRequests.any { it.requestUrl!!.encodedPath.endsWith("/core/fixture.js") })
            assertTrue(viewerRequests.all { it.getHeader("Authorization") == "Bearer fixture-device-bearer" && it.getHeader("Origin") == null && it.getHeader("Cookie") == null })
            device.pressBack()
            assertTrue(released.await(5, TimeUnit.SECONDS))
            assertFalse(handle.get()!!.isOpen)
        } finally {
            compose.runOnUiThread { app.desktopViewers.onActivityResumed(compose.activity) }
            runBlocking { handle.get()?.close() }
            session.disconnect()
            scope.cancel()
            source.close()
            http.connectionPool.evictAll()
            http.dispatcher.executorService.shutdown()
        }
    }
}
