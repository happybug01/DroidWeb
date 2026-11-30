import UIKit
import SwiftUI
import WebKit
import Network

// ============================================================
//  DroidWeb Client iOS — connexion au serveur DroidWeb (ws-scrcpy)
//  Fichier unique : AppDelegate + écran de connexion + WebView + scan réseau
// ============================================================

@main
enum Bootstrap {
    static func main() {
        UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, NSStringFromClass(AppDelegate.self))
    }
}

class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    func application(_ application: UIApplication, didFinishLaunchingWithOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let vc = UIHostingController(rootView: ConnectView())
        window = UIWindow(frame: UIScreen.main.bounds)
        window?.rootViewController = vc
        window?.makeKeyAndVisible()
        return true
    }
}

// ---------- Écran de connexion ----------
struct ConnectView: View {
    @AppStorage("server") private var server: String = ""
    @State private var scanning = false
    @State private var scanProgress = 0
    @State private var found: [String] = []
    @State private var connectUrl: IdentifiableString? = nil

    var body: some View {
        NavigationView {
            ScrollView {
                VStack(spacing: 18) {
                    Image(systemName: "iphone.and.arrow.forward").font(.system(size: 54)).foregroundColor(.teal).padding(.top, 30)
                    Text("DroidWeb Client").font(.largeTitle).bold()
                    Text("Connectez-vous au vrai Android qui tourne sur votre ordinateur (même Wi-Fi).").font(.subheadline).foregroundColor(.secondary).multilineTextAlignment(.center)

                    TextField("Adresse du serveur (ex. 192.168.1.20:8000)", text: $server)
                        .textFieldStyle(.roundedBorder)
                        .keyboardType(.URL)
                        .autocapitalization(.none)
                        .disableAutocorrection(true)

                    Button {
                        if let u = normalized(server) { connectUrl = IdentifiableString(value: u) }
                    } label: {
                        Label("SE CONNECTER", systemImage: "qrcode").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent).disabled(server.trimmingCharacters(in: .whitespaces).isEmpty)

                    Button {
                        Task { await scan() }
                    } label: {
                        Label(scanning ? "Scan… \(scanProgress)%" : "Scanner mon réseau", systemImage: "wifi").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered).disabled(scanning)

                    if !found.isEmpty {
                        VStack(alignment: .leading) {
                            Text("Serveurs trouvés :").font(.headline)
                            ForEach(found, id: \.self) { f in
                                Button("🖥 \(f)") { server = f }.foregroundColor(.blue)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal)
                    }
                    Spacer()
                    Button {
                        Task { await checkUpdate() }
                    } label: {
                        Label("🔄 Vérifier les mises à jour", systemImage: "arrow.triangle.2.circlepath")
                    }
                    .buttonStyle(.bordered)
                    Text(deviceInfo()).font(.footnote).foregroundColor(.secondary).multilineTextAlignment(.center)
                }
                .padding(.horizontal)
            }
            .navigationTitle("DroidWeb")
            .fullScreenCover(item: $connectUrl) { item in WebViewScreen(url: item.value) }
        }
    }

    func normalized(_ s: String) -> String? {
        var t = s.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "http://", with: "").replacingOccurrences(of: "https://", with: "")
        while t.hasSuffix("/") { t.removeLast() }
        return t.isEmpty ? nil : "http://" + t
    }

