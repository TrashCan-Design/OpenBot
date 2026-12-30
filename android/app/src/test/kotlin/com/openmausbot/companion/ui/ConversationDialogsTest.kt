package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.BotTask
import com.openmausbot.companion.core.ChatTarget
import com.openmausbot.companion.core.CompanionJson
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Fleet
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.GroupResponder
import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.ModelSelection
import com.openmausbot.companion.core.PendingMessageAttachment
import com.openmausbot.companion.core.QueuedSend
import com.openmausbot.companion.core.Room
import com.openmausbot.companion.core.Sender
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.StreamFrame
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-mdpi")
@OptIn(ExperimentalTestApi::class)
class ConversationDialogsTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>(
        effectContext = object : MotionDurationScale { override val scaleFactor = 0f },
    )
    private val server = MockWebServer()
    private lateinit var scene: WiringScene
    private val id = UUID.randomUUID().toString()
    private val rev = UUID.randomUUID().toString()
    private val engine = UUID.randomUUID().toString()
    private val writes = ConcurrentLinkedQueue<JsonObject>()
    private val paths = ConcurrentLinkedQueue<String>()
    private val draft get() = scene.environment.chatDrafts.composer("thread")
    private val proposal = Message(
        "message", Message.Role.BOT, Message.Kind.TEXT, 1.0, "New plan", from = Sender("a", "Ada", "blue"),
    )
    private val room = Room(
        "room", "thread", "Team", listOf("a"), GroupResponder("auto"), "", false, 0.0,
        tasks = listOf(BotTask("thread", "Project", 1.0)), messages = listOf(proposal),
    )

    @After
    fun tearDown() {
        if (::scene.isInitialized) scene.session.disconnect()
        server.shutdown()
    }

    private fun show(group: Boolean = false, owner: Boolean = true, conflict: Boolean = false,
        queued: Boolean = false, closed: Boolean = false, quoted: Boolean = false,
    ) {
        val thread = if (group) "agent" else "thread"
        val target = if (group) ChatTarget.Room("room", "thread") else ChatTarget.Bot("a", thread)
        val bot = Bot(
            "a", thread, "Ada", "", "", false, "blue", false, ModelSelection("local", "small"), 0.0,
            tasks = listOf(BotTask(thread, "Project", 1.0)),
            messages = if (quoted) listOf(proposal.copy(id = rev, text = "Quote this")) else emptyList(),
        )
        server.dispatcher = object : Dispatcher() {
            private fun json(body: String) = MockResponse().setHeader("Content-Type", "application/json").setBody(body)
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl?.encodedPath.orEmpty()
                paths.add(path)
                if (path == "/api/files") {
                    return json("""{"path":"/files/id.txt","name":"notes.txt","mime":"text/plain","bytes":1}""")
                        .setResponseCode(201)
                }
                val body = if (request.bodySize > 0) CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject else null
                return when (path) {
                    "/.well-known/openbot/environment" -> json("""{"environmentId":"personal","label":"Main"}""")
                    "/api/groups/room/messages" -> {
                        writes.add(requireNotNull(body))
                        if (writes.size == 1) {
                            json("""{"queued":true,"queueId":"held","threadId":"thread"}""").setResponseCode(202)
                        } else json("{}")
                    }
                    "/api/groups/room/queue/held" -> if (request.method == "DELETE") json("{}") else MockResponse().setResponseCode(405)
                    "/api/groups/room/tasks/thread" -> {
                        writes.add(requireNotNull(body))
                        json("""{"task":{"threadId":"thread","title":"Project","createdAt":1}}""")
                    }
                    "/api/bots/a/queue/reorder" -> when (request.method) {
                        "GET" -> json("""{"threadId":"thread","pairs":[["first","next"]]}""")
                        else -> {
                            writes.add(requireNotNull(body))
                            json("""{"threadId":"thread","ok":true}""")
                        }
                    }
                    "/api/config" -> json("{}")
                    "/api/instances" -> json("""{"instances":[]}""")
                    "/api/bots/a/tasks/thread/private-notes", "/api/groups/room/plan" -> {
                        if (request.method == "PUT") {
                            writes.add(requireNotNull(body))
                            if (conflict) json("""{"error":"changed"}""").setResponseCode(409)
                            else json("""{"text":"New plan","revision":"$id"}""")
                        } else if (group) json("""{"text":"Old plan","revision":"$rev"}""")
                        else json("""{"text":"my private note","revision":"$rev","linked":true}""")
                    }
                    "/api/bots/a/tasks/thread/side-question" -> when (request.method) {
                        "GET" -> json("""{"threadId":"thread","engine":"$engine","instanceId":"local","model":"small"}""")
                        "POST" -> {
                            writes.add(requireNotNull(body))
                            when (body.getValue("action").jsonPrimitive.content) {
                                "note" -> json("""{"text":"private answer"}""")
                                "save" -> json("""{"threadId":"$rev"}""").setResponseCode(201)
                                else -> json("""{"text":"my answer","sideId":"$id"}""")
                            }
                        }
                        else -> json("{}")
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
        scene = WiringScene(
            connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
                serverEnvironmentId = "personal", serverScopes = if (owner) listOf("client", "admin") else listOf("client"),
            ),
            fleet = Fleet(
                listOf(bot),
                if (group) listOf(
                    if (closed) room.copy(tasks = listOf(BotTask("thread", "Project", 1.0, closedAt = 0.0)))
                    else room.copy(working = queued),
                ) else emptyList(),
                if (queued && !group) mapOf("thread" to listOf(QueuedSend("first", "One"), QueuedSend("next", "Two"))) else null,
            ),
            events = {
                flow {
                    emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1))
                    awaitCancellation()
                }
            },
        )
        compose.setContent {
            CompositionLocalProvider(LocalCompanion provides scene.environment) {
                CompanionTheme(darkTheme = false) {
                    ChatScreen(
                        Destination.Chat(target), onResolved = {}, onBack = {},
                        onOpenComputer = { _, _ -> }, onOpenOverview = {},
                    )
                }
            }
        }
        compose.runOnIdle { scene.session.connect() }
        compose.waitUntil(20_000) { compose.runOnIdle { scene.session.status.value } == Session.Status.Live }
        if (queued || closed) return
        compose.onNode(hasSetTextAction()).performTextInput("Unsent draft")
        compose.onNodeWithContentDescription("More").performClick()
    }

    private fun await(text: String) {
        compose.waitUntil(20_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun tap(text: String) {
        await(text)
        compose.onNodeWithText(text).performClick()
    }

    @Test
    fun ownerReopensFromHistoryOnlyAfterConfirming() {
        show(group = true, closed = true)
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        tap("Closed conversation · View threads")
        await("Completed conversations")
        tap("Reopen “Project”")
        await("Members will be able to send messages in this conversation again.")
        assertTrue(writes.isEmpty())
        compose.onAllNodesWithText("Reopen “Project”").let { it[it.fetchSemanticsNodes().lastIndex] }.performClick()
        compose.waitUntil(10_000) { writes.isNotEmpty() }
        assertEquals("""{"closed":false}""", writes.single().toString())
    }

    @Test
    fun viewerCanReadClosedHistoryWithoutReopening() {
        show(group = true, closed = true, owner = false)
        tap("Closed conversation · View threads")
        await("Completed conversations")
        compose.onNodeWithText("Reopen “Project”").assertDoesNotExist()
        assertTrue(writes.isEmpty())
    }

    @Test
    fun editingAQueuedRoomMessageRetainsItsFileAndNewDraftWithoutUploadingTwice() {
        show(group = true, queued = true)
        compose.runOnIdle {
            scene.environment.chatDrafts.attachments("thread").items.add(
                PendingMessageAttachment(data = byteArrayOf(1), name = "notes.txt", mime = "text/plain",
                    kind = PendingMessageAttachment.Kind.FILE),
            )
        }
        compose.onNode(hasSetTextAction()).performTextInput("@Ada read this")
        compose.onNodeWithContentDescription("Send").performClick()
        compose.waitUntil(15_000) {
            compose.onAllNodesWithContentDescription("Edit this queued message").fetchSemanticsNodes().isNotEmpty()
        }
        val sent = writes.single().getValue("text").jsonPrimitive.content
        assertTrue(sent.contains("""<attached-file path="/files/id.txt" name="notes.txt" />"""))
        compose.onNode(hasSetTextAction()).performTextInput("Check spelling")
        compose.onNodeWithContentDescription("Edit this queued message").performClick()
        val restored = "$sent\n\nCheck spelling"
        compose.waitUntil(15_000) { draft.text == restored }
        compose.onNodeWithContentDescription("Send").performClick()
        compose.waitUntil(15_000) { writes.size == 2 && draft.text.isEmpty() }
        assertEquals(restored, writes.last().getValue("text").jsonPrimitive.content)
        assertEquals(1, paths.count { it == "/api/files" })
        assertEquals(1, paths.count { it == "/api/groups/room/queue/held" })
    }

    @Test
    fun queuedMessagesMoveUsingTheCurrentOrderAndOnlyOnce() {
        show(queued = true)
        compose.waitUntil(20_000) {
            compose.onAllNodesWithContentDescription("Move queued message down").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithContentDescription("Move queued message down").performClick()
        compose.waitUntil(10_000) { writes.isNotEmpty() }
        assertEquals("""["first","next"]""", writes.single().getValue("expected").toString())
        assertEquals("0", writes.single().getValue("index").toString())
        compose.onNodeWithContentDescription("Move queued message up").assertDoesNotExist()
    }

    @Test
    fun quoteSelectionIsRemovedBeforeAnotherQuestionAndNeverUploadsText() {
        show(quoted = true)
        tap("Ask a side question")
        tap("Quote a message")
        compose.onAllNodesWithText("Quote this").let { it[it.fetchSemanticsNodes().lastIndex] }.performClick()
        await("Remove quote")
        compose.onNodeWithText("Ask a question…").performTextInput("Explain")
        tap("Send")
        await("my answer")
        await("Quote a message")
        assertEquals(rev, writes.single().getValue("quoteId").jsonPrimitive.content)
        assertTrue("Quote this" !in writes.single().toString())
    }

    @Test
    fun aProposalRequiresApprovalAndTheSavedPlanCanBeDraftedWithoutSending() {
        show(group = true)
        tap("Room plan")
        tap("Review a bot reply as a proposal")
        tap("Ada · New plan")
        await("Current plan")
        assertTrue(writes.isEmpty())
        tap("Approve and save")
        compose.waitUntil(10_000) { writes.isNotEmpty() }
        assertEquals("New plan", writes.single().getValue("text").jsonPrimitive.content)
        assertEquals(rev, writes.single().getValue("revision").jsonPrimitive.content)
        assertEquals("Unsent draft", draft.text)
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Current plan").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithContentDescription("More").performClick()
        tap("Room plan")
        tap("Draft a request")
        assertEquals("Unsent draft\n\nPropose a revised room plan for my review.\n\nOld plan", draft.text)
        assertEquals(1, writes.size)
        assertTrue(paths.none { it.endsWith("/messages") })
    }

    @Test
    fun privateNoteSharingNeedsBothActionsAndNeverAppendsToTheDraft() {
        show()
        tap("Private notes")
        await("These notes are shared with your linked devices.")
        tap("Share with bot once")
        await("Send note and question")
        compose.onNodeWithText("Send note and question").assertIsNotEnabled()
        assertTrue(writes.isEmpty())
        compose.onNodeWithText("Ask a question…").performTextInput("Explain")
        tap("Send note and question")
        await("private answer")
        assertEquals("my private note", writes.single().getValue("note").jsonPrimitive.content)
        assertEquals("note", writes.single().getValue("action").jsonPrimitive.content)
        compose.onNodeWithText("Save as new chat").assertDoesNotExist()
        compose.onNodeWithText("Insert into draft").assertDoesNotExist()
        assertEquals("Unsent draft", draft.text)
        compose.runOnIdle { scene.session.disconnect() }
        compose.onNodeWithText("private answer").assertDoesNotExist()
        compose.onNodeWithText("my private note").assertDoesNotExist()
    }

    @Test
    fun changedNotesKeepTheLocalEditAndPreventOverwriting() {
        show(conflict = true)
        tap("Private notes")
        await("my private note")
        compose.onNode(hasText("my private note") and hasSetTextAction()).performTextReplacement("Edited")
        tap("Save")
        await("A newer version exists. Copy your changes before reopening.")
        compose.onNodeWithText("Edited").assertExists()
        compose.onNodeWithText("Save").assertIsNotEnabled()
        compose.onNodeWithText("Share with bot once").assertDoesNotExist()
        assertEquals("Unsent draft", draft.text)
        assertEquals(1, writes.size)
    }

    @Test
    fun clientCanInsertOnlyTheRequestedAnswerWithoutReadingNotes() {
        show(owner = false)
        compose.onNodeWithText("Private notes").assertDoesNotExist()
        tap("Ask a side question")
        await("Ask a question…")
        compose.onNodeWithText("Ask a question…").performTextInput("Please explain")
        tap("Send")
        tap("Insert into draft")
        assertEquals("Unsent draft\n\nmy answer", draft.text)
        assertEquals("Please explain", writes.single().getValue("text").jsonPrimitive.content)
        assertNull(writes.single()["note"])
        assertTrue(paths.none { it.endsWith("/private-notes") || it.endsWith("/messages") })
    }

    @Test
    fun planCandidatesMustBelongToCurrentMembersAndContainNoTransportOrHarnessText() {
        assertEquals("New plan", proposal.planProposal(room))
        assertNull(proposal.copy(role = Message.Role.USER).planProposal(room))
        assertNull(proposal.copy(webhookPost = true).planProposal(room))
        assertNull(proposal.planProposal(room.copy(memberIds = emptyList())))
        assertNull(proposal.planProposal(room.copy(working = true)))
        assertNull(proposal.copy(text = "<SYSTEM_MESSAGE>secret</SYSTEM_MESSAGE>").planProposal(room))
        assertNull(proposal.copy(text = """<attached-file path="/private/file.txt" name="file.txt"/>""").planProposal(room))
    }
}
