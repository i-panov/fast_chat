package com.fastchat.unifiedpush

import android.content.Context

/**
 * One-time nonces that bind a notification call action to the PendingIntent
 * created by this app. A forged fastchat://call/... link without a matching
 * unexpired nonce is treated as an external link and only opens the app.
 */
object FastChatNotificationActions {
  private const val PREFS = "fastchat_notification_call_actions"
  private const val TTL_MS = 15 * 60 * 1000L

  fun storeAction(context: Context, nonce: String, callId: String, action: String) {
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val now = System.currentTimeMillis()
    val editor = prefs.edit()
    for (key in prefs.all.keys) {
      val expires = prefs.getLong(key, 0L)
      if (expires == 0L || expires < now) editor.remove(key)
    }
    editor
      .putString(nonce, "$callId|$action")
      .putLong("$nonce.exp", now + TTL_MS)
      .apply()
  }

  fun consume(context: Context, nonce: String, callId: String, action: String): Boolean {
    if (nonce.isBlank() || callId.isBlank() || action.isBlank()) return false
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val stored = prefs.getString(nonce, null) ?: return false
    val expires = prefs.getLong("$nonce.exp", 0L)
    prefs.edit().remove(nonce).remove("$nonce.exp").apply()
    if (expires < System.currentTimeMillis()) return false
    return stored == "$callId|$action"
  }
}
