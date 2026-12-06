package com.protohub.callrecorder;

import android.Manifest;
import android.content.ComponentName;
import android.content.Intent;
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
                @Permission(alias = "notifications", strings = {"android.permission.POST_NOTIFICATIONS"})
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
        r.put("accessibility", accessibilityOn());
        r.put("enabled", RecorderStore.enabled(getContext()));
        r.put("source", RecorderStore.sourceIndex(getContext()));
        r.put("sources", new JSArray(Arrays.asList(RecorderStore.SOURCE_NAMES)));
        r.put("device", Build.MANUFACTURER + " " + Build.MODEL);
        r.put("androidVersion", Build.VERSION.RELEASE);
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
        if (!"microphone".equals(name) && !"phone".equals(name) && !"notifications".equals(name)) {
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
        RecorderStore.add(getContext(), name.substring(0, 1).toUpperCase() + name.substring(1) + (ok ? " allowed" : " NOT allowed"));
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
            out.put(o);
        }
        JSObject r = new JSObject();
        r.put("recordings", out);
        call.resolve(r);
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
