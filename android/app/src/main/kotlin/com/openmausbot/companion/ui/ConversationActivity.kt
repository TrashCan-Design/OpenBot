package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.ChatTarget
import com.openmausbot.companion.core.QueueMoves
import com.openmausbot.companion.core.QueuedSend
import com.openmausbot.companion.core.Room
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.launch

@Composable
internal fun QueuedRows(
    target: ChatTarget.Bot?,
    queue: List<QueuedSend>,
    steering: Boolean,
    row: @Composable (QueuedSend, (() -> Unit)?, (() -> Unit)?) -> Unit,
) {
    val session = LocalCompanion.current.session
    val connection by session.connection.collectAsState()
    val status by session.status.collectAsState()
    val scope = rememberCoroutineScope()
    var moves by remember(target, connection, status, queue, steering) { mutableStateOf<QueueMoves?>(null) }
    var failed by remember(target, connection, status, queue) { mutableStateOf(false) }
    var retry by remember { mutableStateOf(0) }
    LaunchedEffect(target, connection, status, queue, steering, retry) {
        val id = connection?.id ?: return@LaunchedEffect
        if (target == null || steering || status != Session.Status.Live || queue.size < 2) return@LaunchedEffect
        moves = try {
            session.queueMoves(id, target, queue)
        } catch (_: APIError) {
            null
        }
    }
    fun action(index: Int): (() -> Unit)? {
        val available = moves?.takeIf { it.canMove(index) } ?: return null
        return {
            if (moves === available) {
                moves = null
                failed = false
                scope.launch {
                    try {
                        available.move(index)
                    } catch (_: APIError) {
                        failed = true
                    }
                }
            }
        }
    }
    if (failed) {
        TextButton(onClick = { retry++; failed = false }) {
            Text(stringResource(R.string.mobile_queue_move_failed))
        }
    }
    Column(Modifier.heightIn(max = 240.dp).verticalScroll(rememberScrollState())) {
        queue.forEachIndexed { index, send -> row(send, action(index - 1), action(index)) }
    }
}

@Composable
internal fun RoomDelegations(room: Room, bots: List<Bot>) {
    val rows = room.threadQueue
    if (rows.isEmpty()) return
    val members = bots.filter { it.id in room.memberIds && it.hidden != true }.associate { it.id to it.name }
    Column(Modifier.fillMaxWidth().heightIn(max = 112.dp).verticalScroll(rememberScrollState())) {
        for (entry in rows) {
            val member = members[entry.botId] ?: continue
            val other = members[entry.waitingForBotId]
            val label = when {
                entry.state == "running" -> stringResource(R.string.mobile_room_running, member)
                other != null -> stringResource(R.string.mobile_room_waiting_for, member, other)
                else -> stringResource(R.string.mobile_room_queued, member, entry.position, entry.of)
            }
            Text(label, style = MaterialTheme.typography.bodySmall)
        }
    }
}
