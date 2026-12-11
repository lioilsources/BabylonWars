import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = GameViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    // Hra jen ovladačem nedává dotyky: bez tohohle by displej zhasl.
    // U aplikace se scénami to musí být tady, v AppDelegate to nedrží.
    func sceneDidBecomeActive(_ scene: UIScene) {
        UIApplication.shared.isIdleTimerDisabled = true
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

/// Herní obálka: gesta od okraje displeje se odloží, ať švih prstem při letu
/// neshodí hru na plochu. Stavový řádek a indikátor plochy skrývá SystemBars
/// (capacitor.config.ts → plugins.SystemBars.hidden).
class GameViewController: CAPBridgeViewController {
    override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge { .all }

    // Gamepad API ve WKWebView chodí jen, když je web view first responder
    // (WebKit 269292); jinak getGamepads() vrací prázdno.
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        webView?.becomeFirstResponder()
    }
}
