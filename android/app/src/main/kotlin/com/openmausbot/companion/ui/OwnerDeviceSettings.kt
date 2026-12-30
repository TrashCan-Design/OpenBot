package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.ExecutionControl
import com.openmausbot.companion.core.OwnerDevice
import com.openmausbot.companion.core.OwnerDeviceChallenge
import com.openmausbot.companion.core.OwnerDevices
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private fun deviceTime(at: Long) = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(at))
private fun OwnerDevice.displayLabel() = "$label · ${id.take(8)}"

@Composable
internal fun OwnerDeviceSettings(control: ExecutionControl, onRefused: () -> Unit) {
    val scope = rememberCoroutineScope()
    var unavailable by remember { mutableStateOf(false) }
    var expanded by remember { mutableStateOf(false) }
    var pending by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<Int?>(null) }
    var devices by remember { mutableStateOf<OwnerDevices?>(null) }
    var challenge by remember { mutableStateOf<OwnerDeviceChallenge?>(null) }
    var review by remember { mutableStateOf<OwnerDevices.Removal?>(null) }

    fun request(operation: suspend () -> Unit) {
        if (pending) return
        pending = true
        error = null
        challenge = null
        review = null
        devices = null
        scope.launch {
            try {
                operation()
            } catch (failure: APIError) {
                when ((failure as? APIError.Status)?.code) {
                    401, 403 -> onRefused()
                    404 -> unavailable = true
                    409 -> error = R.string.mobile_linked_changed
                    else -> error = R.string.mobile_execution_error
                }
            } finally {
                pending = false
            }
        }
    }

    if (unavailable) return
    HorizontalDivider()
    Row {
        TextButton(enabled = !pending, onClick = {
            expanded = !expanded
            if (expanded) request { devices = control.ownerDevices() }
            else {
                devices = null
                error = null
                challenge = null
                review = null
            }
        }) { Text(stringResource(R.string.mobile_linked_title)) }
        if (expanded && review == null) {
            TextButton(enabled = !pending, onClick = { request { devices = control.ownerDevices() } }) {
                Text(stringResource(R.string.mobile_refresh_56e3badc))
            }
        }
    }
    if (!expanded) return
    error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
    val removal = review
    if (removal != null) {
        RemovalReview(
            removal = removal,
            onCancel = { request { devices = control.ownerDevices() } },
            onConfirm = { selected -> request { devices = removal.revoke(selected, confirmed = true) } },
        )
        return
    }
    val current = devices ?: return
    Text(stringResource(R.string.mobile_linked_scope))
    when {
        current.canInitialize -> Button(onClick = { request { devices = current.initialize(confirmed = true) } }) {
            Text(stringResource(R.string.mobile_linked_start))
        }
        !current.linked -> {
            Text(stringResource(R.string.mobile_linked_help))
            challenge?.let { active ->
                LaunchedEffect(active) {
                    delay((active.expiresAt - System.currentTimeMillis()).coerceIn(0, 300_000))
                    challenge = null
                }
                Text(active.code, style = MaterialTheme.typography.titleLarge)
                Text(stringResource(R.string.mobile_linked_expires, deviceTime(active.expiresAt)))
            }
            Button(onClick = {
                request {
                    challenge = current.requestCode()
                    devices = current
                }
            }) { Text(stringResource(R.string.mobile_linked_request)) }
        }
        else -> {
            for (device in current.devices) {
                HorizontalDivider()
                Text(device.displayLabel(), style = MaterialTheme.typography.titleSmall)
                Text(stringResource(R.string.mobile_linked_expires, deviceTime(device.expiresAt)))
                if (device.current) Text(stringResource(R.string.mobile_linked_current))
                else TextButton(onClick = { request { review = current.preview(device) } }) {
                    Text(stringResource(R.string.mobile_linked_review))
                }
            }
            ApproveDevice { code -> request { devices = current.approve(code, confirmed = true) } }
        }
    }
}

@Composable
private fun ApproveDevice(approve: (String) -> Unit) {
    var code by remember { mutableStateOf("") }
    var verified by remember { mutableStateOf(false) }
    val valid = OwnerDevices.validCode(code)
    OutlinedTextField(
        value = code,
        onValueChange = {
            code = it.take(32)
            verified = false
        },
        label = { Text(stringResource(R.string.mobile_linked_code)) },
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Ascii),
        singleLine = true,
        modifier = Modifier.fillMaxWidth(),
    )
    SwitchRow(stringResource(R.string.mobile_linked_confirm), verified, valid) { verified = it }
    Button(enabled = verified && valid, onClick = { approve(code) }) {
        Text(stringResource(R.string.mobile_linked_add))
    }
}

@Composable
private fun RemovalReview(removal: OwnerDevices.Removal, onCancel: () -> Unit, onConfirm: (Set<String>) -> Unit) {
    var selected by remember(removal) { mutableStateOf(emptySet<String>()) }
    var confirmed by remember(removal) { mutableStateOf(false) }
    val label = removal.device.displayLabel()
    Text(label, style = MaterialTheme.typography.titleMedium)
    Text(stringResource(R.string.mobile_linked_transfer))
    if (removal.hidden > 0) Text(stringResource(R.string.mobile_linked_hidden, removal.hidden))
    for (item in removal.schedules) {
        HorizontalDivider()
        Text(listOf(deviceTime(item.at), item.groupName, item.threadTitle).filter { it.isNotBlank() }.joinToString(" · "))
        SwitchRow(item.text, item.id in selected, item.transferable) {
            selected = if (it) selected + item.id else selected - item.id
            confirmed = false
        }
        if (!item.transferable) {
            val reason = if (item.status == "uncertain") R.string.mobile_linked_uncertain else R.string.mobile_linked_no_transfer
            Text(stringResource(reason))
        }
    }
    HorizontalDivider()
    SwitchRow(stringResource(R.string.mobile_linked_remove_confirm, label), confirmed) { confirmed = it }
    Row {
        TextButton(onClick = onCancel) { Text(stringResource(R.string.mobile_cancel_77dfd213)) }
        Button(enabled = confirmed, onClick = { onConfirm(selected) }) {
            Text(stringResource(R.string.mobile_linked_remove))
        }
    }
}
