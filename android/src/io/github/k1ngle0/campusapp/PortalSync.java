package io.github.k1ngle0.campusapp;

import android.content.Context;
import android.content.SharedPreferences;
import android.webkit.CookieManager;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Iterator;
import java.util.Locale;

/**
 * 综合服务平台（one.cau.edu.cn）通知的**后台同步**。
 *
 * ================================================================
 * 它解决什么问题
 * ================================================================
 * 以前门户通知只能靠用户自己：打开门户窗口 → 登录 → 点「校园信息」→
 * 页面渲染出来才抓得到。用户不做这一串动作，公告页里就永远没有校内通知。
 *
 * 现在分两条路：
 *   1. 本类：直接调门户自己的通知列表接口（金智 tp_up 的 PIM 列表），
 *      用 WebView 里**已有的登录 cookie** 发请求 —— 不弹窗、不打扰，
 *      App 回到前台时静默跑一次。
 *   2. PortalActivity 的静默模式（见那边注释）：接口这条路万一被学校改版
 *      走不通，就开一个透明窗口直接落到通知列表页抓 DOM，同样不用用户点。
 *
 * ================================================================
 * 为什么不自己实现登录
 * ================================================================
 * 门户走统一身份认证（onecas.cau.edu.cn/tpass），密码是 DES 加密提交的，
 * 还有登录票据。自己实现就等于要保管用户的**门户密码**、并且学校改一版就全废。
 * 这里只复用 WebView 已经登录好的会话 —— 登录仍然由用户在那个窗口里做一次，
 * 之后 cookie 落盘（PortalActivity.onDestroy 里 flush），后续全部静默。
 *
 * ================================================================
 * 会话过期怎么办
 * ================================================================
 * 接口会 302 回 onecas。这里如实返回 needLogin，界面提示「登录一次」，
 * 而不是假装同步成功 —— 用户看到空列表却不知道原因是最糟的体验。
 */
public final class PortalSync {

    /** 和 CredStore / PortalActivity 共用的 prefs。 */
    public static final String PREFS = "caucampus";
    public static final String KEY_ITEMS = "portal.notices";
    public static final String KEY_AT = "portal.at";
    /** "ok" / "needlogin" / "none"：界面靠它区分「没同步过」和「登录过期了」。 */
    public static final String KEY_STATE = "portal.state";
    /** 上次静默同步的时间，用来做节流（别每次回前台都打学校服务器）。 */
    public static final String KEY_AUTO_AT = "portal.autoAt";

    public static final String HOME = "https://one.cau.edu.cn/tp_up/view?m=up";

    /**
     * 静默同步的节流窗口（秒）。
     *
     * 🔴 放在原生这一层而不是 JS 里：网页重载、切 tab、App 回前台都会触发同步，
     *    只在 JS 里节流的话，一刷新页面计数就清零，学校服务器会被打得很频繁。
     */
    public static final long AUTO_MIN_GAP = 600;
    /** 通知公告列表页。用户截图里那个地址，直接落这儿就不用再点「校园信息」。 */
    public static final String NOTICE_URL =
            "https://one.cau.edu.cn/tp_up/view?m=up#act=up/pim/allpim&querycondition=";
    /** 单条通知详情。列表接口只给 id，点开时拼这个地址。 */
    private static final String SHOW_URL =
            "https://one.cau.edu.cn/tp_up/view?m=up#act=up/pim/showpim&id=";

    /** 金智 tp_up 的 PIM（通知公告）列表接口。 */
    private static final String API =
            "https://one.cau.edu.cn/tp_up/up/pim/allpim/getAllPimList";

    private static final String UA =
            "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

    private PortalSync() {}

    // ------------------------------------------------------------ 会话

    /**
     * 门户当前的 cookie 串。🔴 必须在有 Looper 的线程（UI 线程）上调用 ——
     * WebView 的 CookieManager 内部要走它自己的 handler。
     */
    public static String sessionCookie() {
        try {
            String c = CookieManager.getInstance().getCookie("https://one.cau.edu.cn/");
            return c == null ? "" : c;
        } catch (Throwable t) {
            return "";
        }
    }

