package com.protohub.callrecorder;

import android.content.Context;
import android.content.SharedPreferences;
import android.media.MediaRecorder;

import java.io.File;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** Small shared helpers: the on-screen event log, settings and the recordings folder. */
final class RecorderStore {
    private static final String PREFS = "protohub_call_recorder";
    private static final int MAX_CHARS = 6000;

    private RecorderStore() {}

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** Newest line first, so the tester sees what just happened at the top. */
    static synchronized void add(Context c, String line) {
        String stamp = new SimpleDateFormat("dd MMM HH:mm:ss", Locale.UK).format(new Date());
        String old = prefs(c).getString("log", "");
        String next = stamp + "  " + line + "\n" + old;
        if (next.length() > MAX_CHARS) next = next.substring(0, MAX_CHARS);
        prefs(c).edit().putString("log", next).apply();
    }

    static String read(Context c) {
        return prefs(c).getString("log", "");
    }

    static void clear(Context c) {
        prefs(c).edit().remove("log").apply();
    }

    /** A plain recording file name from our own folder: no paths, no "..". */
    static boolean isSafeName(String name) {
        return name != null && name.endsWith(".m4a") && (name.startsWith("call_") || name.startsWith("wa_")) && !name.contains("/") && !name.contains("\\") && !name.contains("..");
    }

    static File folder(Context c) {
        File base = c.getExternalFilesDir(null);
        if (base == null) base = c.getFilesDir();
        File dir = new File(base, "recordings");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    // ---- audio source choice (the main thing this test compares across phones) ----

    static final String[] SOURCE_NAMES = {"VOICE_RECOGNITION", "MIC", "VOICE_COMMUNICATION", "VOICE_CALL"};
    static final int[] SOURCE_VALUES = {
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            MediaRecorder.AudioSource.MIC,
            MediaRecorder.AudioSource.VOICE_COMMUNICATION,
            MediaRecorder.AudioSource.VOICE_CALL
    };

    static int sourceIndex(Context c) {
        int i = prefs(c).getInt("source", 0);
        return (i >= 0 && i < SOURCE_NAMES.length) ? i : 0;
    }

    static void setSourceIndex(Context c, int i) {
        prefs(c).edit().putInt("source", i).apply();
    }

    static boolean enabled(Context c) {
        return prefs(c).getBoolean("enabled", true);
    }

    static void setEnabled(Context c, boolean on) {
        prefs(c).edit().putBoolean("enabled", on).apply();
    }

    // ---- what Protohub did with each recording (upload state), keyed by file name ----

    static String uploadInfo(Context c, String name) {
        return prefs(c).getString("up_" + name, null);
    }

    static void setUploadInfo(Context c, String name, String json) {
        prefs(c).edit().putString("up_" + name, json).apply();
    }

    /** The other number on the call, from call history (looked up once, then kept). */
    static String callInfo(Context c, String name) {
        return prefs(c).getString("call_" + name, null);
    }

    static void setCallInfo(Context c, String name, String json) {
        prefs(c).edit().putString("call_" + name, json).apply();
    }

    /** App 1.6: the phone's own recording of the same call (MediaStore id etc.), found once, then kept. */
    static String phoneFile(Context c, String name) {
        return prefs(c).getString("pf_" + name, null);
    }

    static void setPhoneFile(Context c, String name, String json) {
        prefs(c).edit().putString("pf_" + name, json).apply();
    }

    /** App 1.7: the call went through a headset ("bluetooth" / "wired"). */
    static String headset(Context c, String name) {
        return prefs(c).getString("hs_" + name, null);
    }

    static void setHeadset(Context c, String name, String kind) {
        prefs(c).edit().putString("hs_" + name, kind).apply();
    }

    static void forget(Context c, String name) {
        prefs(c).edit().remove("up_" + name).remove("call_" + name).remove("silent_" + name).remove("pf_" + name).remove("hs_" + name).apply();
    }

    // ---- WhatsApp: number handed over by Protohub when the rep opened WhatsApp from an order ----

    static void setPendingPhone(Context c, String phone) {
        prefs(c).edit().putString("pending_phone", phone).putLong("pending_at", System.currentTimeMillis()).apply();
    }

    /** The handed-over number if it is fresh enough, else null. */
    static String pendingPhone(Context c, long maxAgeMs) {
        String p = prefs(c).getString("pending_phone", null);
        long at = prefs(c).getLong("pending_at", 0);
        return p != null && System.currentTimeMillis() - at <= maxAgeMs ? p : null;
    }

    // ---- loudness: was the recording silent? (per file, plus a running tally for WhatsApp) ----

    static void markLoudness(Context c, String name, boolean whatsApp, boolean silent) {
        SharedPreferences.Editor e = prefs(c).edit();
        if (silent) e.putBoolean("silent_" + name, true);
        if (whatsApp) {
            String key = silent ? "wa_silent" : "wa_ok";
            e.putInt(key, prefs(c).getInt(key, 0) + 1);
        }
        e.apply();
    }

    static boolean isSilent(Context c, String name) {
        return prefs(c).getBoolean("silent_" + name, false);
    }

    static int whatsAppOk(Context c) { return prefs(c).getInt("wa_ok", 0); }
    static int whatsAppSilent(Context c) { return prefs(c).getInt("wa_silent", 0); }
}
