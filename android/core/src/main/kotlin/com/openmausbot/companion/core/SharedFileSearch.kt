package com.openmausbot.companion.core

import kotlinx.serialization.Serializable

private val sharedId = Regex("(?i)[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")

@Serializable
data class SharedTextFolder(val id: String, val name: String, val fileText: Boolean, val write: Boolean = false)

@Serializable
data class SharedTextScopes(val folders: List<SharedTextFolder>)

@Serializable
data class SharedTextComputer(
    val id: String,
    val name: String,
    val online: Boolean,
    val scopes: SharedTextScopes,
    val atomicFileReplace: Boolean = false,
) {
    fun canEdit(folder: SharedTextFolder, match: SharedTextMatch): Boolean =
        online && atomicFileReplace && folder.write && folder.fileText && match.editable &&
            scopes.folders.any { it.id == folder.id && it.write && it.fileText }
}

@Serializable
internal data class SharedTextChoices(val computers: List<SharedTextComputer>) {
    fun checked(): List<SharedTextComputer> {
        if (computers.size > 100 || computers.map { it.id }.distinct().size != computers.size ||
            computers.any { computer -> !sharedId.matches(computer.id) || computer.name.length !in 1..120 ||
                computer.scopes.folders.size > 20 ||
                computer.scopes.folders.map { it.id }.distinct().size != computer.scopes.folders.size ||
                computer.scopes.folders.any { !sharedId.matches(it.id) || it.name.length !in 1..120 }
            }
        ) throw APIError.Transport("Unable to verify shared text folders.")
        return computers.filter { it.online }.map { computer ->
            computer.copy(scopes = SharedTextScopes(computer.scopes.folders.filter { it.fileText }))
        }.filter { it.scopes.folders.isNotEmpty() }
    }
}

@Serializable
data class SharedTextMatch(val path: String, val line: Int, val excerpt: String) {
    val editable: Boolean get() = path.substringAfterLast('.', "").lowercase() in setOf("txt", "md", "csv", "json")
    internal val valid: Boolean get() = path.length in 1..2048 && !path.startsWith('/') &&
        !path.contains('\\') && path.split('/').all { part ->
            part.isNotEmpty() && part != "." && part != ".." && !part.startsWith('.') &&
                !part.contains(':') && !part.any { it < ' ' || it == '\u007f' }
        } && line > 0 && excerpt.length <= 500 && '\u0000' !in excerpt
}

@Serializable
data class SharedTextSearchResult(val matches: List<SharedTextMatch>, val truncated: Boolean) {
    internal fun checked(): SharedTextSearchResult {
        if (matches.size > 50 || matches.any { !it.valid }) {
            throw APIError.Transport("Unable to verify shared-file search results.")
        }
        return this
    }
}

internal fun checkedSharedId(id: String): String = id.also { require(sharedId.matches(it)) }

internal fun checkedSharedPattern(pattern: String): String = pattern.also {
    require(it.isNotBlank() && it.length <= 256 && it.none { char -> char == '\r' || char == '\n' || char == '\u0000' })
}
