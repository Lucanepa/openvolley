import SwiftUI
import Capacitor

// MainViewController, not a bare CAPBridgeViewController: it registers the
// app's own plugin (OpenVolleyFiles, Open / Share a scoresheet PDF)
public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        MainViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
