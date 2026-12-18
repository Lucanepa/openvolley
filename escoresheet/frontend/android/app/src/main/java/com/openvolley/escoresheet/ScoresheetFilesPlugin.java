package com.openvolley.escoresheet;

import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Environment;

import androidx.core.content.FileProvider;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.IOException;

/**
 * "Open" and "Share" for a scoresheet PDF the app saved
 * (src/utils/openAppWindow.js savePdf: the app's own folder,
 * files/OpenVolley/scoresheets, or its external folder; the public
 * Documents/OpenVolley/scoresheets of older versions, until the first start
 * moves them in). A local plugin: Android intents through the app's FileProvider
 * (AndroidManifest.xml, res/xml/file_paths.xml), no new dependency, nothing
 * proprietary, so the F-Droid build stays as it is.
 *
 * Only a file inside one of those scoresheet folders is ever handed out: the
 * page names the file, but cannot reach anything else this way. Open takes a
 * PDF; Share also the match-end ZIP, the Global template .xlsx and the
 * guest .txt / .json downloads (shareFile.js), each with its own type
 * (08.12.2026: an .xlsx was refused; 18.12.2026: .txt and .json were).
 */
@CapacitorPlugin(name = "OpenVolleyFiles")
public class ScoresheetFilesPlugin extends Plugin {

    static final String SUBDIR = "OpenVolley/scoresheets";

    /**
     * The type Share sends a saved file with: PDF, ZIP, XLSX, and the guest
     * downloads' TXT (match info, PIN + match info) and JSON (match data;
     * security audit 18.12.2026: they were refused), else null (not handed
     * out). Kept in step with shareFile.js NATIVE_SHARE_TYPES (its test reads this).
     */
    static String shareType(String name) {
        String n = name == null ? "" : name.toLowerCase();
        if (n.endsWith(".pdf")) return "application/pdf";
        if (n.endsWith(".zip")) return "application/zip";
        if (n.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        if (n.endsWith(".txt")) return "text/plain";
        if (n.endsWith(".json")) return "application/json";
        return null;
    }

    /** The saved PDF named by a file:// URI or a path, if it is one of ours. */
    static File allowedPdf(String uriOrPath, File[] roots) throws IOException {
        return allowedFile(uriOrPath, roots, true);
    }

    /** A saved file named by a file:// URI or a path, if it is one of ours: a PDF, or (pdfOnly false) any shareType. */
    static File allowedFile(String uriOrPath, File[] roots, boolean pdfOnly) throws IOException {
        if (uriOrPath == null || uriOrPath.isEmpty()) return null;
        String path = uriOrPath.startsWith("file://") ? Uri.parse(uriOrPath).getPath() : uriOrPath;
        if (path == null) return null;
        File file = new File(path).getCanonicalFile();
        String type = shareType(file.getName());
        if (type == null || (pdfOnly && !"application/pdf".equals(type)) || !file.isFile()) return null;
        for (File root : roots) {
            if (root == null) continue;
            String dir = root.getCanonicalPath() + File.separator;
            if (file.getPath().startsWith(dir)) return file;
        }
        return null;
    }

    private File[] roots() {
        Context ctx = getContext();
        File internal = ctx.getFilesDir();
        File documents = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS);
        File external = ctx.getExternalFilesDir(null);
        return new File[] {
            internal == null ? null : new File(internal, SUBDIR),
            documents == null ? null : new File(documents, SUBDIR),
            external == null ? null : new File(external, SUBDIR)
        };
    }

    /** The call's saved file (rejected otherwise). */
    private File file(PluginCall call, boolean pdfOnly) {
        try {
            File file = allowedFile(call.getString("uri"), roots(), pdfOnly);
            if (file == null) call.reject(pdfOnly ? "not a saved scoresheet PDF" : "not a saved scoresheet file");
            return file;
        } catch (IOException e) {
            call.reject("cannot open the file: " + e.getMessage());
            return null;
        }
    }

    private Uri contentUri(PluginCall call, File file) {
        try {
            Context ctx = getContext();
            return FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", file);
        } catch (IllegalArgumentException e) {
            call.reject("cannot open the file: " + e.getMessage());
            return null;
        }
    }

    private void start(PluginCall call, Intent intent) {
        try {
            getActivity().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("no app on this device can take this file");
        }
    }

    @PluginMethod
    public void open(PluginCall call) {
        File file = file(call, true);
        if (file == null) return;
        Uri uri = contentUri(call, file);
        if (uri == null) return;
        Intent view = new Intent(Intent.ACTION_VIEW);
        view.setDataAndType(uri, "application/pdf");
        view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        start(call, Intent.createChooser(view, null));
    }

    @PluginMethod
    public void share(PluginCall call) {
        File file = file(call, false);
        if (file == null) return;
        Uri uri = contentUri(call, file);
        if (uri == null) return;
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType(shareType(file.getName()));
        send.putExtra(Intent.EXTRA_STREAM, uri);
        send.setClipData(ClipData.newRawUri("", uri));
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        start(call, Intent.createChooser(send, null));
    }
}
