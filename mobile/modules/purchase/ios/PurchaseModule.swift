import ExpoModulesCore
import StoreKit

/// The relay takes this product only (relay/src/apple.ts).
private let unlimited = "sh.brigadier.mobile.unlimited.monthly"

public class PurchaseModule: Module {
    private var updates: Task<Void, Never>?

    public func definition() -> ModuleDefinition {
        Name("Purchase")
        Events("changed")

        OnCreate { [weak self] in
            self?.updates = Task {
                for await update in Transaction.updates {
                    if case .verified(let transaction) = update { await transaction.finish() }
                    self?.sendEvent("changed")
                }
            }
        }

        OnDestroy { updates?.cancel() }

        AsyncFunction("product") { () -> [String: String]? in
            guard let product = try await Product.products(for: [unlimited]).first, let period = product.subscription?.subscriptionPeriod else { return nil }
            return ["price": product.displayPrice, "period": period.unit.formatted(product.subscriptionPeriodUnitFormatStyle).lowercased()]
        }

        AsyncFunction("buy") { () -> String in
            guard let product = try await Product.products(for: [unlimited]).first else { throw NotSold() }
            switch try await product.purchase() {
            case .success(let result):
                try await result.payloadValue.finish()
                return "bought"
            case .pending: return "pending"
            default: return "cancelled"
            }
        }

        AsyncFunction("receipt") { () -> [String: Any]? in
            for await result in Transaction.currentEntitlements {
                if case .verified(let transaction) = result, transaction.productID == unlimited, let until = transaction.expirationDate {
                    return ["jws": result.jwsRepresentation, "until": until.timeIntervalSince1970]
                }
            }
            return nil
        }

        AsyncFunction("restore") { try await AppStore.sync() }
    }
}

private final class NotSold: Exception, @unchecked Sendable {
    override var reason: String { "The App Store doesn't have this subscription right now" }
}
