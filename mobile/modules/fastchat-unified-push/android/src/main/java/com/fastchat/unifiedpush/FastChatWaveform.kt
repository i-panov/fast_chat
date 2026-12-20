package com.fastchat.unifiedpush

import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import kotlin.math.max
import kotlin.math.sqrt

/**
 * Decodes an audio file to PCM with the platform codecs and reduces it to a
 * small RMS envelope for the voice-message waveform. It mirrors the web
 * AudioWaveform: 28 normalized peaks, minimum bar height 0.12.
 */
object FastChatWaveform {
  fun compute(context: Context, uriString: String, bars: Int): List<Double> {
    if (bars <= 0) return emptyList()
    val extractor = MediaExtractor()
    var codec: MediaCodec? = null
    try {
      val uri = Uri.parse(uriString)
      val scheme = uri.scheme
      if (scheme == null || scheme == "file") {
        val path = if (scheme == "file") uri.path ?: uriString else uriString
        extractor.setDataSource(path)
      } else {
        extractor.setDataSource(context, uri, null)
      }

      var trackIndex = -1
      var format: MediaFormat? = null
      for (index in 0 until extractor.trackCount) {
        val candidate = extractor.getTrackFormat(index)
        val mime = candidate.getString(MediaFormat.KEY_MIME) ?: continue
        if (mime.startsWith("audio/")) {
          trackIndex = index
          format = candidate
          break
        }
      }
      if (trackIndex < 0 || format == null) return emptyList()
      extractor.selectTrack(trackIndex)

      val durationUs =
        if (format.containsKey(MediaFormat.KEY_DURATION)) {
          format.getLong(MediaFormat.KEY_DURATION)
        } else {
          0L
        }
      if (durationUs <= 0L) return emptyList()

      val mime = format.getString(MediaFormat.KEY_MIME) ?: return emptyList()
      val decoder = MediaCodec.createDecoderByType(mime)
      codec = decoder
      decoder.configure(format, null, null, 0)
      decoder.start()

      var sampleRate = if (format.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
        format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
      } else {
        44100
      }
      var channels = if (format.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
        format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
      } else {
        1
      }

      val sums = DoubleArray(bars)
      val counts = IntArray(bars)
      val info = MediaCodec.BufferInfo()
      var inputDone = false
      var outputDone = false
      val timeoutUs = 10_000L

      while (!outputDone) {
        if (!inputDone) {
          val inputIndex = decoder.dequeueInputBuffer(timeoutUs)
          if (inputIndex >= 0) {
            val inputBuffer = decoder.getInputBuffer(inputIndex)
            if (inputBuffer == null) {
              inputDone = true
            } else {
              val sampleSize = extractor.readSampleData(inputBuffer, 0)
              if (sampleSize < 0) {
                decoder.queueInputBuffer(
                  inputIndex,
                  0,
                  0,
                  0,
                  MediaCodec.BUFFER_FLAG_END_OF_STREAM,
                )
                inputDone = true
              } else {
                decoder.queueInputBuffer(
                  inputIndex,
                  0,
                  sampleSize,
                  extractor.sampleTime,
                  0,
                )
                extractor.advance()
              }
            }
          }
        }

        val outputIndex = decoder.dequeueOutputBuffer(info, timeoutUs)
        if (outputIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
          val outFormat = decoder.outputFormat
          if (outFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
            sampleRate = outFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
          }
          if (outFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
            channels = outFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
          }
          continue
        }
        if (outputIndex < 0) {
          if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
            outputDone = true
          }
          continue
        }
        val size = info.size
        if (size > 0) {
          val outputBuffer = decoder.getOutputBuffer(outputIndex)
          if (outputBuffer != null) {
            val bytes = ByteArray(size)
            outputBuffer.position(info.offset)
            outputBuffer.limit(info.offset + size)
            outputBuffer.get(bytes)
            val frames = size / 2 / max(1, channels)
            val baseTimeUs = info.presentationTimeUs
            for (frame in 0 until frames) {
              val valueIndex = (frame * channels * 2).coerceAtMost(bytes.size - 2)
              val low = bytes[valueIndex].toInt() and 0xFF
              val high = bytes[valueIndex + 1].toInt()
              val sample = ((high shl 8) or low).toShort() / 32768.0
              val timeUs =
                baseTimeUs + (frame.toLong() * 1_000_000L) / max(1, sampleRate)
              val fraction = timeUs.toDouble() / durationUs.toDouble()
              val bucket =
                (fraction * bars).toInt().coerceIn(0, bars - 1)
              sums[bucket] += sample * sample
              counts[bucket] += 1
            }
          }
        }
        decoder.releaseOutputBuffer(outputIndex, false)
        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
          outputDone = true
        }
      }

      val peaks = DoubleArray(bars) { index ->
        if (counts[index] == 0) 0.0 else sqrt(sums[index] / counts[index])
      }
      val maxPeak = peaks.maxOrNull() ?: 0.0
      if (maxPeak <= 0.0000001) {
        return List(bars) { 0.12 }
      }
      return peaks.map { peak -> max(0.12, peak / maxPeak) }
    } catch (_: Exception) {
      return emptyList()
    } finally {
      try {
        codec?.stop()
      } catch (_: Exception) {
        // Already stopped.
      }
      try {
        codec?.release()
      } catch (_: Exception) {
        // Already released.
      }
      try {
        extractor.release()
      } catch (_: Exception) {
        // Already released.
      }
    }
  }
}
