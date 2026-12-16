package com.openmausbot.companion

import android.app.NotificationManager
import android.net.Uri
import android.os.Build
import androidx.browser.customtabs.CustomTabsIntent
import androidx.lifecycle.Lifecycle
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Condition
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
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
        val stages = CopyOnWriteArrayList<String>()
        val started = System.nanoTime()
        fun stage(value: String) { stages += "$value@${TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started)}ms" }
        val launch = AtomicReference("pending")
        val firstRun = linkedSetOf<String>()
        fun response(name: String, body: String, mime: String = "application/json"): MockResponse {
            stage("$name:200")
            return MockResponse().setHeader("Content-Type", mime).setBody(body)
        }
        val inputReceived = CountDownLatch(1)
        val released = CountDownLatch(1)
        source.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                val path = request.requestUrl!!.encodedPath
                if (path.endsWith("/control")) {
                    if (request.body.clone().readUtf8().contains("release")) released.countDown()
                    val action = Regex("\"action\":\"(take|renew|release)\"").find(request.body.clone().readUtf8())?.groupValues?.get(1) ?: "unknown"
                    return response("control-$action", """{"owned":true}""")
                }
                if (path.endsWith("/join")) return response("join", """{"joinUrl":"/vps-viewer/$id/vnc.html","viewer":{"id":"$id","basePath":"/vps-viewer/$id/","metadataPath":"/vps-viewer/$id/metadata","socketPath":"/vps-viewer/$id/websockify"}}""")
                if (path.endsWith("/metadata")) return response("metadata", """{"password":"fixture-vnc-password"}""")
                if (path.endsWith("/core/fixture.js")) return response("module", "export const ready = true;", "text/javascript")
                if (path.endsWith("/vnc.html")) return response("html", """<!doctype html><body>viewer-fixture-loading<script type="module">
                    try {
                    const module = await import('./core/fixture.js');
                    const info = await (await fetch('./metadata')).json();
                    const target = new URL('./websockify', location.href); target.protocol = 'ws:';
                    const socket = new WebSocket(target); socket.binaryType = 'arraybuffer';
                    socket.onopen = () => { document.body.textContent = 'viewer-fixture-websocket-open'; socket.send(new Uint8Array([1, 2, 3])); };
                    socket.onerror = () => document.body.textContent = 'viewer-fixture-websocket-error';
                    socket.onclose = event => document.body.textContent = 'viewer-fixture-websocket-closed:' + event.code;
                    socket.onmessage = event => { document.body.textContent = module.ready && info.password === 'fixture-vnc-password' && event.data instanceof ArrayBuffer ? 'viewer-fixture-connected' : 'viewer-fixture-invalid-message:' + Object.prototype.toString.call(event.data); };
                    } catch (error) { document.body.textContent = 'viewer-fixture-error:' + error.name; }
                    </script></body>""", "text/html; charset=utf-8")
                if (path.endsWith("/websockify")) {
                    stage("websocket:101")
                    return MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) { stage("upstream-open:binary-sent=${webSocket.send("RFB fixture".encodeUtf8())}") }
                        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                            stage("upstream-input:bytes=${bytes.size}")
                            if (bytes.toByteArray().contentEquals(byteArrayOf(1, 2, 3))) inputReceived.countDown()
                        }
                        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { stage("upstream-failure:${t.javaClass.simpleName}") }
                    })
                }
                if (path.endsWith("/viewer-close")) return response("viewer-close", "{}")
                stage("unknown:404")
                return MockResponse().setResponseCode(404)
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
            prepareBrowser(device, firstRun)
            stage("browser-prepared")
            compose.runOnUiThread {
                scope.launch {
                    try {
                        val refusal = app.desktopViewers.open(compose.activity) { session.openDesktopViewer(bot).also(handle::set) }
                        launch.set(if (refusal == null) "opened" else "refused")
                    } catch (error: kotlinx.coroutines.CancellationException) { launch.set("cancelled"); throw error }
                }
            }
            val connected = device.wait(Condition<UiDevice, Boolean> { browser ->
                if (Build.VERSION.SDK_INT >= 34) instrumentation.uiAutomation.clearCache()
                browser.hasObject(By.text("viewer-fixture-connected"))
            }, 15_000) == true
            assertTrue(if (connected) "" else "launch=${launch.get()}, handleOpen=${handle.get()?.isOpen}, stages=${stages.take(24)}, firstRun=$firstRun, ui=${runCatching { safeUiSummary(device) }.getOrDefault("[unavailable]")}", connected)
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

    private fun prepareBrowser(device: UiDevice, firstRun: MutableSet<String>) {
        MockWebServer().use { page ->
            page.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest) = MockResponse().setHeader("Content-Type", "text/html; charset=utf-8")
                    .setHeader("Connection", "close").setBody("<!doctype html><body>browser-fixture-ready</body>")
            }
            page.start(java.net.InetAddress.getByName("127.0.0.1"), 0)
            val url = Uri.parse("http://127.0.0.1:${page.port}/")
            compose.runOnUiThread {
                CustomTabsIntent.Builder().build().launchUrl(compose.activity, url)
            }
            val ready = device.wait(Condition<UiDevice, Boolean> { browser ->
                if (browser.hasObject(By.text("browser-fixture-ready"))) true
                else {
                    val ids = listOf("terms_accept", "signin_fre_dismiss_button", "signin_fre_stay_signed_out_button")
                    val next = ids.firstNotNullOfOrNull { id ->
                        if (id in firstRun) null else browser.findObject(By.res("com.android.chrome", id))?.takeIf { it.isEnabled }?.let { id to it }
                    }
                    if (next != null) { firstRun += next.first; next.second.click() }
                    else if ("decline-sync" !in firstRun && browser.hasObject(By.pkg("com.android.chrome").text("Turn on sync?"))) {
                        browser.findObject(By.pkg("com.android.chrome").text("No thanks"))?.let { firstRun += "decline-sync"; it.click() }
                    }
                    false
                }
            }, 15_000) == true
            assertTrue(if (ready) "" else "browser preparation failed, firstRun=$firstRun, ui=${runCatching { safeUiSummary(device) }.getOrDefault("[unavailable]")}", ready)
            device.pressBack()
            compose.waitUntil(5000) { compose.activity.lifecycle.currentState == Lifecycle.State.RESUMED }
        }
    }

    private fun safeUiSummary(device: UiDevice): String {
        fun safe(value: String?): String {
            val text = value.orEmpty()
            if (Regex("(?i)https?://|127\\.0\\.0\\.1|localhost|/vps-viewer/|bearer|cookie|password|[A-Za-z0-9_-]{32,}|/[A-Za-z0-9_-]{16,}/").containsMatchIn(text)) return "[redacted]"
            return text.replace('\r', ' ').replace('\n', ' ').replace('\t', ' ').take(96)
        }
        val nodes = java.util.ArrayDeque<UiObject2>()
        nodes.addAll(device.findObjects(By.depth(0)))
        val result = mutableListOf<String>()
        while (nodes.isNotEmpty() && result.size < 60) {
            val node = nodes.removeFirst()
            result += runCatching {
                nodes.addAll(node.children.take(10))
                "${safe(node.applicationPackage)}:${safe(node.resourceName)}:${safe(node.text)}:${safe(node.contentDescription)}"
            }.getOrDefault("[stale-node]")
        }
        return result.joinToString(" | ")
    }
}
