package com.openmausbot.companion.core

import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import java.net.InetAddress
import java.util.concurrent.TimeUnit
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class ClientTest {
    private lateinit var server: MockWebServer
    private lateinit var connection: Connection
    private lateinit var client: CompanionClient

    @BeforeTest
    fun setUp() {
        server = MockWebServer()
        server.start()
        connection = requireNotNull(Connection.parse(server.url("/").toString()))
        client = CompanionClient(connection, "device-token")
    }

    @AfterTest
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun stopNamesTheConversationsOwnThread() = runBlocking {
        // A room's Stop goes to the room, a bot's to the bot; both name the
        // thread on screen so a sibling thread's turn keeps running (MOCA-148).
        repeat(2) { server.enqueue(json("{}")) }
        client.interruptRoom("g1", "gt2")
        client.interrupt("b1", "t2")
        server.takeRequest().let { request ->
            assertEquals("POST /api/groups/g1/interrupt", "${request.method} ${request.path}")
            assertEquals(mapOf("threadId" to "gt2"), stringBody(request.body.readUtf8()))
        }
        server.takeRequest().let { request ->
            assertEquals("POST /api/bots/b1/interrupt", "${request.method} ${request.path}")
            assertEquals(mapOf("threadId" to "t2"), stringBody(request.body.readUtf8()))
        }
    }

    @Test
    fun replacementTokenIsRestrictedToItsSavedAuthorityForEveryWinningAndRetryRoute() = runBlocking {
        for (trustedFirst in listOf(false, true)) {
            withPairingTlsServers { trusted, other, http ->
                trusted.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
                    override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): MockResponse =
                        when (request.path) {
                            "/api/health" -> json("""{"app":"openbot"}""")
                            "/api/pair" -> json("{}", 502)
                            else -> json("{}", 404)
                        }
                }
                other.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
                    override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest): MockResponse =
                        when (request.path) {
                            "/api/health" -> json("""{"app":"openbot"}""")
                            "/api/pair" -> json(fixtureText("pair-response"), 201)
                            else -> json("{}", 404)
                        }
                }
                val saved = assertNotNull(Connection.parse(trusted.url("/").toString()))
                val trustedRoute = assertNotNull(CompanionEndpoint.create(
                    trusted.url("/").toString(), CompanionEndpointKind.HOSTED, if (trustedFirst) 0 else 100,
                ))
                val otherRoute = assertNotNull(CompanionEndpoint.create(
                    other.url("/").toString(), CompanionEndpointKind.HOSTED, if (trustedFirst) 100 else 0,
                ))
                val invited = saved.copy(
                    host = if (trustedFirst) trustedRoute.host else otherRoute.host,
                    port = if (trustedFirst) trustedRoute.port else otherRoute.port,
                    activeEndpoint = if (trustedFirst) trustedRoute else otherRoute,
                    endpoints = listOf(trustedRoute, otherRoute),
                )
                val replacement = PairingReplacement.fromSavedConnection(saved, "private-saved-token")
                assertFalse(replacement.toString().contains("private-saved-token"))

                val result = CompanionClient.pairFirstReachable(
                    invited, "123456", "Pixel", "route-bound-retry", replacement, http,
                )

                assertEquals(otherRoute, result.connection.activeEndpoint)
                val otherRequests = List(other.requestCount) { assertNotNull(other.takeRequest(5, TimeUnit.SECONDS)) }
                assertTrue(otherRequests.any { it.path == "/api/health" })
                val otherPost = otherRequests.single { it.path == "/api/pair" }
                assertTrue(otherRequests.all { it.path == "/api/health" || it.path == "/api/pair" })
                assertNull(otherPost.getHeader("Authorization"))
                val otherBody = stringBody(otherPost.body.readUtf8())
                assertNull(otherBody["replacesToken"])
                assertEquals("route-bound-retry", otherBody["pairRequestId"])
                assertFalse(otherBody.values.contains("private-saved-token"))
                if (trustedFirst) {
                    assertEquals("/api/health", assertNotNull(trusted.takeRequest(5, TimeUnit.SECONDS)).path)
                    val trustedPost = assertNotNull(trusted.takeRequest(5, TimeUnit.SECONDS))
                    assertEquals("/api/pair", trustedPost.path)
                    assertEquals("private-saved-token", stringBody(trustedPost.body.readUtf8())["replacesToken"])
                }
            }
        }
    }

    @Test
    fun directPairingChecksTheReplacementAuthorityAndNormalizesDefaultPorts() = runBlocking {
        val canonical = assertNotNull(Connection.parse("https://EXAMPLE.test:443/"))
        val capturedRoutes = canonical.endpoints.orEmpty().toMutableList()
        val canonicalReplacement = PairingReplacement.fromSavedConnection(canonical.copy(endpoints = capturedRoutes), "canonical-token")
        capturedRoutes += assertNotNull(CompanionEndpoint.create("https://example.test:444", CompanionEndpointKind.HOSTED, 1))
        assertEquals("canonical-token", canonicalReplacement.tokenFor(assertNotNull(Connection.parse("https://example.test"))))
        assertNull(canonicalReplacement.tokenFor(assertNotNull(Connection.parse("https://example.test:444"))))
        assertNull(canonicalReplacement.tokenFor(assertNotNull(Connection.parse("http://example.test:443"))))
        withPairingTlsServers { trusted, other, http ->
            trusted.enqueue(json(fixtureText("pair-response"), 201))
            other.enqueue(json(fixtureText("pair-response"), 201))
            val saved = assertNotNull(Connection.parse(trusted.url("/").toString()))
            val replacement = PairingReplacement.fromSavedConnection(saved, "private-saved-token")
            CompanionClient.pair(saved, "123456", "Pixel", "direct-trusted", replacement, http)
            val trustedPost = assertNotNull(trusted.takeRequest(5, TimeUnit.SECONDS))
            assertEquals("private-saved-token", stringBody(trustedPost.body.readUtf8())["replacesToken"])

            CompanionClient.pair(assertNotNull(Connection.parse(other.url("/").toString())),
                "123456", "Pixel", "direct-other", replacement, http)
            val otherPost = assertNotNull(other.takeRequest(5, TimeUnit.SECONDS))
            assertNull(stringBody(otherPost.body.readUtf8())["replacesToken"])
            assertNull(otherPost.getHeader("Authorization"))
        }
    }

    @Test
    fun pairingAndIdentityProbesNeverFollowRedirectsToAnotherAuthority() = runBlocking {
        withPairingTlsServers { trusted, other, http ->
            trusted.enqueue(MockResponse().setResponseCode(307).setHeader("Location", other.url("/api/pair")))
            val saved = assertNotNull(Connection.parse(trusted.url("/").toString()))
            val replacement = PairingReplacement.fromSavedConnection(saved, "private-saved-token")
            val error = assertFailsWith<APIError.Status> {
                CompanionClient.pair(saved, "123456", "Pixel", "redirected-post", replacement, http)
            }
            assertEquals(307, error.code)
            val post = assertNotNull(trusted.takeRequest(5, TimeUnit.SECONDS))
            assertEquals("private-saved-token", stringBody(post.body.readUtf8())["replacesToken"])
            assertEquals(0, other.requestCount)

            trusted.enqueue(MockResponse().setResponseCode(302).setHeader("Location", other.url("/api/health")))
            assertFailsWith<PairingRouteError> {
                CompanionClient.pairFirstReachable(saved, "123456", "Pixel", "redirected-probe", replacement, http)
            }
            val probe = assertNotNull(trusted.takeRequest(5, TimeUnit.SECONDS))
            assertEquals("/api/health", probe.path)
            assertEquals("GET", probe.method)
            assertEquals(0L, probe.bodySize)
            assertEquals(0, other.requestCount)
            assertEquals(2, trusted.requestCount)
        }
    }

    @Test
    fun pairingUsesTheRightCredentialFieldAndNoAuthorization() = runBlocking {
        server.enqueue(json(fixtureText("pair-response")))
        val older = CompanionClient.pair(connection, "004209", "Ada's phone")
        assertTrue(older.token.startsWith("omb_"))
        server.takeRequest().let { request ->
            assertEquals("POST", request.method)
            assertEquals("/api/pair", request.path)
            assertEquals(null, request.getHeader("Authorization"))
            assertEquals(
                mapOf("code" to "004209", "deviceName" to "Ada's phone"),
                stringBody(request.body.readUtf8()),
            )
        }

        val token = "omb_pair_" + "a".repeat(43)
        server.enqueue(json(fixtureText("pair-response")))
        CompanionClient.pair(connection, token, "Ada's phone")
        val body = stringBody(server.takeRequest().body.readUtf8())
        assertEquals(token, body["credential"])
        assertFalse("code" in body)
    }

    @Test
    fun cloudDesktopJoinRejectsRedirectsWithoutContactingAnotherServer() = runBlocking {
        MockWebServer().use { other ->
            other.start()
            other.enqueue(json("""{"joinUrl":"https://desktop.example/session/fresh"}"""))
            for (status in listOf(302, 307, 308)) {
                server.enqueue(MockResponse().setResponseCode(status).setHeader("Location", other.url("/redirected")))

                val error = assertFailsWith<APIError.Status> { client.cloudDesktop("b1") }

                assertEquals(status, error.code)
                val request = assertNotNull(server.takeRequest(5, TimeUnit.SECONDS))
                assertEquals("POST", request.method)
                assertEquals("/api/bots/b1/computer/join", request.path)
                assertEquals("Bearer device-token", request.getHeader("Authorization"))
                assertEquals(0, other.requestCount)
            }
        }
    }

    @Test
    fun cloudDesktopNormalizesRelayResponseOverTheAuthenticatedTlsConnection() = runBlocking {
        val certificate = HeldCertificate.Builder().addSubjectAlternativeName("companion.example").build()
        val serverCertificates = HandshakeCertificates.Builder().heldCertificate(certificate).build()
        val clientCertificates = HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate).build()
        MockWebServer().use { secure ->
            secure.useHttps(serverCertificates.sslSocketFactory(), false)
            secure.start()
            val id = "aB0_-".repeat(6) + "ab"
            val path = "/vps-viewer/$id/vnc.html"
            val fragment = "autoconnect=true&password=a%2Bb%26c&path=vps-viewer%2F$id%2Fwebsockify"
            secure.enqueue(json("""{"joinUrl":"$path#$fragment"}"""))
            val secureConnection = requireNotNull(Connection.parse("https://companion.example:${secure.port}"))
            val transport = OkHttpClient.Builder()
                .sslSocketFactory(clientCertificates.sslSocketFactory(), clientCertificates.trustManager)
                .dns(object : Dns {
                    override fun lookup(hostname: String): List<InetAddress> {
                        require(hostname == "companion.example")
                        return listOf(InetAddress.getByName("127.0.0.1"))
                    }
                })
                .build()
            try {
                val result = CompanionClient(secureConnection, "paired-device-token", transport).cloudDesktop("b1")
                assertEquals("https://companion.example:${secure.port}$path#$fragment", result.url.toASCIIString())
                assertEquals(fragment, result.url.rawFragment)
                val request = requireNotNull(secure.takeRequest(5, TimeUnit.SECONDS))
                assertEquals("POST", request.method)
                assertEquals("/api/bots/b1/computer/join", request.path)
                assertEquals("Bearer paired-device-token", request.getHeader("Authorization"))
                assertEquals(null, request.getHeader("Origin"))
                assertEquals(1, secure.requestCount)
            } finally {
                transport.connectionPool.evictAll()
                transport.dispatcher.executorService.shutdown()
            }
        }
    }

    @Test
    fun cloudDesktopRejectsUnreadableUnsafeAndUnprotectedRelayResponsesWithoutRetrying() = runBlocking {
        val relay = "/vps-viewer/${"a".repeat(32)}/vnc.html#password=viewer-secret"
        val invalid = listOf(
            "{}", """{"joinUrl":null}""", """{"joinUrl":7}""", "[]", "not-json",
            """{"joinUrl":"$relay"}""",
            """{"joinUrl":"//evil.example/vnc.html"}""",
            """{"joinUrl":"https://user:secret@desktop.example/vnc.html"}""",
            """{"joinUrl":"http://desktop.example/vnc.html"}""",
        )
        invalid.forEach { body ->
            server.enqueue(json(body))
            assertFailsWith<APIError.Transport> { client.cloudDesktop("b1") }
            val request = requireNotNull(server.takeRequest(5, TimeUnit.SECONDS))
            assertEquals("POST /api/bots/b1/computer/join", "${request.method} ${request.path}")
            assertEquals("Bearer device-token", request.getHeader("Authorization"))
        }
        assertEquals(invalid.size, server.requestCount)
        server.enqueue(json("""{"error":"revoked"}""").setResponseCode(401))
        assertEquals(401, assertFailsWith<APIError.Status> { client.cloudDesktop("b1") }.code)
        assertEquals(invalid.size + 1, server.requestCount)
    }

    @Test
    fun readingCallsMatchTheAllowlist() = runBlocking {
        server.enqueue(json("""{"ok":true}"""))
        server.enqueue(json(fixtureText("bots-paged")))
        server.enqueue(json(fixtureText("thread-page")))
        server.enqueue(json(fixtureText("thread-page")))
        server.enqueue(json("""{"hits":[]}"""))
        server.enqueue(MockResponse()
            .setResponseCode(200)
            .setHeader("Content-Disposition", "attachment; filename=chat.md")
            .setHeader("Content-Type", "text/markdown")
            .setBody("transcript"))
        server.enqueue(json(fixtureText("instances")))
        server.enqueue(json(fixtureText("config")))
        server.enqueue(MockResponse().setResponseCode(200).setBody("pixels"))

        assertEquals(true, client.health()["ok"]?.jsonPrimitive?.content?.toBoolean())
        assertTrue(client.fleet().bots.isNotEmpty())
        assertEquals(2, client.messages("t1", before = "m0").messages.size)
        assertEquals(2, client.messagesAround("t1", "m4").messages.size)
        assertTrue(client.search("needle").isEmpty())
        val exported = client.export("t1", "md")
        assertEquals("chat.md", exported.filename)
        assertEquals("text/markdown", exported.contentType)
        assertTrue(client.instances().isNotEmpty())
        assertEquals("Ada Lovelace", client.config().profile?.name)
        assertEquals("pixels", client.image("t1", "m1").toString(Charsets.UTF_8))

        val requests = List(9) { server.takeRequest() }
        assertEquals(
            listOf(
                "GET /api/health",
                "GET /api/bots?messages=50",
                "GET /api/threads/t1/messages?limit=50&before=m0",
                "GET /api/threads/t1/messages?limit=50&around=m4",
                "GET /api/search?q=needle&limit=40",
                "GET /api/threads/t1/export?format=md",
                "GET /api/instances",
                "GET /api/config",
                "GET /api/threads/t1/messages/m1/image",
            ),
            requests.map { "${it.method} ${it.path}" },
        )
        requests.forEach { assertEquals("Bearer device-token", it.getHeader("Authorization")) }
    }

    @Test
    fun endpointRefreshUsesAuthenticatedWireRouteAndRequiresUsableMetadata() = runBlocking {
        server.enqueue(json(
            """{"serverName":"Mac","endpoints":[{"url":"https://future.example","kind":"future","priority":1},{"url":"https://mac.example","kind":"hosted","priority":0}]}""",
        ))

        val metadata = client.connectionMetadata()

        assertEquals(listOf("https://mac.example"), metadata.endpoints.map { it.url })
        server.takeRequest().let { request ->
            assertEquals("GET", request.method)
            assertEquals("/api/companion/endpoints", request.path)
            assertEquals("Bearer device-token", request.getHeader("Authorization"))
        }
    }

    @Test
    fun createRoomSendsMembersAndMirrorsIosWhitespaceNameRules() = runBlocking {
        val cases = listOf<Pair<String?, Boolean>>(
            "Launch Team" to true,
            null to false,
            "" to false,
            "   " to false,
            "\t" to false,
            " \t\n" to true,
            "\n" to true,
            "\r" to true,
        )
        repeat(cases.size) { server.enqueue(json("""{"group":${roomJson()}}""")) }

        cases.forEachIndexed { index, (name, includesName) ->
            val memberIds = if (index == 0) listOf("b1", "b2") else listOf("b$index")
            val room = client.createRoom(name, memberIds)
            if (index == 0) {
                assertEquals("g-new", room.id)
                assertEquals("Launch Team", room.name)
                assertEquals(listOf("b1", "b2"), room.memberIds)
            }

            val request = server.takeRequest()
            assertEquals("POST", request.method)
            assertEquals("/api/groups", request.path)
            val body = CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject
            assertEquals(
                memberIds,
                body.getValue("memberIds").jsonArray.map { it.jsonPrimitive.content },
            )
            if (includesName) {
                assertEquals(name, body.getValue("name").jsonPrimitive.content)
            } else {
                assertFalse("name" in body)
            }
        }
    }

    @Test
    fun assignSectionUsesTheNarrowAtomicOrganizerRoute() = runBlocking {
        server.enqueue(json("""{"section":"Research","bots":[${botJson()}]}"""))

        val bots = client.assignSection("Research", listOf("b2", "b1"))

        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/sidebar-sections", request.path)
        assertEquals("Bearer device-token", request.getHeader("Authorization"))
        val body = CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals("Research", body.getValue("name").jsonPrimitive.content)
        assertEquals(listOf("b2", "b1"), body.getValue("botIds").jsonArray.map { it.jsonPrimitive.content })
        assertEquals(1, bots.size)
    }

    @Test
    fun actionCallsMatchTheAllowlist() = runBlocking {
        val bot = botJson()
        val room = """{"id":"g1","threadId":"gt1","name":"Room","memberIds":[],"defaultResponder":{"kind":"auto"},"bulletin":"","unread":false,"createdAt":0,"tasks":[{"threadId":"gt1","title":"Room task","createdAt":0}]}"""
        val message = fixtureText("options-card")
        listOf(
            """{"bot":$bot}""", // create bot
            "{}", // bot message
            "{}", // room message
            "{}", // respond
            "{}", // always allow
            """{"message":$message}""", // reaction
            "{}", // edit
            """{"activeLeafId":"m2"}""", // branch
            """{"bot":$bot}""", // create task
            """{"bot":$bot}""", // switch task
            "{}", // rename task
            """{"bot":$bot}""", // delete task
            """{"group":$room}""", // create room task
            """{"group":$room}""", // switch room task
            "{}", // rename room task
            """{"group":$room}""", // delete room task
            "{}", // interrupt
            """{"joinUrl":"https://desktop.example/session/fresh"}""", // cloud desktop
            "{}", // bot read
            "{}", // room read
            "{}", // archive task
            "{}", // unarchive task
        ).forEach { server.enqueue(json(it)) }

        client.createBot()
        client.sendToBot("b1", "hello")
        client.sendToRoom("g1", "hello room")
        client.respond("t1", "r1", "answer", "Yes")
        client.alwaysAllow("b1", "Bash:git")
        client.toggleReaction("t1", "m1", "👍")
        client.edit("b1", "m1", "retry")
        assertEquals("m2", client.setActiveBranch("b1", "m2"))
        client.createTask("b1", "Next")
        client.switchTask("b1", "t2")
        client.renameTask("b1", "t2", "Renamed")
        client.deleteTask("b1", "t2")
        client.createRoomTask("g1", "Channel next")
        client.switchRoomTask("g1", "gt2")
        client.renameRoomTask("g1", "gt2", "Channel renamed")
        client.deleteRoomTask("g1", "gt2")
        client.interrupt("b1")
        assertEquals("https://desktop.example/session/fresh", client.cloudDesktop("b1").url.toString())
        client.markBotRead("b1")
        client.markRoomRead("g1")
        client.setTaskArchived("b1", "t2", 123.0)
        client.setTaskArchived("b1", "t2", null)

        val requests = List(22) { server.takeRequest() }
        assertEquals(
            listOf(
                "POST /api/bots",
                "POST /api/bots/b1/messages",
                "POST /api/groups/g1/messages",
                "POST /api/threads/t1/respond",
                "POST /api/bots/b1/always-allow",
                "POST /api/threads/t1/messages/m1/reactions",
                "POST /api/bots/b1/messages/m1/edit",
                "POST /api/bots/b1/active-branch",
                "POST /api/bots/b1/tasks",
                "POST /api/bots/b1/tasks/t2",
                "PATCH /api/bots/b1/tasks/t2",
                "DELETE /api/bots/b1/tasks/t2",
                "POST /api/groups/g1/tasks",
                "POST /api/groups/g1/tasks/gt2",
                "PATCH /api/groups/g1/tasks/gt2",
                "DELETE /api/groups/g1/tasks/gt2",
                "POST /api/bots/b1/interrupt",
                "POST /api/bots/b1/computer/join",
                "POST /api/bots/b1/read",
                "POST /api/groups/g1/read",
                "PATCH /api/bots/b1/tasks/t2",
                "PATCH /api/bots/b1/tasks/t2",
            ),
            requests.map { "${it.method} ${it.path}" },
        )
        assertEquals(mapOf("text" to "hello"), stringBody(requests[1].body.readUtf8()))
        assertEquals(mapOf("text" to "hello room"), stringBody(requests[2].body.readUtf8()))
        assertEquals(
            mapOf("requestId" to "r1", "behavior" to "answer", "message" to "Yes"),
            stringBody(requests[3].body.readUtf8()),
        )
        assertEquals(mapOf("allowKey" to "Bash:git"), stringBody(requests[4].body.readUtf8()))
        assertEquals(mapOf("emoji" to "👍"), stringBody(requests[5].body.readUtf8()))
        assertEquals(mapOf("text" to "retry"), stringBody(requests[6].body.readUtf8()))
        assertEquals(mapOf("messageId" to "m2"), stringBody(requests[7].body.readUtf8()))
        assertEquals(mapOf("title" to "Next"), stringBody(requests[8].body.readUtf8()))
        assertEquals(mapOf("title" to "Renamed"), stringBody(requests[10].body.readUtf8()))
        assertEquals(mapOf("title" to "Channel next"), stringBody(requests[12].body.readUtf8()))
        assertEquals(mapOf("title" to "Channel renamed"), stringBody(requests[14].body.readUtf8()))
        // Unarchive is the one task PATCH that must carry an explicit null;
        // stamps stay plain integers, never scientific notation.
        assertEquals("""{"archivedAt":123}""", requests[20].body.readUtf8())
        assertEquals("""{"archivedAt":null}""", requests[21].body.readUtf8())
        requests.forEach { assertEquals("Bearer device-token", it.getHeader("Authorization")) }
    }

    @Test
    fun skillApprovalEchoesTheReviewedHashButDenialDoesNotNeedOne() = runBlocking {
        val hash = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"
        repeat(2) { server.enqueue(json("{}")) }

        client.respond("thread-1", "request-1", "allow", reviewedSha256 = hash)
        client.respond("thread-1", "request-2", "deny")

        assertEquals(
            mapOf(
                "requestId" to "request-1",
                "behavior" to "allow",
                "reviewedSha256" to hash,
            ),
            stringBody(server.takeRequest().body.readUtf8()),
        )
        assertEquals(
            mapOf("requestId" to "request-2", "behavior" to "deny"),
            stringBody(server.takeRequest().body.readUtf8()),
        )
    }

    @Test
    fun anAnswerReportsWhatTheHarnessDidWithIt() = runBlocking {
        server.enqueue(json("""{"ok":true,"outcome":"answered"}"""))
        server.enqueue(json("""{"ok":true,"outcome":"unavailable"}"""))
        server.enqueue(json("{}"))

        assertEquals("answered", client.respond("t1", "r1", "answer", "billing@example.com"))
        assertEquals("unavailable", client.respond("t1", "r2", "answer", "Friday"))
        assertEquals(null, client.respond("t1", "r3", "answer", "Yes"), "a body without an outcome is still delivered")
        assertEquals(
            mapOf("requestId" to "r1", "behavior" to "answer", "message" to "billing@example.com"),
            stringBody(server.takeRequest().body.readUtf8()),
        )
    }

    @Test
    fun switchingTheVoiceEngineWritesOnlyTheProvider() = runBlocking {
        server.enqueue(json("""{"tts":{"configured":true,"provider":"chatterbox","voice":"ex01"}}"""))

        val status = client.updateVoiceProvider(VoiceProvider.CHATTERBOX)

        assertEquals(VoiceProvider.CHATTERBOX, status.voiceProvider)
        server.takeRequest().let { request ->
            assertEquals("PUT", request.method)
            assertEquals("/api/config", request.path)
            // The raw body rather than stringBody: the write is nested, and
            // the whole point is that the provider is the only field in it.
            assertEquals("""{"tts":{"provider":"chatterbox"}}""", request.body.readUtf8())
        }
    }

    @Test
    fun sharedUploadsAndSendUseRawBodiesAndStableIds() = runBlocking {
        server.enqueue(json("""{"path":"/Users/test/attachments/image.png","mime":"image/png","bytes":4}""", 201))
        server.enqueue(json("""{"path":"/Users/test/files/id.pdf","name":"Q3 plan.pdf","mime":"application/pdf","bytes":3}""", 201))
        server.enqueue(json("{}"))
        val imageUploadId = "7DB8737D-85B9-4BE5-A3D8-FA8D74EBA52B"
        val fileUploadId = "8E50CD29-DBB2-4D76-971B-112DD962C9FA"

        assertEquals("/Users/test/attachments/image.png", client.uploadImage(byteArrayOf(1, 2, 3, 4), "IMAGE/PNG", imageUploadId))
        assertEquals(
            UploadedFile("/Users/test/files/id.pdf", "Q3 plan.pdf"),
            client.uploadFile(byteArrayOf(1, 2, 3), "../Q3 plan.pdf", "application/pdf", fileUploadId),
        )
        client.send(
            text = "Review this",
            to = MessageDestination.Bot("bot-1", "task_1"),
            sendId = "share_1234567890123456",
        )

        val image = server.takeRequest()
        assertEquals("/api/attachments?uploadId=$imageUploadId", image.path)
        assertEquals("image/png", image.getHeader("Content-Type"))
        assertEquals("\u0001\u0002\u0003\u0004", image.body.readUtf8())
        val file = server.takeRequest()
        assertEquals("/api/files?name=Q3%20plan.pdf&uploadId=$fileUploadId", file.path)
        assertEquals("application/pdf", file.getHeader("Content-Type"))
        assertEquals("\u0001\u0002\u0003", file.body.readUtf8())
        val send = server.takeRequest()
        assertEquals("/api/bots/bot-1/messages", send.path)
        assertEquals(
            mapOf("text" to "Review this", "threadId" to "task_1", "sendId" to "share_1234567890123456"),
            stringBody(send.body.readUtf8()),
        )
    }

    @Test
    fun spokenReplyIsOptInAndDirectOnly() = runBlocking {
        val bot = MessageDestination.Bot("bot-1", "task_1")
        val room = MessageDestination.Room("room-1", "task_1")
        for ((to, spoken) in listOf(bot to true, bot to false, room to true)) {
            server.enqueue(json("{}"))
            client.send("Status", to, "voice_1234567890123456", voiceReply = spoken)
            val body = server.takeRequest().body.readUtf8()
            assertEquals(spoken && to == bot, body.contains("\"voiceReply\":true"))
            assertEquals(spoken && to == bot, body.contains("voiceReply"))
        }
    }

    @Test
    fun sharedSendAndUploadIdsRejectUnsafeValuesBeforeNetworking() = runBlocking {
        assertFailsWith<APIError.BadUrl> {
            client.send("No", MessageDestination.Bot("../config", "task"), "share_1234567890123456")
        }
        assertFailsWith<APIError.BadUrl> {
            client.uploadImage(byteArrayOf(1), "image/png", "not-an-upload-id")
        }
        assertFailsWith<APIError.BadUrl> {
            client.uploadFile(byteArrayOf(1), "notes.pdf", "application/pdf", "not-an-upload-id")
        }
        assertEquals(0, server.requestCount)
    }

    @Test
    fun uploadsUseIdleTimeoutsWithoutACallDeadline() = runBlocking {
        data class Seen(
            val path: String?,
            val callTimeoutNanos: Long,
            val connectMs: Int,
            val readMs: Int,
            val writeMs: Int,
        )
        val seen = mutableListOf<Seen>()
        val base = okhttp3.OkHttpClient.Builder()
            .addInterceptor { chain ->
                seen += Seen(
                    path = chain.request().url.encodedPath,
                    callTimeoutNanos = chain.call().timeout().timeoutNanos(),
                    connectMs = chain.connectTimeoutMillis(),
                    readMs = chain.readTimeoutMillis(),
                    writeMs = chain.writeTimeoutMillis(),
                )
                chain.proceed(chain.request())
            }
            .build()
        val wired = CompanionClient(connection, "device-token", base)
        server.enqueue(json("""{"ok":true}"""))
        server.enqueue(json("""{"path":"/Users/test/attachments/image.png","mime":"image/png","bytes":4}""", 201))
        server.enqueue(json("""{"path":"/Users/test/files/id.pdf","name":"doc.pdf","mime":"application/pdf","bytes":3}""", 201))

        wired.health()
        wired.uploadImage(byteArrayOf(1, 2, 3, 4), "image/png")
        wired.uploadFile(byteArrayOf(1, 2, 3), "doc.pdf", "application/pdf")

        assertEquals(listOf("/api/health", "/api/attachments", "/api/files"), seen.map { it.path })
        val actionCallTimeout = java.util.concurrent.TimeUnit.SECONDS.toNanos(20)
        assertEquals(actionCallTimeout, seen[0].callTimeoutNanos)
        assertEquals(0L, seen[1].callTimeoutNanos)
        assertEquals(0L, seen[2].callTimeoutNanos)
        seen.forEach { timeouts ->
            assertEquals(20_000, timeouts.connectMs)
            assertEquals(20_000, timeouts.readMs)
            assertEquals(20_000, timeouts.writeMs)
        }
    }

    @Test
    fun eventRequestCarriesResumeCursorAndScreenChoice() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(200).setBody(
            "data: {\"kind\":\"hello\",\"cursor\":\"stream:7\",\"resumed\":true}\n\n",
        ))
        val frames = client.events("stream:6", screens = true).take(1).toList()
        assertEquals(1, frames.size)
        val request = server.takeRequest()
        assertEquals("GET", request.method)
        assertEquals("on", request.requestUrl?.queryParameter("screens"))
        assertEquals("stream:6", request.requestUrl?.queryParameter("since"))
        assertEquals("text/event-stream", request.getHeader("Accept"))
        assertEquals("Bearer device-token", request.getHeader("Authorization"))
    }

    @Test
    fun statusErrorsCarryTheHarnessMessageAndUnauthorizedMeaning() = runBlocking {
        server.enqueue(json("""{"error":"The bot is occupied."}""", 409))
        val busy = assertFailsWith<APIError.Status> { client.createBot() }
        assertEquals(409, busy.code)
        assertEquals("The bot is occupied.", busy.message)
        assertFalse(busy.isUnauthorized)

        server.enqueue(json(fixtureText("unauthorized"), 401))
        val unauthorized = assertFailsWith<APIError.Status> { client.fleet() }
        assertTrue(unauthorized.isUnauthorized)
    }

    @Test
    fun opaqueIdsCannotReshapeTheRoute() = runBlocking {
        server.enqueue(json("""{"ok":true}"""))
        client.markBotRead("../../evil")
        assertEquals("/api/bots/..%2F..%2Fevil/read", server.takeRequest().path)

        server.enqueue(json("""{"ok":true}"""))
        client.markRoomRead("g/../..")
        assertEquals("/api/groups/g%2F..%2F../read", server.takeRequest().path)

        // `%2e` is a dot to OkHttp's resolver, so the escape itself is escaped.
        server.enqueue(json("""{"ok":true}"""))
        client.interrupt("%2e%2e")
        assertEquals("/api/bots/%252e%252e/interrupt", server.takeRequest().path)

        server.enqueue(json("""{"ok":true}"""))
        client.markBotRead("b 1")
        assertEquals("/api/bots/b%201/read", server.takeRequest().path)

        server.enqueue(json("""{"ok":true}"""))
        client.deleteRoutine("r#1")
        assertEquals("/api/routines/r%231", server.takeRequest().path)
    }

    @Test
    fun idsThatAreOnlyPathSyntaxAreRefusedBeforeTheRequest() = runBlocking {
        assertFailsWith<APIError.BadUrl> { client.markBotRead("..") }
        assertFailsWith<APIError.BadUrl> { client.markBotRead(".") }
        assertFailsWith<APIError.BadUrl> { client.markBotRead("") }
        assertFailsWith<APIError.BadUrl> { client.deleteRoutine("..") }
        assertFailsWith<APIError.BadUrl> { client.image("t1", "..") }
        assertEquals(0, server.requestCount)
    }

    @Test
    fun ordinaryIdsReachTheSameRouteAsBefore() = runBlocking {
        server.enqueue(json("""{"ok":true}"""))
        client.markBotRead("b-1.2_x~y")
        assertEquals("/api/bots/b-1.2_x~y/read", server.takeRequest().path)

        server.enqueue(json("""{"ok":true}"""))
        client.markRoomRead("g1")
        assertEquals("/api/groups/g1/read", server.takeRequest().path)
    }

    private suspend fun withPairingTlsServers(
        action: suspend (MockWebServer, MockWebServer, OkHttpClient) -> Unit,
    ) {
        val certificate = HeldCertificate.Builder().addSubjectAlternativeName("localhost").build()
        val serverCertificates = HandshakeCertificates.Builder().heldCertificate(certificate).build()
        val clientCertificates = HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate).build()
        MockWebServer().use { trusted ->
            MockWebServer().use { other ->
                trusted.useHttps(serverCertificates.sslSocketFactory(), false)
                other.useHttps(serverCertificates.sslSocketFactory(), false)
                trusted.start()
                other.start()
                val http = OkHttpClient.Builder()
                    .sslSocketFactory(clientCertificates.sslSocketFactory(), clientCertificates.trustManager)
                    .build()
                try {
                    action(trusted, other, http)
                } finally {
                    http.connectionPool.evictAll()
                    http.dispatcher.executorService.shutdown()
                }
            }
        }
    }

    private fun json(body: String, code: Int = 200) = MockResponse()
        .setResponseCode(code)
        .setHeader("Content-Type", "application/json")
        .setBody(body)

    private fun stringBody(raw: String): Map<String, String> =
        CompanionJson.parseToJsonElement(raw).jsonObject.mapValues { it.value.jsonPrimitive.content }

    private fun botJson(): String {
        val root = CompanionJson.parseToJsonElement(fixtureText("bots-full")).jsonObject
        return root.getValue("bots").toString().removePrefix("[").removeSuffix("]")
    }

    private fun roomJson(): String = """{
        "id":"g-new",
        "threadId":"t-new",
        "name":"Launch Team",
        "memberIds":["b1","b2"],
        "defaultResponder":{"kind":"mentions"},
        "bulletin":"",
        "unread":false,
        "createdAt":3
    }""".trimIndent()
}
