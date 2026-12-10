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
            LockScreenLiveActivityView(context: context)
                .activityBackgroundTint(LiveActivityTheme.background)
                .activitySystemActionForegroundColor(LiveActivityTheme.foreground)
                .widgetURL(liveActivityURL(mac: context.attributes.mac, session: context.attributes.session))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    ExpandedLeadingView(context: context)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    ExpandedTrailingView(context: context)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    ExpandedBottomView(context: context)
                }
            } compactLeading: {
                CompactLeadingView(context: context)
            } compactTrailing: {
                CompactTrailingView(context: context)
            } minimal: {
                MinimalView(context: context)
            }
            .widgetURL(liveActivityURL(mac: context.attributes.mac, session: context.attributes.session))
            .keylineTint(statusColor(for: context.state.state))
        }
    }
}
