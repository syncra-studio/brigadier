import ExpoModulesCore
import WebKit

/// Which pages are alive: those on screen and the nearest to it, few at once, or iOS ends the app over their memory.
enum Pages {
    private static let few = 3
    private static let most = 6
    /// Designs with no place on screen now, whole as the user left them, oldest first: two rounds of three.
    private static let parkedMost = 6
    private static var parked: [DrawingPage] = []
    /// What the user did in each design's page, for when that had to end and loads again: by its `share`, so one drawn
    /// again since, at another address, gets none of it.
    static var did: [String: String] = [:]
    private typealias Picture = (share: String, whole: Bool, width: CGFloat, jpeg: Data)
    /// How each last looked, till it has loaded again: the newest few.
    private static var pictures: [Picture] = []
    private static let places = NSHashTable<DrawingView>.weakObjects()
    private static var timer: Timer?
    /// An empty one, already started, for the next page: WebKit takes a second or more to start one. It counts as alive.
    private static var spare: WKWebView?

    static func take() -> WKWebView? {
        defer { spare = nil }
        return spare ?? DrawingPage.sealed()
    }

    static func warm() {
        guard spare == nil, let web = DrawingPage.sealed() else { return }
        // Behind all of the app: its first moment on screen takes a while too.
        web.frame.size = CGSize(width: 1, height: 1)
        UIApplication.shared.connectedScenes.lazy.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.insertSubview(web, at: 0)
        // As wide as the phone, as a page is: else that page may read its height at this one's scale, and tell one too tall.
        web.loadHTMLString("<meta name=viewport content='width=device-width,initial-scale=1'>", baseURL: nil)
        spare = web
    }

    static func cool() {
        spare?.removeFromSuperview()
        spare = nil
    }

    /// Keeps a page that has opened for the next place of its design; any other ends.
    static func park(_ page: DrawingPage) {
        guard page.opened, !page.share.isEmpty else { return page.end() }
        page.host = nil
        page.removeFromSuperview()
        parked.append(page)
    }

    /// Once those that only moved have their next place.
    private static func trim() {
        while parked.count > parkedMost { parked.removeFirst().end() }
    }

    static func parked(_ share: String) -> DrawingPage? {
        guard !share.isEmpty, let at = parked.firstIndex(where: { $0.share == share }) else { return nil }
        return parked.remove(at: at)
    }

    static func keep(_ jpeg: Data, of share: String, whole: Bool, width: CGFloat) {
        pictures.removeAll { $0.share == share && $0.whole == whole }
        pictures.append((share, whole, width, jpeg))
        if pictures.count > 24 { pictures.removeFirst() }
    }

    /// `width`: a played one's. At another it would show the page laid out in another way.
    static func picture(_ share: String, whole: Bool, width: CGFloat) -> UIImage? {
        pictures.first { $0.share == share && $0.whole == whole && $0.width == width }.flatMap { UIImage(data: $0.jpeg) }
    }

    static func forget(_ page: DrawingPage) { parked.removeAll { $0 === page } }

    static func clear() {
        parked.forEach { $0.end() }
        parked = []
    }

    static func add(_ view: DrawingView) {
        places.add(view)
        DrawingPage.build()
        soon()
        guard timer == nil else { return }
        let next = Timer(timeInterval: 0.2, repeats: true) { _ in settle() }
        // Also while the thread scrolls.
        RunLoop.main.add(next, forMode: .common)
        timer = next
    }

    /// Not at the next tick, nor now: a view has its size once this pass is done.
    static func soon() { DispatchQueue.main.async { settle() } }

    static func settle() {
        let shown = places.allObjects.filter { $0.window != nil }
        // First, or the next place of its design would load it anew.
        for view in places.allObjects where view.window == nil { view.leave() }
        if shown.isEmpty {
            timer?.invalidate()
            timer = nil
            trim()
            return warm()
        }
        guard UIApplication.shared.applicationState != .background else { return }
        // Those to be seen come before the ones waiting beside them, and a sheet's before what it covers.
        let near = shown.map { (view: $0, away: $0.away, rank: ($0.shown ? 0 : 1, -$0.sheets, $0.away.gap, $0.away.middle)) }.filter { $0.away.gap <= ($0.view.alive ? 1.5 : 1) }.sorted { $0.rank < $1.rank }
        // A design in several places has one page, in the first of them.
        var had = Set<String>()
        let first = near.filter { $0.view.share.isEmpty || had.insert($0.view.share).inserted }
        let keep = first.enumerated().filter { $0.offset < few || ($0.offset < most && $0.element.away.gap == 0) }.map(\.element.view)
        // The far ones go first, so no more than these are ever alive.
        for view in shown where !keep.contains(view) { view.leave() }
        for view in keep { view.load() }
        trim()
        // One played covers all the rest.
        let played = keep.contains { $0.whole && $0.shown }
        for view in keep {
            view.rest(!view.seen || (played && !view.whole))
            view.sharpen()
            view.paint()
        }
        // Once those have started, or it would slow them.
        if keep.count == most { cool() } else if !keep.contains(where: \.starting) { warm() }
    }
}

