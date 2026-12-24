import ExpoModulesCore
import WebKit

/// Which pages are alive: those on screen and the nearest to it, few at once, or iOS ends the app over their memory.
enum Pages {
    private static let few = 3
    private static let most = 6
    private static let views = NSHashTable<DrawingView>.weakObjects()
    private static var timer: Timer?

    static func add(_ view: DrawingView) {
        views.add(view)
        DrawingView.build()
        guard timer == nil else { return }
        let next = Timer(timeInterval: 0.2, repeats: true) { _ in settle() }
        // Also while the thread scrolls.
        RunLoop.main.add(next, forMode: .common)
        timer = next
    }

    private static func settle() {
        let shown = views.allObjects.filter { $0.window != nil }
        if shown.isEmpty {
            timer?.invalidate()
            timer = nil
            return
        }
        guard UIApplication.shared.applicationState != .background else { return }
        // Those to be seen come before the ones waiting beside them, and a sheet's before what it covers.
        let near = shown.map { (view: $0, away: $0.away, rank: ($0.shown ? 0 : 1, -$0.sheets, $0.away.middle)) }.filter { $0.away.gap <= ($0.view.alive ? 1.5 : 1) }.sorted { $0.rank < $1.rank }
        let keep = near.enumerated().filter { $0.offset < few || ($0.offset < most && $0.element.away.gap == 0) }.map(\.element.view)
        // The far ones go first, so no more than these are ever alive.
        for view in shown where !keep.contains(view) { view.drop() }
        for view in keep { view.load() }
    }
}

/// One page an agent drew. It has no network, no store, no other page to go to and no file to open; what it says comes
/// from a script in a world of its own, which the page can't reach. JS checks every word of it (app/shared/draw.ts). A
/// mockup's `design` may load over https, from no address of this phone or its network (app/shared/design.ts).
final class DrawingView: ExpoView, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply, UIScrollViewDelegate {
    let onSaid = EventDispatcher()
    let onField = EventDispatcher()
    let onSide = EventDispatcher()
    let onSilent = EventDispatcher()
    var page = ""
    var kept = ""
    /// A mockup design's address after its `#` (app/shared/design.ts): empty for a drawing.
    var design = ""
    /// Not one that only waits, out of sight, beside the one shown.
    var shown = true

    private var web: WKWebView?
    private var wide: NSKeyValueObservation?
    /// The one load that is the app's own hasn't started yet.
    private var opening = false
    private var outbox: [String] = []
    private var waiting: ((Any?, String?) -> Void)?
    private var silence: Timer?
    private var deaths = 0

    private static let world = WKContentWorld.world(name: "brigadier")
    private static let store = WKWebsiteDataStore.nonPersistent()
    /// Stops every address on a network: a hint such as `preconnect` reaches one past any content policy.
    private static var wall: WKContentRuleList?
    /// A design's: all but https, and https to an address of this phone, its network or a name only that network knows.
    /// shortcut: a public name that leads to such an address gets through, resolve names here if one ever matters.
    private static var designWall: WKContentRuleList?
    private static let near = ["0", "10", "127", "169[.]254", "172[.]1[6-9]", "172[.]2[0-9]", "172[.]3[01]", "192[.]168", "100[.]6[4-9]", "100[.][7-9][0-9]", "100[.]1[01][0-9]", "100[.]12[0-7]"].map { "\($0)[.][0-9.]+[:/]" }
        + ["[[]", "[^/.:@]+[.]?[:/]"] + ["local", "localhost", "internal", "lan", "home[.]arpa"].map { "[^/]*[.]\($0)[.]?[:/]" }

    static func build() {
        guard wall == nil else { return }
        compile("drawing", ["^https?:", "^wss?:", "^ftps?:"]) { wall = $0 }
        compile("design", ["^http:", "^wss?:", "^ftps?:"] + near.map { "^https://([^/]*@)?\($0)" }) { designWall = $0 }
    }

