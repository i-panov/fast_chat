package com.fastchat.unifiedpush

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * Renders a decrypted Fast Chat push payload ({title, body, tag, data}) as a
 * system notification. This runs in the PushService process context and must
 * work when the app process is backgrounded or killed, so it uses only
 * platform NotificationCompat APIs and a PendingIntent back to MainActivity.
 */
internal object FastChatNotice {
  private const val CHANNEL_ID = "fastchat_messages"
  private const val CHANNEL_NAME = "Messages"
  private const val CALL_CHANNEL_ID = "fastchat_calls"
  private const val CALL_CHANNEL_NAME = "Calls"

  fun show(context: Context, payload: Map<String, String>) {
    val callId = payload["callId"].orEmpty()
    val callKind = payload["callKind"].orEmpty()
    val safeCallId = SAFE_ID.matches(callId)
    val safeCallKind = if (callKind == "direct" || callKind == "group") callKind else ""
    val isCall = safeCallId && safeCallKind.isNotEmpty()
    ensureChannel(context, CHANNEL_ID, CHANNEL_NAME, "New messages")
    if (isCall) {
      ensureChannel(context, CALL_CHANNEL_ID, CALL_CHANNEL_NAME, "Incoming calls")
    }
    if (Build.VERSION.SDK_INT >= 33 &&
      ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) !=
      PackageManager.PERMISSION_GRANTED
    ) {
      return
    }
    val chatName = payload["chatName"].orEmpty()
    val fromNick = payload["fromNick"].orEmpty()
    val fromId = payload["fromId"].orEmpty()
    val alias = contactAlias(context, fromId)
    val title = alias ?: payload["title"].orEmpty().ifBlank {
      fromNick.ifBlank { chatName.ifBlank { "Fast Chat" } }
    }
    val rawBody = payload["body"].orEmpty()
    val messageBody = rawBody.ifBlank {
      localizedMessageBody(chatName, title)
    }
    val tag = payload["tag"].orEmpty()
    val chatId = payload["chatId"].orEmpty().takeIf { SAFE_ID.matches(it) }.orEmpty()
    val threadId = payload["threadId"].orEmpty().takeIf { SAFE_ID.matches(it) }.orEmpty()
    val messageId = payload["messageId"].orEmpty().takeIf { SAFE_ID.matches(it) }.orEmpty()
    val notificationId = notificationId(tag, chatId, messageId)

    // The URI is the React Native Linking contract: on a cold start
    // Linking.getInitialURL() returns it, and on a warm start the "url"
    // event fires. The extras carry the same ids for activities that
    // forward intent extras to JS; the URL alone is sufficient for the
    // current App.tsx handler (chatIdFromUrl).
    val intent = Intent(Intent.ACTION_VIEW).apply {
      setPackage(context.packageName)
      setClassName(context.packageName, "com.fastchat.mobile.MainActivity")
      data = Uri.Builder()
        .scheme("fastchat")
        .authority("chat")
        .appendPath(chatId)
        .build()
      putExtra("chatId", chatId)
      putExtra("threadId", threadId)
      putExtra("messageId", messageId)
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
    }
    val pendingIntent = PendingIntent.getActivity(
      context,
      notificationId,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val smallIcon = context.resources
      .getIdentifier("notification_icon", "drawable", context.packageName)
      .takeIf { it != 0 }
      ?: android.R.drawable.ic_dialog_email
    val contentText = if (isCall) {
      if (callKind == "group") "Group call" else "Incoming call"
    } else {
      messageBody
    }
    val builder = NotificationCompat.Builder(
      context,
      if (isCall) CALL_CHANNEL_ID else CHANNEL_ID,
    )
      .setSmallIcon(smallIcon)
      .setColor(0xFF228BE6.toInt())
      .setContentTitle(title)
      .setContentText(contentText)
      .setStyle(NotificationCompat.BigTextStyle().bigText(contentText))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(
        if (isCall) NotificationCompat.CATEGORY_CALL else NotificationCompat.CATEGORY_MESSAGE,
      )
      .setAutoCancel(true)
      .setContentIntent(pendingIntent)
    if (tag.isNotBlank()) {
      builder.setGroup(tag)
    }
    if (isCall) {
      val nonce = java.util.UUID.randomUUID().toString()
      FastChatNotificationActions.storeAction(
        context,
        nonce,
        callId,
        if (safeCallKind == "group") "join" else "accept",
      )
      if (safeCallKind == "group") {
        builder.addAction(
          android.R.drawable.ic_menu_call,
          "Join",
          callActionIntent(context, notificationId, callId, chatId, "join", nonce),
        )
      } else {
        builder.addAction(
          android.R.drawable.ic_menu_call,
          "Accept",
          callActionIntent(context, notificationId, callId, chatId, "accept", nonce),
        )
      }
      val declineNonce = java.util.UUID.randomUUID().toString()
      FastChatNotificationActions.storeAction(context, declineNonce, callId, "decline")
      builder.addAction(
        android.R.drawable.ic_menu_close_clear_cancel,
        "Decline",
        callActionIntent(context, notificationId, callId, chatId, "decline", declineNonce),
      )
    }
    NotificationManagerCompat.from(context).notify(tag.ifBlank { null }, notificationId, builder.build())
  }

  private fun callActionIntent(
    context: Context,
    notificationId: Int,
    callId: String,
    chatId: String,
    action: String,
    nonce: String,
  ): PendingIntent {
    val uri = Uri.Builder()
      .scheme("fastchat")
      .authority("call")
      .appendPath(callId)
      .appendQueryParameter("action", action)
      .appendQueryParameter("chatId", chatId)
      .appendQueryParameter("nonce", nonce)
      .build()
    val intent = Intent(Intent.ACTION_VIEW).apply {
      setPackage(context.packageName)
      setClassName(context.packageName, "com.fastchat.mobile.MainActivity")
      data = uri
      putExtra("callId", callId)
      putExtra("callAction", action)
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
    }
    return PendingIntent.getActivity(
      context,
      notificationId xor action.hashCode(),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun contactAlias(context: Context, fromId: String): String? {
    if (fromId.isBlank()) return null
    val prefs = context.getSharedPreferences(
      FastChatUnifiedPushModule.ALIASES_PREFS,
      Context.MODE_PRIVATE,
    )
    return prefs.getString(fromId, null)?.trim()?.takeIf { it.isNotEmpty() }
  }

  companion object {
    private val SAFE_ID = Regex("[A-Za-z0-9_-]{1,128}")
  }

  private fun localizedMessageBody(chatName: String, title: String): String {
    val russian = java.util.Locale.getDefault().language == "ru"
    if (chatName.isNotBlank() && chatName != title) {
      return if (russian) "Новое сообщение в $chatName" else "New message in $chatName"
    }
    return if (russian) "Новое сообщение" else "New message"
  }

  private fun ensureChannel(
    context: Context,
    channelId: String,
    name: String,
    descriptionText: String,
  ) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    if (manager.getNotificationChannel(channelId) != null) return
    val channel = NotificationChannel(
      channelId,
      name,
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = descriptionText
      enableVibration(true)
    }
    manager.createNotificationChannel(channel)
  }

  private fun notificationId(tag: String, chatId: String, messageId: String): Int {
    val seed = (tag + "|" + chatId + "|" + messageId).ifBlank { "fastchat" }
    var hash = 5381
    for (c in seed) {
      hash = (hash * 33) xor c.code
    }
    return hash and Int.MAX_VALUE
  }
}
