import ExpoModulesCore
import WebKit

/// Which pages are alive: those on screen and the nearest to it, few at once, or iOS ends the app over their memory.
enum Pages {
    private static let few = 3
    private static let most = 6
    private static let views = NSHashTable<DrawingView>.weakObjects()
    private static var timer: Timer?
    /// An empty one, already started, for the next page: WebKit takes a second or more to start one. It counts as alive.
    private static var spare: WKWebView?

    static func take() -> WKWebView? {
        defer { spare = nil }
        return spare ?? DrawingView.sealed()
    }

    static func warm() {
        guard spare == nil, let web = DrawingView.sealed() else { return }
        // Behind all of the app: its first moment on screen takes a while too.
        web.frame.size = CGSize(width: 1, height: 1)
        UIApplication.shared.connectedScenes.lazy.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.insertSubview(web, at: 0)
        web.loadHTMLString("", baseURL: nil)
        spare = web
    }

    static func cool() {
        spare?.removeFromSuperview()
        spare = nil
    }

    static func add(_ view: DrawingView) {
        views.add(view)
        DrawingView.build()
        // Not at the next tick: it has its size once this pass is done.
        DispatchQueue.main.async { settle() }
        guard timer == nil else { return }
        let next = Timer(timeInterval: 0.2, repeats: true) { _ in settle() }
        // Also while the thread scrolls.
        RunLoop.main.add(next, forMode: .common)
        timer = next
    }

    static func settle() {
        let shown = views.allObjects.filter { $0.window != nil }
        if shown.isEmpty {
            timer?.invalidate()
            timer = nil
            return warm()
        }
        guard UIApplication.shared.applicationState != .background else { return }
        let near = shown.map { (view: $0, away: $0.away) }.filter { $0.away.gap <= ($0.view.alive ? 1.5 : 1) }.sorted { $0.away.middle < $1.away.middle }
        let keep = near.enumerated().filter { $0.offset < few || ($0.offset < most && $0.element.away.gap == 0) }.map(\.element.view)
        // The far ones go first, so no more than these are ever alive.
        for view in shown where !keep.contains(view) { view.drop() }
        for view in keep { view.load() }
        // Once those have started, or it would slow them.
        if keep.count == most { cool() } else if !keep.contains(where: \.starting) { warm() }
    }
}

/// One page an agent drew. It has no network, no store, no other page to go to and no file to open; what it says comes
/// from a script in a world of its own, which the page can't reach. JS checks every word of it (app/shared/draw.ts).
final class DrawingView: ExpoView, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply, UIScrollViewDelegate {
    let onSaid = EventDispatcher()
    let onField = EventDispatcher()
    let onSilent = EventDispatcher()
    var page = ""
    var kept = ""

    private var web: WKWebView?
    /// The one load that is the app's own hasn't started yet.
    private var opening = false
    private var outbox: [String] = []
    private var waiting: ((Any?, String?) -> Void)?
    private var silence: Timer?
    private var ready = Date.distantFuture
    private var deaths = 0

    private static let world = WKContentWorld.world(name: "brigadier")
    private static let store = WKWebsiteDataStore.nonPersistent()
    /// Stops every address on a network: a hint such as `preconnect` reaches one past any content policy.
    private static var wall: WKContentRuleList?

