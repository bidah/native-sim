import SwiftUI
import Shared

@main
struct SmokeApp: App {
    var body: some Scene {
        WindowGroup {
            VStack {
                Text(Message.text)
                Text(resourceText)
            }
            .accessibilityIdentifier("native-sim-smoke")
            .padding()
        }
    }

    private var resourceText: String {
        guard let url = Bundle.main.url(forResource: "Message", withExtension: "txt") else {
            return "Missing resource"
        }
        return (try? String(contentsOf: url, encoding: .utf8)) ?? "Unreadable resource"
    }
}
