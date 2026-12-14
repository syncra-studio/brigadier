import UIKit

/// Require Face ID's cover [D40 D190]: its own window above alerts and sheets, so nothing presented over the app (a
/// browser, an image, a SwiftUI sheet, a menu) shows or takes a tap while locked. Drawn like the launch screen.
enum Cover {
    private static var window: UIWindow?
    /// The lock is on: the cover goes up as the app leaves, before iOS takes the app switcher's picture.
    static var armed = false
    static var onUnlock: () -> Void = {}

    private static var watching = false

    static func watch() {
        guard !watching else { return }
        watching = true
        NotificationCenter.default.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in
            if armed { show(true) }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            if armed { show(true) }
        }
    }

    static func show(_ on: Bool) {
        guard on else {
            window?.isHidden = true
            window = nil
            return
        }
        guard window == nil, let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return }
        // A field's keyboard is its own window, above this one.
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        let w = UIWindow(windowScene: scene)
        w.windowLevel = .alert + 1
        w.overrideUserInterfaceStyle = .dark
        w.rootViewController = UIViewController()
        let root = w.rootViewController!.view!
        root.backgroundColor = UIColor(named: "SplashScreenBackground") ?? .black
        root.accessibilityViewIsModal = true

        let mark = UIImageView(image: UIImage(named: "SplashScreenLogo"))
        mark.contentMode = .scaleAspectFit
        mark.isAccessibilityElement = false
        let words = UILabel()
        words.text = "Brigadier is locked"
        words.font = .preferredFont(forTextStyle: .subheadline)
        words.adjustsFontForContentSizeCategory = true
        words.textColor = .secondaryLabel
        var look = UIButton.Configuration.gray()
        look.title = "Unlock"
        look.baseForegroundColor = .label
        look.cornerStyle = .capsule
        look.contentInsets = NSDirectionalEdgeInsets(top: 10, leading: 24, bottom: 10, trailing: 24)
        let unlock = UIButton(configuration: look, primaryAction: UIAction { _ in onUnlock() })

        let stack = UIStackView(arrangedSubviews: [mark, words, unlock])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 20
        stack.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(stack)
        NSLayoutConstraint.activate([
            mark.widthAnchor.constraint(equalToConstant: 56), mark.heightAnchor.constraint(equalToConstant: 56),
            stack.centerXAnchor.constraint(equalTo: root.centerXAnchor), stack.centerYAnchor.constraint(equalTo: root.centerYAnchor),
        ])
        w.isHidden = false
        window = w
    }
}
