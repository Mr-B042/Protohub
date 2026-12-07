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
import android.view.accessibility.AccessibilityNodeInfo;

import java.io.File;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.Executor;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Records every phone call while it is switched on in Accessibility settings.
 *
 * Why an accessibility service: from Android 10 an ordinary app that uses the
 * microphone during a call only gets silence. Accessibility services are the
 * exception an installable app can use (the same route Cube ACR takes).
 *
 * Call starts (OFFHOOK) -> start recording. Call ends (IDLE) -> stop and keep the file.
 *
 * WhatsApp calls (Bright, 7 Dec 2026) go over the internet, so the phone-call
 * listener never hears them. They are noticed by WhatsApp's call screen (this
 * service only receives WhatsApp's screen events) plus the audio system's
 * "internet call" mode. The number on the call screen links it to a customer.
 * WhatsApp holds the microphone in a private mode, so on many phones the
 * recording is silent; the loudness is checked and a silent file is flagged.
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

    // ---- WhatsApp calls ----
    private static final Pattern NUMBER = Pattern.compile("\\+?\\d[\\d\\s()-]{8,}\\d");
    private volatile boolean waActive = false;   // a WhatsApp call is being recorded
    private volatile long waScreenAt = 0;        // last time WhatsApp's call screen was seen
    private volatile long waSeenAt = 0;          // last time any WhatsApp screen was seen
    private volatile String waPhone = null;      // number read from the call screen
    private volatile String waApp = "WhatsApp";
    private int waChecks = 0;
    private int waQuiet = 0;
    // Loudness while recording: a file that never gets loud is silent.
    private volatile int peak = 0;
    private volatile boolean recordingWhatsApp = false;
    // App 1.7: the call went through a headset ("bluetooth" / "wired"). The phone's
    // microphone is then not used, so our own recording hears little or nothing.
    private volatile String headset = null;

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
                checkWhatsApp(am);
                MediaRecorder r = recorder;
                if (r != null) {
                    try { peak = Math.max(peak, r.getMaxAmplitude()); } catch (Exception ignored) {}
                    // A headset can be connected part-way through the call.
                    if (headset == null) {
                        headset = headsetNow(am);
                        if (headset != null) RecorderStore.add(CallRecorderService.this, "Call moved to a " + headsetLabel(headset));
                    }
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
                if (recordingWhatsApp) return; // the phone line was idle anyway; WhatsApp ends its own recording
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
                if (lastState != TelephonyManager.CALL_STATE_OFFHOOK && !waActive) break; // call already over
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
        String prefix = waActive ? "wa_" : "call_";
        File file = new File(RecorderStore.folder(this), prefix + stamp + "_" + sourceName + ".m4a");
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
            peak = 0;
            headset = headsetNow((AudioManager) getSystemService(Context.AUDIO_SERVICE));
            if (headset != null) RecorderStore.add(this, "Call is on a " + headsetLabel(headset));
            recordingWhatsApp = waActive;
            if (waActive) RecorderStore.setCallInfo(this, file.getName(), whatsAppInfo());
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
            try { peak = Math.max(peak, recorder.getMaxAmplitude()); } catch (Exception ignored) {}
            recorder.stop();
            RecorderStore.add(this, "Saved " + currentFile.getName() + " (" + secs + "s, " + (currentFile.length() / 1024) + " KB)");
            // Real speech peaks in the thousands; a blocked microphone stays near 0.
            boolean silent = secs >= 5 && peak < 300;
            RecorderStore.markLoudness(this, currentFile.getName(), recordingWhatsApp, silent);
            if (headset != null) {
                RecorderStore.setHeadset(this, currentFile.getName(), headset);
                RecorderStore.add(this, "PROBLEM: this call was on a " + headsetLabel(headset) + ". Protohub's own recording hears only you. The phone's own call recorder still records both voices.");
            }
            if (silent) {
                RecorderStore.add(this, "PROBLEM: " + (recordingWhatsApp ? "this WhatsApp call" : "this call") + " was recorded silent. This phone blocks recording with this method. Try another way to record.");
            }
        } catch (Exception e) {
            // stop() throws when nothing usable was captured (e.g. a call under a second long).
            if (secs < 2) RecorderStore.add(this, "Call too short to record, nothing saved");
            else RecorderStore.add(this, "PROBLEM: recording could not be saved: " + e.getMessage());
            if (currentFile != null) currentFile.delete();
        }
        try { recorder.release(); } catch (Exception ignored) {}
        recorder = null;
        currentFile = null;
        recordingWhatsApp = false;
        headset = null;
        leaveForeground();
    }

    /**
     * App 1.7: is the call going through a headset? Android 12+ says which device
     * carries the call; older phones only say whether Bluetooth / a wired headset is on.
     * Needs no permission.
     */
    static String headsetNow(AudioManager am) {
        if (am == null) return null;
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                android.media.AudioDeviceInfo d = am.getCommunicationDevice();
                if (d == null) return null;
                int t = d.getType();
                if (t == android.media.AudioDeviceInfo.TYPE_BLUETOOTH_SCO || t == 26 /* TYPE_BLE_HEADSET */) return "bluetooth";
                if (t == android.media.AudioDeviceInfo.TYPE_WIRED_HEADSET || t == android.media.AudioDeviceInfo.TYPE_USB_HEADSET) return "wired";
                return null;
            }
            if (am.isBluetoothScoOn()) return "bluetooth";
            if (am.isWiredHeadsetOn()) return "wired";
        } catch (Exception ignored) {
        }
        return null;
    }

    static String headsetLabel(String kind) {
        return "bluetooth".equals(kind) ? "Bluetooth headset" : "wired headset";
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
        // Only WhatsApp's screens arrive here (see call_recorder_service.xml).
        if (event == null || event.getPackageName() == null) return;
        String pkg = event.getPackageName().toString();
        if (!pkg.startsWith("com.whatsapp")) return;
        long now = System.currentTimeMillis();
        waSeenAt = now;
        waApp = pkg.endsWith("w4b") ? "WhatsApp Business" : "WhatsApp";
        CharSequence cls = event.getClassName();
        String c = cls == null ? "" : cls.toString().toLowerCase(Locale.ROOT);
        if (c.contains("voip") || c.contains("call")) waScreenAt = now;
        if ((waActive || now - waScreenAt < 30000) && waPhone == null) {
            String n = numberOnScreen();
            if (n != null) {
                waPhone = n;
                if (waActive && currentFile != null) RecorderStore.setCallInfo(this, currentFile.getName(), whatsAppInfo());
            }
        }
    }

    /**
     * WhatsApp call: the audio system says "internet call" (MODE_IN_COMMUNICATION) while
     * WhatsApp's call screen was just on show. Two checks in a row (about 4 s) to start,
     * two quiet checks to end. Phone calls always win: none of this runs during one.
     */
    private void checkWhatsApp(AudioManager am) {
        if (am == null) return;
        boolean internetCall = am.getMode() == AudioManager.MODE_IN_COMMUNICATION;
        long now = System.currentTimeMillis();
        if (!waActive) {
            boolean screen = now - waScreenAt < 30000;
            boolean whatsAppOpen = now - waSeenAt < 15000;
            // Call screen seen: 2 checks. Only WhatsApp open (the screen name was not recognised): 3 checks.
            int needed = screen ? 2 : 3;
            if (internetCall && (screen || whatsAppOpen) && lastState == TelephonyManager.CALL_STATE_IDLE && recorder == null) {
                if (++waChecks >= needed) {
                    waActive = true;
                    waChecks = 0;
                    waQuiet = 0;
                    if (waPhone == null) waPhone = numberOnScreen();
                    RecorderStore.add(this, waApp + " call started");
                    callStartedAt = now;
                    worker.post(this::startRecording);
                }
            } else {
                waChecks = 0;
            }
        } else if (!internetCall) {
            if (++waQuiet >= 2) {
                waActive = false;
                waQuiet = 0;
                RecorderStore.add(this, waApp + " call ended");
                worker.post(() -> {
                    stopRecording();
                    waPhone = null;
                });
            }
        } else {
            waQuiet = 0;
            if (waPhone == null && now - waSeenAt < 5000) {
                String n = numberOnScreen();
                if (n != null) {
                    waPhone = n;
                    if (currentFile != null) RecorderStore.setCallInfo(this, currentFile.getName(), whatsAppInfo());
                }
            }
        }
    }

    /** The number on WhatsApp's call screen (shown when the customer is not saved as a contact). */
    private String numberOnScreen() {
        AccessibilityNodeInfo root = null;
        try {
            root = getRootInActiveWindow();
            if (root == null || root.getPackageName() == null || !root.getPackageName().toString().startsWith("com.whatsapp")) return null;
            return findNumber(root, 0);
        } catch (Exception e) {
            return null;
        }
    }

    private String findNumber(AccessibilityNodeInfo node, int depth) {
        if (node == null || depth > 25) return null;
        CharSequence t = node.getText();
        if (t != null) {
            Matcher m = NUMBER.matcher(t);
            if (m.find()) {
                String digits = m.group().replaceAll("[^0-9+]", "");
                if (digits.replace("+", "").length() >= 10) return digits;
            }
        }
        for (int i = 0; i < node.getChildCount(); i++) {
            String n = findNumber(node.getChild(i), depth + 1);
            if (n != null) return n;
        }
        return null;
    }

    /** What the page and the uploader see for a WhatsApp recording. */
    private String whatsAppInfo() {
        String phone = waPhone;
        String direction = "";
        if (phone == null) {
            // Rep opened WhatsApp from an order or cart in Protohub just before the call.
            String pending = RecorderStore.pendingPhone(this, 5 * 60 * 1000L);
            if (pending != null) { phone = pending; direction = "out"; }
        }
        try {
            org.json.JSONObject o = new org.json.JSONObject();
            o.put("phone", phone == null ? "" : phone);
            o.put("direction", direction);
            o.put("app", "whatsapp");
            return o.toString();
        } catch (Exception e) {
            return "{\"phone\":\"\",\"app\":\"whatsapp\"}";
        }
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
