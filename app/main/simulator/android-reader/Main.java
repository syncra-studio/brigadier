// Brigadier's Android screen reader: run by `app_process` as adb's shell user, it holds one
// UiAutomation and answers each `read` on an abstract socket with the screen's windows, in the shape
// of Google's `android layout --flat`, so crates/cli/src/sim/layout.rs reads both alike; a clickable
// node with no words of its own takes its descendants'. It goes after IDLE_MS unasked (an agent's
// whole flow, its pauses included), or on `quit`, and the UiAutomation with it, as only one process
// can hold one.
// The connection is AOSP uiautomator's UiAutomationShellWrapper's (Apache-2.0); clearing the cache
// before each read is agent-device's (MIT, Callstack). See THIRD_PARTY_NOTICES.md.

package ai.brigadier.reader;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.graphics.Rect;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.os.HandlerThread;
import android.os.Looper;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

public final class Main {
    static final long IDLE_MS = 600_000;
    static final int MOST_NODES = 5000;
    static volatile long last = System.currentTimeMillis();

    @SuppressWarnings("deprecation") // prepareMainLooper: app_process has no ActivityThread to do it
    public static void main(String[] args) throws Exception {
        // Accessibility's client makes its Handler on the main looper.
        Looper.prepareMainLooper();
        // Loaded: its file goes, so nothing of it stays on the device.
        String cp = System.getenv("CLASSPATH");
        if (cp != null) new File(cp).delete();
        // Its name, for `pidof brigadier-reader`.
        try {
            android.os.Process.class.getMethod("setArgV0", String.class).invoke(null, "brigadier-reader");
        } catch (Throwable ignored) {
        }
        HandlerThread thread = new HandlerThread("brigadier-reader");
        thread.start();
        Class<?> conn = Class.forName("android.app.IUiAutomationConnection");
        UiAutomation ua = UiAutomation.class
                .getDeclaredConstructor(Looper.class, conn)
                .newInstance(thread.getLooper(),
                        Class.forName("android.app.UiAutomationConnection").getDeclaredConstructor().newInstance());
        UiAutomation.class.getMethod("connect", int.class)
                .invoke(ua, UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
        AccessibilityServiceInfo info = ua.getServiceInfo();
        info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
        ua.setServiceInfo(info);
        LocalServerSocket server = new LocalServerSocket(args[0]);
        Thread idle = new Thread(() -> {
            while (System.currentTimeMillis() - last < IDLE_MS) {
                try {
                    Thread.sleep(1000);
                } catch (InterruptedException ignored) {
                }
            }
            quit(ua);
        });
        idle.setDaemon(true);
        idle.start();
        while (true) {
            try (LocalSocket s = server.accept()) {
                // adbd's (shell) or root's only: no app on the device reads the screen through this.
                int uid = s.getPeerCredentials().getUid();
                if (uid != 2000 && uid != 0) continue;
                s.setSoTimeout(2000);
                String line = line(s.getInputStream());
                last = System.currentTimeMillis();
                OutputStream out = s.getOutputStream();
                if ("quit".equals(line)) {
                    out.write("{}\n".getBytes(StandardCharsets.UTF_8));
                    out.flush();
                    quit(ua);
                }
                // `read all`, for the view's inspector: every visible node, containers too, in every window.
                if ("read".equals(line) || "read all".equals(line)) {
                    out.write((read(ua, line.endsWith("all")) + "\n").getBytes(StandardCharsets.UTF_8));
                    out.flush();
                }
            } catch (Exception e) {
                // That caller's; the next one is served.
            }
        }
    }

    static void quit(UiAutomation ua) {
        try {
            UiAutomation.class.getMethod("disconnect").invoke(ua);
        } catch (Throwable ignored) {
        }
        System.exit(0);
    }

    /** A request's one line, at most 64 bytes. */
    static String line(InputStream in) throws Exception {
        StringBuilder b = new StringBuilder();
        for (int c; (c = in.read()) != -1 && c != '\n' && b.length() < 64; ) b.append((char) c);
        return b.toString();
    }

    static String read(UiAutomation ua, boolean all) throws Exception {
        ua.clearCache();
        JSONArray windows = new JSONArray();
        String focus = "";
        int[] left = {MOST_NODES};
        for (AccessibilityWindowInfo w : ua.getWindows()) {
            JSONObject o = new JSONObject();
            o.put("type", type(w.getType()));
            o.put("active", w.isActive());
            o.put("focused", w.isFocused());
            o.put("layer", w.getLayer());
            Rect r = new Rect();
            w.getBoundsInScreen(r);
            o.put("bounds", bounds(r));
            JSONArray content = new JSONArray();
            AccessibilityNodeInfo root = w.getRoot();
            if (root != null) {
                if (w.isFocused() && root.getPackageName() != null) focus = root.getPackageName().toString();
                walk(root, content, left, 0, all);
            }
            o.put("content", content);
            windows.put(o);
        }
        return new JSONObject().put("windows", windows).put("focus", focus).put("screen", screen()).toString();
    }

    /** The display's size as it's turned now: a dialog's windows don't span it. */
    @SuppressWarnings("deprecation") // getRealSize: app_process has no Context for WindowMetrics
    static JSONArray screen() throws Exception {
        Object dm = Class.forName("android.hardware.display.DisplayManagerGlobal").getMethod("getInstance").invoke(null);
        android.view.Display d = (android.view.Display) dm.getClass().getMethod("getRealDisplay", int.class).invoke(dm, 0);
        android.graphics.Point p = new android.graphics.Point();
        d.getRealSize(p);
        return new JSONArray().put(p.x).put(p.y);
    }

    @SuppressWarnings("deprecation") // isChecked: getChecked is 36+ only
    static void walk(AccessibilityNodeInfo n, JSONArray out, int[] left, int depth, boolean all) throws Exception {
        if (left[0] <= 0 || depth > 128) return;
        JSONObject o = new JSONObject();
        o.put("class", str(n.getClassName()));
        o.put("text", str(n.getText()));
        o.put("content-desc", str(n.getContentDescription()));
        o.put("resource-id", str(n.getViewIdResourceName()));
        Rect r = new Rect();
        n.getBoundsInScreen(r);
        o.put("bounds", bounds(r));
        JSONArray does = new JSONArray();
        if (n.isClickable()) does.put("CLICKABLE");
        if (n.isLongClickable()) does.put("LONG_CLICKABLE");
        if (n.isScrollable()) does.put("SCROLLABLE");
        if (n.isCheckable()) does.put("CHECKABLE");
        if (n.isFocusable()) does.put("FOCUSABLE");
        if (n.isEditable()) does.put("EDITABLE");
        boolean acts = does.length() > 0;
        // As Google's tool: these two are interactions too, but keep no node by themselves.
        if (n.isPassword()) does.put("PASSWORD");
        if (n.isTextSelectable()) does.put("TEXT_SELECTABLE");
        o.put("interactions", does);
        JSONArray state = new JSONArray();
        if (n.isChecked()) state.put("CHECKED");
        if (n.isFocused()) state.put("FOCUSED");
        if (n.isSelected()) state.put("SELECTED");
        if (!n.isEnabled()) state.put("DISABLED");
        o.put("state", state);
        // Google's `android layout` lists what's seen and says or does something; containers go.
        boolean says = n.getText() != null && n.getText().length() > 0
                || n.getContentDescription() != null && n.getContentDescription().length() > 0;
        // A row or card is clickable and its words are its children's: it's named by them.
        if (!says && n.isClickable() && !n.isEditable()) {
            StringBuilder b = new StringBuilder();
            words(n, b, 0);
            o.put("text", b.toString());
        }
        if (all) o.put("depth", depth);
        if (n.isVisibleToUser() && (says || acts || all)) {
            out.put(o);
            left[0]--;
        }
        for (int i = 0; i < n.getChildCount(); i++) {
            AccessibilityNodeInfo c = n.getChild(i);
            if (c != null) walk(c, out, left, depth + 1, all);
        }
    }

    /** The visible words under `n`, in reading order, joined by ", ". */
    static void words(AccessibilityNodeInfo n, StringBuilder b, int depth) {
        for (int i = 0; i < n.getChildCount() && depth < 8 && b.length() < 200; i++) {
            AccessibilityNodeInfo c = n.getChild(i);
            if (c == null || !c.isVisibleToUser()) continue;
            CharSequence t = c.getText() != null && c.getText().length() > 0 ? c.getText() : c.getContentDescription();
            if (t != null && t.length() > 0) b.append(b.length() > 0 ? ", " : "").append(t);
            words(c, b, depth + 1);
        }
    }

    static String type(int t) {
        switch (t) {
            case AccessibilityWindowInfo.TYPE_APPLICATION: return "APPLICATION";
            case AccessibilityWindowInfo.TYPE_INPUT_METHOD: return "INPUT_METHOD";
            case AccessibilityWindowInfo.TYPE_SYSTEM: return "SYSTEM";
            case AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY: return "ACCESSIBILITY_OVERLAY";
            case AccessibilityWindowInfo.TYPE_SPLIT_SCREEN_DIVIDER: return "SPLIT_SCREEN_DIVIDER";
            case AccessibilityWindowInfo.TYPE_MAGNIFICATION_OVERLAY: return "MAGNIFICATION_OVERLAY";
            default: return "UNKNOWN";
        }
    }

    static String bounds(Rect r) {
        return "[" + r.left + "," + r.top + "][" + r.right + "," + r.bottom + "]";
    }

    static String str(CharSequence s) {
        return s == null ? "" : s.toString();
    }
}
