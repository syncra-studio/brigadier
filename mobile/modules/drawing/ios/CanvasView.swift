import ExpoModulesCore

/// The endless canvas a round's designs stand on. React gives it two children: the world, which moves and zooms as
/// UIScrollView does it, and what stays at the screen's size over it, which follows `onMove`.
final class CanvasView: ExpoView, UIScrollViewDelegate {
    let onMove = EventDispatcher()
    let onRest = EventDispatcher()
    let onTap = EventDispatcher()
    /// The world's, in its own points.
    var size: [CGFloat] = [] { didSet { if size != oldValue, size.count == 2 { fill() } } }

    /// The first camera.
    var start: [CGFloat] = []
    /// The colour of the ground's dots.
    var dots: UIColor = .clear {
        didSet {
            let tile = UIGraphicsImageRenderer(size: CGSize(width: Self.gap, height: Self.gap)).image { _ in
                dots.setFill()
                UIBezierPath(ovalIn: CGRect(x: 0, y: 0, width: 2, height: 2)).fill()
            }
            ground.backgroundColor = UIColor(patternImage: tile)
        }
    }

    private static let gap: CGFloat = 20
    private let ground = UIView()
    private let scroll = Fingertips()
    private let world = UIView()
    private var flight: (link: CADisplayLink, from: Camera, to: Camera, since: CFTimeInterval)?
    /// Set in steps: said once, at the last.
    private var quiet = false

