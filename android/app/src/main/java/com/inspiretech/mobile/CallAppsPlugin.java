package com.inspiretech.mobile;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.provider.ContactsContract;
import android.database.Cursor;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import androidx.activity.result.ActivityResult;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

@CapacitorPlugin(name = "CallApps")
public class CallAppsPlugin extends Plugin {
    private static final List<String> CALLING_PRIORITY = Arrays.asList(
        "com.whatsapp",
        "org.telegram.messenger",
        "com.beint.zangi",
        "org.thoughtcrime.securesms",
        "com.viber.voip",
        "com.facebook.orca",
        "com.skype.raider",
        "us.zoom.videomeetings",
        "com.google.android.apps.tachyon",
        "com.google.android.apps.meetings",
        "com.microsoft.teams",
        "com.discord",
        "com.instagram.android",
        "com.google.android.apps.messaging"
    );

    private static class AppEntry {
        String packageName;
        String label;
        Drawable icon;
        boolean canShareText;
        boolean canDial;
        int priority;
    }

    @PluginMethod
    public void getCallingApps(PluginCall call) {
        PackageManager pm = getContext().getPackageManager();
        Map<String, AppEntry> entries = new HashMap<>();

        Intent share = new Intent(Intent.ACTION_SEND);
        share.setType("text/plain");
        for (ResolveInfo info : pm.queryIntentActivities(share, 0)) {
            AppEntry entry = entryFor(pm, info);
            if (entry == null) continue;
            entry.canShareText = true;
            entries.put(entry.packageName, entry);
        }

        Intent dial = new Intent(Intent.ACTION_DIAL);
        dial.setData(Uri.parse("tel:123"));
        for (ResolveInfo info : pm.queryIntentActivities(dial, 0)) {
            AppEntry entry = entries.get(info.activityInfo.packageName);
            if (entry == null) {
                entry = entryFor(pm, info);
                if (entry == null) continue;
                entries.put(entry.packageName, entry);
            }
            entry.canDial = true;
        }

        List<AppEntry> list = new ArrayList<>();
        for (AppEntry entry : entries.values()) {
            if (entry.canShareText || entry.canDial || entry.priority >= 0) {
                list.add(entry);
            }
        }
        list.sort(Comparator
            .comparingInt((AppEntry e) -> e.priority < 0 ? 999 : e.priority)
            .thenComparing(e -> e.label.toLowerCase(Locale.ROOT)));
        if (list.size() > 50) list = list.subList(0, 50);

        JSONArray apps = new JSONArray();
        for (AppEntry entry : list) {
            JSONObject app = new JSONObject();
            try {
                app.put("packageName", entry.packageName);
                app.put("label", entry.label);
                app.put("category", entry.canDial || entry.priority >= 0 ? "calling" : "chat");
                app.put("canShareText", entry.canShareText);
                app.put("canDial", entry.canDial);
                String icon = iconBase64(entry.icon);
                if (icon != null) app.put("icon", icon);
                apps.put(app);
            } catch (Exception ignored) {
                // skip malformed entry
            }
        }

        JSObject result = new JSObject();
        result.put("apps", apps);
        call.resolve(result);
    }

