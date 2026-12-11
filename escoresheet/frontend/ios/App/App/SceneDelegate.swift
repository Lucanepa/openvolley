import UIKit

// Deliberately empty (Capacitor 9). SwiftUI owns the window (App.swift), and a
// scene delegate that implements scene(_:openURLContexts:) would take URL
// delivery away from App.swift's .onOpenURL. The background backup exclusion
// moved to App.swift's scenePhase handler.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {}
