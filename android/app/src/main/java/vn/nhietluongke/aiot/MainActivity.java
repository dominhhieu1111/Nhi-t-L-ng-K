package vn.nhietluongke.aiot;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.text.TextUtils;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;

/** Mở web Bình nhiệt lượng kế toàn màn hình; web đổi thì app tự đổi theo, không cần cài lại. */
public class MainActivity extends Activity {

    // WebView không tải được file blob: (nút xuất CSV ở trang Thí nghiệm) → chuyển nội dung file sang app để lưu.
    private static final String DOWNLOAD_HOOK =
            "(function(){if(window.__nlkApp)return;window.__nlkApp=1;var blobs={};"
            + "var make=URL.createObjectURL;URL.createObjectURL=function(b){var u=make.call(URL,b);if(b instanceof Blob)blobs[u]=b;return u;};"
            + "var drop=URL.revokeObjectURL;URL.revokeObjectURL=function(u){delete blobs[u];return drop.call(URL,u);};"
            + "var click=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){"
            + "var b=this.download&&blobs[this.href];if(!b)return click.call(this);var name=this.download;var r=new FileReader();"
            + "r.onload=function(){AndroidApp.saveFile(name,b.type,String(r.result).split(',')[1]||'');};r.readAsDataURL(b);};})();";

    private WebView web;
    private TextView loading;
    private String startUrl;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        startUrl = getString(R.string.start_url);

        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.addJavascriptInterface(new FileSaver(), "AndroidApp");
        web.setWebViewClient(new Client());

        loading = new TextView(this);
        loading.setText(R.string.loading);
        loading.setTextColor(Color.WHITE);
        loading.setTextSize(16);
        loading.setGravity(Gravity.CENTER);

        FrameLayout root = new FrameLayout(this);
        root.addView(web);
        root.addView(loading);
        setContentView(root);
        web.loadUrl(startUrl);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        ((FrameLayout) web.getParent()).removeView(web);
        web.destroy();
        super.onDestroy();
    }

    private final class Client extends WebViewClient {
        // Chỉ web của dự án mở trong app; liên kết khác mở bằng trình duyệt.
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if ("https".equals(url.getScheme()) && TextUtils.equals(url.getHost(), Uri.parse(startUrl).getHost())) return false;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, url));
            } catch (ActivityNotFoundException e) {
                // Không có ứng dụng nào mở được liên kết này: bỏ qua.
            }
            return true;
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            loading.setVisibility(View.GONE);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            view.evaluateJavascript(DOWNLOAD_HOOK, null);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            String html = "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>"
                    + "<body style='background:#15110D;color:#fff;font-family:sans-serif;text-align:center;padding-top:35vh'>"
                    + "<h3>" + getString(R.string.offline_title) + "</h3><p>" + getString(R.string.offline_hint) + "</p>"
                    + "<a style='display:inline-block;margin-top:12px;padding:12px 28px;border-radius:24px;background:#F26722;"
                    + "color:#fff;text-decoration:none' href='" + startUrl + "'>" + getString(R.string.retry) + "</a>";
            view.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
        }
    }

    private final class FileSaver {
        @JavascriptInterface
        public void saveFile(String name, String mime, String base64) {
            String safe = name.replaceAll("[^A-Za-z0-9._-]", "_");
            try {
                byte[] data = Base64.decode(base64, Base64.DEFAULT);
                try (OutputStream out = open(safe, mime.split(";")[0])) {
                    out.write(data);
                }
                toast(getString(R.string.saved, safe));
            } catch (IOException | RuntimeException e) {
                toast(getString(R.string.save_failed));
            }
        }

        private OutputStream open(String name, String mime) throws IOException {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                return new FileOutputStream(new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), name));
            }
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            OutputStream out = uri == null ? null : getContentResolver().openOutputStream(uri);
            if (out == null) throw new IOException("khong mo duoc file");
            return out;
        }

        private void toast(String text) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, text, Toast.LENGTH_LONG).show());
        }
    }
}
