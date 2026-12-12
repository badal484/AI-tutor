import FirebaseCore
import UIKit
import livekit_react_native

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    // Before any React Native set-up: LiveKit configures the audio session for the live lesson.
    LivekitReactNative.setup()
    // Phone notifications need a Firebase project; without GoogleService-Info.plist the app runs without them.
    if Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil {
      FirebaseApp.configure()
    }
    return true
  }
}