    func localIPv4() -> String? {
        var addr = sockaddr_in()
        guard getifaddrs(nil) == 0 else { return nil }
        // énumération simple via Network framework n'existe pas ; on utilise getifaddrs
        var ifap: UnsafeMutablePointer<ifaddrs>? = nil
        guard getifaddrs(&ifap) == 0, let first = ifap else { return nil }
        defer { freeifaddrs(ifap) }
        var ptr = first
        while let p = ptr {
            let flags = Int32(p.pointee.ifa_flags)
            if p.pointee.ifa_addr.pointee.sa_family == UInt8(AF_INET), (flags & UInt32(IFF_LOOPBACK)) == 0, (flags & UInt32(IFF_UP)) != 0 {
                var a = p.pointee.ifa_addr.pointee
                withUnsafePointer(to: &a) { ptr in
                    let s = String(cString: inet_ntoa(ptr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.sin_addr }))
                    if s != "127.0.0.1" { return s }
                }
            }
            ptr = p.pointee.ifa_next
        }
        return nil
    }

    func probe(_ host: String) async -> Bool {
        await withCheckedContinuation { cont in
            let conn = NWConnection(host: NWEndpoint.Host(host), port: NWEndpoint.Port(8000), using: .tcp)
            var done = false
            let finish: (Bool) -> Void = { ok in if !done { done = true; cont.resume(returning: ok) } }
            conn.stateUpdateHandler = { state in
                switch state {
                case .ready: finish(true); conn.cancel()
                case .failed, .cancelled: finish(false)
                default: break
                }
            }
            conn.start(queue: .global())
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.5) { finish(false); conn.cancel() }
        }
    }

    func scan() async {
        guard let ip = localIPv4() else { return }
        scanning = true; found = []; scanProgress = 0
        let prefix = ip.split(separator: ".").dropLast().joined(separator: ".")
        var results: [String] = []
        await withTaskGroup(of: (Int, Bool).self) { group in
            var next = 1
            var active = 0
            for i in 1...254 {
                group.addTask { (i, await probe("\(prefix).\(i)")) }
            }
            for await (i, ok) in group {
                if ok { results.append("\(prefix).\(i):8000") }
                scanProgress = i * 100 / 254
            }
        }
        found = results.sorted()
        scanning = false
    }

    // Vérifie la dernière release GitHub ; si plus récente, propose d'ouvrir la page de téléchargement.
    // (iOS ne permet pas à une app de s'auto-installer : le .ipa se réinstalle via Xcode/Finder.)
    func checkUpdate() async {
        struct Release: Decodable { let tag_name: String; let html_url: String }
        do {
            let url = URL(string: "https://api.github.com/repos/happybug01/DroidWeb/releases/latest")!
            var req = URLRequest(url: url)
            req.setValue("DroidWeb-Client", forHTTPHeaderField: "User-Agent")
            let (data, _) = try await URLSession.shared.data(for: req)
            let rel = try JSONDecoder().decode(Release.self, from: data)
            let current = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
            let newer = rel.tag_name.compare("v" + current, options: .numeric) == .orderedDescending
            await MainActor.run {
                let alert = UIAlertController(
                    title: newer ? "🎉 Nouvelle version \(rel.tag_name)" : "✅ À jour",
                    message: newer
                        ? "DroidWeb Client \(rel.tag_name) est disponible (vous avez \(current)). Ouvrez la page de la release pour télécharger le nouveau .ipa."
                        : "Vous avez déjà la dernière version (\(current)).",
                    preferredStyle: .alert)
                if newer {
                    alert.addAction(UIAlertAction(title: "Ouvrir la page", style: .default) { _ in
                        UIApplication.shared.open(URL(string: rel.html_url)!)
                    })
                }
                alert.addAction(UIAlertAction(title: "OK", style: .cancel))
                UIApplication.shared.windows.first?.rootViewController?.present(alert, animated: true)
            }
        } catch {
            // hors ligne : on ignore
        }
    }

    func deviceInfo() -> String {
        let p = ProcessInfo.processInfo
        let gb = Double(p.physicalMemory) / 1e9
        let model = UIDevice.current.model
        let sys = UIDevice.current.systemName + " " + UIDevice.current.systemVersion
        var storage = "?"
        if let cap = try? URL(fileURLWithPath: NSHomeDirectory()).resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity {
            storage = String(format: "%.1f Go libres", Double(cap) / 1e9)
        }
        return "\(model) · \(sys) · RAM \(String(format: "%.1f", gb)) Go · \(storage)"
    }
}

struct IdentifiableString: Identifiable { let id = UUID(); let value: String }

// ---------- Écran WebView (Android distant) ----------
struct WebViewScreen: View {
    let url: String
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationView {
            WebView(url: URL(string: url)!)
                .ignoresSafeArea(edges: .bottom)
                .toolbar {
                    ToolbarItem(placement: .navigationBarLeading) {
                        Button("Retour") { dismiss() }
                    }
                }
        }
    }
}

struct WebView: UIViewRepresentable {
    let url: URL
    func makeUIView(context: Context) -> WKWebView {
        let w = WKWebView(frame: .zero)
        w.allowsBackForwardNavigationGestures = true
        w.load(URLRequest(url: url))
        return w
    }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
