package com.protohub.callrecorder;

import android.Manifest;
import android.accessibilityservice.AccessibilityService;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioManager;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.telephony.PhoneStateListener;
import android.telephony.TelephonyCallback;
import android.telephony.TelephonyManager;
import android.view.accessibility.AccessibilityEvent;

import java.io.File;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.Executor;

/**
 * Records every phone call while it is switched on in Accessibility settings.
 *
 * Why an accessibility service: from Android 10 an ordinary app that uses the
 * microphone during a call only gets silence. Accessibility services are the
 * exception an installable app can use (the same route Cube ACR takes).
 *
 * Call starts (OFFHOOK) -> start recording. Call ends (IDLE) -> stop and keep the file.
 */
public class CallRecorderService extends AccessibilityService {
    private static final String CHANNEL = "call_test_recording";
    private static final int NOTIFY_ID = 42;

    static volatile CallRecorderService running;

    private TelephonyManager telephony;
    private Object listener; // TelephonyCallback (API 31+) or PhoneStateListener
    private MediaRecorder recorder;
    private File currentFile;
    private long startedAt;
    private volatile int lastState = TelephonyManager.CALL_STATE_IDLE;
    private int quietChecks = 0;
    private int inCallChecks = 0;
    private long lastEndAt = 0;
    private final Handler handler = new Handler(Looper.getMainLooper());
    // Starting the microphone can take seconds on some phones. That work runs here,
    // off the main thread, so call events are never missed while it starts.
    private HandlerThread workerThread;
    private Handler worker;
    private volatile long callStartedAt;

    /**
     * Backup check every 2 seconds. The call listener can go quiet (seen on the
     * emulator after an app update), so we also ask the audio system whether a
     * phone call is in progress. The log says when the backup was the one that noticed.
     */
    private final Runnable watchdog = new Runnable() {
        @Override public void run() {
            try {
                AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
                boolean inCall = am != null && am.getMode() == AudioManager.MODE_IN_CALL;
                if (inCall) {
                    quietChecks = 0;
                    // Two in-call checks in a row, and not in the 8 s after a hang-up
                    // (the audio system keeps saying "in call" for a moment after it ends).
                    boolean justEnded = System.currentTimeMillis() - lastEndAt < 8000;
                    if (lastState != TelephonyManager.CALL_STATE_OFFHOOK && !justEnded && ++inCallChecks >= 2) {
                        onCallState(TelephonyManager.CALL_STATE_OFFHOOK, true);
                    }
                } else {
                    inCallChecks = 0;
                }
                if (!inCall && lastState == TelephonyManager.CALL_STATE_OFFHOOK && ++quietChecks >= 2) {
                    // Two quiet checks in a row (about 4 s) so a short audio blip does not end the recording.
                    onCallState(TelephonyManager.CALL_STATE_IDLE, true);
                }
            } catch (Exception ignored) {
            }
            handler.postDelayed(this, 2000);
        }
    };

    @Override
    protected void onServiceConnected() {
        running = this;
        if (workerThread == null) {
            workerThread = new HandlerThread("call-recorder");
            workerThread.start();
            worker = new Handler(workerThread.getLooper());
        }
        RecorderStore.add(this, "Recorder switched on (Android " + Build.VERSION.RELEASE + ", " + Build.MANUFACTURER + " " + Build.MODEL + ")");
        listenForCalls();
        handler.removeCallbacks(watchdog);
        handler.postDelayed(watchdog, 2000);
    }