    /// Where the world's corner is on the screen, and how large it shows.
    private struct Camera { var x, y, z: CGFloat }
    private var camera: Camera { Camera(x: -scroll.contentOffset.x, y: -scroll.contentOffset.y, z: scroll.zoomScale) }

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        clipsToBounds = true
        ground.isUserInteractionEnabled = false
        ground.layer.anchorPoint = .zero
        addSubview(ground)
        scroll.delegate = self
        scroll.minimumZoomScale = 0.02
        scroll.maximumZoomScale = 4
        // It would jump to its end at once, and what follows it with it.
        scroll.bouncesZoom = false
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.showsVerticalScrollIndicator = false
        scroll.showsHorizontalScrollIndicator = false
        scroll.scrollsToTop = false
        // A page takes no touch here, only when it's played; what's over the designs says what they are.
        world.isUserInteractionEnabled = false
        world.accessibilityElementsHidden = true
        scroll.addSubview(world)
        addSubview(scroll)
        for taps in 1...2 {
            let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
            tap.numberOfTapsRequired = taps
            scroll.addGestureRecognizer(tap)
        }
    }

    override func mountChildComponentView(_ child: UIView, index: Int) {
        if index == 0 { world.insertSubview(child, at: 0) } else { addSubview(child) }
    }

    override func unmountChildComponentView(_ child: UIView, index: Int) { child.removeFromSuperview() }

    /// The world grew: nothing on it moves.
    private func fill() {
        let (z, at) = (scroll.zoomScale, scroll.contentOffset)
        quiet = true
        world.bounds.size = CGSize(width: size[0], height: size[1])
        world.center = CGPoint(x: size[0] * z / 2, y: size[1] * z / 2)
        scroll.contentSize = CGSize(width: size[0] * z, height: size[1] * z)
        scroll.contentOffset = at
        quiet = false
    }

    /// Turned, what was in the middle stays there.
    override func layoutSubviews() {
        super.layoutSubviews()
        let was = scroll.bounds.size
        guard was != bounds.size else { return }
        let now = camera
        quiet = true
        scroll.frame = bounds
        ground.bounds.size = CGSize(width: bounds.width + 4 * Self.gap, height: bounds.height + 4 * Self.gap)
        // Nearly all of it can leave the screen, never all.
        scroll.contentInset = UIEdgeInsets(top: bounds.height * 0.8, left: bounds.width * 0.8, bottom: bounds.height * 0.8, right: bounds.width * 0.8)
        if was == .zero, start.count == 3 {
            put(Camera(x: start[0], y: start[1], z: start[2]))
            return rested(false)
        }
        put(Camera(x: now.x + (bounds.width - was.width) / 2, y: now.y + (bounds.height - was.height) / 2, z: now.z))
        rested(false)
    }

    private func put(_ to: Camera) {
        quiet = true
        scroll.zoomScale = to.z
        scroll.contentOffset = CGPoint(x: -to.x, y: -to.y)
        quiet = false
        moved()
    }

    private func moved() {
        guard !quiet else { return }
        let now = camera
        // The dots move and grow with the designs, twice as far apart each time they would come too close.
        let near = now.z * pow(2, ceil(log2(1 / now.z)))
        let gap = Self.gap * near
        ground.transform = CGAffineTransform(scaleX: near, y: near)
        ground.center = CGPoint(x: now.x.truncatingRemainder(dividingBy: gap) - gap, y: now.y.truncatingRemainder(dividingBy: gap) - gap)
        onMove(["x": now.x, "y": now.y, "z": now.z])
    }

    private func rested(_ user: Bool) {
        let now = camera
        onRest(["x": now.x, "y": now.y, "z": now.z, "user": user])
    }

    /// As the desktop's canvas flies: 220 ms, easing out, the zoom even to the eye and the place along with it.
    func go(_ x: CGFloat, _ y: CGFloat, _ z: CGFloat, _ animated: Bool) {
        land()
        // A turn still to be laid out would move it off again.
        layoutIfNeeded()
        // Stops what momentum is left.
        scroll.setContentOffset(scroll.contentOffset, animated: false)
        let to = Camera(x: x, y: y, z: min(scroll.maximumZoomScale, max(scroll.minimumZoomScale, z)))
        guard animated else {
            put(to)
            return rested(false)
        }
        let link = CADisplayLink(target: self, selector: #selector(fly))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        flight = (link, camera, to, CACurrentMediaTime())
        link.add(to: .main, forMode: .common)
    }

    @objc private func fly() {
        guard let (_, from, to, since) = flight else { return }
        let t = min(1, (CACurrentMediaTime() - since) / 0.22)
        let e = 1 - pow(1 - t, 3)
        let z = from.z * pow(to.z / from.z, e)
        let k = abs(to.z - from.z) < 0.0001 ? e : (z - from.z) / (to.z - from.z)
        put(t == 1 ? to : Camera(x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, z: z))
        if t == 1 {
            land()
            rested(false)
        }
    }

    private func land() {
        flight?.link.invalidate()
        flight = nil
    }

    /// On the whole screen it's on, so fingers that land on a name, a pin or a bar over the canvas move it too.
    override func didMoveToWindow() {
        super.didMoveToWindow()
        var all: UIView = self
        if window != nil { while !(all.next is UIViewController), let up = all.superview { all = up } }
        for fingers in [scroll.panGestureRecognizer, scroll.pinchGestureRecognizer] { if let fingers { all.addGestureRecognizer(fingers) } }
    }

    override func willMove(toWindow newWindow: UIWindow?) {
        super.willMove(toWindow: newWindow)
        if newWindow == nil { land() }
    }

    @objc private func tapped(_ tap: UITapGestureRecognizer) {
        let at = tap.location(in: world)
        onTap(["x": at.x, "y": at.y, "twice": tap.numberOfTapsRequired == 2])
    }

    private func began() {
        land()
        taken()
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { world }
    func scrollViewDidScroll(_ scrollView: UIScrollView) { moved() }
    func scrollViewDidZoom(_ scrollView: UIScrollView) { moved() }
    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) { began() }
    func scrollViewWillBeginZooming(_ scrollView: UIScrollView, with view: UIView?) { began() }
    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) { if !decelerate { rested(true) } }
    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { rested(true) }
    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) { rested(true) }
}

extension UIView {
    /// The finger that moves what's under it no longer presses what it began on.
    func taken() {
        var up: UIView? = self
        while let view = up {
            for touch in view.gestureRecognizers ?? [] where NSStringFromClass(type(of: touch)) == "RCTSurfaceTouchHandler" {
                touch.isEnabled = false
                touch.isEnabled = true
            }
            up = view.superview
        }
    }
}

/// Leaves a field, and what scrolls by itself, their own fingers.
private final class Fingertips: UIScrollView {
    override func gestureRecognizerShouldBegin(_ fingers: UIGestureRecognizer) -> Bool {
        var at = fingers.view?.hitTest(fingers.location(in: fingers.view), with: nil)
        while let view = at {
            if view is UITextField || (view is UIScrollView && view !== self) { return false }
            at = view.superview
        }
        return super.gestureRecognizerShouldBegin(fingers)
    }
}