    @PluginMethod
    public void pickContact(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_PICK, ContactsContract.CommonDataKinds.Phone.CONTENT_URI);
        startActivityForResult(call, intent, "pickContactResult");
    }

    @ActivityCallback
    private void pickContactResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != android.app.Activity.RESULT_OK || result.getData() == null) {
            call.resolve(new JSObject());
            return;
        }
        Uri contactUri = result.getData().getData();
        String name = "";
        String phone = "";
        Cursor cursor = null;
        try {
            cursor = getContext().getContentResolver().query(
                contactUri,
                new String[] {
                    ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                    ContactsContract.CommonDataKinds.Phone.NUMBER
                },
                null,
                null,
                null
            );
            if (cursor != null && cursor.moveToFirst()) {
                int nameIndex = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME);
                int phoneIndex = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER);
                if (nameIndex >= 0) name = cursor.getString(nameIndex);
                if (phoneIndex >= 0) phone = cursor.getString(phoneIndex);
            }
        } catch (Exception ignored) {
            // return partial/empty result
        } finally {
            if (cursor != null) cursor.close();
        }
        JSObject out = new JSObject();
        out.put("name", name);
        out.put("phone", phone);
        call.resolve(out);
    }

    @PluginMethod
    public void openWithApp(PluginCall call) {
        String packageName = call.getString("packageName", "");
        String mode = call.getString("mode", "share");
        String text = call.getString("text", "");
        String url = call.getString("url", "");
        String phone = call.getString("phone", "");
        PackageManager pm = getContext().getPackageManager();

        if ("open".equals(mode)) {
            // Launch the target app directly to its home screen — never open a share
            // sheet or send a link message on the user's behalf.
            Intent launch = null;
            if (!packageName.isEmpty() && isInstalled(pm, packageName)) {
                launch = pm.getLaunchIntentForPackage(packageName);
            }
            if (launch == null) {
                JSObject notInstalled = new JSObject();
                notInstalled.put("launched", false);
                notInstalled.put("error", "App is not installed on this device.");
                call.resolve(notInstalled);
                return;
            }
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                getContext().startActivity(launch);
                JSObject result = new JSObject();
                result.put("launched", true);
                call.resolve(result);
            } catch (Exception ex) {
                JSObject err = new JSObject();
                err.put("launched", false);
                err.put("error", ex.getMessage() != null ? ex.getMessage() : "Could not open app.");
                call.resolve(err);
            }
            return;
        }

        Intent intent;
        if ("dial".equals(mode)) {
            String digits = phone == null ? "" : phone.replaceAll("[^0-9+]", "");
            if ("com.whatsapp".equals(packageName) && digits.length() > 0) {
                intent = new Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/" + digits.replace("+", "")));
            } else {
                intent = new Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + digits));
            }
            if (!packageName.isEmpty() && isInstalled(pm, packageName)) {
                intent.setPackage(packageName);
            }
        } else {
            intent = new Intent(Intent.ACTION_SEND);
            intent.setType("text/plain");
            StringBuilder body = new StringBuilder(text == null ? "" : text);
            if (url != null && !url.isEmpty() && body.indexOf(url) < 0) {
                if (body.length() > 0) body.append("\n");
                body.append(url);
            }
            intent.putExtra(Intent.EXTRA_TEXT, body.toString());
            if (!packageName.isEmpty()) intent.setPackage(packageName);
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

        try {
            getContext().startActivity(intent);
            JSObject result = new JSObject();
            result.put("launched", true);
            call.resolve(result);
        } catch (ActivityNotFoundException ex) {
            Intent fallback = new Intent(Intent.ACTION_SEND);
            fallback.setType("text/plain");
            fallback.putExtra(Intent.EXTRA_TEXT, text);
            fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                getContext().startActivity(Intent.createChooser(fallback, "Send call link with").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                JSObject result = new JSObject();
                result.put("launched", true);
                call.resolve(result);
            } catch (ActivityNotFoundException ignored) {
                call.reject("No app available to send the call link", ex);
            }
        }
    }

    private boolean isInstalled(PackageManager pm, String packageName) {
        try {
            pm.getPackageInfo(packageName, 0);
            return true;
        } catch (PackageManager.NameNotFoundException ex) {
            return false;
        }
    }

    private AppEntry entryFor(PackageManager pm, ResolveInfo info) {
        if (info == null || info.activityInfo == null) return null;
        AppEntry entry = new AppEntry();
        entry.packageName = info.activityInfo.packageName;
        entry.label = info.loadLabel(pm).toString();
        entry.icon = info.loadIcon(pm);
        entry.priority = CALLING_PRIORITY.indexOf(entry.packageName);
        return entry;
    }

    private String iconBase64(Drawable drawable) {
        if (drawable == null) return null;
        try {
            int size = Math.round(48 * getContext().getResources().getDisplayMetrics().density);
            Bitmap bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bitmap);
            drawable.setBounds(0, 0, size, size);
            drawable.draw(canvas);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.PNG, 85, out);
            return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
        } catch (Exception ex) {
            return null;
        }
    }
}
