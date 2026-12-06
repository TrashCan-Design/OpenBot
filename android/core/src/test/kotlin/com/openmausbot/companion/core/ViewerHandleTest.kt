package com.openmausbot.companion.core

import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.decodeFromString
import kotlinx.coroutines.flow.emitAll

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ViewerHandleTest {
    private val id = "a".repeat(32)
    private fun descriptor(join: String = "/vps-viewer/$id/vnc.html") = Json.parseToJsonElement("""{
        "joinUrl":"$join",
        "viewer":{"id":"$id","basePath":"/vps-viewer/$id/","metadataPath":"/vps-viewer/$id/metadata","socketPath":"/vps-viewer/$id/websockify"}
    }""").jsonObject

    @Test fun onlyOriginallyRelativeExactDescriptorsAuthorizeAViewerRelay() {
        val destination = assertIs<ViewerHandle.Destination.Relay>(ViewerHandle.destination(descriptor()))
        assertEquals("/vps-viewer/$id/metadata", destination.descriptor.path("metadata"))
        assertIs<ViewerHandle.Destination.External>(ViewerHandle.destination(descriptor("https://paired.example/vps-viewer/$id/vnc.html")))
        for (path in listOf("//outside.example/vnc.html", "/vps-viewer/$id/vnc.html?secret=x", "/vps-viewer/$id/vnc.html#password=x", "/vps-viewer/$id/../vnc.html")) {
            assertFailsWith<IllegalArgumentException> { ViewerHandle.destination(descriptor(path)) }
        }
        val wrong = descriptor().toString().replace("/metadata", "/outside")
        assertFailsWith<IllegalArgumentException> { ViewerHandle.destination(Json.parseToJsonElement(wrong).jsonObject) }
    }

    @Test fun relayResourcesRejectTraversalQueriesArbitraryAssetsAndAbsoluteUrls() {
        val descriptor = ViewerHandle.Descriptor(id)
        for (resource in listOf("vnc.html", "metadata", "websockify", "core/rfb.js", "core/input/keysym.js", "vendor/pako/lib/zlib/inflate.js")) {
            assertEquals("/vps-viewer/$id/$resource", descriptor.path(resource))
        }
        for (resource in listOf("../metadata", "core/../secret.js", "core/%2e%2e/secret.js", "metadata?x=y", "https://outside.example/a.js", "core/foo.json", "api/config", "vendor/a.js#x")) {
            assertFailsWith<IllegalArgumentException> { descriptor.path(resource) }
        }
    }

    @Test fun closingAndInvalidatingAreOnceOnlyAndNeverDescribeSecrets() = runTest {
        val cleanup = AtomicInteger()
        val invalidations = AtomicInteger()
        val handle = ViewerHandle("bot", "thread", "connection", "private-lease", ViewerHandle.destination(descriptor()),
            current = { true }, request = { error("no request") }, connect = { _, _ -> error("no socket") },
            cleanup = { cleanup.incrementAndGet(); Unit })
        handle.onInvalidated { invalidations.incrementAndGet() }
        assertTrue(handle.isOpen)
        assertFalse(handle.toString().contains(id))
        val first = async { handle.close() }
        val second = async { handle.close() }
        first.await(); second.await()
        handle.invalidate()
        assertFalse(handle.isOpen)
        assertEquals(1, cleanup.get())
        assertEquals(1, invalidations.get())
        assertFailsWith<IllegalStateException> { handle.resource("metadata") }
    }

    @Test fun everyCloseCallerWaitsForTheSingleCleanupResultIncludingReentrantLaunches() = runTest {
        for (fail in listOf(false, true)) {
            val entered = kotlinx.coroutines.CompletableDeferred<Unit>()
            val release = kotlinx.coroutines.CompletableDeferred<Unit>()
            val observer = kotlinx.coroutines.CompletableDeferred<Result<Unit>>()
            val cleanup = AtomicInteger()
            val handle = ViewerHandle("bot", "thread", "connection", "lease", ViewerHandle.destination(descriptor()),
                current = { true }, request = { error("no request") }, connect = { _, _ -> error("no socket") },
                cleanup = {
                    cleanup.incrementAndGet()
                    entered.complete(Unit)
                    release.await()
                    if (fail) throw IllegalStateException("release refused")
                })
            handle.onInvalidated {
                backgroundScope.launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) {
                    observer.complete(runCatching { handle.close() })
                }
            }
            val first = async { runCatching { handle.close() } }
            entered.await()
            val second = async { runCatching { handle.close() } }
            runCurrent()
            assertFalse(first.isCompleted)
            assertFalse(second.isCompleted)
            assertFalse(observer.isCompleted)
            assertFalse(handle.isOpen)
            assertEquals(1, cleanup.get())
            release.complete(Unit)
            val results = listOf(first.await(), second.await(), observer.await(), runCatching { handle.close() })
            results.forEach { result ->
                assertEquals(!fail, result.isSuccess)
                if (fail) {
                    assertIs<IllegalStateException>(result.exceptionOrNull())
                    assertEquals("release refused", result.exceptionOrNull()?.message)
                }
            }
            assertEquals(1, cleanup.get())
        }
    }

    @Test fun externalHttpsViewerNeverGetsAnAuthenticatedResourceOrSocket() = runTest {
        var requests = 0
        val handle = ViewerHandle("bot", "thread", "connection", "lease", ViewerHandle.destination(descriptor("https://outside.example/viewer")),
            current = { true }, request = { requests++; error("must not authorize") }, connect = { _, _ -> requests++; error("must not authorize") }, cleanup = {})
        assertEquals("https://outside.example/viewer", handle.externalUrl.toString())
        assertFailsWith<IllegalStateException> { handle.resource("metadata") }
        assertFailsWith<IllegalStateException> { handle.socket(object : okhttp3.WebSocketListener() {}) }
        assertEquals(0, requests)
        handle.close()
    }
    @Test fun capturedClientUsesExactViewerAndLeaseWithoutCookiesOrRedirects() = kotlinx.coroutines.runBlocking {
        tlsFixture { server, http ->
            val requests = java.util.concurrent.CopyOnWriteArrayList<okhttp3.mockwebserver.RecordedRequest>()
            server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
                override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): okhttp3.mockwebserver.MockResponse {
                    requests += request
                    val body = when {
                        request.path!!.contains("/join") -> descriptor().toString()
                        request.path!!.contains("/metadata") -> """{"password":null}"""
                        else -> """{"owned":true}"""
                    }
                    return okhttp3.mockwebserver.MockResponse().setBody(body)
                }
            }
            val connection = kotlin.test.assertNotNull(Connection.parse(server.url("/").toString()))
            val source = CompanionClient(connection, "captured-device-token", http)
            val handle = source.desktopViewer("bot", "thread", true) { true }
            val call = handle.resource("metadata")
            call.execute().use { assertEquals(200, it.code) }
            handle.release(call)
            assertTrue(handle.checkLease())
            handle.close(); handle.close()
            assertEquals(1, requests.count { it.path!!.contains("viewer-close") })
            val join = requests.single { it.path!!.contains("/join") }
            assertEquals("/api/bots/bot/local-computer/join", join.requestUrl!!.encodedPath)
            assertEquals("thread", join.requestUrl!!.queryParameter("threadId"))
            assertEquals(handle.controlLeaseId, join.requestUrl!!.queryParameter("controlLeaseId"))
            val close = requests.single { it.path!!.contains("viewer-close") }
            assertEquals(id, close.requestUrl!!.queryParameter("viewerId"))
            assertEquals("thread", close.requestUrl!!.queryParameter("threadId"))
            assertTrue(requests.all { it.getHeader("Authorization") == "Bearer captured-device-token" })
            assertTrue(requests.all { it.getHeader("Cookie") == null && it.getHeader("Origin") == null })
            val controls = requests.filter { it.path!!.contains("/control") }.map {
                Json.parseToJsonElement(it.body.readUtf8()).jsonObject
            }
            assertEquals(listOf("take", "renew", "renew", "release"), controls.map { it["action"]!!.jsonPrimitive.content })
            assertTrue(controls.all { it["controlLeaseId"]!!.jsonPrimitive.content == handle.controlLeaseId })
        }
    }

    @Test fun cancellationOfAnUnansweredJoinReleasesOnlyItsCapturedLease() = kotlinx.coroutines.runBlocking {
        tlsFixture { server, http ->
            val joinEntered = java.util.concurrent.CountDownLatch(1)
            val release = java.util.concurrent.CountDownLatch(1)
            val requests = java.util.concurrent.CopyOnWriteArrayList<okhttp3.mockwebserver.RecordedRequest>()
            server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
                override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): okhttp3.mockwebserver.MockResponse {
                    requests += request
                    if (request.path!!.contains("/join")) {
                        joinEntered.countDown()
                        return okhttp3.mockwebserver.MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.NO_RESPONSE)
                    }
                    if (request.body.clone().readUtf8().contains("release")) release.countDown()
                    return okhttp3.mockwebserver.MockResponse().setBody("""{"owned":true}""")
                }
            }
            val source = CompanionClient(kotlin.test.assertNotNull(Connection.parse(server.url("/").toString())), "token", http)
            val pending = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO).async {
                source.desktopViewer("bot", "thread", false) { true }
            }
            assertTrue(joinEntered.await(5, java.util.concurrent.TimeUnit.SECONDS))
            pending.cancel()
            pending.join()
            assertTrue(release.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertEquals(4, requests.size)
            assertTrue(requests.none { it.path!!.contains("viewer-close") })
            val take = Json.parseToJsonElement(requests.first().body.readUtf8()).jsonObject
            val released = Json.parseToJsonElement(requests.last().body.readUtf8()).jsonObject
            assertEquals(take["controlLeaseId"], released["controlLeaseId"])
        }
    }

    @Test fun aLateJoinCannotSurviveAChangedSourceAndNeverClosesAnUnrelatedHandle() = kotlinx.coroutines.runBlocking {
        tlsFixture { server, http ->
            val current = java.util.concurrent.atomic.AtomicBoolean(true)
            val requests = java.util.concurrent.CopyOnWriteArrayList<okhttp3.mockwebserver.RecordedRequest>()
            server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
                override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): okhttp3.mockwebserver.MockResponse {
                    requests += request
                    if (request.path!!.contains("/join")) { current.set(false); return okhttp3.mockwebserver.MockResponse().setBody(descriptor().toString()) }
                    return okhttp3.mockwebserver.MockResponse().setBody("""{"owned":true}""")
                }
            }
            val source = CompanionClient(kotlin.test.assertNotNull(Connection.parse(server.url("/").toString())), "token", http)
            assertFailsWith<APIError.Transport> { source.desktopViewer("bot", "thread", false) { current.get() } }
            val closes = requests.filter { it.path!!.contains("viewer-close") }
            assertEquals(1, closes.size)
            assertEquals(id, closes.single().requestUrl!!.queryParameter("viewerId"))
            assertEquals(1, requests.count { it.body.clone().readUtf8().contains("release") })
        }
    }

    @Test fun lostOrRefusedRenewalInvalidatesWithoutReacquiringTheLease() = kotlinx.coroutines.runBlocking {
        for (refuse in listOf(false, true)) tlsFixture { server, http ->
            val actions = java.util.concurrent.CopyOnWriteArrayList<String>()
            var joined = false
            server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
                override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): okhttp3.mockwebserver.MockResponse {
                    if (request.path!!.contains("/join")) { joined = true; return okhttp3.mockwebserver.MockResponse().setBody(descriptor().toString()) }
                    if (request.path!!.contains("/control")) {
                        val action = Json.parseToJsonElement(request.body.readUtf8()).jsonObject["action"]!!.jsonPrimitive.content
                        actions += action
                        if (action == "renew" && joined) return if (refuse) okhttp3.mockwebserver.MockResponse().setBody("""{"owned":false}""")
                            else okhttp3.mockwebserver.MockResponse().setResponseCode(503)
                    }
                    return okhttp3.mockwebserver.MockResponse().setBody("""{"owned":true}""")
                }
            }
            val source = CompanionClient(kotlin.test.assertNotNull(Connection.parse(server.url("/").toString())), "token", http)
            val handle = source.desktopViewer("bot", "thread", false) { true }
            assertFalse(handle.checkLease())
            assertFalse(handle.isOpen)
            assertFalse(handle.checkLease())
            handle.close()
            assertEquals(listOf("take", "renew", "renew", "release"), actions.toList())
        }
    }

    @Test fun changingTheSelectedEndpointInvalidatesTheHandleAndCleansOnlyTheOriginalClient() = runTest {
        for (changeSurface in listOf(false, true)) tlsFixture { server, http ->
            val requests = java.util.concurrent.CopyOnWriteArrayList<okhttp3.mockwebserver.RecordedRequest>()
            server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
                override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): okhttp3.mockwebserver.MockResponse {
                    requests += request
                    return okhttp3.mockwebserver.MockResponse().setBody(if (request.path!!.contains("/join")) descriptor().toString() else """{"owned":true}""")
                }
            }
            var saved = kotlin.test.assertNotNull(Connection.parse(server.url("/").toString()))
            val target = CompanionJson.decodeFromString<Bot>("""{
                "id":"bot","threadId":"thread","name":"Fixture","title":"","description":"",
                "notifications":true,"color":"green","unread":false,"modelSelection":{"instanceId":"i","model":"m"},
                "createdAt":1,"computer":"local","cloudBackend":"vps",
                "tasks":[{"threadId":"thread","title":"Host","createdAt":1,"surface":"local"},
                         {"threadId":"selected-thread","title":"VM","createdAt":1,"surface":"vm"},
                         {"threadId":"remote-thread","title":"VPS","createdAt":1,"surface":"cloud"}]
            }""")
            val changes = kotlinx.coroutines.flow.MutableSharedFlow<StreamFrame>()
            val session = Session(
                scope = backgroundScope,
                connectionStore = object : ConnectionStore {
                    override suspend fun load() = saved
                    override suspend fun save(connection: Connection) { saved = connection }
                    override suspend fun clear() = Unit
                },
                tokenStore = object : TokenStore {
                    override suspend fun read(connectionId: String) = TokenStore.ReadResult.Found("source-token")
                    override suspend fun save(connectionId: String, token: String) = Unit
                    override suspend fun remove(connectionId: String) = Unit
                },
                onboardingStore = InMemoryOnboardingStore(), deviceNameProvider = { "fixture" },
                clientFactory = { connection, token -> CompanionClient(connection, token, http) },
                eventsFn = { _, _, _ -> kotlinx.coroutines.flow.flow {
                    emit(StreamFrame(Frame.Hello(cursor = "viewer:1", resumed = false), seq = 1)); emitAll(changes)
                } },
                hydrateFn = { _, _ -> Fleet(listOf(target), emptyList()) },
                instancesFn = { emptyList() }, liveCallFn = { null }, metadataFn = { throw APIError.Status(404) },
            )
            session.awaitRestored()
            session.connect()
            runCurrent()
            advanceTimeBy(100)
            runCurrent()
            assertTrue(session.state.value.bot("bot") != null)
            assertFailsWith<APIError.Transport> { session.openDesktopViewer(target.copy(threadId = "deleted-thread")) }
            assertFailsWith<APIError.Transport> { session.openDesktopViewer(target) }
            assertTrue(requests.isEmpty())
            val remote = session.openDesktopViewer(target.copy(threadId = "remote-thread", computer = "vm"))
            assertEquals("/api/bots/bot/computer/join", requests.single { it.path!!.contains("/join") }.requestUrl!!.encodedPath)
            remote.close()
            requests.clear()
            val handle = session.openDesktopViewer(kotlin.test.assertNotNull(target.forTask("selected-thread")))
            assertEquals("selected-thread", requests.single { it.path!!.contains("/join") }.requestUrl!!.queryParameter("threadId"))
            assertEquals("/api/bots/bot/local-computer/join", requests.single { it.path!!.contains("/join") }.requestUrl!!.encodedPath)
            if (changeSurface) {
                changes.emit(StreamFrame(Frame.Bot(target.copy(tasks = target.tasks!!.map {
                    if (it.threadId == "selected-thread") it.copy(surface = "cloud") else it
                })), seq = 2))
                advanceTimeBy(100)
                runCurrent()
            } else assertTrue(session.updateAddressAndAwait("https://different.example"))
            assertFalse(handle.isOpen)
            handle.close()
            assertEquals(1, requests.count { it.path!!.contains("viewer-close") })
            assertTrue(requests.all { it.requestUrl!!.host == "localhost" && it.getHeader("Authorization") == "Bearer source-token" })
            val closed = requests.single { it.path!!.contains("viewer-close") }
            assertEquals(id, closed.requestUrl!!.queryParameter("viewerId"))
            session.disconnect()
        }
    }

    @Test fun anImmediateLostRenewalNeverJoinsOrReacquires() = kotlinx.coroutines.runBlocking {
        tlsFixture { server, http ->
            val actions = java.util.concurrent.CopyOnWriteArrayList<String>()
            server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
                override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): okhttp3.mockwebserver.MockResponse {
                    assertTrue(request.path!!.contains("/control"))
                    val action = Json.parseToJsonElement(request.body.readUtf8()).jsonObject["action"]!!.jsonPrimitive.content
                    actions += action
                    return okhttp3.mockwebserver.MockResponse().setBody(if (action == "renew") """{"owned":false}""" else """{"owned":true}""")
                }
            }
            val source = CompanionClient(kotlin.test.assertNotNull(Connection.parse(server.url("/").toString())), "token", http)
            assertFailsWith<APIError.Status> { source.desktopViewer("bot", "thread", false) { true } }
            assertEquals(listOf("take", "renew", "release"), actions.toList())
        }
    }

    private suspend fun tlsFixture(test: suspend (okhttp3.mockwebserver.MockWebServer, okhttp3.OkHttpClient) -> Unit) {
        val certificate = okhttp3.tls.HeldCertificate.Builder().addSubjectAlternativeName("localhost").build()
        val serverCertificates = okhttp3.tls.HandshakeCertificates.Builder().heldCertificate(certificate).build()
        val clientCertificates = okhttp3.tls.HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate).build()
        okhttp3.mockwebserver.MockWebServer().use { server ->
            server.useHttps(serverCertificates.sslSocketFactory(), false)
            server.start()
            val http = okhttp3.OkHttpClient.Builder().sslSocketFactory(clientCertificates.sslSocketFactory(), clientCertificates.trustManager)
                .cookieJar(object : okhttp3.CookieJar {
                    override fun saveFromResponse(url: okhttp3.HttpUrl, cookies: List<okhttp3.Cookie>) = Unit
                    override fun loadForRequest(url: okhttp3.HttpUrl) = listOf(okhttp3.Cookie.Builder().name("private-cookie").value("secret").domain(url.host).build())
                }).build()
            try { test(server, http) }
            finally { http.connectionPool.evictAll(); http.dispatcher.executorService.shutdown() }
        }
    }

}
