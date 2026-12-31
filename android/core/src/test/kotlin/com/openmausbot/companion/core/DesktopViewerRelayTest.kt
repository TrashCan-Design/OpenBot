package com.openmausbot.companion.core

import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.ByteString
import okio.ByteString.Companion.encodeUtf8

class DesktopViewerRelayTest {
    private val id = "b".repeat(32)

    private fun handle(server: MockWebServer, cleanup: suspend () -> Unit = {}): ViewerHandle {
        val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).build()
        fun request(path: String) = Request.Builder().url(server.url(path)).header("Authorization", "Bearer paired-private-token").build()
        return ViewerHandle("bot", "thread", "connection", "lease", ViewerHandle.Destination.Relay(ViewerHandle.Descriptor(id)),
            current = { true }, request = { client.newCall(request(it)) },
            connect = { path, listener -> client.newWebSocket(request(path), listener) }, cleanup = cleanup)
    }

    @Test fun everyHttpResourceNeedsTheCapabilityAndExactHostWhileOnlyUpstreamGetsBearer() = runBlocking {
        MockWebServer().use { upstream ->
            upstream.start()
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            val handle = handle(upstream)
            val relay = DesktopViewerRelay(handle, scope)
            try {
                val url = relay.start()
                val browser = OkHttpClient()
                upstream.enqueue(MockResponse().setBody("trusted-page"))
                browser.newCall(Request.Builder().url(url.toString()).build()).execute().use { answer ->
                    assertEquals(200, answer.code)
                    assertEquals("trusted-page", answer.body!!.string())
                    assertFalse(answer.headers.toString().contains("paired-private-token"))
                }
                val received = assertNotNull(upstream.takeRequest(2, TimeUnit.SECONDS))
                assertEquals("/vps-viewer/$id/vnc.html", received.path)
                assertEquals("Bearer paired-private-token", received.getHeader("Authorization"))
                assertEquals(null, received.getHeader("Origin"))
                val prefix = url.path.removeSuffix("vnc.html")
                for ((path, host) in listOf("/metadata" to "127.0.0.1:${url.port}",
                    "${prefix}metadata" to "outside.example", "${prefix}core/%2e%2e/secret.js" to "127.0.0.1:${url.port}")) {
                    Socket("127.0.0.1", url.port).use { socket ->
                        socket.soTimeout = 2000
                        socket.getOutputStream().write("GET $path HTTP/1.1\r\nHost: $host\r\n\r\n".toByteArray())
                        val response = socket.getInputStream().bufferedReader().readLine()
                        assertTrue(response.contains("403") || response.contains("404"))
                    }
                }
                assertEquals(1, upstream.requestCount)
            } finally { relay.close(); handle.close(); scope.cancel() }
        }
    }

    @Test fun nativeCrossSiteDocumentNavigationRequiresTheExactCapabilityAndCannotFetchResourcesOrUpgrade() = runBlocking {
        MockWebServer().use { upstream ->
            upstream.start()
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            val handle = handle(upstream)
            val relay = DesktopViewerRelay(handle, scope)
            try {
                val url = relay.start()
                val host = "127.0.0.1:${url.port}"
                val prefix = url.path.removeSuffix("vnc.html")
                fun request(path: String, mode: String, destination: String, requestHost: String = host, extra: String = ""): Int =
                    Socket("127.0.0.1", url.port).use { socket ->
                        socket.soTimeout = 2000
                        socket.getOutputStream().write(("GET $path HTTP/1.1\r\nHost: $requestHost\r\n" +
                            "Sec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: $mode\r\nSec-Fetch-Dest: $destination\r\n$extra\r\n").toByteArray())
                        socket.getInputStream().bufferedReader().readLine().split(' ')[1].toInt()
                    }
                upstream.enqueue(MockResponse().setBody("trusted-page"))
                assertEquals(200, request(url.path, "navigate", "document"))
                assertEquals("/vps-viewer/$id/vnc.html", assertNotNull(upstream.takeRequest(2, TimeUnit.SECONDS)).path)
                assertEquals(403, request(url.path, "navigate", "document", requestHost = "outside.example"))
                assertEquals(403, request(url.path, "navigate", "document", extra = "Origin: https://outside.example\r\n"))
                assertEquals(404, request("/wrong-capability/vnc.html", "navigate", "document"))
                assertEquals(403, request("${url.path}?other=1", "navigate", "document"))
                assertEquals(403, request(url.path, "navigate", "document", extra = "Content-Length: 1\r\n"))
                assertEquals(403, request(url.path, "navigate", "document", extra = "Transfer-Encoding: chunked\r\n"))
                assertEquals(403, request(url.path, "navigate", "iframe"))
                assertEquals(403, request(url.path, "cors", "document"))
                assertEquals(403, request("${prefix}metadata", "navigate", "document"))
                assertEquals(403, request("${prefix}core/rfb.js", "no-cors", "script"))
                assertEquals(403, request("${prefix}websockify", "websocket", "empty", extra = "Origin: http://$host\r\n"))
                assertEquals(403, request(url.path, "navigate", "document", extra = "Upgrade: websocket\r\n"))
                assertEquals(1, upstream.requestCount)
            } finally { relay.close(); handle.close(); scope.cancel() }
        }
    }

    @Test fun upstreamRedirectNeverContactsAnotherServer() = runBlocking {
        MockWebServer().use { upstream -> MockWebServer().use { outside ->
            upstream.start(); outside.start()
            outside.enqueue(MockResponse().setBody("should not receive bearer"))
            upstream.enqueue(MockResponse().setResponseCode(302).setHeader("Location", outside.url("/steal")))
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            val handle = handle(upstream)
            val relay = DesktopViewerRelay(handle, scope)
            try {
                val url = relay.start()
                OkHttpClient().newCall(Request.Builder().url(url.toString()).build()).execute().use { assertEquals(502, it.code) }
                assertEquals(0, outside.requestCount)
            } finally { relay.close(); handle.close(); scope.cancel() }
        } }
    }

    @Test fun websocketRequiresExactOriginAndCapabilityAndCarriesBinaryBothWays() = runBlocking {
        MockWebServer().use { upstream ->
            upstream.start()
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            val handle = handle(upstream)
            val relay = DesktopViewerRelay(handle, scope)
            val remoteBytes = CountDownLatch(1)
            val browserBytes = CountDownLatch(1)
            val browserClosed = CountDownLatch(1)
            upstream.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) { webSocket.send("RFB 003.008\n".encodeUtf8()) }
                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    assertEquals("client-input", bytes.utf8()); remoteBytes.countDown()
                }
            }))
            try {
                val url = relay.start()
                val path = url.path.removeSuffix("vnc.html") + "websockify"
                Socket("127.0.0.1", url.port).use { socket ->
                    socket.soTimeout = 2000
                    socket.getOutputStream().write(("GET $path HTTP/1.1\r\nHost: 127.0.0.1:${url.port}\r\n" +
                        "Origin: https://outside.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
                        "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n").toByteArray())
                    assertTrue(socket.getInputStream().bufferedReader().readLine().contains("403"))
                }
                assertEquals(0, upstream.requestCount)
                val browser = OkHttpClient().newWebSocket(Request.Builder()
                    .url("ws://127.0.0.1:${url.port}$path").header("Origin", "http://127.0.0.1:${url.port}").build(),
                    object : WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) { webSocket.send("client-input".encodeUtf8()) }
                        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                            assertEquals("RFB 003.008\n", bytes.utf8()); browserBytes.countDown()
                        }
                        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { browserClosed.countDown() }
                        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { browserClosed.countDown() }
                    })
                assertTrue(browserBytes.await(5, TimeUnit.SECONDS))
                assertTrue(remoteBytes.await(5, TimeUnit.SECONDS))
                val request = assertNotNull(upstream.takeRequest(2, TimeUnit.SECONDS))
                assertEquals("/vps-viewer/$id/websockify", request.path)
                assertEquals("Bearer paired-private-token", request.getHeader("Authorization"))
                assertEquals(null, request.getHeader("Origin"))
                Socket("127.0.0.1", url.port).use { second ->
                    second.soTimeout = 2000
                    second.getOutputStream().write(("GET $path HTTP/1.1\r\nHost: 127.0.0.1:${url.port}\r\n" +
                        "Origin: http://127.0.0.1:${url.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
                        "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n").toByteArray())
                    assertTrue(second.getInputStream().bufferedReader().readLine().contains("409"))
                }
                assertEquals(1, upstream.requestCount)
                handle.invalidate()
                assertTrue(browserClosed.await(5, TimeUnit.SECONDS))
                browser.cancel()
            } finally { relay.close(); handle.close(); scope.cancel() }
        }
    }
    @Test fun stalledResourcesCannotGrowTheConnectionBudgetOrReachOtherPaths() = runBlocking {
        MockWebServer().use { upstream ->
            upstream.start()
            val entered = CountDownLatch(8)
            upstream.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
                override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): MockResponse {
                    entered.countDown()
                    return MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.NO_RESPONSE)
                }
            }
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            val handle = handle(upstream)
            val relay = DesktopViewerRelay(handle, scope)
            val clients = mutableListOf<Socket>()
            try {
                val url = relay.start()
                repeat(8) {
                    clients += Socket("127.0.0.1", url.port).apply {
                        soTimeout = 2000
                        getOutputStream().write("GET ${url.path} HTTP/1.1\r\nHost: 127.0.0.1:${url.port}\r\n\r\n".toByteArray())
                    }
                }
                assertTrue(entered.await(5, TimeUnit.SECONDS))
                Socket("127.0.0.1", url.port).use { excess ->
                    excess.soTimeout = 2000
                    assertEquals(-1, excess.getInputStream().read())
                }
                assertEquals(8, upstream.requestCount)
                handle.invalidate()
                clients.forEach {
                    val terminal = it.getInputStream().readBytes().toString(Charsets.US_ASCII)
                    assertTrue(terminal.isEmpty() || terminal == "HTTP/1.1 502 Refused\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n")
                }
            } finally { clients.forEach { it.close() }; relay.close(); handle.close(); scope.cancel() }
        }
    }

}
