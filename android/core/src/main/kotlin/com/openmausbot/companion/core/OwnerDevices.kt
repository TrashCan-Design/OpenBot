package com.openmausbot.companion.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.addJsonObject

private val deviceUuid = Regex("[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", RegexOption.IGNORE_CASE)
private val linkCode = Regex("[A-HJ-NP-Z2-9]{12}")
private fun invalidDevices(): Nothing = throw APIError.Transport("Invalid linked device response.")

@Serializable
data class OwnerDevice(val id: String, val label: String, val expiresAt: Long, val current: Boolean)

@Serializable
internal class OwnerDeviceStatus(
    val environmentId: String,
    val revision: String?,
    val canInitialize: Boolean,
    val linked: Boolean,
    val devices: List<OwnerDevice>,
) {
    fun checked(expectedId: String?): OwnerDeviceStatus {
        if (environmentId != expectedId || environmentId.isBlank() ||
            canInitialize != (revision == null) || (revision != null && !deviceUuid.matches(revision)) ||
            devices.size > 32 || devices.distinctBy { it.id }.size != devices.size ||
            devices.any { !deviceUuid.matches(it.id) || it.expiresAt <= 0 } ||
            (linked && (canInitialize || devices.count { it.current } != 1)) || (!linked && devices.isNotEmpty())
        ) invalidDevices()
        return this
    }
}

@Serializable
class OwnerDeviceChallenge(val code: String, val expiresAt: Long) {
    internal fun checked(): OwnerDeviceChallenge {
        if (!OwnerDevices.validCode(code) || expiresAt <= 0) invalidDevices()
        return this
    }
}

@Serializable
class DeviceSchedule(
    val id: String,
    val revision: String,
    val at: Long,
    val text: String,
    val groupName: String,
    val threadTitle: String,
    val transferable: Boolean,
    val status: String,
)

@Serializable
internal class OwnerDevicePreview(val scheduleRevision: String, val hidden: Int, val schedules: List<DeviceSchedule>) {
    fun checked(): OwnerDevicePreview {
        if (!Regex("[a-f0-9]{64}").matches(scheduleRevision) ||
            hidden !in 0..128 || schedules.size > 128 - hidden || schedules.distinctBy { it.id }.size != schedules.size ||
            schedules.any {
                !deviceUuid.matches(it.id) || !deviceUuid.matches(it.revision) || it.at <= 0 ||
                    it.text.isBlank() || (it.transferable && it.status != "pending")
            }
        ) invalidDevices()
        return this
    }
}

class OwnerDevices internal constructor(
    private val control: ExecutionControl,
    private val status: OwnerDeviceStatus,
) {
    val linked get() = status.linked
    val canInitialize get() = status.canInitialize
    val devices get() = status.devices

    private fun body(action: String, fields: JsonObjectBuilder.() -> Unit = {}) = buildJsonObject {
        put("action", action)
        put("environmentId", status.environmentId)
        if (action == "initialize") put("revision", JsonNull) else put("revision", requireNotNull(status.revision))
        fields()
    }

    private suspend fun update(body: JsonObject) =
        OwnerDevices(control, control.checked { ownerDeviceStatus(body) })

    suspend fun initialize(confirmed: Boolean): OwnerDevices {
        require(confirmed && canInitialize)
        return update(body("initialize") { put("confirmed", true) })
    }

    suspend fun requestCode(): OwnerDeviceChallenge {
        require(!linked && !canInitialize)
        return control.checked { ownerDeviceChallenge(body("request")) }
    }

    suspend fun approve(code: String, confirmed: Boolean): OwnerDevices {
        require(linked && confirmed && validCode(code))
        return update(body("approve") {
            put("code", normalize(code))
            put("confirmed", true)
        })
    }

    suspend fun preview(device: OwnerDevice): Removal {
        require(linked && !device.current && device in devices)
        val payload = body("preview") { put("deviceId", device.id) }
        return Removal(device, control.checked { ownerDevicePreview(payload) })
    }

    inner class Removal internal constructor(val device: OwnerDevice, private val preview: OwnerDevicePreview) {
        val schedules get() = preview.schedules
        val hidden get() = preview.hidden

        suspend fun revoke(selected: Set<String>, confirmed: Boolean): OwnerDevices {
            val transfer = schedules.filter { it.transferable && it.id in selected }
            require(confirmed && transfer.size == selected.size)
            return update(body("revoke") {
                put("deviceId", device.id)
                put("scheduleRevision", preview.scheduleRevision)
                put("confirmed", true)
                putJsonArray("transfer") {
                    for (item in transfer) addJsonObject {
                        put("id", item.id)
                        put("revision", item.revision)
                    }
                }
            })
        }
    }

    companion object {
        private fun normalize(code: String) = code.filterNot { it == '-' || it.isWhitespace() }.uppercase()
        fun validCode(code: String) = code.length <= 32 && linkCode.matches(normalize(code))
    }
}
