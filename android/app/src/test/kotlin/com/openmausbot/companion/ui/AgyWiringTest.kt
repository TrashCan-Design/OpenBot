package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.BotTask
import com.openmausbot.companion.core.ChatTarget
import com.openmausbot.companion.core.CompanionJson
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.ExportedTranscript
import com.openmausbot.companion.core.Fleet
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.MessageImageAttachment
import com.openmausbot.companion.core.ModelSelection
import com.openmausbot.companion.core.StreamFrame
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.emitAll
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
class AgyWiringTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>(
        effectContext = object : MotionDurationScale { override val scaleFactor = 0f },
    )
    private val server = MockWebServer()
    private lateinit var scene: WiringScene
    private val target = ChatTarget.Bot(UUID.randomUUID().toString(), UUID.randomUUID().toString())
    private val source = Message(UUID.randomUUID().toString(), Message.Role.USER, Message.Kind.TEXT, 1.0, "My original message")
    private val id = "a".repeat(64)
    private val revision = "b".repeat(64)
    private val receipt = """{"id":"$id"}"""
    private val ready = """{"status":"ready","revision":"$revision","text":"","files":["report.pdf"],"canAsk":true}"""
    private val queued = """{"id":"$id","status":"queued","pending":true,"stopping":false}"""
    private val requests = ConcurrentLinkedQueue<JsonObject>()
    private val actions = ConcurrentLinkedQueue<String>()
    private val events = MutableSharedFlow<StreamFrame>(extraBufferCapacity = 4)
    private val exports = mutableListOf<ExportedTranscript>()

    @After
    fun tearDown() {
        if (::scene.isInitialized) scene.session.disconnect()
        server.shutdown()
    }

    private fun show(initial: String = ready, conflict: Boolean = false) {
        val bot = Bot(
            target.botId, target.threadId, "Ada", "", "", false, "blue", false, ModelSelection("model", "local"), 0.0,
            tasks = listOf(BotTask(target.threadId, "Project", 1.0)), messages = listOf(source), activeLeafId = source.id,
        )
        server.dispatcher = object : Dispatcher() {
            private fun json(body: String) = MockResponse().setHeader("Content-Type", "application/json").setBody(body)
            private var state = initial

            override fun dispatch(request: RecordedRequest): MockResponse = when (val path = request.path) {
                "/.well-known/openbot/environment" -> json("""{"environmentId":"personal","label":"Main"}""")
                "/api/config" -> json("""{"agySummary":true}""")
                "/api/instances" -> json("""{"instances":[]}""")
                "/api/agy" -> {
                    val body = CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject
                    requests.add(body)
                    if (body.getValue("action").jsonPrimitive.content == "inspect") json(state)
                    else if (conflict) json("""{"error":"changed"}""").setResponseCode(409)
                    else {
                        state = queued
                        json(receipt).setResponseCode(202)
                    }
                }
                "/api/agy/$id" -> json(state)
                "/api/agy/$id/cancel", "/api/agy/$id/recover" -> {
                    val action = requireNotNull(path).substringAfterLast('/')
                    actions.add(action)
                    val status = if (action == "cancel") "cancelled" else "completed"
                    state = """{"id":"$id","status":"$status","pending":false,"stopping":false}"""
                    json(receipt).setResponseCode(202)
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        server.start()
        scene = WiringScene(
            connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
                serverEnvironmentId = "personal", serverScopes = listOf("client", "admin"),
            ),
            fleet = Fleet(listOf(bot), emptyList()),
            shareTranscript = { file, format ->
                assertEquals(ShareFormat.MARKDOWN, format)
                exports += file
                null
            },
            events = {
                flow {
                    emit(StreamFrame(Frame.Hello(cursor = "fixture:1", resumed = false), seq = 1))
                    emitAll(events)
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
        open()
    }

    private fun await(label: String) {
        compose.waitUntil(20_000) { compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun open() {
        await("My original message")
        compose.onNodeWithText("My original message").performTouchInput { longClick() }
        await("Ask AGY")
        compose.onNodeWithText("Ask AGY").performClick()
    }

    @Test
    fun attachmentOnlyQuestionRequiresExplicitShareThenCanStopTheQueuedRequest() {
        show()
        await("report.pdf")
        assertEquals("inspect", requests.single().getValue("action").jsonPrimitive.content)
        compose.onNodeWithText("Send to AGY").assertIsNotEnabled()
        compose.onNodeWithText("Include all listed attachments").assertIsOff().performClick().assertIsOn()
        compose.onNodeWithText("Question about this message").performScrollTo().performTextInput("What changed?")
        compose.onNodeWithText("Send to AGY").assertIsEnabled().performClick()
        await("Stop AGY task")
        val sent = requests.last()
        assertEquals("ask", sent.getValue("action").jsonPrimitive.content)
        assertEquals("What changed?", sent.getValue("question").jsonPrimitive.content)
        assertEquals(revision, sent.getValue("revision").jsonPrimitive.content)
        assertEquals(source.id, sent.getValue("requestId").jsonPrimitive.content)
        assertEquals("true", sent.getValue("shareAttachments").toString())
        assertEquals("true", sent.getValue("confirmed").toString())
        compose.onNodeWithText("Stop AGY task").performClick()
        await("AGY task canceled.")
        assertEquals(listOf("cancel"), actions.toList())
        compose.onNodeWithText("Close").performClick()
        open()
        await("AGY task canceled.")
        assertEquals(listOf("inspect", "ask", "inspect"), requests.map { it.getValue("action").jsonPrimitive.content })
    }

    @Test
    fun recoveryQueriesTheExistingResultWithoutSubmittingMaterialAgain() {
        show(initial = """{"id":"$id","status":"uncertain","pending":true,"stopping":false,"recoverable":true}""")
        await("Check result")
        compose.onNodeWithText("Send to AGY").assertDoesNotExist()
        compose.onNodeWithText("Check result").performClick()
        await("AGY replied in this chat.")
        assertEquals(listOf("recover"), actions.toList())
        assertEquals("inspect", requests.single().getValue("action").jsonPrimitive.content)
        compose.onNodeWithText("Close").performClick()
        val reply = Message(
            UUID.randomUUID().toString(), Message.Role.BOT, Message.Kind.TEXT, 2.0, "A verified answer",
            parentId = source.id,
            attachments = listOf(MessageImageAttachment("file", "/private/summary.pdf", name = "Result.pdf")),
        )
        compose.runOnIdle { assertTrue(events.tryEmit(StreamFrame(Frame.Message(target.threadId, reply), seq = 2))) }
        await("A verified answer")
        await("Result.pdf")
        compose.onNodeWithText("A verified answer").performTouchInput { longClick(center.copy(y = bottom - 5f)) }
        await("Share reply as Markdown")
        compose.onNodeWithText("Share reply as Markdown").performClick()
        val exported = exports.single().data.decodeToString()
        assertTrue(exported.startsWith("# Reply from Ada"))
        assertTrue(exported.endsWith("\n\nA verified answer\n"))
        assertTrue("original message" !in exported && "/private/" !in exported)
    }

    @Test
    fun conflictClearsConsentAndRefreshOnlyInspects() {
        show(conflict = true)
        await("report.pdf")
        compose.onNodeWithText("Include all listed attachments").performClick()
        compose.onNodeWithText("Send to AGY").performClick()
        await("Refresh")
        compose.onNodeWithText("Refresh").performClick()
        await("report.pdf")
        compose.onNodeWithText("Include all listed attachments").assertIsOff()
        compose.onNodeWithText("Send to AGY").assertIsNotEnabled()
        assertEquals(listOf("inspect", "summarize", "inspect"), requests.map { it.getValue("action").jsonPrimitive.content })
        assertTrue(actions.isEmpty())
    }

    @Test
    fun disconnectDiscardsPrivatePreview() {
        show()
        await("report.pdf")
        compose.runOnIdle { scene.session.disconnect() }
        compose.onNodeWithText("report.pdf").assertDoesNotExist()
        compose.onNodeWithText("Send to AGY").assertDoesNotExist()
        assertEquals("inspect", requests.single().getValue("action").jsonPrimitive.content)
    }
}
