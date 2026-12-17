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

  fun show(context: Context, payload: Map<String, String>) {
    ensureChannel(context)
    if (Build.VERSION.SDK_INT >= 33 &&
      ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) !=
      PackageManager.PERMISSION_GRANTED
    ) {
      return
    }
    val title = payload["title"].orEmpty().ifBlank { "Fast Chat" }
    val body = payload["body"].orEmpty()
    val tag = payload["tag"].orEmpty()
    val chatId = payload["chatId"].orEmpty()
    val threadId = payload["threadId"].orEmpty()
    val notificationId = notificationId(tag, chatId, payload["messageId"].orEmpty())

    // The URI is the React Native Linking contract: on a cold start
    // Linking.getInitialURL() returns it, and on a warm start the "url"
    // event fires. The extras carry the same ids for activities that
    // forward intent extras to JS; the URL alone is sufficient for the
    // current App.tsx handler (chatIdFromUrl).
    val intent = Intent(Intent.ACTION_VIEW).apply {
      setPackage(context.packageName)
      setClassName(context.packageName, "com.fastchat.mobile.MainActivity")
      data = Uri.parse("fastchat://chat/$chatId")
      putExtra("chatId", chatId)
      putExtra("threadId", threadId)
      putExtra("messageId", payload["messageId"].orEmpty())
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
    }
    val pendingIntent = PendingIntent.getActivity(
      context,
      notificationId,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val builder = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.ic_dialog_email)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setAutoCancel(true)
      .setContentIntent(pendingIntent)
    if (tag.isNotBlank()) {
      builder.setGroup(tag)
    }
    NotificationManagerCompat.from(context).notify(tag.ifBlank { null }, notificationId, builder.build())
  }

  private fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(
      CHANNEL_ID,
      CHANNEL_NAME,
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = "New messages"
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
