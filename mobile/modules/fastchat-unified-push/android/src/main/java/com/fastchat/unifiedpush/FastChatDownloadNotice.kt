package com.fastchat.unifiedpush

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import kotlin.math.roundToInt

/**
 * Ongoing download progress notification (silent, low importance) and its
 * completion state. Explicit attachment downloads update this from JS
 * progress events; automatic previews do not use it.
 */
object FastChatDownloadNotice {
  private const val CHANNEL_ID = "fastchat_downloads"
  private const val CHANNEL_NAME = "Downloads"
  private const val NOTIFICATION_ID = 1
  const val FOREGROUND_NOTIFICATION_ID = 2
  private const val TAG_PREFIX = "fastchat-download-"

  fun showProgress(
    context: Context,
    title: String,
    text: String,
    progress: Double,
    indeterminate: Boolean,
  ): Boolean {
    if (!canNotify(context)) return false
    val notification = buildProgressNotification(
      context,
      title,
      text,
      progress,
      indeterminate,
    )
    NotificationManagerCompat.from(context)
      .notify(FOREGROUND_NOTIFICATION_ID, notification)
    return true
  }

  fun buildProgressNotification(
    context: Context,
    title: String,
    text: String,
    progress: Double,
    indeterminate: Boolean,
  ): android.app.Notification {
    ensureChannel(context)
    val percent = (progress.coerceIn(0.0, 1.0) * 100).roundToInt()
    return baseBuilder(context, title)
      .setContentText(text)
      .setProgress(100, percent, indeterminate)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setShowWhen(false)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .build()
  }

  fun hideProgress(context: Context) {
    NotificationManagerCompat.from(context).cancel(FOREGROUND_NOTIFICATION_ID)
  }

  fun complete(
    context: Context,
    key: String,
    title: String,
    text: String,
    uri: String,
    mimeType: String,
  ): Boolean {
    if (!canNotify(context)) return false
    ensureChannel(context)
    val builder = baseBuilder(context, title)
      .setContentText(text)
      .setStyle(NotificationCompat.BigTextStyle().bigText(text))
      .setProgress(0, 0, false)
      .setOngoing(false)
      .setAutoCancel(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setShowWhen(true)
      .setCategory(NotificationCompat.CATEGORY_STATUS)
    val requestCode = notificationRequestCode(key)
    val viewIntent = FastChatFileIntents.buildViewIntent(context, uri, mimeType, title)
    val pendingIntent = if (viewIntent != null) {
      PendingIntent.getActivity(
        context,
        requestCode,
        viewIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    } else {
      context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { launch ->
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        PendingIntent.getActivity(
          context,
          requestCode,
          launch,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
      }
    }
    if (pendingIntent != null) builder.setContentIntent(pendingIntent)
    notify(context, key, builder.build())
    return true
  }

  fun hide(context: Context, key: String) {
    NotificationManagerCompat.from(context).cancel(tag(key), NOTIFICATION_ID)
  }

  private fun baseBuilder(context: Context, title: String): NotificationCompat.Builder {
    val smallIcon = context.resources
      .getIdentifier("notification_icon", "drawable", context.packageName)
      .takeIf { it != 0 }
      ?: android.R.drawable.stat_sys_download
    return NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(smallIcon)
      .setColor(0xFF228BE6.toInt())
      .setContentTitle(title)
      .setPriority(NotificationCompat.PRIORITY_LOW)
  }

  private fun notify(context: Context, key: String, notification: android.app.Notification) {
    NotificationManagerCompat.from(context).notify(tag(key), NOTIFICATION_ID, notification)
  }

  private fun tag(key: String): String = TAG_PREFIX + key.hashCode().toUInt().toString(16)

  private fun notificationRequestCode(key: String): Int = key.hashCode()

  private fun canNotify(context: Context): Boolean {
    if (Build.VERSION.SDK_INT >= 33 &&
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
      PackageManager.PERMISSION_GRANTED
    ) {
      return false
    }
    return NotificationManagerCompat.from(context).areNotificationsEnabled()
  }

  private fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(
      CHANNEL_ID,
      CHANNEL_NAME,
      NotificationManager.IMPORTANCE_LOW,
    ).apply {
      description = "Attachment download progress"
      setSound(null, null)
      enableVibration(false)
      setShowBadge(false)
    }
    manager.createNotificationChannel(channel)
  }
}
