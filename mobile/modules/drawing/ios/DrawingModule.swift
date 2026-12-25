import ExpoModulesCore

public class DrawingModule: Module {
    public func definition() -> ModuleDefinition {
        Name("Drawing")
        OnCreate { DispatchQueue.main.async { DrawingPage.build() } }
        View(DrawingView.self) {
            Events("onSaid", "onField", "onSide", "onPull", "onPainted", "onSilent")
            Prop("page") { (view: DrawingView, page: String) in view.page = page }
            Prop("kept") { (view: DrawingView, kept: String) in view.kept = kept }
            Prop("design") { (view: DrawingView, design: String) in view.design = design }
            Prop("shown", true) { (view: DrawingView, shown: Bool) in view.shown = shown }
            Prop("share") { (view: DrawingView, share: String) in view.share = share }
            Prop("whole", false) { (view: DrawingView, whole: Bool) in view.whole = whole }
            AsyncFunction("tell") { (view: DrawingView, message: String) in view.tell(message) }
        }
    }
}