    private static func compile(_ name: String, _ stopped: [String], done: @escaping (WKContentRuleList?) -> Void) {
        let rules = stopped.map { "{\"trigger\":{\"url-filter\":\"\($0)\"},\"action\":{\"type\":\"block\"}}" }
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: name, encodedContentRuleList: "[\(rules.joined(separator: ","))]") { list, error in
            if let error { NSLog("drawing: %@", String(describing: error)) }
            done(list)
        }
    }

    var alive: Bool { web != nil }

    /// In screen heights: how far it is off the screen, and its middle from the screen's.
    var away: (gap: CGFloat, middle: CGFloat) {
        guard let window, window.bounds.height > 0 else { return (.infinity, .infinity) }
        let at = convert(bounds, to: window)
        let high = window.bounds.height
        return (max(0, -at.maxY, at.minY - high) / high, abs(at.midY - high / 2) / high)
    }

    /// How many sheets up it is: 0 in the thread.
    var sheets: Int {
        var (depth, found) = (0, 0)
        var up = window?.rootViewController?.presentedViewController
        while let sheet = up {
            depth += 1
            if isDescendant(of: sheet.view) { found = depth }
            up = sheet.presentedViewController
        }
        return found
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        // Its web view holds this view, so one off the window lets go of it here.
        if window == nil { drop() } else { Pages.add(self) }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        web?.frame = bounds
    }

    func drop() {
        guard let web else { return }
        self.web = nil
        wide = nil
        if web.scrollView.isScrollEnabled { onSide(["x": 0, "width": 0]) }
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
        let isDesign = !design.isEmpty
        guard web == nil, let wall = isDesign ? Self.designWall : Self.wall, !page.isEmpty, bounds.width > 0 else { return }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = Self.store
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = isDesign ? .audio : .all
        // Takes away WebRTC, which no content policy stops from reaching the network. It takes web fonts, WebGL and fast
        // scripts too, so a design loses WebRTC alone. Never set to false: iOS ends an app that isn't a browser for it.
        if !isDesign { config.defaultWebpagePreferences.isLockdownModeEnabled = true }
        let scripts = config.userContentController
        scripts.add(wall)
        scripts.addScriptMessageHandler(self, contentWorld: Self.world, name: "app")
        if isDesign { scripts.addUserScript(WKUserScript(source: Self.designSide, injectionTime: .atDocumentStart, forMainFrameOnly: false)) }
        scripts.addUserScript(WKUserScript(source: Self.bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: Self.world))
        if #unavailable(iOS 18.4) {
            scripts.addUserScript(WKUserScript(source: Self.noFiles, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: Self.world))
            scripts.addUserScript(WKUserScript(source: Self.noPicker, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        // The kit reads its state from the window's name as it starts.
        if let name = try? JSONEncoder().encode(kept) {
            scripts.addUserScript(WKUserScript(source: "window.name=\(String(decoding: name, as: UTF8.self))", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        let web = WKWebView(frame: bounds, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsLinkPreview = false
        if isDesign {
            // Its picture shows under it till it's ready.
            web.alpha = 0
        } else {
            web.isOpaque = false
            web.backgroundColor = .clear
            web.scrollView.backgroundColor = .clear
        }
        web.scrollView.contentInsetAdjustmentBehavior = .never
        // The thread scrolls, never the page: a drag up or down over it is the thread's. A design made only for wider
        // screens goes sideways.
        web.scrollView.isScrollEnabled = false
        if isDesign {
            web.scrollView.isDirectionalLockEnabled = true
            web.scrollView.showsVerticalScrollIndicator = false
            wide = web.scrollView.observe(\.contentSize) { [weak self] scroll, _ in
                guard let self else { return }
                let width = scroll.contentSize.width
                let goes = width > self.bounds.width + 1
                guard goes || scroll.isScrollEnabled else { return }
                scroll.isScrollEnabled = goes
                self.onSide(["x": goes ? max(0, scroll.contentOffset.x) : 0, "width": goes ? width : 0])
            }
        }
        web.scrollView.scrollsToTop = false
        web.scrollView.delegate = self
        addSubview(web)
        self.web = web
        opening = true
        listen()
        // An address of its own that leads nowhere: with none, WebKit hides what the page's errors say.
        web.loadHTMLString(page, baseURL: URL(string: "drawing://\(UUID().uuidString)/\(isDesign ? "#\(design)" : "")"))
    }

    /// The page has 10 seconds to say it started, a design 30, as it loads from the web; an app that isn't in front gives
    /// it them again.
    private func listen() {
        silence?.invalidate()
        silence = Timer.scheduledTimer(withTimeInterval: design.isEmpty ? 10 : 30, repeats: false) { [weak self] _ in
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
                // Once it has painted: shown sooner, it covers its picture with a blank page.
                if let web, web.alpha == 0 { web.takeSnapshot(with: nil) { _, _ in web.alpha = 1 } }
            }
            if let state = body["state"] as? String, state.utf8.count <= (design.isEmpty ? 16 : 512) * 1024 { kept = state }
            onSaid(["said": said])
        } else if let top = body["top"] as? Double, let height = body["height"] as? Double {
            onField(["top": top, "height": height])
        }
    }

    /// In a world of its own, before the page's scripts. The page's words go up as they are, but `ask` only for a real
    /// press, once each, as a design's `link`: a press VoiceOver makes has no pointer, so the browser's own word on it counts too.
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
      const FROM_DESIGN = ["ready", "size", "at", "error", "state", "link"];
      addEventListener("message", ({ source, data }) => {
        const own = data?.brigadier === 1 ? FROM_PAGE : data?.mockup === 1 ? FROM_DESIGN : [];
        if (source !== window || !own.includes(data.type) || ((data.type === "ask" || data.type === "link") && !pressed())) return;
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

    /// In a design's own world: how its helper reaches the bridge, and no WebRTC.
    private static let designSide = """
    for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) delete window[name];
    if (window === top) Object.defineProperty(window, "ReactNativeWebView", { value: Object.freeze({ postMessage: (text) => window.postMessage(JSON.parse(text), "*") }) });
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
        let own = opening && action.targetFrame?.isMainFrame == true
        if own { opening = false }
        // A link to a place in the design itself.
        let bare = { (url: URL?) in url?.absoluteString.components(separatedBy: "#").first }
        let within = !design.isEmpty && action.targetFrame?.isMainFrame == true && action.navigationType != .reload && action.request.url?.fragment != nil && bare(action.request.url) == bare(webView.url)
        decisionHandler(own || within ? .allow : .cancel)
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
        let x = scrollView.isScrollEnabled ? scrollView.contentOffset.x : 0
        if scrollView.contentOffset != CGPoint(x: x, y: 0) { scrollView.contentOffset = CGPoint(x: x, y: 0) }
        if scrollView.isScrollEnabled { onSide(["x": max(0, x), "width": scrollView.contentSize.width]) }
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { nil }
}
