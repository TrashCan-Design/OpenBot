package com.openmausbot.companion.storage

import android.content.Context
import android.content.SharedPreferences
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class SharedFileEditJournal(private val prefs: SharedPreferences) {
    constructor(context: Context) : this(context.applicationContext.getSharedPreferences(NAME, Context.MODE_PRIVATE))

    suspend fun pending(connectionId: String): String? = withContext(Dispatchers.IO) {
        prefs.getString(connectionId, null)
    }

    suspend fun begin(connectionId: String, operationId: String): Boolean = withContext(Dispatchers.IO) {
        require(UUID.fromString(operationId).toString() == operationId)
        synchronized(prefs) {
            val existing = prefs.getString(connectionId, null)
            (existing == null || existing == operationId) &&
                prefs.edit().putString(connectionId, operationId).commit()
        }
    }

    suspend fun clear(connectionId: String, operationId: String): Boolean = withContext(Dispatchers.IO) {
        synchronized(prefs) {
            if (prefs.getString(connectionId, null) != operationId) return@synchronized false
            prefs.edit().remove(connectionId).commit()
        }
    }

    companion object {
        const val NAME = "openmaus.shared-file-edits"
        const val FILE = "$NAME.xml"
    }
}
