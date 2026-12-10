import UIKit
import Vision

/// Capture the app window on the main thread, then recognize and mask private text off it.
enum FeedbackScreenshot {
    private struct Target {
        let name: String
        let rect: CGRect
    }
    private static let secret = try! NSRegularExpression(pattern: #"(?i)(@|/(Users|home)/|[a-z]:\\Users\\|Bearer\s|gh[pousr]_|github_pat_|sk-|xox[baprs]-|AKIA|eyJ[\w-]+\.|PRIVATE KEY|(token|api.?key|access.?key|secret|passw(or)?d|cookie|authorization)["']?\s*[:=])"#)
    private static func sensitive(_ text: String) -> Bool {
        secret.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }

    @MainActor
    private static func windowImage() throws -> (UIImage, [CGRect], [Target]) {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        guard let window = windows.first(where: { $0.isKeyWindow && $0.windowLevel == .normal }) else {
            throw NSError(domain: "Feedback", code: 1, userInfo: [NSLocalizedDescriptionKey: "The app window is unavailable."])
        }
        let bounds = window.bounds
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let image = UIGraphicsImageRenderer(bounds: bounds, format: format).image { _ in
            window.drawHierarchy(in: bounds, afterScreenUpdates: true)
        }
        var masks: [CGRect] = []
        var targets: [Target] = []
        func visit(_ view: UIView) {
            guard !view.isHidden && view.alpha > 0 else { return }
            let rect = view.convert(view.bounds, to: window).intersection(bounds)
            guard !rect.isNull else { return }
            if view is UITextField || view is UITextView {
                masks.append(rect)
                return
            }
            if let label = view.accessibilityLabel, !label.isEmpty {
                if sensitive(label) { masks.append(rect) }
                else { targets.append(Target(name: String(label.prefix(100)), rect: rect)) }
            }
            view.subviews.forEach(visit)
        }
        visit(window)
        return (image, masks, targets)
    }

    static func take() async throws -> [String: Any] {
        let (image, covered, targets) = try await windowImage()
        guard let cg = image.cgImage else { throw CocoaError(.fileReadUnknown) }
        let ocr = VNRecognizeTextRequest()
        ocr.recognitionLevel = .accurate
        try VNImageRequestHandler(cgImage: cg).perform([ocr])
        let size = image.size
        var masks = covered
        for line in ocr.results ?? [] {
            guard let text = line.topCandidates(1).first?.string, sensitive(text) else { continue }
            let r = line.boundingBox
            masks.append(CGRect(x: r.minX * size.width, y: (1 - r.maxY) * size.height,
                                width: r.width * size.width, height: r.height * size.height))
        }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let png = UIGraphicsImageRenderer(size: size, format: format).pngData { ctx in
            image.draw(at: .zero)
            UIColor.black.setFill()
            for rect in masks { ctx.fill(rect.insetBy(dx: -2, dy: -2)) }
        }
        return ["image": "data:image/png;base64," + png.base64EncodedString(), "width": size.width, "height": size.height,
                "targets": targets.map { ["name": $0.name, "x": $0.rect.minX, "y": $0.rect.minY, "width": $0.rect.width, "height": $0.rect.height] }]
    }
}
