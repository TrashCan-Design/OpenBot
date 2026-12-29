package com.openmausbot.companion.core

import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class ConversationActivityTest {
    private val server = MockWebServer()
    private lateinit var client: CompanionClient
    private val target = ChatTarget.Bot("ada", "thread")
    private val roomTarget = ChatTarget.Room("team", "thread")
    private val queue = listOf(QueuedSend("a", "same"), QueuedSend("b", "same"), QueuedSend("c", "last"))
    private val pairs = """{"threadId":"thread","pairs":[["b","c"],["c","a"],["b","a"]]}"""
    private val path = "/api/bots/ada/queue/reorder"

    @BeforeTest
    fun setUp() {
        server.start()
        val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
            serverEnvironmentId = "home", serverScopes = listOf("admin"),
        )
        client = CompanionClient(connection, "owner")
    }

    @AfterTest
    fun close() = server.shutdown()

    private fun enqueue(body: String, code: Int = 200) {
        server.enqueue(MockResponse().setBody("""{"environmentId":"home","label":"Main"}"""))
        server.enqueue(MockResponse().setResponseCode(code).setBody(body))
    }

    private fun take(method: String, path: String, body: String? = null) {
        assertEquals("/.well-known/openbot/environment", server.takeRequest().path)
        val request = server.takeRequest()
        assertEquals(path, request.path)
        assertEquals(method, request.method)
        assertEquals("Bearer owner", request.getHeader("Authorization"))
        if (body != null) assertEquals(CompanionJson.parseToJsonElement(body), CompanionJson.parseToJsonElement(request.body.readUtf8()))
    }

    @Test
    fun movesOnlyTheOfferedAdjacentPairOnceById() = runBlocking {
        enqueue(pairs)
        val moves = assertNotNull(QueueMoves.open(client, target, queue) { true })
        take("GET", "$path?threadId=thread")
        assertFalse(moves.canMove(-1))
        assertFalse(moves.canMove(0))
        assertTrue(moves.canMove(1))
        assertFalse(moves.canMove(2))
        assertFailsWith<APIError.Status> { moves.move(0) }
        enqueue("""{"ok":true,"threadId":"thread"}""")
        moves.move(1)
        take("PATCH", path, """{"threadId":"thread","expected":["a","b","c"],"index":1}""")
        assertFailsWith<APIError.Status> { moves.move(1) }
        assertEquals(4, server.requestCount)
    }

    @Test
    fun movingRequiresCurrentPermissionsAndExactQueue() = runBlocking {
        val viewer = CompanionClient(client.connection.copy(serverScopes = listOf("client")), "viewer")
        assertNull(QueueMoves.open(viewer, target, queue) { true })
        assertNull(QueueMoves.open(client, target, queue + queue) { true })
        val steering = queue[0].copy(steering = true)
        assertEquals(steering, steering.toJsonObject().queuedSendOrNull())
        assertNull(QueueMoves.open(client, target, listOf(steering) + queue.drop(1)) { true })
        assertNull(QueueMoves.open(client, target, queue) { false })
        assertEquals(0, server.requestCount)
        enqueue(pairs.replace("\"thread\"", "\"wrong\""))
        assertNull(QueueMoves.open(client, target, queue) { true })
        enqueue(pairs)
        var current = true
        val moves = assertNotNull(QueueMoves.open(client, target, queue) { current })
        current = false
        assertFailsWith<APIError.Status> { moves.move(1) }
        assertEquals(4, server.requestCount)
    }

    @Test
    fun staleQueueFailureDoesNotRetryOrAcceptAnUnexpectedReceipt() = runBlocking {
        for (code in listOf(409, 200)) {
            enqueue(pairs)
            val moves = assertNotNull(QueueMoves.open(client, target, queue) { true })
            enqueue("""{"ok":true,"threadId":"wrong"}""", code)
            assertFailsWith<APIError.Status> { moves.move(1) }
            assertFalse(moves.canMove(1))
        }
        assertEquals(8, server.requestCount)
    }

    @Test
    fun roomChangesRequireOwnerAndEchoedThreadAndState() = runBlocking {
        val viewer = CompanionClient(client.connection.copy(serverScopes = emptyList()), "viewer")
        assertFailsWith<APIError.Status> { viewer.setRoomTaskClosed(roomTarget, true) }
        assertEquals(0, server.requestCount)
        val opened = """{"task":{"threadId":"thread","title":"Project","createdAt":1}}"""
        val closed = opened.dropLast(2) + ""","closedAt":0}}"""
        for (value in listOf(true, false)) {
            enqueue(if (value) closed else opened)
            client.setRoomTaskClosed(roomTarget, value)
            take("PATCH", "/api/groups/team/tasks/thread", """{"closed":$value}""")
        }
        enqueue(opened)
        assertFailsWith<APIError.Status> { client.setRoomTaskClosed(roomTarget, true) }
        enqueue(closed.replace("\"thread\"", "\"other\""))
        assertFailsWith<APIError.Status> { client.setRoomTaskClosed(roomTarget, true) }
        assertEquals(8, server.requestCount)
    }

    @Test
    fun roomQueueHistoryAndStepAssociationsAreScopedToTheThread() {
        val room = Room(
            "team", "current", "Team", listOf("a", "b"), GroupResponder("auto"), "", false, 0.0,
            tasks = listOf(BotTask("current", "Open", 0.0), BotTask("thread", "Done", 1.0, closedAt = 0.0)),
            queue = listOf(
                RoomQueueEntry("b", "current", "queued", 2, 2, "a", "assignment"),
                RoomQueueEntry("a", "current", "running", 1, 2),
                RoomQueueEntry("a", "other", "running", 1, 1),
                RoomQueueEntry("unknown", "current", "running", 1, 1),
            ),
        )
        val card = Message("m", Message.Role.BOT, Message.Kind.ROUTINE_RUN, 1.0,
            routineRun = RoutineRunCard(runId = "run", routineName = "Digest"))
        val state = CompanionState(rooms = listOf(room), messages = mapOf("thread" to listOf(card)))
        assertFalse(room.threadClosed)
        assertTrue((state.chat(roomTarget) as Chat.RoomChat).room.threadClosed)
        assertEquals(listOf("a", "b"), room.threadQueue.map { it.botId })
        val step = ExecutionStep("s", "turn", "main", "running", threadId = "thread", runId = "run")
        assertEquals(ExecutionActivity("Team" to "Done", "Digest"), step.activity(state))
        assertEquals(ExecutionActivity(null, null), step.copy(threadId = null, runId = "other").activity(state))
        assertFalse(step.copy(threadId = "../private").valid)
    }
}