/// A place for a page in the app. The page itself (`DrawingPage`) can move on to another place of the same design.
final class DrawingView: ExpoView {
    let onSaid = EventDispatcher()
    let onField = EventDispatcher()
    let onView = EventDispatcher()
    let onSpot = EventDispatcher()
    let onPull = EventDispatcher()
    let onPainted = EventDispatcher()
    let onSilent = EventDispatcher()
    var page = ""
    var kept = ""
    /// A mockup design's address after its `#` (app/shared/design.ts): empty for a drawing.
    var design = ""
    /// The places of one design have the same: they share its page. Empty for a drawing, which ends with its place.
    var share = ""
    /// Not one that only waits, out of sight, beside the one shown.
    var shown = true {
        didSet {
            guard shown != oldValue else { return }
            told = false
            Pages.soon()
        }
    }
    /// Played: it has the whole screen, and scrolls in itself.
    var whole = false
    /// Played: a tap is a comment's, not the page's. It still scrolls and zooms.
    var commenting = false { didSet { inner?.fit() } }

    private var inner: DrawingPage? { didSet { told = false } }
    /// It has said that its page painted here.
    private var told = false
    /// How its page looked as it left or fell asleep, till it's back.
    private var still: UIView?
    private var deaths = 0
    /// How large the canvas around it shows it, and as the page is drawn: at its own size it's blurry shown larger, and shown smaller takes memory for nothing.
    private var (shows, sharp): (CGFloat, CGFloat) = (1, 1)

    var alive: Bool { inner != nil }
    var starting: Bool { inner?.starting ?? true }

    /// In screens, down or sideways: how far it is off the screen, and its middle from the screen's.
    var away: (gap: CGFloat, middle: CGFloat) {
        guard let window, window.bounds.height > 0 else { return (.infinity, .infinity) }
        let at = convert(bounds, to: window)
        let (wide, high) = (window.bounds.width, window.bounds.height)
        return (max(0, -at.maxY / high, at.minY / high - 1, -at.maxX / wide, at.minX / wide - 1), max(abs(at.midY / high - 0.5), abs(at.midX / wide - 0.5)))
    }

    /// Only a design's: a drawing isn't on the canvas, and one played has its place's size.
    private var scale: CGFloat {
        guard let window, !whole, !share.isEmpty, bounds.width > 0 else { return 1 }
        return min(4, max(0.25, convert(bounds, to: window).width / bounds.width))
    }

    private func lay(_ page: DrawingPage) {
        page.transform = .identity
        page.frame = CGRect(x: 0, y: 0, width: bounds.width * sharp, height: bounds.height * sharp)
        page.transform = CGAffineTransform(scaleX: 1 / sharp, y: 1 / sharp)
        page.center = CGPoint(x: bounds.midX, y: bounds.midY)
    }

    /// Drawn anew at the size it's shown, once that rests: behind how it looked, till it has painted.
    func sharpen() {
        let now = scale
        defer { shows = now }
        guard now == shows, abs(now / sharp - 1) > 0.02, let inner, inner.opened, !inner.starting, inner.superview != nil else { return }
        freeze()
        sharp = now
        lay(inner)
        wake()
    }

