package com.openmausbot.companion.ui

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.DialogInterface
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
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
import com.openmausbot.companion.core.ModelSelection
import com.openmausbot.companion.core.Room
import com.openmausbot.companion.core.StreamFrame
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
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
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDialog

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-mdpi")
@OptIn(ExperimentalTestApi::class)
class RoomScheduleWiringTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>(
        // Compose UI 1.9.4's unconfined test dispatcher can resume scrollToItem on OkHttp's callback thread.
        effectContext = StandardTestDispatcher() + object : MotionDurationScale { override val scaleFactor = 0f },
    )
    private val server = MockWebServer()
    private lateinit var scene: WiringScene
    private val id = UUID.randomUUID().toString()
    private val revision = UUID.randomUUID().toString()
    private val pendingAt = System.currentTimeMillis() + 3_600_000
    private val pending = """{"id":"$id","revision":"$revision","text":"@Ada later","status":"pending","at":$pendingAt,"memberIds":["a","b"],"responderIds":["a"]}"""
    private val mutations = ConcurrentLinkedQueue<JsonObject>()
    private val draft get() = scene.environment.chatDrafts.composer("thread")

    @After
    fun tearDown() {
        if (::scene.isInitialized) scene.session.disconnect()
        server.shutdown()
    }

    private fun show(
        initial: String = "",
        review: Boolean = false,
        message: String? = null,
        canEdit: Boolean = false,
        conflict: Boolean = false,
    ) {
        val room = Room(
            "room", "thread", "Team", listOf("a", "b"), GroupResponder("auto"), "", false, 0.0,
            tasks = listOf(BotTask("thread", "Project", 1.0)),
        )
        val bots = listOf("a" to "Ada", "b" to "Bea").map { (id, name) ->
            Bot(id, id, name, "", "", false, "blue", false, ModelSelection("model", "local"), 0.0)
        }
        server.dispatcher = object : Dispatcher() {
            private fun json(body: String) = MockResponse().setHeader("Content-Type", "application/json").setBody(body)

            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/.well-known/openbot/environment" -> json("""{"environmentId":"example","label":"Main"}""")
                "/api/instances" -> json("""{"instances":[]}""")
                "/api/groups/room/tasks/thread/schedules" -> {
                    val body = CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject
                    when (body.getValue("action").jsonPrimitive.content) {
                        "status" -> json("""{"review":$review}""")
                        "list" -> {
                            val saved = if (conflict && mutations.isNotEmpty()) initial.replace(revision, UUID.randomUUID().toString()) else initial
                            json("""{"schedules":[$saved],"canEdit":$canEdit}""")
                        }
                        "cancel" -> {
                            mutations.add(body)
                            json("""{"schedules":[]}""")
                        }
                        else -> {
                            mutations.add(body)
                            val row = JsonObject(body + mapOf("status" to JsonPrimitive("pending"), "revision" to JsonPrimitive(UUID.randomUUID().toString())))
                            if (conflict) MockResponse().setResponseCode(409)
                            else json("""{"schedules":[$row],"canEdit":$canEdit}""")
                        }
                    }
                }
                else -> if (request.path?.startsWith("/api/threads/") == true) json("""{"messages":[],"hasMore":false}""")
                    else MockResponse().setResponseCode(404)
            }
        }
        server.start()
        scene = WiringScene(
            connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
                serverEnvironmentId = "example", serverScopes = listOf("client", "admin"),
            ),
            fleet = Fleet(bots, listOf(room)),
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
                        Destination.Chat(ChatTarget.Room("room", "thread")), onResolved = {}, onBack = {},
                        onOpenComputer = { _, _ -> }, onOpenOverview = {},
                    )
                }
            }
        }
        compose.runOnIdle { scene.session.connect() }
        val title = if (review) "Review scheduled room messages" else "Schedule a room message"
        compose.waitUntil(20_000) { compose.onAllNodesWithContentDescription(title).fetchSemanticsNodes().isNotEmpty() }
        if (message != null) compose.onNode(hasSetTextAction()).performTextInput(message)
        compose.onNodeWithContentDescription(title).performClick()
        await("Room members · Ada, Bea")
    }

    private fun await(label: String) {
        compose.waitUntil(15_000) { compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun tap(label: String) {
        compose.onNodeWithTag("room-schedules").performScrollToNode(hasText(label))
        compose.waitUntil(15_000) { compose.onAllNodes(hasText(label) and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(label).assertIsEnabled().performClick()
    }

    @Test
    fun confirmSendsTheDisplayedAudienceOnceAndClearsTheAcceptedDraft() {
        show(message = "@Bea please check")
        await("Responders · Bea")
        tap("Confirm schedule")
        compose.waitUntil(15_000) { draft.text.isEmpty() }
        val payload = mutations.single()
        assertEquals("schedule", payload.getValue("action").jsonPrimitive.content)
        assertEquals("""["a","b"]""", payload["memberIds"].toString())
        assertEquals("""["b"]""", payload["responderIds"].toString())
        assertEquals("true", payload["confirmed"].toString())
    }

    @Test
    fun chosenLocalTimeBecomesServerInstantOnlyAfterExplicitConfirmation() {
        show(message = "@Ada check in")
        tap("Change date and time")
        val day = LocalDate.now().plusDays(2)
        compose.runOnIdle {
            val dialog = ShadowDialog.getLatestDialog() as DatePickerDialog
            dialog.updateDate(day.year, day.monthValue - 1, day.dayOfMonth)
            dialog.getButton(DialogInterface.BUTTON_POSITIVE).performClick()
            shadowOf(Looper.getMainLooper()).idle()
        }
        compose.runOnIdle {
            val dialog = ShadowDialog.getLatestDialog() as TimePickerDialog
            dialog.updateTime(13, 45)
            dialog.getButton(DialogInterface.BUTTON_POSITIVE).performClick()
            shadowOf(Looper.getMainLooper()).idle()
        }
        assertTrue(mutations.isEmpty())
        tap("Confirm schedule")
        compose.waitUntil(15_000) { draft.text.isEmpty() }
        val expected = day.atTime(13, 45).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
        assertEquals(expected.toString(), mutations.single()["at"].toString())
    }

    @Test
    fun reviewKeepsTheOriginalMessageAndUsesTheCurrentRosterAndRevision() {
        val expired = pending.replace("pending", "review").replace("""["a","b"]""", """["a"]""")
            .replace(pendingAt.toString(), "1")
        show(expired, review = true)
        await("The scheduled time has passed. Check the conversation before sending again.")
        await("Review and reconfirm")
        tap("Review and reconfirm")
        await("Room members have changed. Review the current list before confirming.")
        tap("Confirm schedule")
        compose.waitUntil(15_000) {
            mutations.isNotEmpty() && compose.onAllNodesWithText("Confirm schedule").fetchSemanticsNodes().isEmpty()
        }
        val payload = mutations.single()
        assertEquals("confirm", payload.getValue("action").jsonPrimitive.content)
        assertTrue(payload.getValue("at").jsonPrimitive.content.toLong() > System.currentTimeMillis())
        assertEquals(revision, payload.getValue("revision").jsonPrimitive.content)
        assertEquals("@Ada later", payload.getValue("text").jsonPrimitive.content)
        assertEquals("""["a","b"]""", payload["memberIds"].toString())
    }

    @Test
    fun inPlaceEditShowsTheNewResponderBeforeSavingAndLeavesTheComposerAlone() {
        show(pending, message = "@Ada other draft", canEdit = true)
        await("Edit schedule")
        tap("Edit schedule")
        await("The original schedule stays active until the server accepts your changes.")
        compose.onNodeWithTag("room-schedule-edit").performTextReplacement("@Bea revised")
        await("Responders · Bea")
        assertTrue(mutations.isEmpty())
        tap("Confirm changes")
        await("Edit schedule")
        val sent = mutations.single()
        assertEquals("edit", sent.getValue("action").jsonPrimitive.content)
        assertEquals(id, sent.getValue("id").jsonPrimitive.content)
        assertEquals(revision, sent.getValue("revision").jsonPrimitive.content)
        assertEquals("@Bea revised", sent.getValue("text").jsonPrimitive.content)
        assertEquals("""["b"]""", sent["responderIds"].toString())
        assertEquals(pendingAt.toString(), sent["at"].toString())
        assertEquals("@Ada other draft", draft.text)
    }

    @Test
    fun staleEditKeepsItsTextWithoutRebasingOrRetrying() {
        show(pending, canEdit = true, conflict = true)
        await("Edit schedule")
        tap("Edit schedule")
        await("The original schedule stays active until the server accepts your changes.")
        compose.onNodeWithTag("room-schedule-edit").performTextReplacement("@Bea changed")
        await("Responders · Bea")
        tap("Confirm changes")
        await("Refresh the schedule and check the conversation before trying again.")
        tap("Refresh")
        await("The schedule changed or is unavailable. Copy your text if needed, then cancel this edit and check the list.")
        compose.onNodeWithText("Confirm changes").assertDoesNotExist()
        await("@Bea changed")
        assertEquals(1, mutations.size)
    }

    @Test
    fun linkedUncertainRowsHaveWarningsAndNoMutationButtons() {
        show(pending.replace("pending", "uncertain").dropLast(1) + ""","readOnly":true}""", review = true, canEdit = true)
        await("Managed on another linked device")
        await("Delivery is uncertain. Check the conversation before sending again.")
        for (label in listOf("Review and reconfirm", "Edit schedule", "Cancel and edit", "Dismiss", "Cancel scheduled message")) {
            compose.onNodeWithText(label).assertDoesNotExist()
        }
        assertTrue(mutations.isEmpty())
    }

    @Test
    fun dismissingUncertainDeliveryOnlyClearsTheRecordAndPreservesTheDraft() {
        show(pending.replace("pending", "uncertain"), review = true, message = "@Bea other")
        await("Dismiss")
        compose.onNodeWithText("Review and reconfirm").assertDoesNotExist()
        compose.onNodeWithText("Cancel and edit").assertDoesNotExist()
        tap("Dismiss")
        await("Dismiss this record? A message that already went out cannot be recalled.")
        assertTrue(mutations.isEmpty())
        compose.onNodeWithText("OK").performClick()
        compose.waitUntil(15_000) {
            mutations.isNotEmpty() && compose.onAllNodesWithText("Dismiss").fetchSemanticsNodes().isEmpty()
        }
        assertEquals("cancel", mutations.single().getValue("action").jsonPrimitive.content)
        assertEquals("@Bea other", draft.text)
    }

    @Test
    fun editingRequiresExplicitCancellationBeforeReturningTextToAnEmptyComposer() {
        show(pending)
        await("Cancel and edit")
        compose.onNodeWithText("Edit schedule").assertDoesNotExist()
        tap("Cancel and edit")
        assertTrue(mutations.isEmpty())
        compose.onNodeWithText("OK").performClick()
        compose.waitUntil(15_000) { draft.text == "@Ada later" }
        assertEquals(
            CompanionJson.parseToJsonElement("""{"action":"cancel","id":"$id","revision":"$revision"}"""),
            mutations.single(),
        )
    }
}
