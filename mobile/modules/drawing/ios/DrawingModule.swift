import ExpoModulesCore

public class DrawingModule: Module {
    public func definition() -> ModuleDefinition {
        Name("Drawing")
        OnCreate { DispatchQueue.main.async { DrawingView.build() } }
        View(DrawingView.self) {
            Events("onSaid", "onField", "onSide", "onSilent")
            Prop("page") { (view: DrawingView, page: String) in view.page = page }
            Prop("kept") { (view: DrawingView, kept: String) in view.kept = kept }
            Prop("design") { (view: DrawingView, design: String) in view.design = design }
            Prop("shown", true) { (view: DrawingView, shown: Bool) in view.shown = shown }
            AsyncFunction("tell") { (view: DrawingView, message: String) in view.tell(message) }
        }
    }
}