    static func build() {
        guard wall == nil else { return }
        let rules = ["http", "ws", "ftp"].map { "{\"trigger\":{\"url-filter\":\"^\($0)s?:\"},\"action\":{\"type\":\"block\"}}" }
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "drawing", encodedContentRuleList: "[\(rules.joined(separator: ","))]") { list, _ in
            wall = list
            Pages.settle()
        }
    }

    /// A web view with all that seals a page, and none in it yet.
    static func sealed() -> WKWebView? {
        guard let wall else { return nil }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = .all
        // Takes away WebRTC, which no content policy stops from reaching the network.
        config.defaultWebpagePreferences.isLockdownModeEnabled = true
        config.userContentController.add(wall)
        return WKWebView(frame: .zero, configuration: config)
    }

    var alive: Bool { web != nil }
    /// Till a second after it says it's ready: it's still drawing itself.
    var starting: Bool { ready.timeIntervalSinceNow > -1 }

    /// In screen heights: how far it is off the screen, and its middle from the screen's.
    var away: (gap: CGFloat, middle: CGFloat) {
        guard let window, window.bounds.height > 0 else { return (.infinity, .infinity) }
        let at = convert(bounds, to: window)
        let high = window.bounds.height
        return (max(0, -at.maxY, at.minY - high) / high, abs(at.midY - high / 2) / high)
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { return Pages.add(self) }
        // Its web view holds this view, so one off the window lets go of it here; not one that's only being moved, as a
        // screen does with it when it has slid in.
        DispatchQueue.main.async { if self.window == nil { self.drop() } }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        web?.frame = bounds
    }

    func drop() {
        guard let web else { return }
        self.web = nil
        silence?.invalidate()
        web.navigationDelegate = nil
        web.uiDelegate = nil
        web.scrollView.delegate = nil
        web.configuration.userContentController.removeAllUserScripts()
        web.configuration.userContentController.removeAllScriptMessageHandlers()
        web.removeFromSuperview()
        waiting?(nil, "gone")
        waiting = nil
        outbox = []
    }

    func load() {
        guard web == nil, !page.isEmpty, bounds.width > 0, let web = Pages.take() else { return }
        let scripts = web.configuration.userContentController
        scripts.addScriptMessageHandler(self, contentWorld: Self.world, name: "app")
        scripts.addUserScript(WKUserScript(source: Self.bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: Self.world))
        if #unavailable(iOS 18.4) {
            scripts.addUserScript(WKUserScript(source: Self.noFiles, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: Self.world))
            scripts.addUserScript(WKUserScript(source: Self.noPicker, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        // The kit reads its state from the window's name as it starts.
        if let name = try? JSONEncoder().encode(kept) {
            scripts.addUserScript(WKUserScript(source: "window.name=\(String(decoding: name, as: UTF8.self))", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        web.frame = bounds
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsLinkPreview = false
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.contentInsetAdjustmentBehavior = .never
        // The thread scrolls, never the page: a drag up or down over it is the thread's.
        web.scrollView.isScrollEnabled = false
        web.scrollView.scrollsToTop = false
        web.scrollView.delegate = self
        addSubview(web)
        self.web = web
        opening = true
        ready = .distantFuture
        listen()
        // An address of its own that leads nowhere: with none, WebKit hides what the page's errors say.
        web.loadHTMLString(page, baseURL: URL(string: "drawing://\(UUID().uuidString)"))
    }

    /// The page has 10 seconds to say it started; an app that isn't in front gives it them again.
    private func listen() {
        silence?.invalidate()
        silence = Timer.scheduledTimer(withTimeInterval: 10, repeats: false) { [weak self] _ in
            guard let self, self.web != nil else { return }
            if UIApplication.shared.applicationState == .active { self.onSilent() } else { self.listen() }
        }
    }

    /// Never by evaluating a script: WebKit counts that as the user's own press.
    func tell(_ message: String) {
        guard web != nil else { return }
        outbox.append(message)
        hand()
    }

    private func hand() {
        guard let waiting, !outbox.isEmpty else { return }
        self.waiting = nil
        let messages = outbox
        outbox = []
        waiting(messages, nil)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.webView === web, web != nil, let body = message.body as? [String: Any] else { return replyHandler(nil, "gone") }
        if body["next"] != nil {
            waiting = replyHandler
            return hand()
        }
        replyHandler(nil, nil)
        if let said = body["said"] as? String {
            if body["type"] as? String == "ready" {
                silence?.invalidate()
                ready = Date()
            }
            if let state = body["state"] as? String, state.utf8.count <= 16 * 1024 { kept = state }
            onSaid(["said": said])
        } else if let top = body["top"] as? Double, let height = body["height"] as? Double {
            onField(["top": top, "height": height])
        }
    }

    /// In a world of its own, before the page's scripts. The page's words go up as they are, but `ask` only for a real
    /// press, once each: a press VoiceOver makes has no pointer, so the browser's own word on it counts too.
    private static let bridge = """
    (() => {
      const app = (message) => webkit.messageHandlers.app.postMessage(message);
      let presses = 0, taken = -1, checked = 0;
      for (const type of ["pointerup", "keydown"]) addEventListener(type, ({ isTrusted }) => { if (isTrusted) presses += 1; }, true);
      const pressed = () => {
        if (!navigator.userActivation.isActive || taken === presses) return false;
        taken = presses;
        const timer = setInterval(() => {
          if (navigator.userActivation.isActive) return;
          clearInterval(timer);
          taken = -1;
        }, 100);
        return true;
      };
      const FROM_PAGE = ["ready", "height", "values", "ask", "error", "state"];
      addEventListener("message", ({ source, data }) => {
        if (source !== window || data?.brigadier !== 1 || !FROM_PAGE.includes(data.type) || (data.type === "ask" && !pressed())) return;
        app({ said: JSON.stringify(data), type: data.type, state: data.type === "state" ? data.state : null });
      }, true);
      // The user's own move into a field, or the app's to one that isn't right; not a page that focuses one as it opens.
      addEventListener("focusin", ({ target, relatedTarget }) => {
        if (!relatedTarget && !navigator.userActivation.isActive && Date.now() - checked > 1000) return;
        const { top, height } = target.getBoundingClientRect();
        app({ top, height });
      }, true);
      const next = async () => {
        for (;;) {
          for (const text of await app({ next: true })) {
            const message = JSON.parse(text);
            if (message.type === "check") checked = Date.now();
            postMessage(message, "*");
          }
        }
      };
      next().catch(() => {});
    })()
    """

    /// Before iOS 18.4 the app isn't asked about a file field, so its press is stopped in the page: a label's and a key's
    /// come here as its click too.
    private static let noFiles = """
    for (const type of ["click", "DOMActivate"]) addEventListener(type, (event) => {
      const [target] = event.composedPath();
      if (target instanceof HTMLInputElement && target.type === "file") event.preventDefault();
    }, true);
    """
    /// The ways to open one that no listener hears, in the page's own world: `showPicker`, and a click on a field that was
    /// never put in the page.
    private static let noPicker = """
    (() => {
      const { click } = HTMLElement.prototype, { apply } = Reflect;
      Object.defineProperty(HTMLInputElement.prototype, "showPicker", { value() {}, writable: false, configurable: false });
      Object.defineProperty(HTMLElement.prototype, "click", { value() { if (this.isConnected) apply(click, this, []); }, writable: false, configurable: false });
    })()
    """

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // Not the spare's empty page, when it's still on its way.
        let own = opening && action.targetFrame?.isMainFrame == true && action.request.url?.scheme == "drawing"
        if own { opening = false }
        decisionHandler(own ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        drop()
        // iOS took its memory: it loads again when it's near. One that keeps dying in front of the user has failed.
        guard UIApplication.shared.applicationState == .active else { return }
        deaths += 1
        if deaths > 2 { onSilent() }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }

    @available(iOS 18.4, *)
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) { completionHandler(nil) }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }

    func webView(_ webView: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }

    /// WebKit moves the page to a field it covers with the keyboard; the thread does that here.
    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if scrollView.contentOffset != .zero { scrollView.contentOffset = .zero }
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { nil }
}
