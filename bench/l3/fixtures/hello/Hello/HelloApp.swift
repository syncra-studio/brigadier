import SwiftUI

@main
struct HelloApp: App {
    var body: some Scene { WindowGroup { ContentView() } }
}

struct ContentView: View {
    @State private var said = "Nothing yet"
    var body: some View {
        VStack(spacing: 24) {
            Text(said).font(.title)
            Button("Say hi") { said = "Hi from Tick" }
        }
    }
}
