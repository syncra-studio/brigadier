import ExpoModulesCore

public class DrawingModule: Module {
    public func definition() -> ModuleDefinition {
        Name("Drawing")
        OnCreate { DispatchQueue.main.async { DrawingPage.build() } }
        View(DrawingView.self) {
            Events("onSaid", "onField", "onView", "onSpot", "onPull", "onPainted", "onSilent")
            Prop("page") { (view: DrawingView, page: String) in view.page = page }
            Prop("kept") { (view: DrawingView, kept: String) in view.kept = kept }
            Prop("design") { (view: DrawingView, design: String) in view.design = design }
            Prop("shown", true) { (view: DrawingView, shown: Bool) in view.shown = shown }
            Prop("share") { (view: DrawingView, share: String) in view.share = share }
            Prop("whole", false) { (view: DrawingView, whole: Bool) in view.whole = whole }
            Prop("commenting", false) { (view: DrawingView, commenting: Bool) in view.commenting = commenting }
            AsyncFunction("tell") { (view: DrawingView, message: String) in view.tell(message) }
        }
        View(CanvasView.self) {
            ViewName("Canvas")
            Events("onMove", "onRest", "onTap")
            Prop("size") { (view: CanvasView, size: [CGFloat]) in view.size = size }
            Prop("start") { (view: CanvasView, start: [CGFloat]) in view.start = start }
            Prop("dots") { (view: CanvasView, dots: UIColor) in view.dots = dots }
            AsyncFunction("go") { (view: CanvasView, x: Double, y: Double, z: Double, animated: Bool) in view.go(x, y, z, animated) }
        }
    }
}
