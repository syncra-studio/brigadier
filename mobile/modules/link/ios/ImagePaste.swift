import ObjectiveC
import UIKit
import UniformTypeIdentifiers

/// Enables pasting clipboard images directly into React Native multiline composer fields (`RCTUITextView`).
final class ImagePaste {
    static var enabled = false
    static var onImage: ((String, String, String, Int) -> Void)?
    private static var installed = false

    static func install() {
        guard !installed, let cls = NSClassFromString("RCTUITextView") as? UITextView.Type else { return }
        installed = true
        swizzle(
            cls,
            #selector(UIResponder.canPerformAction(_:withSender:)),
            #selector(UITextView.brigadier_canPerformAction(_:withSender:))
        )
        swizzle(
            cls,
            #selector(UIResponderStandardEditActions.paste(_:)),
            #selector(UITextView.brigadier_paste(_:))
        )
    }

    private static func swizzle(_ cls: AnyClass, _ origSel: Selector, _ swizSel: Selector) {
        guard let origMethod = class_getInstanceMethod(cls, origSel),
              let swizMethod = class_getInstanceMethod(cls, swizSel) else { return }
        let added = class_addMethod(
            cls,
            origSel,
            method_getImplementation(swizMethod),
            method_getTypeEncoding(swizMethod)
        )
        if added {
            class_replaceMethod(
                cls,
                swizSel,
                method_getImplementation(origMethod),
                method_getTypeEncoding(origMethod)
            )
        } else {
            method_exchangeImplementations(origMethod, swizMethod)
        }
    }

    fileprivate static func readImage() -> (uri: String, mime: String, name: String, size: Int)? {
        let pb = UIPasteboard.general
        guard pb.hasImages else { return nil }
        let candidates: [(UTType, String, String)] = [
            (.png, "image/png", "png"),
            (.jpeg, "image/jpeg", "jpg"),
            (.gif, "image/gif", "gif"),
            (.webP, "image/webp", "webp"),
            (.heic, "image/heic", "heic"),
        ]
        var found: (Data, String, String)?
        for (ut, mime, ext) in candidates {
            if let data = pb.data(forPasteboardType: ut.identifier), !data.isEmpty {
                found = (data, mime, ext)
                break
            }
        }
        if found == nil, let image = pb.image {
            if let png = image.pngData(), !png.isEmpty {
                found = (png, "image/png", "png")
            } else if let jpg = image.jpegData(compressionQuality: 0.92), !jpg.isEmpty {
                found = (jpg, "image/jpeg", "jpg")
            }
        }
        guard let (data, mime, ext) = found else { return nil }
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let url = dir.appendingPathComponent("\(UUID().uuidString).\(ext)")
        do {
            try data.write(to: url, options: .atomic)
            return (url.absoluteString, mime, "Pasted image.\(ext)", data.count)
        } catch {
            return nil
        }
    }
}

extension UITextView {
    @objc fileprivate func brigadier_canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        let orig = brigadier_canPerformAction(action, withSender: sender)
        if !orig,
           action == #selector(UIResponderStandardEditActions.paste(_:)),
           ImagePaste.enabled,
           UIPasteboard.general.hasImages {
            return true
        }
        return orig
    }

    @objc fileprivate func brigadier_paste(_ sender: Any?) {
        if ImagePaste.enabled, UIPasteboard.general.hasImages, let pasted = ImagePaste.readImage() {
            ImagePaste.onImage?(pasted.uri, pasted.mime, pasted.name, pasted.size)
            return
        }
        brigadier_paste(sender)
    }
}