    public static boolean hasSession() {
        return !sessionCookie().isEmpty();
    }

    /**
     * 把 WebView 的 cookie 灌进 HttpURLConnection 用的那个 cookie 罐。
     *
     * 🔴 为什么不直接 setRequestProperty("Cookie", ...)：
     *    HttpURLConnection 会调用全局 CookieHandler 来补 cookie，
     *    它算出来的结果会**盖掉**手写的那个头 —— 表现就是「明明有 cookie，
     *    请求却还是被踢回登录页」，而且不报错，极难查。
     *    灌进 CookieStore 之后由 JDK 自己取，就不会互相打架。
     */
    private static void injectCookies(String cookieHeader) {
        try {
            java.net.CookieHandler h = java.net.CookieHandler.getDefault();
            if (!(h instanceof java.net.CookieManager)) return;
            java.net.CookieStore store = ((java.net.CookieManager) h).getCookieStore();
            java.net.URI uri = new java.net.URI("https://one.cau.edu.cn/tp_up/");
            for (String part : cookieHeader.split(";")) {
                String s = part.trim();
                if (s.isEmpty()) continue;
                int eq = s.indexOf('=');
                if (eq <= 0) continue;
                String name = s.substring(0, eq).trim();
                String value = s.substring(eq + 1).trim();
                if (name.isEmpty()) continue;
                java.net.HttpCookie ck = new java.net.HttpCookie(name, value);
                ck.setDomain("one.cau.edu.cn");
                ck.setPath("/");
                store.add(uri, ck);
            }
        } catch (Throwable ignored) {
            // 灌不进去就算了：请求会 302 回登录页，界面会提示重新登录
        }
    }

    // ------------------------------------------------------------ 存取

    /** 把 JS 传来的通知数组存下来。返回存了几条（0 = 数据不合法，没存）。 */
    public static int saveItems(String json) {
        if (json == null) return 0;
        JSONArray arr;
        try {
            arr = new JSONArray(json);
        } catch (Throwable t) {
            return 0;                       // 不是数组就当没抓到，别存脏数据
        }
        int n = arr.length();
        if (n <= 0) return 0;
        prefs().edit()
                .putString(KEY_ITEMS, arr.toString())
                .putLong(KEY_AT, System.currentTimeMillis() / 1000)
                .putString(KEY_STATE, "ok")
                .apply();
        return n;
    }

    public static void markNeedLogin() {
        prefs().edit().putString(KEY_STATE, "needlogin").apply();
    }

    /** 给界面读的：`{"at":秒,"items":[...],"state":"ok"}`；没同步过返回空串。 */
    public static String load() {
        SharedPreferences p = prefs();
        String items = p.getString(KEY_ITEMS, "");
        String state = p.getString(KEY_STATE, "none");
        if (items == null || items.isEmpty()) {
            return "{\"at\":0,\"items\":[],\"state\":\"" + state + "\"}";
        }
        long at = p.getLong(KEY_AT, 0);
        return "{\"at\":" + at + ",\"state\":\"" + state + "\",\"items\":" + items + "}";
    }

    // ------------------------------------------------------------ 同步

    /** 同步结果。`needLogin` 和 `error` 分开：一个是「要用户动手」，一个是「我们出错了」。 */
    public static final class Result {
        public final boolean ok;
        public final int count;
        public final boolean needLogin;
        public final String error;

        Result(boolean ok, int count, boolean needLogin, String error) {
            this.ok = ok;
            this.count = count;
            this.needLogin = needLogin;
            this.error = error;
        }

        public String toJson() {
            try {
                JSONObject o = new JSONObject();
                o.put("ok", ok);
                o.put("count", count);
                o.put("needLogin", needLogin);
                o.put("error", error == null ? "" : error);
                return o.toString();
            } catch (Throwable t) {
                return "{\"ok\":false,\"count\":0,\"needLogin\":false,\"error\":\"unknown\"}";
            }
        }
    }

