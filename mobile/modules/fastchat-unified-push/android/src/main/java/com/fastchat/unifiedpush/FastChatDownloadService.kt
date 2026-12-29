package com.fastchat.unifiedpush

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.content.ContextCompat

/**
 * Keeps the app process out of Android's background freezer while an explicit
 * attachment download is in flight. The old progress notification was only an
 * ordinary notification, so OEM battery savers could abort the socket as soon
 * as the user switched apps.
 */
class FastChatDownloadService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onCreate() {
    super.onCreate()
    wakeLock = (getSystemService(Context.POWER_SERVICE) as? PowerManager)
      ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "FastChat:download")
      ?.apply {
        setReferenceCounted(false)
        acquire(60 * 60 * 1000L)
      }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_START) {
      val title = intent.getStringExtra(EXTRA_TITLE) ?: "Fast Chat"
      val text = intent.getStringExtra(EXTRA_TEXT).orEmpty()
      val progress = intent.getDoubleExtra(EXTRA_PROGRESS, 0.0)
      val indeterminate = intent.getBooleanExtra(EXTRA_INDETERMINATE, false)
      val notification = FastChatDownloadNotice.buildProgressNotification(
        this,
        title,
        text,
        progress,
        indeterminate,
      )
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(
          FastChatDownloadNotice.FOREGROUND_NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
        )
      } else {
        startForeground(
          FastChatDownloadNotice.FOREGROUND_NOTIFICATION_ID,
          notification,
        )
      }
    }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    wakeLock?.let { lock ->
      if (lock.isHeld) lock.release()
    }
    wakeLock = null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      stopForeground(STOP_FOREGROUND_REMOVE)
    } else {
      @Suppress("DEPRECATION")
      stopForeground(true)
    }
    FastChatDownloadNotice.hideProgress(this)
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  companion object {
    private const val ACTION_START =
      "com.fastchat.unifiedpush.FastChatDownloadService.START"
    private const val EXTRA_TITLE = "title"
    private const val EXTRA_TEXT = "text"
    private const val EXTRA_PROGRESS = "progress"
    private const val EXTRA_INDETERMINATE = "indeterminate"

    fun start(
      context: Context,
      title: String,
      text: String,
      progress: Double,
      indeterminate: Boolean,
    ) {
      val intent = Intent(context, FastChatDownloadService::class.java).apply {
        action = ACTION_START
        putExtra(EXTRA_TITLE, title)
        putExtra(EXTRA_TEXT, text)
        putExtra(EXTRA_PROGRESS, progress)
        putExtra(EXTRA_INDETERMINATE, indeterminate)
      }
      runCatching {
        ContextCompat.startForegroundService(context, intent)
      }
    }

    fun stop(context: Context) {
      runCatching {
        context.stopService(Intent(context, FastChatDownloadService::class.java))
      }
    }
  }
}
