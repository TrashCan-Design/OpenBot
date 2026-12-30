package com.openmausbot.companion.core

import java.security.MessageDigest
import kotlinx.serialization.Serializable

private val editHash = Regex("[a-f0-9]{64}")
private val editOperationId = Regex("(?i)[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")

@Serializable
data class SharedFileTarget(val computerId: String, val folderId: String, val path: String) {
    internal fun checked(): SharedFileTarget = also {
        checkedSharedId(computerId)
        checkedSharedId(folderId)
        val selected = SharedTextMatch(path, 1, "")
        require(selected.valid && selected.editable)
    }
}

@Serializable
data class SharedFileInspection(val status: String, val content: String, val sha256: String) {
    fun canReplace(oldText: String, newText: String): Boolean =
        runCatching { checkedExactEdit(oldText, newText, this) }.isSuccess

    internal fun checked(): SharedFileInspection = also {
        val bytes = content.toByteArray(Charsets.UTF_8)
        val lines = if (content.isEmpty()) 0 else content.count { it == '\n' } + if (content.endsWith('\n')) 0 else 1
        val hex = "0123456789abcdef"
        val actualHash = buildString(64) {
            MessageDigest.getInstance("SHA-256").digest(bytes).forEach { byte ->
                val unsigned = byte.toInt() and 0xff
                append(hex[unsigned ushr 4])
                append(hex[unsigned and 15])
            }
        }
        if (status != "ready" || !editHash.matches(sha256) ||
            bytes.size > 64 * 1024 || lines > 200 ||
            '\u0000' in content || actualHash != sha256
        ) throw APIError.Transport("Unable to verify the shared file inspection.")
    }
}

@Serializable
data class SharedFileEditReceipt(val operationId: String, val status: String) {
    internal fun checked(expectedId: String, allowReviewed: Boolean = false): SharedFileEditReceipt = also {
        val recognized = status == "confirmed" || status == "uncertain" || (allowReviewed && status == "reviewed")
        if (operationId != expectedId || !recognized) {
            throw APIError.Transport("Unable to verify the shared file edit receipt.")
        }
    }
}

internal fun checkedEditHash(hash: String): String = hash.also { require(editHash.matches(it)) }

internal fun checkedEditId(id: String): String = id.also { require(editOperationId.matches(it)) }

internal fun checkedExactEdit(oldText: String, newText: String, inspection: SharedFileInspection) {
    require(oldText.isNotEmpty() && oldText.toByteArray(Charsets.UTF_8).size <= 64 * 1024 &&
        newText.toByteArray(Charsets.UTF_8).size <= 64 * 1024)
    val first = inspection.content.indexOf(oldText)
    require(first >= 0 && inspection.content.indexOf(oldText, first + 1) < 0)
    require('\u0000' !in oldText && '\u0000' !in newText)
    val changed = inspection.content.replaceRange(first, first + oldText.length, newText)
    require(changed.toByteArray(Charsets.UTF_8).size <= 64 * 1024)
}
