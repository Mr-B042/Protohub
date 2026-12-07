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
                @Permission(alias = "callLog", strings = {Manifest.permission.READ_CALL_LOG})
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
        return r;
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