    /**
     * 接口这条路走不通时，开一个透明窗口落到通知列表页，让注入脚本抓 DOM。
     *
     * 🔴 只在「接口返回了 200 但不是通知列表」或「接口报错」时用 ——
     *    会话过期（needLogin）不走这条：透明窗口同样会跳登录页，白费一次。
     *    返回 true = 已经拉起兜底窗口。
     */
    public static boolean trySilentFallback(Context ctx, Result r) {
        if (r == null || r.ok || r.needLogin) return false;
        try {
            android.content.Intent it = new android.content.Intent(ctx, PortalActivity.class);
            it.putExtra(PortalActivity.EXTRA_URL, NOTICE_URL);
            it.putExtra(PortalActivity.EXTRA_SILENT, true);
            it.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(it);
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    /**
     * 拉一次通知列表并落盘。
     *
     * 🔴 cookie 由调用方在 UI 线程取好传进来 —— 这个方法自己跑在工作线程上，
     *    不该去碰 CookieManager。
     */
    public static Result sync(Context ctx, String cookie) {
        if (cookie == null || cookie.isEmpty()) {
            markNeedLogin();
            return new Result(false, 0, true, "还没登录过门户");
        }
        injectCookies(cookie);
        HttpURLConnection c = null;
        try {
            byte[] body = "{\"pageNum\":1,\"pageSize\":40}"
                    .getBytes(StandardCharsets.UTF_8);
            c = (HttpURLConnection) new URL(API).openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(15000);
            c.setReadTimeout(20000);
            // 自己跟跳转：302 到 onecas 就是会话过期，必须能认出来
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("User-Agent", UA);
            c.setRequestProperty("Accept", "application/json, text/javascript, */*; q=0.01");
            c.setRequestProperty("Content-Type", "application/json;charset=UTF-8");
            c.setRequestProperty("X-Requested-With", "XMLHttpRequest");
            c.setRequestProperty("Referer", NOTICE_URL);
            c.setDoOutput(true);
            c.setFixedLengthStreamingMode(body.length);
            OutputStream os = c.getOutputStream();
            os.write(body);
            os.close();

            int code = c.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = c.getHeaderField("Location");
                if (loc != null && loc.contains("onecas")) {
                    markNeedLogin();
                    return new Result(false, 0, true, "门户登录已过期");
                }
                return new Result(false, 0, false, "被跳转到 " + loc);
            }
            if (code == 401 || code == 403) {
                markNeedLogin();
                return new Result(false, 0, true, "门户登录已过期");
            }
            InputStream in = (code >= 400) ? c.getErrorStream() : c.getInputStream();
            String text = readAll(in);
            if (code != 200) {
                return new Result(false, 0, false, "HTTP " + code);
            }

            JSONArray items = parseItems(text);
            if (items == null) {
                // 返回了 200 但不是我们认识的 JSON —— 多半是又跳到了登录页的 HTML，
                // 或者学校换了接口。交给调用方回退到静默窗口抓 DOM。
                return new Result(false, 0, false, "接口返回的不是通知列表");
            }
            if (items.length() == 0) {
                return new Result(false, 0, false, "列表是空的");
            }
            int n = saveItems(items.toString());
            return new Result(n > 0, n, false, "");
        } catch (Throwable t) {
            return new Result(false, 0, false, String.valueOf(t));
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /**
     * 异步版：主线程取 cookie、工作线程发请求、结果回主线程。
     *
     * 🔴 `@JavascriptInterface` 的方法跑在 **JavaBridge 线程**（不是 UI 线程），
     *    而 WebView 的 CookieManager 必须在有 Looper 的线程上调用。
     *    所以这里先切回主线程取 cookie，再开工作线程 —— 直接调会在某些机型上
     *    抛异常或卡住。
     */
    public static void syncAsync(final Context ctx, final Callback cb) {
        final Context app = ctx.getApplicationContext();
        final android.os.Handler ui = new android.os.Handler(android.os.Looper.getMainLooper());
        Runnable start = new Runnable() {
            @Override
            public void run() {
                final String cookie = sessionCookie();      // 这里一定在主线程
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        final Result r = sync(app, cookie);
                        ui.post(new Runnable() {
                            @Override
                            public void run() {
                                if (cb != null) cb.done(r);
                            }
                        });
                    }
                }, "portal-sync").start();
            }
        };
        if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) {
            start.run();
        } else {
            ui.post(start);
        }
    }

    /**
     * 带节流的异步版：`AUTO_MIN_GAP` 秒内已经跑过就直接返回 false（不重复请求）。
     *
     * 返回 true = 真的发起了同步；false = 被节流跳过。
     * 节流时间点先记下再发请求 —— 失败了也该等一个窗口期，不然会连环重试。
     */
    public static boolean syncAsyncThrottled(Context ctx, Callback cb) {
        SharedPreferences p = prefs();
        long now = System.currentTimeMillis() / 1000;
        if (now - p.getLong(KEY_AUTO_AT, 0) < AUTO_MIN_GAP) return false;
        p.edit().putLong(KEY_AUTO_AT, now).apply();
        syncAsync(ctx, cb);
        return true;
    }

    /**
     * 带兜底的异步同步：接口失败（且不是会话过期）就自动拉起静默窗口抓 DOM。
     *
     * 这是用户「什么都不用点」的关键路径：接口通常能成，接口被学校改版时
     * 还有窗口兜底，只有会话过期才需要人登录一次。
     *
     * `throttled=true` 用于自动触发（回前台 / 启动 / 切 tab），10 分钟内只跑一次；
     * 用户手动点刷新时传 false，必须立刻真跑。
     */
    public static boolean syncAsyncWithFallback(final Context ctx, boolean throttled, final Callback cb) {
        final Context app = ctx.getApplicationContext();
        final android.os.Handler ui = new android.os.Handler(android.os.Looper.getMainLooper());
        // 兜底前先记下当前缓存的时间戳。收尾时只有当这个值变新了，才说明
        // 兜底窗口真的抓到了东西 —— 否则会把**旧缓存**当成「刚同步成功」。
        final long before = prefs().getLong(KEY_AT, 0);
        Callback after = new Callback() {
            @Override
            public void done(Result r) {
                if (trySilentFallback(app, r)) {
                    // 🔴 兜底窗口是异步的（要等 SPA 渲染完才抓得到）。不能就这么
                    //    不吭声，否则界面会一直停在「正在自动同步…」。
                    //    等窗口写数据（最多 ~13 秒）后回读，并核对时间戳是否推进。
                    ui.postDelayed(new Runnable() {
                        @Override
                        public void run() {
                            if (cb != null) cb.done(resultAfterFallback(before));
                        }
                    }, 13000);
                    return;
                }
                if (cb != null) cb.done(r);
            }
        };
        return throttled ? syncAsyncThrottled(ctx, after) : startNow(ctx, after);
    }

    /**
     * 兜底路径的收尾：只有缓存时间戳比兜底前更新，才算真抓到了。
     *
     * 否则说明窗口没抓到（超时 / 页面结构变了），不能拿旧缓存冒充成功 ——
     * 那会让界面显示「已同步 N 条」却全是几天前的数据。
     */
    private static Result resultAfterFallback(long before) {
        SharedPreferences p = prefs();
        long at = p.getLong(KEY_AT, 0);
        if (at > before) {
            int n = 0;
            try {
                n = new JSONArray(p.getString(KEY_ITEMS, "[]")).length();
            } catch (Throwable ignored) {
                n = 0;
            }
            if (n > 0) return new Result(true, n, false, "");
        }
        if ("needlogin".equals(p.getString(KEY_STATE, "none"))) {
            return new Result(false, 0, true, "门户登录已过期");
        }
        return new Result(false, 0, false, "没抓到通知");
    }

    private static boolean startNow(Context ctx, Callback cb) {
        syncAsync(ctx, cb);
        return true;
    }

    public interface Callback {
        void done(Result r);
    }

    // ------------------------------------------------------------ 解析

    /**
     * 从接口返回里挖出通知数组。
     *
     * 🔴 不写死 `list` 一个键：金智这套接口不同版本用过 list / rows / datas /
     *    data.rows / records。按「谁先是个非空数组」找，找到就用。
     */
    private static JSONArray parseItems(String text) throws JSONException {
        JSONObject root;
        try {
            root = new JSONObject(text);
        } catch (Throwable t) {
            return null;
        }
        JSONArray raw = pickList(root);
        if (raw == null) return null;

        JSONArray out = new JSONArray();
        for (int i = 0; i < raw.length(); i++) {
            JSONObject o = raw.optJSONObject(i);
            if (o == null) continue;
            String title = firstString(o, "PIM_TITLE", "pimTitle", "TITLE", "title");
            if (title == null || title.trim().isEmpty()) continue;
            String dept = firstString(o, "BELONG_UNIT_NAME", "belongUnitName",
                    "UNIT_NAME", "unitName", "PUBLISH_UNIT", "publisher", "dept");
            String id = firstString(o, "RESOURCE_ID", "resourceId", "ID", "id");
            long ts = firstLong(o, "CREATE_TIME", "createTime", "PUBLISH_TIME",
                    "publishTime", "TIME", "time");

            JSONObject it = new JSONObject();
            it.put("title", title.trim());
            it.put("dept", dept == null ? "" : dept.trim());
            it.put("date", dateOf(ts));
            it.put("url", (id == null || id.isEmpty()) ? NOTICE_URL : SHOW_URL + id);
            out.put(it);
        }
        return out;
    }

    private static JSONArray pickList(JSONObject o) {
        String[] keys = {"list", "rows", "datas", "data", "records", "result", "results"};
        for (String k : keys) {
            Object v = o.opt(k);
            if (v instanceof JSONArray && ((JSONArray) v).length() > 0) {
                return (JSONArray) v;
            }
            if (v instanceof JSONObject) {
                JSONArray inner = pickList((JSONObject) v);
                if (inner != null) return inner;
            }
        }
        return null;
    }

    private static String firstString(JSONObject o, String... keys) {
        for (String k : keys) {
            String v = o.optString(k, "");
            if (v != null && !v.isEmpty() && !"null".equals(v)) return v;
        }
        return null;
    }

    private static long firstLong(JSONObject o, String... keys) {
        for (String k : keys) {
            long v = o.optLong(k, 0);
            if (v > 0) return v;
        }
        return 0;
    }

    /** CREATE_TIME 有的是毫秒时间戳、有的是秒，按数量级分辨。 */
    private static String dateOf(long ts) {
        if (ts <= 0) return "";
        if (ts < 100000000000L) ts *= 1000;     // 秒 → 毫秒（1e11 以上才是毫秒）
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date(ts));
    }

    // ------------------------------------------------------------ 小工具

    private static SharedPreferences prefs() {
        Context ctx = App.ctx();
        if (ctx == null) throw new IllegalStateException("应用上下文为空");
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static String readAll(InputStream in) throws Exception {
        if (in == null) return "";
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        in.close();
        return new String(bos.toByteArray(), StandardCharsets.UTF_8);
    }

    /** 调试用：把顶层键列出来，接口换名字时不用猜。 */
    static String keysOf(String text) {
        try {
            JSONObject o = new JSONObject(text);
            StringBuilder sb = new StringBuilder();
            Iterator<String> it = o.keys();
            while (it.hasNext()) {
                if (sb.length() > 0) sb.append(',');
                sb.append(it.next());
            }
            return sb.toString();
        } catch (Throwable t) {
            return "";
        }
    }
}