    /** Called again from the main screen after the phone permission is granted. */
    void listenForCalls() {
        telephony = (TelephonyManager) getSystemService(Context.TELEPHONY_SERVICE);
        if (telephony == null) {
            RecorderStore.add(this, "PROBLEM: this phone has no telephony service");
            return;
        }
        stopListening();
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                if (checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) {
                    RecorderStore.add(this, "Waiting: allow 'Phone' permission in the app so calls can be noticed");
                    return;
                }
                Executor main = getMainExecutor();
                CallStateCallback cb = new CallStateCallback();
                telephony.registerTelephonyCallback(main, cb);
                listener = cb;
            } else {
                LegacyListener l = new LegacyListener();
                telephony.listen(l, PhoneStateListener.LISTEN_CALL_STATE);
                listener = l;
            }
            RecorderStore.add(this, "Listening for calls");
        } catch (Exception e) {
            RecorderStore.add(this, "PROBLEM: could not listen for calls: " + e.getMessage());
        }
    }

    private void stopListening() {
        if (telephony == null || listener == null) return;
        try {
            if (Build.VERSION.SDK_INT >= 31 && listener instanceof TelephonyCallback) {
                telephony.unregisterTelephonyCallback((TelephonyCallback) listener);
            } else if (listener instanceof PhoneStateListener) {
                telephony.listen((PhoneStateListener) listener, PhoneStateListener.LISTEN_NONE);
            }
        } catch (Exception ignored) {
        }
        listener = null;
    }

    private void onCallState(int state) {
        onCallState(state, false);
    }

    private void onCallState(int state, boolean fromBackup) {
        if (state == lastState) return;
        lastState = state;
        quietChecks = 0;
        inCallChecks = 0;
        if (state == TelephonyManager.CALL_STATE_IDLE) lastEndAt = System.currentTimeMillis();
        if (state == TelephonyManager.CALL_STATE_OFFHOOK) {
            RecorderStore.add(this, fromBackup ? "Call started (noticed by backup check)" : "Call started");
            callStartedAt = System.currentTimeMillis();
            worker.post(this::startRecording);
        } else if (state == TelephonyManager.CALL_STATE_IDLE) {
            worker.post(() -> {
                if (recorder != null) RecorderStore.add(this, fromBackup ? "Call ended (noticed by backup check)" : "Call ended");
                stopRecording();
            });
        } else if (state == TelephonyManager.CALL_STATE_RINGING) {
            RecorderStore.add(this, "Phone ringing");
        }
    }

    private void startRecording() {
        if (recorder != null) return;
        if (!RecorderStore.enabled(this)) {
            RecorderStore.add(this, "Recording is paused in the app, call not recorded");
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            RecorderStore.add(this, "PROBLEM: 'Microphone' permission not allowed, call not recorded");
            return;
        }
        goForeground();
        // Try the chosen way first, then VOICE_RECOGNITION, then MIC. If all are refused
        // (the microphone can still be busy for a moment), wait 2 s and try once more.
        for (int attempt = 1; attempt <= 2 && recorder == null; attempt++) {
            if (attempt == 2) {
                RecorderStore.add(this, "Trying again in 2 seconds");
                try { Thread.sleep(2000); } catch (InterruptedException e) { break; }
                if (lastState != TelephonyManager.CALL_STATE_OFFHOOK) break; // call already over
            }
            int chosen = RecorderStore.sourceIndex(this);
            int[] order = {chosen, 0, 1};
            for (int i = 0; i < order.length && recorder == null; i++) {
                if (i > 0 && (order[i] == chosen || (i == 2 && order[1] == order[2]))) continue;
                if (i > 0) RecorderStore.add(this, "Trying " + RecorderStore.SOURCE_NAMES[order[i]] + " instead");
                tryStart(RecorderStore.SOURCE_VALUES[order[i]], RecorderStore.SOURCE_NAMES[order[i]]);
            }
        }
        if (recorder == null) {
            RecorderStore.add(this, "PROBLEM: this call was NOT recorded");
            leaveForeground();
        }
    }

    private boolean tryStart(int source, String sourceName) {
        String stamp = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.UK).format(new Date());
        File file = new File(RecorderStore.folder(this), "call_" + stamp + "_" + sourceName + ".m4a");
        MediaRecorder r = Build.VERSION.SDK_INT >= 31 ? new MediaRecorder(this) : new MediaRecorder();
        try {
            r.setAudioSource(source);
            r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
            r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
            r.setAudioChannels(1);
            r.setAudioSamplingRate(16000);
            r.setAudioEncodingBitRate(32000);
            r.setOutputFile(file.getAbsolutePath());
            r.prepare();
            r.start();
            recorder = r;
            currentFile = file;
            startedAt = System.currentTimeMillis();
            long waited = (System.currentTimeMillis() - callStartedAt) / 1000;
            RecorderStore.add(this, "Recording with " + sourceName + (waited >= 2 ? " (microphone took " + waited + "s to start)" : ""));
            return true;
        } catch (Exception e) {
            RecorderStore.add(this, "PROBLEM: " + sourceName + " refused: " + e.getClass().getSimpleName() + " " + e.getMessage());
            try { r.release(); } catch (Exception ignored) {}
            if (file.exists()) file.delete();
            return false;
        }
    }

    private void stopRecording() {
        if (recorder == null) return;
        long secs = (System.currentTimeMillis() - startedAt) / 1000;
        try {
            recorder.stop();
            RecorderStore.add(this, "Saved " + currentFile.getName() + " (" + secs + "s, " + (currentFile.length() / 1024) + " KB)");
        } catch (Exception e) {
            // stop() throws when nothing usable was captured (e.g. a call under a second long).
            if (secs < 2) RecorderStore.add(this, "Call too short to record, nothing saved");
            else RecorderStore.add(this, "PROBLEM: recording could not be saved: " + e.getMessage());
            if (currentFile != null) currentFile.delete();
        }
        try { recorder.release(); } catch (Exception ignored) {}
        recorder = null;
        currentFile = null;
        leaveForeground();
    }

    /** A visible "Recording call" notice; also keeps Android from stopping the microphone mid-call. */
    private void goForeground() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            Notification.Builder b;
            if (Build.VERSION.SDK_INT >= 26) {
                nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Call recording", NotificationManager.IMPORTANCE_LOW));
                b = new Notification.Builder(this, CHANNEL);
            } else {
                b = new Notification.Builder(this);
            }
            Notification n = b.setContentTitle("Recording call")
                    .setContentText("Protohub")
                    .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                    .setOngoing(true)
                    .build();
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIFY_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
            } else {
                startForeground(NOTIFY_ID, n);
            }
        } catch (Exception e) {
            // Not fatal: recording is still attempted. The log tells us if this phone refuses it.
            RecorderStore.add(this, "Note: could not show the recording notice: " + e.getMessage());
        }
    }

    private void leaveForeground() {
        try {
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
            else stopForeground(true);
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // Not used: the service exists only for its call-audio permission.
    }

    @Override
    public void onInterrupt() {
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacks(watchdog);
        if (worker != null) {
            worker.post(this::stopRecording);
            workerThread.quitSafely();
        }
        stopListening();
        if (running == this) running = null;
        RecorderStore.add(this, "Recorder switched off");
        super.onDestroy();
    }

    private class CallStateCallback extends TelephonyCallback implements TelephonyCallback.CallStateListener {
        @Override
        public void onCallStateChanged(int state) {
            onCallState(state);
        }
    }

    @SuppressWarnings("deprecation")
    private class LegacyListener extends PhoneStateListener {
        @Override
        public void onCallStateChanged(int state, String phoneNumber) {
            onCallState(state);
        }
    }
}
