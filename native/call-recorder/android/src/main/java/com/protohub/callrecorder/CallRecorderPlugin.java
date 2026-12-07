package com.protohub.callrecorder;

import android.Manifest;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.os.PowerManager;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileInputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * The bridge between the Protohub "Call Recording" page (web) and the recorder on the phone.
 * Every method is safe to call at any time; nothing here asks for a permission unless the
 * page asks for it by name.
 */
@CapacitorPlugin(
        name = "CallRecorder",
        permissions = {
                @Permission(alias = "microphone", strings = {Manifest.permission.RECORD_AUDIO}),
                @Permission(alias = "phone", strings = {Manifest.permission.READ_PHONE_STATE}),
                @Permission(alias = "notifications", strings = {"android.permission.POST_NOTIFICATIONS"}),
                @Permission(alias = "callLog", strings = {Manifest.permission.READ_CALL_LOG}),
                // App 1.6: the phone's own call recordings. Two aliases because
                // Android 13 replaced the storage permission with "audio files".
                @Permission(alias = "audioFiles", strings = {"android.permission.READ_MEDIA_AUDIO"}),
                @Permission(alias = "storage", strings = {Manifest.permission.READ_EXTERNAL_STORAGE})
        }
)
public class CallRecorderPlugin extends Plugin {
    // A recording is at most a few MB (about 250 KB a minute); refuse anything silly.
    private static final long MAX_READ_BYTES = 25L * 1024 * 1024;

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(status());
    }

    private JSObject status() {
        JSObject r = new JSObject();
        r.put("microphone", granted("microphone"));
        r.put("phone", granted("phone"));
        // Before Android 13 notifications need no permission.
        r.put("notifications", Build.VERSION.SDK_INT < 33 || granted("notifications"));
        r.put("callLog", granted("callLog"));
        r.put("accessibility", accessibilityOn());
        r.put("enabled", RecorderStore.enabled(getContext()));
        r.put("source", RecorderStore.sourceIndex(getContext()));
        r.put("sources", new JSArray(Arrays.asList(RecorderStore.SOURCE_NAMES)));
        r.put("device", Build.MANUFACTURER + " " + Build.MODEL);
        r.put("androidVersion", Build.VERSION.RELEASE);
        // WhatsApp calls recorded on this phone so far: with sound, and silent.
        r.put("whatsAppOk", RecorderStore.whatsAppOk(getContext()));
        r.put("whatsAppSilent", RecorderStore.whatsAppSilent(getContext()));
        // App 1.5: battery saver and auto-start, so the phone does not stop the recorder.
        r.put("batteryOk", batteryOk());
        r.put("brand", Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.toLowerCase());
        r.put("appVersion", appVersion());
        // App 1.6: may Protohub read the phone's own call recordings?
        r.put("phoneRecordings", phoneRecordingsAllowed());
        return r;
    }

    private String audioAlias() {
        return Build.VERSION.SDK_INT >= 33 ? "audioFiles" : "storage";
    }

    private boolean phoneRecordingsAllowed() {
        return granted(audioAlias());
    }

    private boolean granted(String alias) {
        return getPermissionState(alias) == PermissionState.GRANTED;
    }

    private boolean accessibilityOn() {
        if (CallRecorderService.running != null) return true;
        String list = Settings.Secure.getString(getContext().getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
        String me = new ComponentName(getContext(), CallRecorderService.class).flattenToString();
        return list != null && list.toLowerCase().contains(me.toLowerCase());
    }

    /** name: "microphone" | "phone" | "notifications" */
    @PluginMethod
    public void requestAccess(PluginCall call) {
        String name = call.getString("name", "");
        if ("phoneRecordings".equals(name)) {
            if (phoneRecordingsAllowed()) { call.resolve(status()); return; }
            requestPermissionForAlias(audioAlias(), call, "audioCallback");
            return;
        }
        if (!"microphone".equals(name) && !"phone".equals(name) && !"notifications".equals(name) && !"callLog".equals(name)) {
            call.reject("Unknown permission: " + name);
            return;
        }
        if ("notifications".equals(name) && Build.VERSION.SDK_INT < 33) {
            call.resolve(status());
            return;
        }
        requestPermissionForAlias(name, call, "accessCallback");
    }

    @PermissionCallback
    private void accessCallback(PluginCall call) {
        String name = call.getString("name", "");
        boolean ok = granted(name);
        String label = "callLog".equals(name) ? "Call history" : name.substring(0, 1).toUpperCase() + name.substring(1);
        RecorderStore.add(getContext(), label + (ok ? " allowed" : " NOT allowed"));
        if ("phone".equals(name) && ok && CallRecorderService.running != null) CallRecorderService.running.listenForCalls();
        call.resolve(status());
    }

    @PermissionCallback
    private void audioCallback(PluginCall call) {
        boolean ok = phoneRecordingsAllowed();
        RecorderStore.add(getContext(), "Phone's own recordings " + (ok ? "allowed" : "NOT allowed"));
        call.resolve(status());
    }

    /** Opens the phone app's call settings, where its own "record calls automatically" switch lives. */
    @PluginMethod
    public void openCallSettings(PluginCall call) {
        JSObject r = new JSObject();
        Intent[] tries = {
                new Intent(android.telecom.TelecomManager.ACTION_SHOW_CALL_SETTINGS),
                new Intent(Intent.ACTION_DIAL)
        };
        for (Intent i : tries) {
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                getActivity().startActivity(i);
                r.put("opened", i.getAction() != null && i.getAction().equals(Intent.ACTION_DIAL) ? "dialer" : "settings");
                RecorderStore.add(getContext(), "Opened the phone app's " + r.getString("opened"));
                call.resolve(r);
                return;
            } catch (Exception ignored) {
                // Not on this phone: try the next one.
            }
        }
        call.reject("This phone did not open its call settings. Open the Phone app, then its Settings.");
    }

    /**
     * App 1.6: the phone's own call recordings from the last few days (newest first), so the
     * page can show that the phone's recorder is working and where it saves.
     */
    @PluginMethod
    public void listPhoneRecordings(PluginCall call) {
        JSObject r = new JSObject();
        r.put("allowed", phoneRecordingsAllowed());
        JSArray out = new JSArray();
        if (phoneRecordingsAllowed()) {
            long now = System.currentTimeMillis();
            for (JSObject o : queryPhoneRecordings(now - 7L * 86_400_000L, now + 60_000L)) {
                out.put(o);
                if (out.length() >= 20) break;
            }
        }
        r.put("recordings", out);
        call.resolve(r);
    }

    // Words in the folder or file name that mark a phone's own CALL recording
    // (Xiaomi MIUI/sound_recorder/call_rec, Samsung Recordings/Call, Tecno/Infinix
    // Recordings/Call or PhoneRecord, Oppo/Realme Music/Recordings/Call Recordings).
    private static final String[] CALL_WORDS = {"call", "phonerecord", "phone_record", "voicecall"};
    // Never someone else's app: WhatsApp voice notes, Telegram etc.
    private static final String[] NOT_CALL_WORDS = {"whatsapp", "telegram", "voice notes", "voice_notes"};

    private static boolean looksLikeCallRecording(String folder, String name) {
        String s = ((folder == null ? "" : folder) + "/" + (name == null ? "" : name)).toLowerCase(java.util.Locale.ROOT);
        for (String w : NOT_CALL_WORDS) if (s.contains(w)) return false;
        for (String w : CALL_WORDS) if (s.contains(w)) return true;
        return false;
    }

    /** Call-like audio files the phone saved (by time of last change) between from and to (ms). */
    private List<JSObject> queryPhoneRecordings(long fromMs, long toMs) {
        List<JSObject> found = new ArrayList<>();
        Uri uri = Build.VERSION.SDK_INT >= 29
                ? android.provider.MediaStore.Audio.Media.getContentUri(android.provider.MediaStore.VOLUME_EXTERNAL)
                : android.provider.MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
        String folderCol = Build.VERSION.SDK_INT >= 29 ? android.provider.MediaStore.MediaColumns.RELATIVE_PATH : android.provider.MediaStore.MediaColumns.DATA;
        String[] cols = {
                android.provider.MediaStore.MediaColumns._ID,
                android.provider.MediaStore.MediaColumns.DISPLAY_NAME,
                android.provider.MediaStore.MediaColumns.SIZE,
                android.provider.MediaStore.MediaColumns.MIME_TYPE,
                android.provider.MediaStore.MediaColumns.DATE_MODIFIED,
                android.provider.MediaStore.Audio.AudioColumns.DURATION,
                folderCol
        };
        String where = android.provider.MediaStore.MediaColumns.DATE_MODIFIED + " BETWEEN ? AND ?";
        String[] args = {String.valueOf(fromMs / 1000), String.valueOf(toMs / 1000)};
        try (android.database.Cursor c = getContext().getContentResolver().query(uri, cols, where, args,
                android.provider.MediaStore.MediaColumns.DATE_MODIFIED + " DESC")) {
            if (c == null) return found;
            while (c.moveToNext()) {
                String name = c.getString(1);
                String folder = c.getString(6);
                if (Build.VERSION.SDK_INT < 29 && folder != null) {
                    // DATA is the full path: keep the folder part only.
                    int cut = folder.lastIndexOf('/');
                    folder = cut > 0 ? folder.substring(0, cut) : folder;
                }
                if (!looksLikeCallRecording(folder, name)) continue;
                JSObject o = new JSObject();
                o.put("id", c.getLong(0));
                o.put("name", name == null ? "" : name);
                o.put("bytes", c.getLong(2));
                o.put("mimeType", c.getString(3) == null ? "" : c.getString(3));
                o.put("savedAt", c.getLong(4) * 1000L);
                o.put("seconds", c.getLong(5) / 1000L);
                o.put("folder", folder == null ? "" : folder);
                found.add(o);
            }
        } catch (Exception e) {
            RecorderStore.add(getContext(), "Could not look for the phone's own recordings: " + e.getMessage());
        }
        return found;
    }

    // Sound types a web browser can play; others (AMR, 3GP) stay on the phone.
    private static boolean playable(String mime, String name) {
        String m = mime == null ? "" : mime.toLowerCase(java.util.Locale.ROOT);
        String n = name == null ? "" : name.toLowerCase(java.util.Locale.ROOT);
        if (m.contains("amr") || m.contains("3gp") || n.endsWith(".amr") || n.endsWith(".3gp")) return false;
        return m.startsWith("audio/") || n.endsWith(".mp3") || n.endsWith(".m4a") || n.endsWith(".aac") || n.endsWith(".wav") || n.endsWith(".ogg") || n.endsWith(".opus");
    }

    /**
     * The phone's own recording of the same call as our file: saved between just before the call
     * started and a few minutes after it ended, about as long as the call, closest to the end.
     * Found once, then kept; null while the phone has not saved (or indexed) it yet.
     */
    private JSObject phoneFileFor(File f, long started, long seconds, java.util.Set<Long> taken) {
        String saved = RecorderStore.phoneFile(getContext(), f.getName());
        if (saved != null) {
            try { return new JSObject(saved); } catch (Exception ignored) {}
        }
        if (!phoneRecordingsAllowed() || f.getName().startsWith("wa_")) return null;
        long end = Math.max(started + seconds * 1000L, f.lastModified());
        JSObject best = null;
        long bestGap = Long.MAX_VALUE;
        for (JSObject o : queryPhoneRecordings(started - 30_000L, end + 5 * 60_000L)) {
            if (taken.contains(o.optLong("id", -1))) continue; // already another call's
            long len = o.optLong("seconds", 0);
            // Ours can start up to ~30 s late (microphone busy) and the phone's can be a little longer.
            if (len > 0 && seconds > 0 && (len < seconds - 20 || len > seconds + 90)) continue;
            if (!playable(o.optString("mimeType", ""), o.optString("name", ""))) {
                RecorderStore.add(getContext(), "The phone's recording " + o.optString("name", "") + " is a sound type browsers cannot play, so Protohub's own is sent");
                continue;
            }
            long gap = Math.abs(o.optLong("savedAt", 0) - end);
            if (gap < bestGap) { best = o; bestGap = gap; }
        }
        if (best != null) {
            RecorderStore.setPhoneFile(getContext(), f.getName(), best.toString());
            taken.add(best.optLong("id", -1));
        }
        return best;
    }

    @PluginMethod
    public void openAccessibilitySettings(PluginCall call) {
        getActivity().startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
        call.resolve();
    }

    @PluginMethod
    public void openAppInfo(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null));
        getActivity().startActivity(i);
        call.resolve();
    }

    private boolean batteryOk() {
        PowerManager pm = (PowerManager) getContext().getSystemService(android.content.Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
    }

    private String appVersion() {
        try {
            PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            return info.versionName == null ? "" : info.versionName;
        } catch (Exception e) {
            return "";
        }
    }

    /** Asks Android to let Protohub run without battery limits (one Allow tap). */
    @PluginMethod
    public void askBatteryExemption(PluginCall call) {
        if (batteryOk()) { call.resolve(status()); return; }
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName()));
            getActivity().startActivity(i);
        } catch (Exception e) {
            try {
                getActivity().startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            } catch (Exception ignored) {
                openDetails();
            }
        }
        RecorderStore.add(getContext(), "Asked to allow running without battery limits");
        call.resolve(status());
    }

    // Phone makers' own "auto-start" / "background" screens. None of these can be
    // read back, so the rep confirms on the page once they have switched it on.
    private static final String[][] AUTOSTART_SCREENS = {
            {"com.transsion.phonemaster", "com.cyin.himgr.autostart.AutoStartActivity"},          // Tecno, Infinix, itel
            {"com.transsion.phonemaster", "com.cyin.himgr.applicationmanager.view.activities.AppLaunchManagementActivity"},
            {"com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"}, // Xiaomi, Redmi, Poco
            {"com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"}, // Oppo, Realme
            {"com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity"},
            {"com.oplus.safecenter", "com.oplus.safecenter.permission.startup.StartupAppListActivity"},
            {"com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"}, // Vivo
            {"com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager"},
            {"com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"}, // Huawei, Honor
            {"com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity"},
            {"com.samsung.android.lool", "com.samsung.android.sm.battery.ui.BatteryActivity"},       // Samsung
            {"com.samsung.android.sm", "com.samsung.android.sm.battery.ui.BatteryActivity"},
            {"com.asus.mobilemanager", "com.asus.mobilemanager.autostart.AutoStartActivity"},
            {"com.oneplus.security", "com.oneplus.security.chainlaunch.view.ChainLaunchAppListActivity"}
    };

    /** Opens this phone's auto-start screen, or Protohub's app info when the phone has none. */
    @PluginMethod
    public void openAutoStart(PluginCall call) {
        JSObject r = new JSObject();
        for (String[] screen : AUTOSTART_SCREENS) {
            Intent i = new Intent();
            i.setComponent(new ComponentName(screen[0], screen[1]));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (i.resolveActivity(getContext().getPackageManager()) == null) continue;
            try {
                getActivity().startActivity(i);
                RecorderStore.add(getContext(), "Opened the phone's auto-start screen");
                r.put("opened", "autostart");
                call.resolve(r);
                return;
            } catch (Exception ignored) {
                // Some phones list the screen but refuse to open it; try the next one.
            }
        }
        openDetails();
        r.put("opened", "appinfo");
        call.resolve(r);
    }

    private void openDetails() {
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null));
        getActivity().startActivity(i);
    }

    @PluginMethod
    public void setEnabled(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        RecorderStore.setEnabled(getContext(), on);
        RecorderStore.add(getContext(), on ? "Recording resumed" : "Recording paused");
        call.resolve(status());
    }

    @PluginMethod
    public void setSource(PluginCall call) {
        int i = call.getInt("index", 0);
        if (i < 0 || i >= RecorderStore.SOURCE_NAMES.length) {
            call.reject("Unknown recording method");
            return;
        }
        RecorderStore.setSourceIndex(getContext(), i);
        RecorderStore.add(getContext(), "Switched to " + RecorderStore.SOURCE_NAMES[i]);
        call.resolve(status());
    }

    @PluginMethod
    public void listRecordings(PluginCall call) {
        File[] files = RecorderStore.folder(getContext()).listFiles((d, n) -> RecorderStore.isSafeName(n));
        List<File> list = files == null ? new ArrayList<>() : new ArrayList<>(Arrays.asList(files));
        list.sort((a, b) -> b.getName().compareTo(a.getName()));
        // Phone recordings already paired with one of our files are not offered to another call.
        java.util.Set<Long> taken = new java.util.HashSet<>();
        for (File f : list) {
            String pf = RecorderStore.phoneFile(getContext(), f.getName());
            if (pf == null) continue;
            try { taken.add(new JSObject(pf).optLong("id", -1)); } catch (Exception ignored) {}
        }
        JSArray out = new JSArray();
        for (File f : list) {
            JSObject o = new JSObject();
            o.put("name", f.getName());
            o.put("bytes", f.length());
            o.put("seconds", seconds(f));
            o.put("savedAt", f.lastModified());
            long started = startedAt(f);
            o.put("startedAt", started);
            JSObject info = callInfo(f, started);
            if (info != null) {
                o.put("phone", info.getString("phone", ""));
                o.put("direction", info.getString("direction", ""));
            }
            o.put("app", f.getName().startsWith("wa_") ? "whatsapp" : "phone");
            o.put("silent", RecorderStore.isSilent(getContext(), f.getName()));
            String hs = RecorderStore.headset(getContext(), f.getName());
            if (hs != null) o.put("headset", hs);
            // App 1.6: the phone's own recording of this call (both voices), when it saved one.
            // Only looked for until Protohub has dealt with the call.
            if (RecorderStore.uploadInfo(getContext(), f.getName()) == null || RecorderStore.phoneFile(getContext(), f.getName()) != null) {
                JSObject pf = phoneFileFor(f, started, o.optLong("seconds", 0), taken);
                if (pf != null) o.put("phoneFile", pf);
            }
            String up = RecorderStore.uploadInfo(getContext(), f.getName());
            if (up != null) {
                try { o.put("upload", new JSObject(up)); } catch (Exception ignored) {}
            }
            out.put(o);
        }
        JSObject r = new JSObject();
        r.put("recordings", out);
        call.resolve(r);
    }

    /** Remember what Protohub did with a recording: uploaded (and linked to what), or kept on the phone. */
    @PluginMethod
    public void markUploaded(PluginCall call) {
        String name = call.getString("name", "");
        if (!RecorderStore.isSafeName(name)) {
            call.reject("Unknown recording");
            return;
        }
        JSObject info = new JSObject();
        info.put("state", call.getString("state", "uploaded"));
        info.put("orderId", call.getString("orderId", ""));
        info.put("cartId", call.getString("cartId", ""));
        info.put("at", System.currentTimeMillis());
        RecorderStore.setUploadInfo(getContext(), name, info.toString());
        call.resolve();
    }

    /** Protohub hands over the customer's number when the rep opens WhatsApp from an order or cart. */
    @PluginMethod
    public void setPendingCall(PluginCall call) {
        String phone = call.getString("phone", "");
        if (phone == null || phone.replaceAll("[^0-9]", "").length() < 7) {
            call.reject("No phone number");
            return;
        }
        RecorderStore.setPendingPhone(getContext(), phone);
        call.resolve();
    }

    /** When the call started: from the file name call_/wa_yyyyMMdd_HHmmss_..., else the file time. */
    private static long startedAt(File f) {
        String n = f.getName();
        try {
            int from = n.startsWith("call_") ? 5 : n.startsWith("wa_") ? 3 : -1;
            if (from > 0 && n.length() >= from + 15) {
                java.text.SimpleDateFormat fmt = new java.text.SimpleDateFormat("yyyyMMdd_HHmmss", java.util.Locale.UK);
                java.util.Date d = fmt.parse(n.substring(from, from + 15));
                if (d != null) return d.getTime();
            }
        } catch (Exception ignored) {}
        return f.lastModified();
    }

    /**
     * The other number on the call. Call history holds it; we take the entry closest in time to the
     * moment recording started (within 3 minutes), then keep it so we only look once.
     */
    private JSObject callInfo(File f, long started) {
        String saved = RecorderStore.callInfo(getContext(), f.getName());
        if (saved != null) {
            try { return new JSObject(saved); } catch (Exception ignored) {}
        }
        // WhatsApp calls are not in call history; the recorder writes their number itself.
        if (f.getName().startsWith("wa_")) {
            JSObject none = new JSObject();
            none.put("phone", "");
            return none;
        }
        if (!granted("callLog")) return null;
        String[] cols = {android.provider.CallLog.Calls.NUMBER, android.provider.CallLog.Calls.TYPE, android.provider.CallLog.Calls.DATE, android.provider.CallLog.Calls.DURATION};
        long window = 3 * 60 * 1000L;
        String where = android.provider.CallLog.Calls.DATE + " BETWEEN ? AND ?";
        String[] args = {String.valueOf(started - window), String.valueOf(started + window)};
        try (android.database.Cursor c = getContext().getContentResolver().query(android.provider.CallLog.Calls.CONTENT_URI, cols, where, args, null)) {
            if (c == null) return null;
            JSObject best = null;
            long bestGap = Long.MAX_VALUE;
            while (c.moveToNext()) {
                long date = c.getLong(2);
                long gap = Math.abs(date - started);
                if (gap >= bestGap) continue;
                int type = c.getInt(1);
                JSObject o = new JSObject();
                o.put("phone", c.getString(0) == null ? "" : c.getString(0));
                o.put("direction", type == android.provider.CallLog.Calls.OUTGOING_TYPE ? "out" : "in");
                best = o;
                bestGap = gap;
            }
            // Call history can lag a second or two behind hang-up: only keep a found answer.
            if (best != null) RecorderStore.setCallInfo(getContext(), f.getName(), best.toString());
            return best;
        } catch (Exception e) {
            return null;
        }
    }

    /** The recording as base64, so the page can play it with a normal audio player. */
    @PluginMethod
    public void readRecording(PluginCall call) {
        File f = file(call);
        if (f == null) return;
        if (Boolean.TRUE.equals(call.getBoolean("phoneFile", false))) {
            readPhoneFile(call, f);
            return;
        }
        if (f.length() > MAX_READ_BYTES) {
            call.reject("This recording is too big to play here. Use Send instead.");
            return;
        }
        byte[] data = new byte[(int) f.length()];
        try (FileInputStream in = new FileInputStream(f)) {
            int off = 0;
            while (off < data.length) {
                int n = in.read(data, off, data.length - off);
                if (n < 0) break;
                off += n;
            }
            JSObject r = new JSObject();
            r.put("base64", Base64.encodeToString(data, 0, off, Base64.NO_WRAP));
            r.put("mimeType", "audio/mp4");
            call.resolve(r);
        } catch (Exception e) {
            call.reject("Could not open the recording: " + e.getMessage());
        }
    }

    /** The phone's own recording paired with our file, as base64 with its real sound type. */
    private void readPhoneFile(PluginCall call, File f) {
        String saved = RecorderStore.phoneFile(getContext(), f.getName());
        if (saved == null) { call.reject("The phone saved no recording of this call."); return; }
        try {
            JSObject pf = new JSObject(saved);
            if (pf.optLong("bytes", 0) > MAX_READ_BYTES) { call.reject("The phone's recording is too big to send."); return; }
            Uri base = Build.VERSION.SDK_INT >= 29
                    ? android.provider.MediaStore.Audio.Media.getContentUri(android.provider.MediaStore.VOLUME_EXTERNAL)
                    : android.provider.MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
            Uri uri = android.content.ContentUris.withAppendedId(base, pf.optLong("id", -1));
            java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
            try (java.io.InputStream in = getContext().getContentResolver().openInputStream(uri)) {
                if (in == null) throw new java.io.FileNotFoundException("gone");
                byte[] chunk = new byte[64 * 1024];
                int n;
                while ((n = in.read(chunk)) > 0) {
                    buf.write(chunk, 0, n);
                    if (buf.size() > MAX_READ_BYTES) { call.reject("The phone's recording is too big to send."); return; }
                }
            }
            JSObject r = new JSObject();
            r.put("base64", Base64.encodeToString(buf.toByteArray(), Base64.NO_WRAP));
            String mime = pf.optString("mimeType", "");
            r.put("mimeType", mime.isEmpty() ? "audio/mpeg" : mime);
            call.resolve(r);
        } catch (java.io.FileNotFoundException e) {
            call.reject("The phone's recording of this call was deleted.");
        } catch (Exception e) {
            call.reject("Could not open the phone's recording: " + e.getMessage());
        }
    }

    @PluginMethod
    public void shareRecording(PluginCall call) {
        File f = file(call);
        if (f == null) return;
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType("audio/mp4");
        send.putExtra(Intent.EXTRA_STREAM, RecordingProvider.uriFor(getContext(), f));
        send.putExtra(Intent.EXTRA_TEXT, "Call recording test: " + Build.MANUFACTURER + " " + Build.MODEL
                + ", Android " + Build.VERSION.RELEASE + ", " + f.getName());
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        getActivity().startActivity(Intent.createChooser(send, "Send recording"));
        call.resolve();
    }

    @PluginMethod
    public void deleteRecording(PluginCall call) {
        File f = file(call);
        if (f == null) return;
        if (!f.delete()) {
            call.reject("Could not delete the recording. Try again.");
            return;
        }
        RecorderStore.forget(getContext(), f.getName());
        call.resolve();
    }

    @PluginMethod
    public void getLog(PluginCall call) {
        JSObject r = new JSObject();
        r.put("log", RecorderStore.read(getContext()));
        call.resolve(r);
    }

    @PluginMethod
    public void clearLog(PluginCall call) {
        RecorderStore.clear(getContext());
        call.resolve();
    }

    private File file(PluginCall call) {
        String name = call.getString("name", "");
        if (!RecorderStore.isSafeName(name)) {
            call.reject("Unknown recording");
            return null;
        }
        File f = new File(RecorderStore.folder(getContext()), name);
        if (!f.isFile()) {
            call.reject("That recording is no longer on this phone.");
            return null;
        }
        return f;
    }

    private static long seconds(File f) {
        MediaMetadataRetriever r = new MediaMetadataRetriever();
        try {
            r.setDataSource(f.getAbsolutePath());
            String ms = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            return ms == null ? 0 : Long.parseLong(ms) / 1000;
        } catch (Exception e) {
            return 0;
        } finally {
            try { r.release(); } catch (Exception ignored) {}
        }
    }
}
