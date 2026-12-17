import ActivityKit
import SwiftUI
import WidgetKit

@main
struct BrigadierLiveActivityBundle: WidgetBundle {
    var body: some Widget {
        BrigadierLiveActivityWidget()
    }
}

struct BrigadierLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: BrigadierSessionAttributes.self) { context in
            LockScreenLiveActivityView(mac: context.attributes.mac, card: context.state, stale: context.isStale)
                .environment(\.colorScheme, .dark)
                .activityBackgroundTint(LiveActivityTheme.ground.opacity(0.88))
                .activitySystemActionForegroundColor(LiveActivityTheme.foreground)
                .widgetURL(topURL(context))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.bottom) {
                    ExpandedBottomView(mac: context.attributes.mac, card: context.state, stale: context.isStale)
                }
            } compactLeading: {
                CompactLeadingView(mac: context.attributes.mac, card: context.state, stale: context.isStale)
            } compactTrailing: {
                CompactTrailingView(mac: context.attributes.mac, card: context.state, stale: context.isStale)
            } minimal: {
                MinimalView(mac: context.attributes.mac, card: context.state, stale: context.isStale)
            }
            .widgetURL(topURL(context))
            .keylineTint(context.isStale ? LiveActivityTheme.mutedForeground : markColor(context.state.rows.first?.mark ?? ""))
        }
    }

    /// A tap outside a row opens the most urgent chat.
    private func topURL(_ context: ActivityViewContext<BrigadierSessionAttributes>) -> URL? {
        context.state.rows.first.flatMap { liveActivityURL(mac: context.attributes.mac, session: $0.id) }
    }
}
