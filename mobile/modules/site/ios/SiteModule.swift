import AVFoundation
import ExpoModulesCore
import Network
import WebKit

/// The site preview's native side [D16]: the loopback proxy's connections as events for JS to carry,
/// and the phone's browser page, whose local pages go through it (iOS 17: WKWebsiteDataStore.proxyConfigurations).
public class SiteModule: Module {
    public func definition() -> ModuleDefinition {
        Name("Site")
        Events("open", "data", "close")

        OnCreate {
            Proxy.shared.emit = { [weak self] name, body in self?.sendEvent(name, body) }
            Proxy.shared.onPort = { port in
                DispatchQueue.main.async { if #available(iOS 17.0, *) { Stores.point(port) } }
            }
        }

        Function("supported") { () -> Bool in
            if #available(iOS 17.0, *) { return true }
            return false
        }
        Function("deliver") { (cid: Int, b64: String, packed: Bool) in Proxy.shared.deliver(cid, b64, packed) }
        Function("end") { (cid: Int) in Proxy.shared.end(cid) }

        View(SiteView.self) {
            Events("onPage", "onLocal")
            Prop("session") { (view: SiteView, session: String) in view.session = session }
            Prop("url") { (view: SiteView, url: String) in view.url = url }
            Prop("desktop") { (view: SiteView, desktop: Bool) in view.desktop = desktop }
            Prop("html") { (view: SiteView, html: String) in view.html = html }
            AsyncFunction("reload") { (view: SiteView) in view.web?.reload() }
            AsyncFunction("back") { (view: SiteView) in view.web?.goBack() }
            AsyncFunction("forward") { (view: SiteView) in view.web?.goForward() }
            AsyncFunction("stop") { (view: SiteView) in view.web?.stopLoading() }
            AsyncFunction("fit") { (view: SiteView) in view.fit(animated: true) }
            AsyncFunction("go") { (view: SiteView, url: String) in
                guard let to = URL(string: url) else { return }
                view.allow(to)
                view.web?.load(URLRequest(url: to))
            }
        }
    }
}

/// One in-memory store per session, kept while the app runs: two sessions' sites on the same port
/// never share cookies, cache or service workers. In memory, since a disk store kept an old
/// launch's proxy port on devices. Main thread only.
@available(iOS 17.0, *)
enum Stores {
    private static var all: [String: WKWebsiteDataStore] = [:]
    private static var order: [String] = []
    private static var port: UInt16 = 0

    static func of(_ session: String) -> WKWebsiteDataStore {
        if let store = all[session] { return store }
        let store = WKWebsiteDataStore.nonPersistent()
        all[session] = store
        order.append(session)
        while order.count > 16 {
            let old = order.removeFirst()
            all.removeValue(forKey: old)
        }
        aim(store)
        return store
    }

    /// The listener's port, again after iOS took its socket: each store goes through it.
    static func point(_ to: UInt16) {
        port = to
        all.values.forEach(aim)
    }

    private static func aim(_ store: WKWebsiteDataStore) {
        guard let at = NWEndpoint.Port(rawValue: port), port != 0 else { return }
        var proxy = ProxyConfiguration(socksv5Proxy: .hostPort(host: "127.0.0.1", port: at))
        proxy.matchDomains = [Proxy.host]
        proxy.allowFailover = false
        proxy.applyCredential(username: Proxy.shared.user, password: Proxy.shared.password)
        store.proxyConfigurations = [proxy]
    }
}

/// A page of the phone's browser [phone D67, D69]: any web address loads straight from the internet; one
/// on the computer goes through the proxy as the stand-in host, on a port JS loaded once the computer
/// granted it (`url`, `go`). Every other way to a local host is stopped and told to JS (`onLocal`), which
/// asks for its grant, then loads it. The computer still checks each connection's port: this only routes
/// the asking. Before iOS 17 there is no proxy: web addresses only.
class SiteView: ExpoView, WKNavigationDelegate, WKUIDelegate {
    let onPage = EventDispatcher()
    let onLocal = EventDispatcher()
    var session = "" { didSet { scheduleLoad() } }
    var url = "" { didSet { scheduleLoad() } }
    /// A mockup's page as the Mac's frame lays it out, 1280 wide, shrunk to fit and pinch-zoomed [phone-polish D139].
    var desktop = false {
        didSet {
            guard desktop != oldValue, let web else { return }
            if desktop {
                web.configuration.userContentController.addUserScript(Self.wide)
                web.evaluateJavaScript(Self.wide.source, completionHandler: nil)
            }
        }
    }
    /// A one-file mockup page, shown as the Mac's `mockup://` does: Brigadier's CSP, no network, no way out [mockup-rebuild D14].
    var html = "" { didSet { scheduleLoad() } }
    private var granted = Set<Int>()
    private(set) var web: WKWebView?
    private var loaded = ""
    private var pendingLoad = false
    /// The width a desktop page was last fitted to: a rotation fits it again.
    private var fitted: CGFloat = 0

    /// Coalesces React prop updates (session, url, html, desktop) onto the next main tick so `desktop` is always set before WKWebView creation.
    private func scheduleLoad() {
        guard !pendingLoad else { return }
        pendingLoad = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.pendingLoad = false
            self.load()
        }
    }

    private func load() {
        if !html.isEmpty { return show() }
        guard !session.isEmpty, URL(string: url) != nil else { return }
        guard #available(iOS 17.0, *) else { return show() }
        Proxy.shared.start { port in
            DispatchQueue.main.async {
                Stores.point(port)
                self.show()
            }
        }
    }

