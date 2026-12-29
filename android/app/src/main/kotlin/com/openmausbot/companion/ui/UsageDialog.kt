package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.UsageGroup
import com.openmausbot.companion.core.UsageGrouping
import com.openmausbot.companion.core.UsageReport
import java.text.NumberFormat
import java.util.Locale
import kotlinx.coroutines.CancellationException

private fun count(value: Long): String = NumberFormat.getIntegerInstance().format(value)

private fun cost(value: Double?): String = value?.let {
    String.format(Locale.US, "USD %.4f", it)
} ?: "—"

@Composable
private fun groupingName(grouping: UsageGrouping): String = stringResource(when (grouping) {
    UsageGrouping.BOT -> R.string.mobile_usage_bots
    UsageGrouping.MODEL -> R.string.mobile_usage_models
    UsageGrouping.USER -> R.string.mobile_usage_users
    UsageGrouping.DAY -> R.string.mobile_usage_days
    UsageGrouping.ENGINE -> R.string.mobile_usage_engines
    UsageGrouping.ROUTINE -> R.string.mobile_usage_routines
})

@Composable
private fun UsageRow(group: UsageGroup) {
    Column {
        Text(group.label, style = MaterialTheme.typography.titleSmall)
        Text(stringResource(R.string.mobile_usage_tokens, count(group.turns.toLong()), count(group.input), count(group.output)))
        Text(stringResource(R.string.mobile_usage_cost, cost(group.costUsd)))
        if (group.unpriced > 0) Text(stringResource(R.string.mobile_usage_unpriced, group.unpriced))
    }
}

@Composable
internal fun UsageDialog(session: Session, connectionId: String, dismiss: () -> Unit) {
    val connection by session.connection.collectAsState()
    val status by session.status.collectAsState()
    if (connection?.id != connectionId || connection?.pairedWithServer != true ||
        "admin" !in connection?.serverScopes.orEmpty() || status != Session.Status.Live
    ) {
        LaunchedEffect(connection, status) { dismiss() }
        return
    }
    var grouping by remember { mutableStateOf(UsageGrouping.BOT) }
    var report by remember(connectionId, grouping) { mutableStateOf<UsageReport?>(null) }
    var loading by remember(connectionId, grouping) { mutableStateOf(true) }
    var failed by remember(connectionId, grouping) { mutableStateOf(false) }

    AlertDialog(
        properties = privateDialog,
        modifier = privateDialogBounds,
        onDismissRequest = dismiss,
        title = { Text(stringResource(R.string.mobile_usage_title)) },
        text = {
            LaunchedEffect(session, connectionId, grouping) {
                loading = true
                failed = false
                report = null
                try {
                    val received = session.withShareClient(connectionId) { it.usage(grouping) }
                    if (session.connection.value?.id == connectionId && session.status.value == Session.Status.Live) {
                        report = received
                    } else dismiss()
                } catch (error: APIError) {
                    if ((error as? APIError.Status)?.code in listOf(401, 403)) dismiss() else failed = true
                } catch (error: CancellationException) {
                    throw error
                } catch (_: Exception) {
                    failed = true
                } finally {
                    loading = false
                }
            }
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.mobile_usage_group_by), style = MaterialTheme.typography.labelLarge)
                UsageGrouping.entries.chunked(3).forEach { row ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        row.forEach { choice ->
                            TextButton(onClick = { grouping = choice }, enabled = !loading && choice != grouping) {
                                Text(groupingName(choice))
                            }
                        }
                    }
                }
                if (loading) CircularProgressIndicator()
                if (failed) Text(stringResource(R.string.mobile_usage_error), color = MaterialTheme.colorScheme.error)
                report?.let { value ->
                    UsageRow(value.total)
                    if (value.groups.isEmpty()) Text(stringResource(R.string.mobile_usage_empty))
                    value.groups.take(30).forEach { UsageRow(it) }
                    if (value.groups.size > 30) Text(stringResource(R.string.mobile_usage_more, 30, value.groups.size))
                }
            }
        },
        confirmButton = {
            TextButton(onClick = dismiss) { Text(stringResource(R.string.mobile_done_e9b450d1)) }
        },
    )
}
