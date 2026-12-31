package com.openmausbot.companion.ui

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.OrganizationCatalog
import com.openmausbot.companion.core.OrganizationPackage
import com.openmausbot.companion.core.OrganizationPreview
import com.openmausbot.companion.core.SavedDataChart
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun ownerReadAvailable(session: Session, connectionId: String, dismiss: () -> Unit): Boolean {
    val connection by session.connection.collectAsState()
    val status by session.status.collectAsState()
    val available = connection?.id == connectionId && connection?.pairedWithServer == true &&
        "admin" in connection?.serverScopes.orEmpty() && status == Session.Status.Live
    LaunchedEffect(available) { if (!available) dismiss() }
    return available
}

@Composable
internal fun OrganizationLibraryDialog(session: Session, connectionId: String, dismiss: () -> Unit) {
    if (!ownerReadAvailable(session, connectionId, dismiss)) return
    var catalog by remember(connectionId) { mutableStateOf<OrganizationCatalog?>(null) }
    var selected by remember(connectionId) { mutableStateOf<OrganizationPackage?>(null) }
    var preview by remember(connectionId) { mutableStateOf<OrganizationPreview?>(null) }
    var query by remember(connectionId) { mutableStateOf("") }
    var loading by remember(connectionId) { mutableStateOf(true) }
    var error by remember(connectionId) { mutableStateOf(false) }

    LaunchedEffect(session, connectionId) {
        loading = true
        try {
            catalog = session.withShareClient(connectionId) { it.organizationLibrary() }
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: APIError) {
            if ((failure as? APIError.Status)?.code in listOf(401, 403)) dismiss() else error = true
        } catch (_: Exception) {
            error = true
        } finally {
            loading = false
        }
    }
    LaunchedEffect(session, connectionId, selected?.packageId) {
        val entry = selected ?: return@LaunchedEffect
        preview = null
        error = false
        loading = true
        try {
            val received = session.withShareClient(connectionId) { it.organizationPackage(entry.packageId) }
            if (selected?.packageId == entry.packageId) preview = received
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: APIError) {
            if ((failure as? APIError.Status)?.code in listOf(401, 403)) dismiss() else error = true
        } catch (_: Exception) {
            error = true
        } finally {
            loading = false
        }
    }

    AlertDialog(
        properties = privateDialog,
        modifier = privateDialogBounds,
        onDismissRequest = dismiss,
        title = { Text(stringResource(R.string.mobile_org_library_title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (selected == null) {
                    if (loading) CircularProgressIndicator()
                    if (error) Text(stringResource(R.string.mobile_org_library_error), color = MaterialTheme.colorScheme.error)
                    catalog?.let { listing ->
                        val organization = listing.organization
                        if (organization == null) Text(stringResource(R.string.mobile_org_library_missing))
                        else Text(organization.name, style = MaterialTheme.typography.titleSmall)
                        OutlinedTextField(query, { query = it.take(100) },
                            label = { Text(stringResource(R.string.mobile_org_library_search)) },
                            singleLine = true, modifier = Modifier.fillMaxWidth())
                        val visible = listing.packages.filter { entry ->
                            query.isBlank() || entry.name.contains(query.trim(), true) ||
                                entry.tagline.contains(query.trim(), true)
                        }
                        if (visible.isEmpty()) Text(stringResource(R.string.mobile_org_library_empty))
                        visible.take(40).forEach { entry ->
                            TextButton(onClick = { selected = entry },
                                enabled = entry.release != null && entry.blob == "ready",
                                modifier = Modifier.fillMaxWidth()) { Text(entry.name) }
                            Text(entry.tagline, style = MaterialTheme.typography.bodySmall)
                            Text(stringResource(R.string.mobile_org_library_counts,
                                entry.contents.bots, entry.contents.skills, entry.contents.rooms, entry.contents.routines))
                            if (entry.blob != "ready") Text(stringResource(R.string.mobile_org_library_unavailable))
                        }
                        if (visible.size > 40) Text(stringResource(R.string.mobile_org_library_more, visible.size - 40))
                    }
                } else {
                    TextButton(onClick = { selected = null; preview = null; error = false; loading = false }) {
                        Text(stringResource(R.string.mobile_owner_read_back))
                    }
                    if (loading) CircularProgressIndicator()
                    if (error) Text(stringResource(R.string.mobile_org_library_error), color = MaterialTheme.colorScheme.error)
                    preview?.let { value ->
                        val details = value.document.details
                        Text(details.name, style = MaterialTheme.typography.titleMedium)
                        Text(stringResource(R.string.mobile_org_library_publisher, value.`package`.publisher.name))
                        Text(details.summary)
                        Text(stringResource(R.string.mobile_org_library_category, details.category, details.license))
                        details.outcomes.forEach { Text("• $it") }
                        details.notes?.takeIf { it.isNotBlank() }?.let { Text(it) }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.mobile_done_e9b450d1)) } },
    )
}

@Composable
internal fun SavedDataChartsDialog(session: Session, connectionId: String, bots: List<Bot>, dismiss: () -> Unit) {
    if (!ownerReadAvailable(session, connectionId, dismiss)) return
    val visibleBots = remember(bots) { bots.filter { it.hidden != true }.take(100) }
    var botId by remember(connectionId) { mutableStateOf<String?>(null) }
    val bot = visibleBots.firstOrNull { it.id == botId }
    var charts by remember(connectionId, botId) { mutableStateOf<List<SavedDataChart>?>(null) }
    var selected by remember(connectionId, botId) { mutableStateOf<SavedDataChart?>(null) }
    var image by remember(connectionId, botId) { mutableStateOf<android.graphics.Bitmap?>(null) }
    var loading by remember(connectionId, botId) { mutableStateOf(false) }
    var error by remember(connectionId, botId) { mutableStateOf(false) }

    LaunchedEffect(session, connectionId, bot?.id) {
        val currentBot = bot ?: return@LaunchedEffect
        loading = true
        error = false
        try {
            charts = session.withShareClient(connectionId) { it.savedDataCharts(currentBot.id) }
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: APIError) {
            if ((failure as? APIError.Status)?.code in listOf(401, 403)) dismiss() else error = true
        } catch (_: Exception) {
            error = true
        } finally {
            loading = false
        }
    }
    LaunchedEffect(session, connectionId, bot?.id, selected?.id) {
        val currentBot = bot ?: return@LaunchedEffect
        val chart = selected ?: return@LaunchedEffect
        image = null
        loading = true
        error = false
        try {
            val bytes = session.withShareClient(connectionId) { it.savedDataChartImage(currentBot.id, chart.id) }
            image = withContext(Dispatchers.Default) {
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                if (bounds.outWidth !in 1..4_096 || bounds.outHeight !in 1..4_096 ||
                    bounds.outWidth.toLong() * bounds.outHeight > 4_000_000
                ) null
                else BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            } ?: throw APIError.Transport("Unable to decode this chart.")
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: APIError) {
            if ((failure as? APIError.Status)?.code in listOf(401, 403)) dismiss() else error = true
        } catch (_: Exception) {
            error = true
        } finally {
            loading = false
        }
    }

    AlertDialog(
        properties = privateDialog,
        modifier = privateDialogBounds,
        onDismissRequest = dismiss,
        title = { Text(stringResource(R.string.mobile_data_charts_title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                when {
                    bot == null -> {
                        if (visibleBots.isEmpty()) Text(stringResource(R.string.mobile_data_charts_no_bots))
                        visibleBots.forEach { choice ->
                            TextButton(onClick = { botId = choice.id }, modifier = Modifier.fillMaxWidth()) { Text(choice.name) }
                        }
                    }
                    selected == null -> {
                        TextButton(onClick = { botId = null }) { Text(stringResource(R.string.mobile_owner_read_back)) }
                        Text(bot.name, style = MaterialTheme.typography.titleSmall)
                        if (loading) CircularProgressIndicator()
                        if (error) Text(stringResource(R.string.mobile_data_charts_error), color = MaterialTheme.colorScheme.error)
                        if (charts?.isEmpty() == true) Text(stringResource(R.string.mobile_data_charts_empty))
                        charts?.take(40)?.forEach { chart ->
                            TextButton(onClick = { selected = chart }, modifier = Modifier.fillMaxWidth()) { Text(chart.title) }
                        }
                    }
                    else -> {
                        TextButton(onClick = { selected = null; image = null; error = false }) {
                            Text(stringResource(R.string.mobile_owner_read_back))
                        }
                        Text(selected!!.title, style = MaterialTheme.typography.titleSmall)
                        selected!!.rowCount?.let { Text(stringResource(R.string.mobile_data_charts_rows, it)) }
                        if (loading) CircularProgressIndicator()
                        if (error) Text(stringResource(R.string.mobile_data_charts_error), color = MaterialTheme.colorScheme.error)
                        image?.let { bitmap ->
                            Image(bitmap.asImageBitmap(), contentDescription = selected!!.title,
                                modifier = Modifier.fillMaxWidth().heightIn(max = 480.dp))
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.mobile_done_e9b450d1)) } },
    )
}