    /// Whether any of it shows: not scrolled out of a list or off the screen.
    var seen: Bool {
        var (at, view): (CGRect, UIView) = (bounds, self)
        while let up = view.superview {
            at = view.convert(at, to: up)
            if up.clipsToBounds || up is UIWindow { at = at.intersection(up.bounds) }
            if at.isEmpty { return false }
            view = up
        }
        return true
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

    /// The last moment its page is still drawn: the next place shows this till the page has painted there.
    override func willMove(toWindow newWindow: UIWindow?) {
        super.willMove(toWindow: newWindow)
        guard newWindow == nil, window != nil, let inner, inner.opened, inner.superview != nil, !whole, seen else { return }
        inner.left = inner.snapshotView(afterScreenUpdates: false)
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { return Pages.add(self) }
        // Not at once: it may only be moved, as a screen does with it when it has slid in. Held till then, for its page to go on.
        DispatchQueue.main.async {
            Pages.settle()
            _ = self
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        // In this same pass, so one that's back never shows without its page.
        if inner == nil, shown, window != nil, bounds.width > 0, let back = Pages.parked(share) { put(back) }
        if let inner { lay(inner) }
        recall()
    }

    /// How its page looked before that ended, till it has loaded again.
    private func recall() {
        guard still == nil, inner?.opened != true, window != nil, let last = Pages.picture(share, whole: whole, width: whole ? bounds.width : 0) else { return }
        let picture = UIImageView(image: last)
        picture.frame = CGRect(x: 0, y: 0, width: bounds.width, height: bounds.width * last.size.height / last.size.width)
        still = picture
        addSubview(picture)
    }

    func load() {
        guard inner == nil, bounds.width > 0 else { return }
        if let back = Pages.parked(share) { return put(back) }
        guard !page.isEmpty, let new = DrawingPage(self) else { return }
        inner = new
        sharp = scale
        lay(new)
        insertSubview(new, at: 0)
    }

    private func put(_ back: DrawingPage) {
        inner = back
        kept = back.kept
        sharp = scale
        lay(back)
        insertSubview(back, at: 0)
        if still == nil, !whole, let left = back.left {
            left.frame = bounds
            still = left
            addSubview(left)
        }
        back.left = nil
        back.move(to: self)
        wake()
    }

    /// Back in the window WebKit takes a few frames to paint it: how it looked stays over it till then.
    private func wake() {
        guard still != nil, let inner else { return }
        inner.painted { [weak self, weak inner] in if let self, self.inner === inner { self.awake() } }
    }

    /// Its page goes on to the next place of its design, or ends.
    func leave() {
        guard let inner else { return }
        if window != nil, !share.isEmpty, inner.opened, seen { freeze() }
        self.inner = nil
        Pages.park(inner)
    }

    /// Off the window WebKit tells a page it's hidden, which stops its animations.
    func rest(_ on: Bool) {
        guard let inner, !share.isEmpty, inner.opened, !inner.starting, on == (inner.superview != nil) else { return }
        if on {
            freeze()
            inner.removeFromSuperview()
        } else {
            sharp = scale
            lay(inner)
            insertSubview(inner, at: 0)
            wake()
        }
    }

    private func freeze() {
        guard let inner, inner.superview != nil, let now = inner.snapshotView(afterScreenUpdates: false) else { return }
        still?.removeFromSuperview()
        now.frame = bounds
        still = now
        addSubview(now)
    }

    /// Played, it says when its page has painted, each time it comes to be the one shown.
    func paint() {
        guard whole, shown, !told, seen, let inner, inner.opened, inner.superview != nil else { return }
        told = true
        inner.painted { [weak self, weak inner] in if let self, self.shown, self.inner === inner { self.onPainted() } }
    }

    /// Its page has painted.
    func awake() {
        still?.removeFromSuperview()
        still = nil
    }

    /// iOS took its memory: it loads again when it's near. One that keeps dying in front of the user has failed.
    func died() {
        inner = nil
        recall()
        guard UIApplication.shared.applicationState == .active else { return }
        deaths += 1
        if deaths > 2 { onSilent() }
    }

    func tell(_ message: String) { inner?.tell(message) }
}

/// One page an agent drew. It has no network, no store, no other page to go to and no file to open; what it says comes
/// from a script in a world of its own, which the page can't reach. JS checks every word of it (app/shared/draw.ts). A
/// mockup's `design` may load over https, from no address of this phone or its network (app/shared/design.ts).
final class DrawingPage: UIView, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply, UIScrollViewDelegate, UIGestureRecognizerDelegate {
    /// None while it's parked.
    weak var host: DrawingView?
    let share: String
    private(set) var kept: String
    private let design: String
    private var whole = false
    /// The last of each kind it said that its next place has to hear.
    private var last: [String: String] = [:]
    /// How it looked as it was parked.
    var left: UIView?
    private var failed = false
    private var pulls = false

    private var web: WKWebView?
    private lazy var spot = UITapGestureRecognizer(target: self, action: #selector(tapped))
    /// For a page that keeps two fingers from the web view: a user zooms any of them.
    private lazy var pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinched))
    private var pinching: (spot: CGPoint, zoom: CGFloat)?
    /// The one load that is the app's own hasn't started yet.
    private var opening = false
    private var outbox: [String] = []
    private var waiting: ((Any?, String?) -> Void)?
    private var silence: Timer?
    private var calm: Timer?
    private var ready = Date.distantFuture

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
        NotificationCenter.default.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main) { _ in Pages.clear() }
        compile("drawing", ["^https?:", "^wss?:", "^ftps?:"]) {
            wall = $0
            Pages.settle()
        }
        compile("design", ["^http:", "^wss?:", "^ftps?:"] + near.map { "^https://([^/]*@)?\($0)" }) { designWall = $0 }
    }

    private static func compile(_ name: String, _ stopped: [String], done: @escaping (WKContentRuleList?) -> Void) {
        let rules = stopped.map { "{\"trigger\":{\"url-filter\":\"\($0)\"},\"action\":{\"type\":\"block\"}}" }
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: name, encodedContentRuleList: "[\(rules.joined(separator: ","))]") { list, error in
            if let error { NSLog("drawing: %@", String(describing: error)) }
            done(list)
        }
    }

    /// A web view with all that seals a page, and none in it yet.
    static func sealed(design: Bool = false) -> WKWebView? {
        guard let wall = design ? Self.designWall : Self.wall else { return nil }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
        // The user zooms a phone's design too, whose viewport is fixed so a field typed in doesn't zoom it.
        config.ignoresViewportScaleLimits = design
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = design ? .audio : .all
        // Takes away WebRTC, which no content policy stops from reaching the network. It takes web fonts, WebGL and fast
        // scripts too, so a design loses WebRTC alone. Never set to false: iOS ends an app that isn't a browser for it.
        if !design { config.defaultWebpagePreferences.isLockdownModeEnabled = true }
        config.userContentController.add(wall)
        return WKWebView(frame: .zero, configuration: config)
    }

    /// Till a second after it says it's ready: it's still drawing itself.
    var starting: Bool { ready.timeIntervalSinceNow > -1 }
    /// Works, so it's worth keeping.
    var opened: Bool { ready != .distantFuture && !failed }

    override func layoutSubviews() {
        super.layoutSubviews()
        web?.frame = bounds
    }

    /// A height it told in another place isn't told again: said here too, once the page has had time to tell a new one.
    override func didMoveToWindow() {
        super.didMoveToWindow()
        reach()
        guard window != nil else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
            guard let self, self.window != nil, let said = self.last["size"] else { return }
            self.host?.onSaid(["said": said])
        }
    }

    func end() {
        guard let web else { return }
        self.web = nil
        silence?.invalidate()
        calm?.invalidate()
        web.navigationDelegate = nil
        web.uiDelegate = nil
        web.scrollView.delegate = nil
        web.configuration.userContentController.removeAllUserScripts()
        web.configuration.userContentController.removeAllScriptMessageHandlers()
        removeFromSuperview()
        waiting?(nil, "gone")
        waiting = nil
        outbox = []
    }

    func painted(_ then: @escaping () -> Void) { web?.takeSnapshot(with: nil) { _, _ in then() } }

    /// Keeps how it looks, once it has been left alone for a moment.
    private func picture() {
        guard !share.isEmpty else { return }
        calm?.invalidate()
        calm = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: false) { [weak self] _ in
            guard let self, let web = self.web, self.window != nil, self.opened else { return }
            let (share, whole, width) = (self.share, self.whole, self.bounds.width)
            let how = WKSnapshotConfiguration()
            // A very tall one less sharp: whole, its picture would take more memory than the page.
            let screens = self.bounds.height / (2 * UIScreen.main.bounds.height)
            if screens > 1 { how.snapshotWidth = NSNumber(value: Double(width / screens.squareRoot())) }
            web.takeSnapshot(with: how) { image, _ in
                DispatchQueue.global(qos: .utility).async {
                    guard let jpeg = image?.jpegData(compressionQuality: 0.85) else { return }
                    DispatchQueue.main.async { Pages.keep(jpeg, of: share, whole: whole, width: whole ? width : 0) }
                }
            }
        }
    }

    /// To another place, which hears what it said last as if it had opened there.
    func move(to host: DrawingView) {
        self.host = host
        fit()
        picture()
        for type in ["ready", "size", "state"] { if let said = last[type] { host.onSaid(["said": said, "back": true]) } }
    }

    /// Played, it scrolls in itself, and takes the user's touch but while they comment.
    func fit() {
        guard let scroll = web?.scrollView else { return }
        whole = host?.whole ?? false
        scroll.isScrollEnabled = whole
        scroll.alwaysBounceVertical = whole
        scroll.showsVerticalScrollIndicator = whole
        scroll.scrollsToTop = whole
        scroll.pinchGestureRecognizer?.isEnabled = whole
        pinch.isEnabled = whole
        reach()
        let commenting = host?.commenting ?? false
        for view in scroll.subviews { view.isUserInteractionEnabled = !commenting }
        spot.isEnabled = commenting
        if !whole {
            scroll.zoomScale = scroll.minimumZoomScale
            scroll.contentOffset = .zero
        }
        look()
    }

    /// Played, a finger that lands on a pin over the page moves the page too.
    private func reach() {
        guard let scroll = web?.scrollView else { return }
        let place = whole && window != nil ? host?.superview ?? scroll : scroll
        for fingers in [scroll.panGestureRecognizer, scroll.pinchGestureRecognizer, pinch] { if let fingers, fingers.view !== place { place.addGestureRecognizer(fingers) } }
    }

    @objc private func pinched() {
        guard let scroll = web?.scrollView else { return }
        if pinch.state == .began {
            taken()
            // The page's own drag ends here: both would move it.
            pulls = false
            scroll.panGestureRecognizer.isEnabled = false
            scroll.panGestureRecognizer.isEnabled = true
            let at = pinch.location(in: scroll)
            pinching = (CGPoint(x: at.x / scroll.zoomScale, y: at.y / scroll.zoomScale), scroll.zoomScale / pinch.scale)
        }
        guard let from = pinching, pinch.state == .began || pinch.state == .changed else { return pinching = nil }
        // The last finger alone would pull it to itself.
        guard pinch.numberOfTouches == 2 else { return }
        let z = min(scroll.maximumZoomScale, max(scroll.minimumZoomScale, from.zoom * pinch.scale)), at = pinch.location(in: self)
        scroll.zoomScale = z
        let (wide, high) = (scroll.contentSize.width - scroll.bounds.width, scroll.contentSize.height - scroll.bounds.height)
        scroll.contentOffset = CGPoint(x: max(0, min(wide, from.spot.x * z - at.x)), y: max(0, min(high, from.spot.y * z - at.y)))
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    /// Where the page is in its place, for the pins on it: its corner, how large it shows, and its size.
    private func look() {
        guard whole, let scroll = web?.scrollView, scroll.zoomScale > 0 else { return }
        let (at, z) = (scroll.contentOffset, scroll.zoomScale)
        host?.onView(["x": -at.x, "y": -at.y, "z": z, "w": scroll.contentSize.width / z, "h": scroll.contentSize.height / z])
    }

    @objc private func tapped() {
        guard let scroll = web?.scrollView else { return }
        let at = spot.location(in: scroll)
        host?.onSpot(["x": at.x / scroll.zoomScale, "y": at.y / scroll.zoomScale])
    }

    init?(_ host: DrawingView) {
        (share, kept, design) = (host.share, host.kept, host.design)
        super.init(frame: host.bounds)
        self.host = host
        guard open(host.page) else { return nil }
    }

    required init?(coder: NSCoder) { nil }

    private func open(_ page: String) -> Bool {
        let isDesign = !design.isEmpty
        // The spare is sealed as a drawing's.
        guard let web = isDesign ? Self.sealed(design: true) : Pages.take() else { return false }
        let scripts = web.configuration.userContentController
        scripts.addScriptMessageHandler(self, contentWorld: Self.world, name: "app")
        if isDesign { scripts.addUserScript(WKUserScript(source: Self.designSide, injectionTime: .atDocumentStart, forMainFrameOnly: false)) }
        scripts.addUserScript(WKUserScript(source: Self.bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: Self.world))
        if !share.isEmpty { scripts.addUserScript(WKUserScript(source: "\(Self.keep)(\(Pages.did[share] ?? "null"))", injectionTime: .atDocumentStart, forMainFrameOnly: true, in: Self.world)) }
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
        if isDesign {
            // Its picture shows under it till it's ready.
            web.alpha = 0
        } else {
            web.isOpaque = false
            web.backgroundColor = .clear
            web.scrollView.backgroundColor = .clear
        }
        web.scrollView.contentInsetAdjustmentBehavior = .never
        // The thread scrolls, never the page: a drag over it is the thread's.
        web.scrollView.isScrollEnabled = false
        web.scrollView.addGestureRecognizer(spot)
        pinch.delegate = self
        if let theirs = web.scrollView.pinchGestureRecognizer { pinch.require(toFail: theirs) }
        web.scrollView.scrollsToTop = false
        web.scrollView.delegate = self
        addSubview(web)
        self.web = web
        fit()
        opening = true
        ready = .distantFuture
        listen()
        // An address of its own that leads nowhere: with none, WebKit hides what the page's errors say.
        web.loadHTMLString(page, baseURL: URL(string: "drawing://\(UUID().uuidString)/\(isDesign ? "#\(design)" : "")"))
        return true
    }

    /// The page has 10 seconds to say it started, a design 30, as it loads from the web; an app that isn't in front gives
    /// it them again.
    private func listen() {
        silence?.invalidate()
        silence = Timer.scheduledTimer(withTimeInterval: design.isEmpty ? 10 : 30, repeats: false) { [weak self] _ in
            guard let self, self.web != nil else { return }
            if UIApplication.shared.applicationState == .active { self.host?.onSilent() } else { self.listen() }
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
        if let did = body["did"] as? String {
            if !share.isEmpty, did.utf8.count <= 512 * 1024 { Pages.did[share] = did }
            return picture()
        }
        if let said = body["said"] as? String {
            let type = body["type"] as? String ?? ""
            // One that threw before it was ready is blank as often as not.
            if type == "error", ready == .distantFuture { failed = true }
            if ["ready", "size", "state"].contains(type) { last[type] = said }
            if type == "ready" {
                silence?.invalidate()
                ready = Date()
                picture()
                // Once it has painted: shown sooner, it covers its picture with a blank page.
                if let web, web.alpha == 0 { painted { [weak self] in
                    web.alpha = 1
                    self?.host?.awake()
                } }
            }
            if let state = body["state"] as? String, state.utf8.count <= (design.isEmpty ? 16 : 512) * 1024 { kept = state; host?.kept = state }
            host?.onSaid(["said": said])
        } else if let top = body["top"] as? Double, let height = body["height"] as? Double {
            host?.onField(["top": top, "height": height])
        }
    }

    /// In a world of its own, before the page's scripts. The page's words go up as they are, but `ask` only for a real
    /// press, once each, as a design's `link`.
    private static let bridge = """
    (() => {
      const app = (message) => webkit.messageHandlers.app.postMessage(message);
      let presses = 0, taken = 0, checked = 0;
      for (const type of ["pointerup", "keydown"]) addEventListener(type, ({ isTrusted }) => { if (isTrusted) presses += 1; }, true);
      const pressed = () => {
        if (!navigator.userActivation.isActive || taken === presses) return false;
        taken = presses;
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

    /// Keeps what the user did in a design as they do it, and does it again as the page loads anew: each field's value or
    /// tick, each `details`, and how far all that scrolls is. By its place in the page, for the design's helper keeps only
    /// fields with a name (app/shared/design-helper.ts). What a page's own script holds is the page's: `mockup.save`.
    private static let keep = """
    ((before) => {
      const kept = { fields: { ...before?.fields }, at: { ...before?.at } }, waited = { fields: { ...before?.fields }, at: { ...before?.at } };
      const FIELDS = "input:not([type=hidden], [type=submit], [type=button], [type=reset], [type=image], [type=file], [type=password]), select, textarea, details";
      const ticks = (el) => el.type === "radio" || el.type === "checkbox";
      // With what it is: a form's next step can have another field in the same place. A label may show its field's number.
      const keyOf = (el) => {
        const place = [];
        for (let up = el; up.parentElement; up = up.parentElement) place.unshift([...up.parentElement.children].indexOf(up));
        return [place, el.localName, el.type, el.name, el.placeholder, el.getAttribute("aria-label"), el.labels?.[0]?.textContent.replace(/[\\d.,]+/g, "").trim()].join("|");
      };
      const find = (key) => {
        let el = document.documentElement;
        for (const at of key.split("|", 1)[0].split(",")) if (at) el = el?.children[at];
        return el && keyOf(el) === key ? el : null;
      };
      const valueOf = (el) => (el.localName === "details" ? el.open : ticks(el) ? el.checked : el.localName === "select" ? [...el.selectedOptions].map((each) => each.value) : el.value);
      // As the user would, so a component's own state follows. False while a list's choices aren't there yet.
      const fill = (el, to) => {
        if (String(valueOf(el)) === String(to)) return true;
        if (el.localName === "details") return (el.open = to), true;
        if (ticks(el)) {
          if (el.type === "radio" && !to) return true;
          if (el.disabled) el.checked = to;
          else el.click();
          return true;
        }
        if (el.localName === "select") {
          const options = [...el.options];
          if (!to.every((each) => options.some(({ value }) => value === each))) return false;
          for (const option of options) option.selected = to.includes(option.value);
        } else el.value = to;
        for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true }));
        return true;
      };
      const restore = () => {
        for (const [key, to] of Object.entries(waited.fields)) {
          const el = find(key);
          if (el && fill(el, to)) delete waited.fields[key];
        }
        for (const [key, [left, top]] of Object.entries(waited.at)) {
          const el = find(key);
          el?.scrollTo({ left, top, behavior: "instant" });
          if (el && Math.abs(el.scrollLeft - left) < 2 && Math.abs(el.scrollTop - top) < 2) delete waited.at[key];
        }
      };
      let saving = 0;
      const save = () => {
        clearTimeout(saving);
        saving = 0;
        for (const el of document.querySelectorAll(FIELDS)) {
          const key = keyOf(el);
          if (!(key in waited.fields)) kept.fields[key] = valueOf(el);
        }
        webkit.messageHandlers.app.postMessage({ did: JSON.stringify(kept) });
      };
      const later = () => (saving ||= setTimeout(save, 100));
      for (const type of ["input", "change", "click", "keyup", "toggle"]) addEventListener(type, later, true);
      addEventListener("input", ({ isTrusted, target }) => isTrusted && delete waited.fields[keyOf(target)], true);
      addEventListener("scroll", ({ target }) => {
        const el = target === document ? document.scrollingElement : target;
        kept.at[keyOf(el)] = [el.scrollLeft, el.scrollTop];
        later();
      }, true);
      // The user's own scroll is where it stays.
      addEventListener("touchstart", () => (waited.at = {}), { capture: true, passive: true });
      document.addEventListener("visibilitychange", save);
      addEventListener("DOMContentLoaded", () => {
        restore();
        // Fields a script builds later, and a page that grows as its pictures come.
        if (before) new MutationObserver(restore).observe(document.body, { childList: true, subtree: true });
      });
      if (before) addEventListener("load", restore, true);
    })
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
        // Not the spare's empty page, when it's still on its way.
        let own = opening && action.targetFrame?.isMainFrame == true && action.request.url?.scheme == "drawing"
        if own { opening = false }
        // A link to a place in the design itself.
        let bare = { (url: URL?) in url?.absoluteString.components(separatedBy: "#").first }
        let within = !design.isEmpty && action.targetFrame?.isMainFrame == true && action.navigationType != .reload && action.request.url?.fragment != nil && bare(action.request.url) == bare(webView.url)
        decisionHandler(own || within ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Pages.forget(self)
        end()
        host?.died()
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }

    @available(iOS 18.4, *)
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) { completionHandler(nil) }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }

    func webView(_ webView: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }

    /// WebKit moves the page to a field it covers with the keyboard; the thread does that here.
    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if whole { return look() }
        if scrollView.contentOffset != .zero { scrollView.contentOffset = .zero }
    }

    /// Only a page played zooms, by a double tap too.
    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        look()
        if !whole, opened, scrollView.zoomScale > scrollView.minimumZoomScale { scrollView.zoomScale = scrollView.minimumZoomScale }
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        if whole { taken() }
        pulls = whole && scrollView.contentOffset.y <= 0
    }

    /// Two fingers that go down with the page don't close it.
    func scrollViewWillBeginZooming(_ scrollView: UIScrollView, with view: UIView?) {
        if whole { taken() }
        pulls = false
    }

    /// Pulled down from its top, far enough to mean it. By the finger: a page may not bounce.
    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if pulls, scrollView.contentOffset.y <= 0, scrollView.panGestureRecognizer.translation(in: self).y > 160 { host?.onPull() }
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { nil }
}