    private func show() {
        Self.ensurePlaybackAudio()
        if web == nil {
            let config = WKWebViewConfiguration()
            if #available(iOS 17.0, *), html.isEmpty { config.websiteDataStore = Stores.of(session) } else { config.websiteDataStore = .nonPersistent() }
            config.allowsInlineMediaPlayback = true
            config.mediaTypesRequiringUserActionForPlayback = []
            if desktop { config.userContentController.addUserScript(Self.wide) }
            let web = WKWebView(frame: bounds, configuration: config)
            web.navigationDelegate = self
            web.uiDelegate = self
            web.allowsBackForwardNavigationGestures = true
            #if DEBUG
            web.isInspectable = true
            #endif
            addSubview(web)
            self.web = web
        }
        if !html.isEmpty {
            if loaded != html { loaded = html; web?.loadHTMLString(Self.sealed(html), baseURL: nil) }
            return
        }
        if loaded != url, let to = URL(string: url) {
            loaded = url
            allow(to)
            web?.load(URLRequest(url: to))
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        web?.frame = bounds
        if desktop, bounds.width > 0, bounds.width != fitted { fit(animated: false) }
    }

    /// A desktop page fits the view's width, zooms in to 4x that (at least 2x its own size), and comes back here.
    /// A plain page goes back to its smallest zoom.
    func fit(animated: Bool) {
        guard let web else { return }
        let scroll = web.scrollView
        guard desktop, bounds.width > 0 else { return scroll.setZoomScale(scroll.minimumZoomScale, animated: animated) }
        fitted = bounds.width
        let least = min(1, bounds.width / 1280)
        let most = max(least * 4, 2)
        let script = "(function(){var d=document,m=d.querySelector('meta[name=viewport]');if(!m){m=d.createElement('meta');m.name='viewport';(d.head||d.documentElement).appendChild(m)}m.content='width=1280,initial-scale=\(least),minimum-scale=\(least),maximum-scale=\(most),user-scalable=yes'})()"
        web.evaluateJavaScript(script) { _, _ in
            // WebKit takes the new limits on its next layout; then the zoom goes back to the fitted width.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { scroll.setZoomScale(least, animated: animated) }
        }
    }

    private func report(_ error: Error?) {
        guard let web else { return }
        var page: [String: Any] = ["url": web.url?.absoluteString ?? "", "title": web.title ?? "", "back": web.canGoBack, "forward": web.canGoForward, "loading": web.isLoading]
        if let error, (error as NSError).code != NSURLErrorCancelled { page["error"] = error.localizedDescription }
        onPage(page)
    }

    /// The page's viewport as the Mac's frame: 1280 wide, whatever it asks for.
    static let wide = WKUserScript(source: "(function(){var d=document,m=d.querySelector('meta[name=viewport]');if(!m){m=d.createElement('meta');m.name='viewport';(d.head||d.documentElement).appendChild(m)}m.content='width=1280'})()", injectionTime: .atDocumentEnd, forMainFrameOnly: true)

    /// Ensures WebKit <audio>, <video>, and Web Audio play through iPhone speakers even if the mute switch is on or after dictation.
    private static func ensurePlaybackAudio() {
        let session = AVAudioSession.sharedInstance()
        do {
            if session.category != .playback {
                try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            }
            try session.setActive(true)
        } catch {}
    }

    /// The Mac's CSP for a one-file page (main/browser/mockupCheck.ts), first in its head.
    static func sealed(_ html: String) -> String {
        let csp = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'\">"
        guard let head = html.range(of: "<head[^>]*>", options: [.regularExpression, .caseInsensitive]) else { return csp + html }
        var page = html
        page.insert(contentsOf: csp, at: head.upperBound)
        return page
    }

    /// A page on the stand-in host JS loads: the computer granted its port.
    func allow(_ to: URL) {
        if to.host?.lowercased() == Proxy.host { granted.insert(to.port ?? 80) }
    }

    /// Loopback names, as the desktop's `localUrl` (app/ui/src/browser/links.ts) has them.
    static func local(_ host: String) -> Bool {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        let v4 = parts.count == 4 && parts[0] == "127" && parts.allSatisfy { UInt8($0) != nil }
        return v4 || host == "localhost" || host.hasSuffix(".localhost") || host == "::1" || host == "[::1]" || host == "0.0.0.0"
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let to = action.request.url, let scheme = to.scheme?.lowercased() else { return decisionHandler(.allow) }
        // A one-file page goes nowhere: no link, form or new window leaves it.
        if !html.isEmpty { return decisionHandler(["about", "data", "blob"].contains(scheme) ? .allow : .cancel) }
        let main = action.targetFrame?.isMainFrame ?? true
        // mailto:, tel: and an app's own links go to iOS, as Safari sends them.
        guard ["http", "https", "about", "blob", "data"].contains(scheme) else {
            decisionHandler(.cancel)
            if main { UIApplication.shared.open(to) }
            return
        }
        let host = to.host?.lowercased() ?? ""
        let port = to.port ?? (scheme == "https" ? 443 : 80)
        let stand = host == Proxy.host
        guard stand || Self.local(host) else { return decisionHandler(.allow) }
        if stand && scheme == "http" && granted.contains(port) { return decisionHandler(.allow) }
        decisionHandler(.cancel)
        guard main else { return }
        var named = URLComponents(url: to, resolvingAgainstBaseURL: false)
        if stand { named?.host = "localhost" }
        onLocal(["url": named?.url?.absoluteString ?? to.absoluteString, "port": port])
    }

    /// A link that opens a new window (`target=_blank`) opens here, as the phone has one page.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if action.targetFrame == nil, html.isEmpty { webView.load(action.request) }
        return nil
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { report(nil) }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if desktop { fit(animated: false) }
        report(nil)
    }
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { report(nil) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { report(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { report(error) }
}
